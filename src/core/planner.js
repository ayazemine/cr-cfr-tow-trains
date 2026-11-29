'use strict';

const { MinHeap } = require('./heap');
const { INF } = require('./layout');

class Reservations {
    constructor(N) {
        this.N = N;
        this.byT = new Map();
        this.edges = new Map();
        this.static = new Set();
        this.dyn = new Map();
        this.dynUntil = Infinity;
        this.windows = [];
    }
    occupy(t, c) {
        let s = this.byT.get(t);
        if (!s) { s = new Set(); this.byT.set(t, s); }
        s.add(c);
    }
    addEdge(t, a, b) {
        let s = this.edges.get(t);
        if (!s) { s = new Set(); this.edges.set(t, s); }
        s.add(a * this.N + b);
    }
    reserveTimed(tp) {
        for (let i = 0; i < tp.bodies.length; i++) {
            const t = tp.t0 + i;
            for (const c of tp.bodies[i]) if (c >= 0) this.occupy(t, c);
            if (i > 0) {
                const a = tp.bodies[i - 1][0], b = tp.bodies[i][0];
                if (a >= 0 && b >= 0 && a !== b) this.addEdge(t, a, b);
            }
        }
    }
    addDyn(body) { for (const c of body) if (c >= 0) this.dyn.set(c, (this.dyn.get(c) || 0) + 1); }
    removeDyn(body) {
        for (const c of body) if (c >= 0) {
            const n = (this.dyn.get(c) || 0) - 1;
            if (n <= 0) this.dyn.delete(c); else this.dyn.set(c, n);
        }
    }
    cellFree(c, t, owner) {
        if (this.static.has(c)) return false;
        if (t <= this.dynUntil && this.dyn.has(c)) return false;
        const s = this.byT.get(t);
        if (s && s.has(c)) return false;
        for (const w of this.windows) {
            if (w.owner === owner) continue;
            if (t >= w.t0 && t <= w.t1 && w.cells.has(c)) return false;
        }
        return true;
    }
    moveFree(a, b, t, owner) {
        const e = this.edges.get(t);
        if (e && e.has(b * this.N + a)) return false;
        for (const w of this.windows) {
            if (w.owner === owner) continue;
            if (t >= w.t0 && t <= w.t1 && w.edges && w.edges.has(a * this.N + b)) return false;
        }
        return true;
    }
    bodyFree(body, t, owner) {
        for (const c of body) if (c >= 0 && !this.cellFree(c, t, owner)) return false;
        return true;
    }
}

const allOff = (b) => { for (const c of b) if (c >= 0) return false; return true; };
const sameBody = (a, b) => {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
};

