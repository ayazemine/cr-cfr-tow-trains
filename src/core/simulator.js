'use strict';

const { RNG } = require('./rng');
const { Reservations, planFleetPP, planFleetSA, toActions, sameBody, allOff } = require('./planner');

const DEFAULTS = {
    pLoss: 0.03, pNoise: 0.02, pRfidMiss: 0.05, lidarRange: 3, pLidarMiss: 0.05,
    jitterP: 0.35, jitterMax: 3, hClear: 30, rManual: 180, cycleConfirm: 5,
    watchdog: 300, tailHorizon: 900, retryEvery: 10, maxRetries: 60,
    cooldown: 20, junctionClosure: true, planOpt: { horizon: 400, maxExpansions: 20000 }, saIters: 4
};

function bodyAt(tr, cnt) { return cnt <= 0 ? tr.listStart.body : tr.actions[cnt - 1].body; }
function stateAt(tr, cnt) {
    if (cnt <= 0) return { body: tr.listStart.body, wp: tr.listStart.wp, dw: tr.listStart.dw };
    const a = tr.actions[cnt - 1];
    return { body: a.body, wp: a.wp, dw: a.dw };
}

class Simulation {
    constructor({ instance, layout, seed, attack = null, detectors = [], response = null, params = {}, logScores = false }) {
        this.p = { ...DEFAULTS, ...params, planOpt: { ...DEFAULTS.planOpt, ...(params.planOpt || {}) } };
        this.layout = layout;
        this.instance = instance;
        this.attack = attack;
        this.detectors = detectors;
        this.response = response;
        this.logScores = logScores;
        this.rng = new RNG(seed);
        this.t = 0;
        this.K = instance.trains.length;
        this.occ = new Int16Array(layout.N).fill(-1);
        this.windows = [];
        this.eStopUntil = -1;
        this.events = [];
        this.pendingVerif = [];
        this.replanLog = [];
        this.alarms = [];
        this.deadlockEvents = [];
        this.retries = 0;
        this.lastMoveT = 0;
        this.warnings = { teleport: 0 };
        this.scoreLog = logScores ? detectors.map(() => []) : null;
        this.labelLog = logScores ? [] : null;
        this.trains = instance.trains.map((spec) => {
            const jr = this.rng.fork('jitter:' + spec.id);
            const jitter = spec.stations.map(() => (jr.bern(this.p.jitterP) ? jr.int(1, this.p.jitterMax) : 0));
            return {
                spec, id: spec.id, L: spec.L, priority: spec.priority ?? spec.id,
                status: 'pending', listStart: { body: new Array(spec.L).fill(-1), wp: 0, dw: 0 },
                actions: [], nPrefix: 0, p: 0, believed: 0, inADG: true,
                holdUntil: -1, extraHold: 0, inDwell: false, served: 0, jitter,
                completion: null, removalAt: null, planFailed: false,
                vCnt: 0, vT: 0, lastReport: null, cycleCount: 0, cooldownUntil: -1, quarantined: false,
                chan: this.rng.fork('chan:' + spec.id), sens: this.rng.fork('sens:' + spec.id),
                lid: this.rng.fork('lidar:' + spec.id), blockedBy: null
            };
        });

        for (const tr of this.trains) {
            const tp = instance.plans.get(tr.id);
            tr.actions = toActions(tp);
        }
        this.buildADG();
    }