function planFull(layout, train, start, res, opt = {}) {
    const horizon = opt.horizon ?? 450, cap = opt.maxExpansions ?? 60000;
    const L = train.L, WP = train.waypoints, nW = WP.length, D = train.dwell;
    const t0 = start.t;
    const suf = new Array(nW + 1).fill(0);
    for (let i = nW - 2; i >= 0; i--) suf[i] = suf[i + 1] + layout.d(WP[i], WP[i + 1]);
    const h = (body, wp, dw) => {
        if (wp >= nW) { for (let i = L - 1; i >= 0; i--) if (body[i] >= 0) return i + 1; return 0; }
        const head = body[0];
        const toW = head < 0 ? 1 + layout.d(train.entry, WP[wp]) : layout.d(head, WP[wp]);
        if (toW >= INF) return INF;
        const stationsLeft = Math.max(0, nW - 1 - wp);
        return toW + suf[wp] + dw + D * stationsLeft + L;
    };
    const nodes = [];
    const heap = new MinHeap();
    const seen = new Set();
    const key = (t, body, wp, dw) => `${t}|${body.join(',')}|${wp}|${dw}`;
    const push = (t, body, wp, dw, parent, type) => {
        const k = key(t, body, wp, dw);
        if (seen.has(k)) return;
        const hv = h(body, wp, dw);
        if (hv >= INF) return;
        seen.add(k);
        nodes.push({ t, body, wp, dw, parent, type });
        heap.push((t - t0 + hv) * 1024 - (t - t0), nodes.length - 1);
    };
    push(t0, start.body.slice(), start.wp, start.dw, -1, null);
    let exp = 0;
    const owner = train.id;
    while (heap.size) {
        const ni = heap.pop();
        const n = nodes[ni];
        if (++exp > cap) return null;
        if (n.wp >= nW && allOff(n.body)) return reconstruct(nodes, ni, t0);
        if (n.t - t0 >= horizon) continue;
        const t1 = n.t + 1, body = n.body;
        if (n.dw > 0) {
            if (res.bodyFree(body, t1, owner)) push(t1, body, n.wp, n.dw - 1, ni, 'dwell');
            continue;
        }
        if (n.wp >= nW) {
            const nb = [-1, ...body.slice(0, L - 1)];
            if (res.bodyFree(nb, t1, owner)) push(t1, nb, n.wp, 0, ni, 'drain');
            else if (res.bodyFree(body, t1, owner)) push(t1, body, n.wp, 0, ni, 'wait');
            continue;
        }
        const head = body[0];
        if (head < 0) {
            push(t1, body, n.wp, 0, ni, 'wait');
            if (t1 >= train.release) {
                const nb = [train.entry, ...body.slice(0, L - 1)];
                if (res.bodyFree(nb, t1, owner)) push(t1, nb, n.wp, 0, ni, 'enter');
            }
            continue;
        }
        if (res.bodyFree(body, t1, owner)) push(t1, body, n.wp, 0, ni, 'wait');
        for (const nh of layout.succ[head]) {
            if (nh === body[1]) continue;
            const nb = [nh, ...body.slice(0, L - 1)];
            if (!res.bodyFree(nb, t1, owner)) continue;
            if (!res.moveFree(head, nh, t1, owner)) continue;
            let wp = n.wp, dw = 0;
            if (nh === WP[wp]) { wp++; if (wp < nW) dw = D; }
            push(t1, nb, wp, dw, ni, 'move');
        }
    }
    return null;
}

function reconstruct(nodes, gi, t0) {
    const seq = [];
    for (let i = gi; i >= 0; i = nodes[i].parent) seq.push(nodes[i]);
    seq.reverse();
    const bodies = seq.map(n => n.body);
    const types = seq.map(n => n.type);
    const wps = seq.map(n => n.wp), dws = seq.map(n => n.dw);
    const nW = Math.max(...wps);
    let completion = null;
    for (let i = 1; i < seq.length; i++) if (seq[i].wp === nW && seq[i - 1].wp < nW) { completion = t0 + i; break; }
    if (completion === null) completion = t0;
    return { t0, bodies, types, wps, dws, completion, ok: true };
}

function planRetime(layout, train, start, actions, res, opt = {}) {
    const horizon = opt.horizon ?? 450;
    const n = actions.length, t0 = start.t, owner = train.id;
    if (n === 0) return { t0, bodies: [start.body], types: [null], wps: [start.wp], dws: [start.dw], completion: t0, ok: true };
    let cur = new Uint8Array(n + 1); cur[0] = 1;
    const hist = [];
    const bodyOf = (i) => (i === 0 ? start.body : actions[i - 1].body);
    for (let t = t0; t < t0 + horizon; t++) {
        const nxt = new Uint8Array(n + 1);
        const par = new Int8Array(n + 1).fill(-1);
        for (let i = 0; i <= n; i++) {
            if (!cur[i]) continue;
            const b = bodyOf(i);
            if (res.bodyFree(b, t + 1, owner)) { nxt[i] = 1; if (par[i] < 0) par[i] = 0; }
            if (i < n) {
                const a = actions[i];
                if (a.type === 'enter' && t + 1 < train.release) continue;
                if (!res.bodyFree(a.body, t + 1, owner)) continue;
                const ph = b[0], nh = a.body[0];
                if (ph >= 0 && nh >= 0 && ph !== nh && !res.moveFree(ph, nh, t + 1, owner)) continue;
                nxt[i + 1] = 1; par[i + 1] = 1;
            }
        }
        hist.push(par);
        cur = nxt;
        if (cur[n]) {

            const idxs = [n];
            let i = n;
            for (let s = hist.length - 1; s >= 0; s--) {
                const p = hist[s][i];
                if (p === 1) i -= 1;
                idxs.push(i);
            }
            idxs.reverse();
            const bodies = [], types = [], wps = [], dws = [];
            let completion = null;
            for (let s = 0; s < idxs.length; s++) {
                const ii = idxs[s];
                bodies.push(bodyOf(ii));
                if (s === 0) { types.push(null); wps.push(start.wp); dws.push(start.dw); continue; }
                const adv = idxs[s] !== idxs[s - 1];
                const a = actions[ii - 1];
                types.push(adv ? a.type : 'wait');
                wps.push(ii === 0 ? start.wp : a.wp);
                dws.push(ii === 0 ? start.dw : a.dw);
                if (adv && a.reachExit && completion === null) completion = t0 + s;
            }
            if (completion === null) completion = t0;
            return { t0, bodies, types, wps, dws, completion, ok: true };
        }
    }
    return null;
}