    buildADG() {
        const queues = new Map();
        for (const tr of this.trains) {
            tr.visitsByAction = new Map();
            if (!tr.inADG || tr.status === 'done' || tr.status === 'removed' || tr.status === 'deadlocked') continue;
            const open = new Map();
            const start = tr.nPrefix;
            const b0 = bodyAt(tr, start);
            const all = [];
            for (const c of b0) if (c >= 0) { const v = { k: tr.id, e: start - 1, l: Infinity, tEnter: -Infinity, prio: tr.priority, cell: c }; open.set(c, v); all.push(v); }
            for (let i = start; i < tr.actions.length; i++) {
                const nb = tr.actions[i].body, pb = bodyAt(tr, i);
                for (const c of pb) if (c >= 0 && !nb.includes(c) && open.has(c)) { open.get(c).l = i; open.delete(c); }
                for (const c of nb) if (c >= 0 && !pb.includes(c)) {
                    const v = { k: tr.id, e: i, l: Infinity, tEnter: tr.actions[i].time, prio: tr.priority, cell: c };
                    open.set(c, v); all.push(v);
                }
            }
            for (const v of all) {
                if (!queues.has(v.cell)) queues.set(v.cell, []);
                queues.get(v.cell).push(v);
            }
        }
        for (const q of queues.values()) {
            q.sort((a, b) => a.tEnter - b.tEnter || a.prio - b.prio);
            q.forEach((v, i) => {
                v.pos = i;
                const tr = this.trains[v.k];
                if (v.e >= 0) {
                    if (!tr.visitsByAction.has(v.e)) tr.visitsByAction.set(v.e, []);
                    tr.visitsByAction.get(v.e).push(v);
                }
            });
        }
        this.queues = queues;
    }
    visitDone(v) {
        const tr = this.trains[v.k];
        if (tr.status === 'done' || tr.status === 'removed') return true;
        return tr.believed >= v.l + 1;
    }

    physBody(tr) { return bodyAt(tr, tr.p); }
    setBody(tr, oldB, newB) {
        for (const c of oldB) if (c >= 0 && this.occ[c] === tr.id) this.occ[c] = -1;
        for (const c of newB) if (c >= 0) this.occ[c] = tr.id;
    }
    activeWindows(t) { return this.windows.filter(w => t >= w.t0 && t <= w.t1); }
    blockedByQuarantine(tr, entering, fromHead, toHead, t) {
        for (const w of this.windows) {
            if (w.owner === tr.id || t < w.t0 || t > w.t1) continue;
            for (const c of entering) if (w.cells.has(c)) return true;
            if (fromHead >= 0 && toHead >= 0 && w.edges.has(fromHead * this.layout.N + toHead)) return true;
        }
        return false;
    }

    stepMovement(t) {
        const order = this.trains.slice().sort((a, b) => a.priority - b.priority);
        let moved = false;
        for (const tr of order) {
            tr.blockedBy = null;
            if (tr.status === 'done' || tr.status === 'removed' || tr.status === 'deadlocked') continue;
            if (this.attack && this.attack.isStalled(tr.id, t)) continue;
            if (tr.holdUntil >= t || this.eStopUntil >= t) continue;
            if (tr.extraHold > 0) { tr.extraHold--; continue; }
            if (tr.p >= tr.actions.length) continue;
            const a = tr.actions[tr.p];
            if (a.type === 'enter' && t + 1 < tr.spec.release) continue;
            const cur = this.physBody(tr);
            const entering = a.body.filter(c => c >= 0 && !cur.includes(c));
            if (this.blockedByQuarantine(tr, entering, cur[0], a.body[0], t + 1)) continue;
            const blockers = new Set();
            if (tr.p >= tr.nPrefix) {
                const vs = tr.visitsByAction.get(tr.p) || [];
                for (const v of vs) {
                    const q = this.queues.get(v.cell);
                    for (let j = 0; j < v.pos; j++) if (!this.visitDone(q[j])) blockers.add(q[j].k);
                }
            }
            for (const c of entering) if (this.occ[c] >= 0 && this.occ[c] !== tr.id) blockers.add(this.occ[c]);
            if (blockers.size) { tr.blockedBy = blockers; continue; }

            this.setBody(tr, cur, a.body);
            tr.p++;
            moved = true;
            if (a.type === 'enter') { tr.status = 'active'; }
            if (a.type === 'dwell') {
                if (!tr.inDwell) { tr.extraHold = tr.jitter[tr.served] || 0; tr.served++; tr.inDwell = true; }
            } else tr.inDwell = false;
            if (a.reachExit && tr.completion === null) tr.completion = t + 1;
            if (tr.p >= tr.actions.length && allOff(a.body) && tr.completion !== null) tr.status = 'done';
            tr._movedHead = (a.body[0] !== cur[0]) ? a.body[0] : -1;
            tr._entered = a.type === 'enter';
        }
        if (moved) this.lastMoveT = t;
    }