function toActions(tp) {
    const acts = [];
    const nW = Math.max(...tp.wps);
    for (let i = 1; i < tp.bodies.length; i++) {
        if (tp.types[i] === 'wait') continue;
        acts.push({
            body: tp.bodies[i], type: tp.types[i], wp: tp.wps[i], dw: tp.dws[i],
            reachExit: tp.wps[i] === nW && tp.wps[i - 1] < nW,
            time: tp.t0 + i
        });
    }
    return acts;
}

function routeCells(layout, train, start, oldActions) {
    const s = new Set();
    if (oldActions) for (const a of oldActions) for (const c of a.body) if (c >= 0) s.add(c);
    let cur = start.body[0] >= 0 ? start.body[0] : train.entry;
    for (let i = start.wp; i < train.waypoints.length; i++) {
        const p = layout.path(cur, train.waypoints[i]);
        if (p) for (const c of p) s.add(c);
        cur = train.waypoints[i];
    }
    return s;
}

function precedenceOrder(layout, specs, lookahead) {
    const n = specs.length;
    const cellsOf = specs.map(s => {
        const set = new Set();
        if (s.actions && s.actions.length) {
            for (let i = 0; i < Math.min(lookahead, s.actions.length); i++) for (const c of s.actions[i].body) if (c >= 0) set.add(c);
        }
        if (s.mode === 'full' || !s.actions || !s.actions.length) {
            let cur = s.start.body[0] >= 0 ? s.start.body[0] : s.train.entry;
            const p = layout.path(cur, s.train.waypoints[Math.min(s.start.wp, s.train.waypoints.length - 1)]);
            if (p) for (const c of p.slice(0, lookahead)) set.add(c);
        }
        return set;
    });
    const indeg = new Array(n).fill(0), adj = Array.from({ length: n }, () => []);
    for (let i = 0; i < n; i++) {
        const bi = specs[i].start.body.filter(c => c >= 0);
        if (!bi.length) continue;
        for (let j = 0; j < n; j++) {
            if (i === j) continue;
            if (bi.some(c => cellsOf[j].has(c) && !specs[j].start.body.includes(c))) { adj[i].push(j); indeg[j]++; }
        }
    }
    const out = [], used = new Array(n).fill(false);
    while (out.length < n) {
        let pick = -1;
        for (let i = 0; i < n; i++) if (!used[i] && indeg[i] === 0) { pick = i; break; }
        if (pick < 0) for (let i = 0; i < n; i++) if (!used[i]) { pick = i; break; }
        used[pick] = true; out.push(specs[pick]);
        for (const j of adj[pick]) indeg[j]--;
    }
    return out;
}

function planFleetPP(layout, specsIn, base, opt = {}) {

    let fixed = new Set();
    let out = null;
    for (let iter = 0; iter < 5; iter++) {
        const b2 = { static: new Set([...base.static, ...fixed]), windows: base.windows };
        out = planFleetPPInner(layout, specsIn, b2, opt);
        const failedCells = new Set();
        for (const [, p] of out.plans) if (!p.ok) for (const c of p.bodies[0]) if (c >= 0) failedCells.add(c);
        let conflict = false;
        for (const [, p] of out.plans) {
            if (!p.ok) continue;
            for (const b of p.bodies) { if (b.some(c => c >= 0 && failedCells.has(c))) { conflict = true; break; } }
            if (conflict) break;
        }
        if (!conflict) break;
        const before = fixed.size;
        for (const c of failedCells) fixed.add(c);
        if (fixed.size === before) break;
    }
    return out;
}