    stepTelemetry(t1) {
        const L = this.layout, p = this.p;
        const reportedHeads = this.trains.map(tr => (tr.lastReport ? tr.lastReport[0] : -1));
        const rfid = [];
        for (const tr of this.trains) {
            const u1 = tr.chan.next(), u2 = tr.chan.next(), u3 = tr.chan.next(), us = tr.sens.next();
            const onGrid = !allOff(this.physBody(tr)) && tr.status !== 'removed';
            tr._report = null;

            if (tr._movedHead !== undefined && tr._movedHead >= 0) {
                const h = tr._movedHead;
                if ((L.landmarks.has(h) || tr._entered) && us >= p.pRfidMiss) rfid.push({ k: tr.id, cell: h, t: t1 });
            }
            tr._movedHead = -1; tr._entered = false;
            if (!onGrid) continue;
            let rep = this.physBody(tr).slice();
            if (this.attack && this.attack.has(tr.id)) {
                const f = this.attack.forge(tr.id, t1, { tr, bodyAt, otherReportedHeads: reportedHeads.filter((_, i) => i !== tr.id), lidarRange: p.lidarRange });
                if (f !== undefined) rep = f;
            }
            if (rep && !(this.attack && this.attack.channelActive(tr.id, t1))) {
                if (u1 < p.pLoss) rep = null;
                else if (u2 < p.pNoise && rep[0] >= 0) {
                    const nb = L.neighbors4(rep[0]);
                    if (nb.length) rep = [nb[Math.floor(u3 * nb.length)], ...rep.slice(1)];
                }
            }
            tr._report = rep;
            if (rep) {
                tr.lastReport = rep;
                const n = tr.actions.length;
                for (let c = tr.believed; c <= Math.min(n, tr.believed + 6); c++) {
                    if (sameBody(bodyAt(tr, c), rep)) { tr.believed = c; break; }
                }
            }
        }

        for (const ev of rfid) {
            const tr = this.trains[ev.k];
            for (let c = Math.max(0, tr.vCnt); c <= tr.actions.length; c++) {
                if (bodyAt(tr, c)[0] === ev.cell) { tr.vCnt = c; tr.vT = ev.t; break; }
            }
        }

        const lidar = [];
        for (const tr of this.trains) {
            if (tr.status !== 'active') continue;
            if (this.attack && this.attack.channelActive(tr.id, t1)) continue;
            const head = this.physBody(tr)[0];
            if (head < 0) continue;
            const scanned = L.lidarScan(head, p.lidarRange);
            const occupied = [];
            for (const c of scanned) {
                const u = tr.lid.next();
                if (this.occ[c] >= 0 && this.occ[c] !== tr.id && u >= p.pLidarMiss) occupied.push(c);
            }
            lidar.push(Object.freeze({ observer: tr.id, scanned: Object.freeze(scanned), occupied: Object.freeze(occupied) }));
        }
        return { rfid, lidar };
    }

    buildObservation(t1, rfid, lidar) {
        const trains = this.trains.map(tr => {
            let planned = 0;
            for (let i = 0; i < tr.actions.length; i++) { if (tr.actions[i].time <= t1) planned = i + 1; else break; }
            return Object.freeze({
                id: tr.id,
                fmsActive: tr.status === 'active' || (tr.status === 'pending' && tr.lastReport !== null),
                report: tr._report ? Object.freeze(tr._report.slice()) : null,
                believed: tr.believed,
                plannedCnt: planned,
                lag: planned - tr.believed,
                nActions: tr.actions.length,
                actions: tr.actions,
                listStart: tr.listStart,
                verifiedCnt: tr.vCnt,
                verifiedT: tr.vT,
                epoch: tr._epoch || 0
            });
        });
        return Object.freeze({ t: t1, layout: this.layout, trains: Object.freeze(trains), rfid: Object.freeze(rfid.map(e => Object.freeze(e))), lidar: Object.freeze(lidar) });
    }

    stepDeadlock(t) {
        const adj = new Map();
        for (const tr of this.trains) if (tr.blockedBy && tr.blockedBy.size) adj.set(tr.id, [...tr.blockedBy]);

        let index = 0;
        const idx = new Map(), low = new Map(), on = new Set(), st = [], sccs = [];
        const strong = (v) => {
            idx.set(v, index); low.set(v, index); index++; st.push(v); on.add(v);
            for (const w of adj.get(v) || []) {
                if (!idx.has(w)) { strong(w); low.set(v, Math.min(low.get(v), low.get(w))); }
                else if (on.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
            }
            if (low.get(v) === idx.get(v)) {
                const comp = [];
                let w;
                do { w = st.pop(); on.delete(w); comp.push(w); } while (w !== v);
                if (comp.length > 1) sccs.push(comp);
            }
        };
        for (const v of adj.keys()) if (!idx.has(v)) strong(v);
        const inCycle = new Set();
        for (const comp of sccs) {
            for (const k of comp) { inCycle.add(k); this.trains[k].cycleCount++; }
            if (comp.some(k => this.trains[k].cycleCount >= this.p.cycleConfirm)) this.declareDeadlock(comp, t, 'cycle');
        }
        for (const tr of this.trains) if (!inCycle.has(tr.id)) tr.cycleCount = 0;

        if (t - this.lastMoveT > this.p.watchdog && this.eStopUntil < t) {
            const stuck = this.trains.filter(tr => (tr.status === 'active' || tr.status === 'pending') && tr.blockedBy && tr.blockedBy.size);
            if (stuck.length) this.declareDeadlock(stuck.map(s => s.id), t, 'watchdog');
            this.lastMoveT = t;
        }
    }
    declareDeadlock(ids, t, kind) {
        const fresh = ids.filter(k => this.trains[k].status === 'active' || this.trains[k].status === 'pending');
        if (!fresh.length) return;
        for (const k of fresh) {
            const tr = this.trains[k];
            tr.status = 'deadlocked';
            tr.removalAt = t + this.p.rManual;
        }
        this.deadlockEvents.push({ t, trains: fresh, kind });
    }
    processRemovals(t) {
        for (const tr of this.trains) {
            if (tr.status === 'deadlocked' && tr.removalAt <= t) {
                this.setBody(tr, this.physBody(tr), []);
                tr.status = 'removed';
                tr.completion = t + Math.max(0, tr.actions.length - tr.p);
                tr.listStart = { body: new Array(tr.L).fill(-1), wp: 0, dw: 0 };
                tr.actions = []; tr.p = 0; tr.believed = 0;
            }
        }
    }

    holdTrain(k, until) { this.trains[k].holdUntil = Math.max(this.trains[k].holdUntil, until); }
    addWindow(w) { this.windows.push(w); }
    removeWindows(owner) { this.windows = this.windows.filter(w => w.owner !== owner); }
    rollback(k) { const tr = this.trains[k]; tr.believed = Math.min(tr.believed, Math.max(0, tr.vCnt)); }
    scheduleVerification(k, at) { this.pendingVerif.push({ k, at }); }

    entryClosureEdges(cells) {
        const L = this.layout, edges = new Set();
        if (!this.p.junctionClosure) return edges;
        const segs = new Set();
        for (const c of cells) if (L.segOf[c] >= 0) segs.add(L.segOf[c]);
        for (const s of segs) {
            const seg = L.segments[s];
            for (const e of seg.ends) {
                for (const n of L.succ[e]) if (L.segOf[n] === s) edges.add(e * L.N + n);
            }
        }
        return edges;
    }
    believedCells(k) { const tr = this.trains[k]; return bodyAt(tr, tr.believed).filter(c => c >= 0); }

    trainsNear(cells, k, r) {
        const L = this.layout, dist = new Map();
        let frontier = [...cells];
        for (const c of frontier) dist.set(c, 0);
        for (let d = 1; d <= r; d++) {
            const nf = [];
            for (const c of frontier) for (const n of L.neighbors4(c)) if (!dist.has(n)) { dist.set(n, d); nf.push(n); }
            frontier = nf;
        }
        const out = [];
        for (const tr of this.trains) {
            if (tr.id === k || tr.status !== 'active' || tr.quarantined) continue;
            if (this.believedCells(tr.id).some(c => dist.has(c))) out.push(tr.id);
        }
        return out;
    }
    otherBelievedCells(k) {
        const s = new Set();
        for (const tr of this.trains) {
            if (tr.id === k || tr.status === 'done' || tr.status === 'removed') continue;
            for (const c of bodyAt(tr, tr.believed)) if (c >= 0) s.add(c);
        }
        return s;
    }

    quarantineA(k, radius = 1) {
        const tr = this.trains[k], L = this.layout;
        const lo = Math.max(0, Math.min(tr.vCnt, tr.believed)), hi = Math.max(tr.vCnt, tr.believed);
        const seeds = new Set();
        for (let c = lo; c <= hi; c++) for (const x of bodyAt(tr, c)) if (x >= 0) seeds.add(x);
        if (tr.lastReport) for (const x of tr.lastReport) if (x >= 0 && L.walk[x]) seeds.add(x);
        const cells = new Set(seeds);
        let frontier = [...seeds];
        for (let d = 0; d < radius; d++) {
            const nf = [];
            for (const c of frontier) for (const n of L.neighbors4(c)) if (!cells.has(n)) { cells.add(n); nf.push(n); }
            frontier = nf;
        }
        const others = this.otherBelievedCells(k);
        for (const c of others) cells.delete(c);
        return { cells, edges: this.entryClosureEdges(cells) };
    }

    quarantineC(k, t) {
        const tr = this.trains[k];
        const others = this.otherBelievedCells(k);
        const lo = Math.max(0, tr.vCnt);
        const hi = Math.min(Math.max(tr.believed, lo), lo + Math.max(0, t - tr.vT), tr.actions.length);
        const cells = new Set();
        for (let c = lo; c <= hi; c++) {
            const b = bodyAt(tr, c);
            if (c > lo && b.some(x => x >= 0 && others.has(x))) break;
            for (const x of b) if (x >= 0) cells.add(x);
        }
        for (const c of others) cells.delete(c);
        return { cells, edges: this.entryClosureEdges(cells) };
    }

    affectedBy(Q, k, horizon) {
        const N = this.layout.N, out = new Set();
        for (const tr of this.trains) {
            if (tr.id === k || !(tr.status === 'active' || tr.status === 'pending')) continue;
            const end = Math.min(tr.actions.length, tr.believed + horizon);
            for (let c = tr.believed; c <= end; c++) {
                const b = bodyAt(tr, c);
                if (b.some(x => x >= 0 && Q.cells.has(x))) { out.add(tr.id); break; }
                if (c > tr.believed) {
                    const ph = bodyAt(tr, c - 1)[0], nh = b[0];
                    if (ph >= 0 && nh >= 0 && Q.edges.has(ph * N + nh)) { out.add(tr.id); break; }
                }
            }
        }
        return out;
    }

    replan(kind, { exclude = new Set(), affected = new Set(), first = [] } = {}) {
        const t = this.t;
        const t0 = process.hrtime.bigint();

        for (const tr of this.trains) {
            if (tr.status !== 'active' && tr.status !== 'pending') continue;
            if (exclude.has(tr.id)) continue;
            const forged = this.attack && this.attack.channelActive(tr.id, t);
            if (!forged) tr.believed = tr.p;
            else if (tr.p > tr.believed) { tr.believed = tr.p; this.warnings.relocalise = (this.warnings.relocalise || 0) + 1; }
        }
        const base = new Reservations(this.layout.N);
        base.windows = this.windows.map(w => ({ cells: w.cells, edges: w.edges, t0: w.t0, t1: w.t1, owner: w.owner }));
        for (const tr of this.trains) {
            if (tr.status === 'deadlocked') for (const c of bodyAt(tr, tr.believed)) if (c >= 0) base.static.add(c);
        }
        const cand = this.trains.filter(tr => (tr.status === 'active' || tr.status === 'pending') && !exclude.has(tr.id));
        cand.sort((a, b) => {
            const fa = first.indexOf(a.id), fb = first.indexOf(b.id);
            if (fa !== fb) return (fa < 0 ? 1e9 : fa) - (fb < 0 ? 1e9 : fb);
            return a.priority - b.priority;
        });
        const specs = cand.map(tr => {
            const s = stateAt(tr, tr.believed);
            const start = { t, body: s.body.slice(), wp: s.wp, dw: s.dw };
            let mode = 'retime';
            if (kind === 'full') mode = 'full';
            if (kind === 'local' && affected.has(tr.id)) mode = 'full';
            const remaining = tr.actions.slice(tr.believed);
            if (!remaining.length && !(s.wp >= tr.spec.waypoints.length && allOff(s.body))) mode = 'full';
            return { train: tr.spec, start, mode, actions: remaining };
        });
        let plans;
        if (kind === 'full') {
            const r = planFleetSA(this.layout, specs, base, this.rng.fork('replan:' + t), { ...this.p.planOpt, saIters: this.p.saIters });
            plans = r.plans;
        } else {
            const opt = kind === 'global' ? { ...this.p.planOpt, maxExpansions: Math.max(this.p.planOpt.maxExpansions, 60000) } : this.p.planOpt;
            plans = planFleetPP(this.layout, specs, base, opt).plans;
        }
        const cpuMs = Number(process.hrtime.bigint() - t0) / 1e6;
        let failed = 0;
        for (const s of specs) {
            const tr = this.trains[s.train.id];
            const tp = plans.get(tr.id);
            this.install(tr, tp, s.start, t);
            if (!tp.ok) failed++;
        }
        for (const tr of this.trains) tr.inADG = !exclude.has(tr.id);

        const unroutable = specs.map(s => this.trains[s.train.id]).filter(tr => tr.failCount >= 3 && t - tr.firstFailT >= 30).map(tr => tr.id);
        if (unroutable.length) this.declareDeadlock(unroutable, t, 'unroutable');
        this.buildADG();
        this.replanLog.push({ t, kind, cpuMs, nPlanned: specs.length, nFull: specs.filter(s => s.mode === 'full').length, failed });
        return { cpuMs, failed };
    }

    install(tr, tp, start, t) {
        const phys = this.physBody(tr);
        let prefix = [];
        let ls = { body: start.body, wp: start.wp, dw: start.dw };
        if (!sameBody(phys, start.body)) {

            if (tr.p < tr.believed) {
                prefix = tr.actions.slice(tr.p, tr.believed).map(a => ({ ...a, time: t }));
                const s0 = stateAt(tr, tr.p);
                ls = { body: s0.body, wp: s0.wp, dw: s0.dw };
            } else {
                this.warnings.teleport++;
            }
        }
        const acts = tp.ok ? toActions(tp) : [];
        const vBody = bodyAt(tr, tr.vCnt);
        tr.listStart = ls;
        tr.actions = prefix.concat(acts);
        tr.nPrefix = prefix.length;
        tr.p = 0;
        tr.believed = prefix.length;
        tr.planFailed = !tp.ok;
        if (tp.ok) { tr.failCount = 0; tr.firstFailT = null; }
        else { tr.failCount = (tr.failCount || 0) + 1; if (tr.firstFailT == null) tr.firstFailT = t; }
        tr._epoch = (tr._epoch || 0) + 1;
        let v = 0;
        for (let c = 0; c <= tr.actions.length; c++) if (sameBody(bodyAt(tr, c), vBody)) { v = c; break; }
        tr.vCnt = v;
        if (this.attack && this.attack.has(tr.id)) this.attack.remap(tr.id, tr, bodyAt);
    }

    verify(k, t) {
        const tr = this.trains[k];
        if (this.attack && this.attack.has(k)) this.attack.evict(k, t);
        tr.believed = tr.p; tr.vCnt = tr.p; tr.vT = t;
        tr.holdUntil = -1; tr.quarantined = false; tr.cooldownUntil = t + this.p.cooldown;
        this.removeWindows(k);
        for (const d of this.detectors) if (d.resetTrain) d.resetTrain(k);
        this.events.push({ t, type: 'verify', k });
        if (tr.status === 'active' || tr.status === 'pending') this.replan('global', { first: [k] });
    }

    run() {
        const maxPlanned = Math.max(...this.trains.map(tr => (tr.actions.length ? tr.actions[tr.actions.length - 1].time : 0)));
        const tEnd = maxPlanned + this.p.tailHorizon;
        const online = this.response && this.response.detectorIndex !== undefined ? this.response.detectorIndex : -1;
        for (this.t = 0; this.t < tEnd; this.t++) {
            const t = this.t;
            this.processRemovals(t);
            const due = this.pendingVerif.filter(v => v.at <= t);
            this.pendingVerif = this.pendingVerif.filter(v => v.at > t);
            for (const v of due) this.verify(v.k, t);
            this.stepMovement(t);
            const { rfid, lidar } = this.stepTelemetry(t + 1);
            const obs = this.buildObservation(t + 1, rfid, lidar);
            const scores = this.detectors.map(d => d.update(obs));
            if (this.logScores) {
                const lab = new Uint8Array(this.K), act = new Uint8Array(this.K);
                for (const tr of this.trains) {
                    lab[tr.id] = this.attack && this.attack.label(tr.id, t + 1) ? 1 : 0;
                    act[tr.id] = obs.trains[tr.id].fmsActive ? 1 : 0;
                }
                this.labelLog.push({ lab, act });
                scores.forEach((s, i) => this.scoreLog[i].push(Float32Array.from(s)));
            }
            if (online >= 0 && this.response.onAlarm) {
                const s = scores[online];
                for (const tr of this.trains) {
                    if (tr.status !== 'active' || tr.quarantined || tr.cooldownUntil > t) continue;
                    if (s[tr.id] >= this.response.threshold) {
                        const truth = this.attack ? this.attack.labelGrace(tr.id, t + 1, 5) : false;
                        this.alarms.push({ t: t + 1, k: tr.id, truth });
                        tr.quarantined = true;
                        this.t = t + 1;
                        this.response.onAlarm(this, tr.id, t + 1);
                        this.t = t;
                    }
                }
            }
            this.stepDeadlock(t);
            if (this.trains.some(tr => tr.planFailed && (tr.status === 'active' || tr.status === 'pending')) && t % this.p.retryEvery === 0 && this.retries < this.p.maxRetries) {
                this.retries++;
                const excl = new Set(this.trains.filter(tr => tr.quarantined).map(tr => tr.id));
                this.replan('global', { exclude: excl });
            }
            if (this.trains.every(tr => tr.status === 'done' || tr.status === 'removed')) { this.t = t + 1; break; }
        }
        return this.metrics(tEnd);
    }

    metrics(tEnd) {
        let tard = 0, makespan = 0, completed = 0, unserved = 0, timeout = 0, deadlocked = 0;
        for (const tr of this.trains) {
            let c = tr.completion;
            if (tr.status === 'removed') deadlocked++;
            if (tr.status === 'deadlocked') { deadlocked++; c = tEnd + this.p.rManual; }
            if (tr.status === 'active' || tr.status === 'pending' || c === null) {
                if (tr.status !== 'deadlocked') timeout++;
                c = Math.max(c ?? 0, this.t + Math.max(0, tr.actions.length - tr.p));
            }
            if (tr.status === 'done') completed++;
            unserved += Math.max(0, tr.spec.stations.length - tr.served);
            tard += Math.max(0, c - tr.spec.due);
            makespan = Math.max(makespan, c);
        }
        const served = this.trains.reduce((a, tr) => a + Math.min(tr.served, tr.spec.stations.length), 0);
        const cpu = this.replanLog.filter(r => r.kind !== 'global');
        return {
            totalTardiness: tard, makespan, completed, deadlockedTrains: deadlocked, deadlock: deadlocked > 0 ? 1 : 0,
            timeouts: timeout, unservedStations: unserved, deliveriesPerHour: makespan > 0 ? served / (makespan / 3600) : 0,
            nAlarms: this.alarms.length, nFalseAlarms: this.alarms.filter(a => !a.truth).length,
            firstTrueAlarm: (this.alarms.find(a => a.truth) || {}).t ?? null,
            firstAlarm: this.alarms.length ? this.alarms[0].t : null,
            firstDeadlockT: this.deadlockEvents.length ? this.deadlockEvents[0].t : null,
            deadlockBeforeAlarm: this.deadlockEvents.length ? (this.alarms.length === 0 || this.deadlockEvents[0].t - this.p.cycleConfirm <= this.alarms[0].t ? 1 : 0) : 0,
            responseCpuMs: cpu.reduce((a, r) => a + r.cpuMs, 0), responseReplans: cpu.length,
            responseFull: cpu.reduce((a, r) => a + r.nFull, 0),
            totalReplanCpuMs: this.replanLog.reduce((a, r) => a + r.cpuMs, 0),
            teleportWarnings: this.warnings.teleport, simSteps: this.t
        };
    }
}

module.exports = { Simulation, DEFAULTS, bodyAt, stateAt };