function planFleetPPInner(layout, specsIn, base, opt = {}) {
    const res = new Reservations(layout.N);
    for (const c of base.static) res.static.add(c);
    res.windows = base.windows.slice();
    const specs = opt.precedence === false ? specsIn.slice() : precedenceOrder(layout, specsIn, opt.lookahead ?? 40);
    const tStart = specs.length ? specs[0].start.t : 0;
    res.dynUntil = tStart + (opt.dynWindow ?? 40);
    const queue = specs.slice();
    for (const s of queue) res.addDyn(s.start.body);
    const plans = new Map();
    let promotions = 0;
    const maxProm = opt.maxPromotions ?? 2 * specs.length + 4;
    const tried = new Map();
    while (queue.length) {
        const s = queue.shift();
        res.removeDyn(s.start.body);
        let tp = null;
        if (s.mode === 'retime' && s.actions) tp = planRetime(layout, s.train, s.start, s.actions, res, opt);
        if (!tp) tp = planFull(layout, s.train, s.start, res, opt);
        if (!tp) {
            const cells = routeCells(layout, s.train, s.start, s.actions);
            const blockers = queue.filter(o => o.start.body.some(c => c >= 0 && cells.has(c)));
            const nTry = (tried.get(s.train.id) || 0) + 1;
            tried.set(s.train.id, nTry);
            if (blockers.length && promotions < maxProm && nTry <= 3) {
                promotions++;
                res.addDyn(s.start.body);
                const rest = queue.filter(o => !blockers.includes(o));
                queue.length = 0;
                queue.push(...blockers, s, ...rest);
                continue;
            }
            plans.set(s.train.id, { ok: false, t0: s.start.t, bodies: [s.start.body], types: [null], wps: [s.start.wp], dws: [s.start.dw], completion: null });
            for (const c of s.start.body) if (c >= 0) res.static.add(c);
            continue;
        }
        res.reserveTimed(tp);
        plans.set(s.train.id, tp);
    }
    return { plans, promotions };
}

function fleetCost(specs, plans) {
    let tard = 0, fails = 0, sumC = 0;
    for (const s of specs) {
        const p = plans.get(s.train.id);
        if (!p || !p.ok) { fails++; continue; }
        tard += Math.max(0, p.completion - s.train.due);
        sumC += p.completion;
    }
    return { cost: 1000 * fails + tard + 0.01 * sumC, tard, fails };
}

function planFleetSA(layout, specs, base, rng, opt = {}) {
    const iters = opt.saIters ?? 10;
    let order = specs.slice();
    let best = planFleetPP(layout, order, base, opt);
    let bestEval = fleetCost(specs, best.plans);
    let cur = order, curEval = bestEval;
    let T = opt.saT0 ?? 20;
    const swappable = order.map((s, i) => (s.mode === 'full' ? i : -1)).filter(i => i >= 0);
    for (let it = 0; it < iters && swappable.length >= 2; it++) {
        const cand = cur.slice();
        const i = rng.pick(swappable);
        let j = rng.pick(swappable);
        if (i === j) j = swappable[(swappable.indexOf(i) + 1) % swappable.length];
        [cand[i], cand[j]] = [cand[j], cand[i]];
        const r = planFleetPP(layout, cand, base, opt);
        const ev = fleetCost(specs, r.plans);
        const delta = ev.cost - curEval.cost;
        if (delta < 0 || rng.next() < Math.exp(-delta / Math.max(T, 1e-3))) {
            cur = cand; curEval = ev;
            if (ev.cost < bestEval.cost) { best = r; bestEval = ev; order = cand; }
        }
        T *= opt.saCool ?? 0.85;
    }
    return { plans: best.plans, order, eval: bestEval };
}

module.exports = { Reservations, planFull, planRetime, planFleetPP, planFleetSA, toActions, sameBody, allOff, fleetCost };
