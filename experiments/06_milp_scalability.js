'use strict';

const { runSim, chooseAttack } = require('../src/runner');
const { instancesFor, cfgName } = require('../src/scenarios');
const { detectorSetup } = require('../src/detsetup');
const { Simulation, bodyAt, stateAt } = require('../src/core/simulator');
const { Reservations, planFleetPP } = require('../src/core/planner');
const { getLayout } = require('../src/core/layout');
const S = require('../src/stats');
const io = require('../src/io');

const E = io.config('experiment.json');
const params = { hClear: E.hClear, rManual: E.rManual };
const CFGS = [{ layout: 'LAY-A', K: 4, L: 2 }, { layout: 'LAY-A', K: 6, L: 2 }, { layout: 'LAY-A', K: 8, L: 3 }, { layout: 'LAY-C', K: 6, L: 3 }];
const TIME_LIMIT = Number(process.env.MILP_TL || 60);

function timedBodies(tr, t) {

    const out = new Map();
    let cur = bodyAt(tr, tr.believed);
    let last = t;
    for (let i = tr.believed; i < tr.actions.length; i++) {
        const a = tr.actions[i];
        for (let tau = last; tau < a.time; tau++) out.set(tau, cur);
        cur = a.body; last = a.time;
    }
    out.set(last, cur);
    return { map: out, end: last };
}

const captured = [];
const origReplan = Simulation.prototype.replan;
Simulation.prototype.replan = function (kind, o = {}) {
    const r = origReplan.call(this, kind, o);
    if (kind === 'local' && o.affected && o.affected.size && this._capture) {
        const t = this.t, L = this.layout;
        const res = new Reservations(L.N);
        res.windows = this.windows.map(w => ({ ...w }));
        const aff = [...o.affected].map(k => this.trains[k]).filter(tr => tr.status === 'active' || tr.status === 'pending');
        for (const tr of this.trains) {
            if (o.affected.has(tr.id) || tr.status === 'done' || tr.status === 'removed') continue;
            if (o.exclude && o.exclude.has(tr.id)) continue;
            const tb = timedBodies(tr, t);
            for (const [tau, b] of tb.map) for (const c of b) if (c >= 0) res.occupy(tau, c);
        }
        const specs = aff.map(tr => {
            const s0 = stateAt(tr, 0);
            return { train: { ...tr.spec, waypoints: [tr.spec.waypoints[s0.wp] ?? tr.spec.exit] }, start: { t, body: s0.body.slice(), wp: 0, dw: 0 }, mode: 'full' };
        }).filter(s => s.start.body[0] >= 0);
        if (specs.length) captured.push({ layout: L.name, t, specs, res, cfg: this._cfg, seed: this._seed });
    }
    return r;
};

function astarSolve(layoutName, sub) {
    const L = getLayout(layoutName);
    const t0 = process.hrtime.bigint();
    const base = new Reservations(L.N);
    base.byT = sub.res.byT; base.windows = sub.res.windows;
    const { plans } = planFleetPP(L, sub.specs.map(s => ({ ...s, train: { ...s.train, dwell: 0 } })), base, { horizon: 300, maxExpansions: 20000, precedence: false });
    const cpu = Number(process.hrtime.bigint() - t0) / 1e6;
    let obj = 0, ok = true;
    for (const s of sub.specs) {
        const p = plans.get(s.train.id);
        if (!p || !p.ok) { ok = false; continue; }
        const goal = s.train.waypoints[0];
        let arr = null;
        for (let i = 0; i < p.bodies.length; i++) if (p.bodies[i][0] === goal) { arr = p.t0 + i; break; }
        obj += (arr ?? p.completion) - sub.t;
    }
    return { cpu, obj, ok };
}

async function milpSolve(glpk, layoutName, sub, H) {
    const L = getLayout(layoutName);
    const t = sub.t;
    const vars = new Map(), binaries = [], cons = [];
    const v = (n) => { if (!vars.has(n)) { vars.set(n, true); binaries.push(n); } return n; };
    const obj = [];
    const blocked = (c, tau, owner) => !sub.res.cellFree(c, t + tau, owner);
    const SINK = -7;
    for (const s of sub.specs) {
        const i = s.train.id, goal = s.train.waypoints[0], start = s.start.body[0], Lk = s.train.L;
        const dG = (c) => L.d(c, goal), dS = (c) => L.d(start, c);
        const cells = L.cells.filter(c => dS(c) + dG(c) <= H);
        const X = (c, tau) => `x_${i}_${c === SINK ? 's' : c}_${tau}`;
        const Y = (c, tau) => `y_${i}_${c}_${tau}`;
        for (let tau = 0; tau <= H; tau++) {
            const row = [];
            for (const c of cells) {
                if (dS(c) > tau) continue;
                row.push({ name: v(X(c, tau)), coef: 1 });
            }
            if (tau > 0) { row.push({ name: v(X(SINK, tau)), coef: 1 }); obj.push({ name: X(SINK, tau), coef: -1 }); }
            cons.push({ name: `one_${i}_${tau}`, vars: row, bnds: { type: 5, ub: 1, lb: 1 } });
        }
        cons.push({ name: `start_${i}`, vars: [{ name: v(X(start, 0)), coef: 1 }], bnds: { type: 5, ub: 1, lb: 1 } });
        for (let tau = 1; tau <= H; tau++) {
            for (const c of cells) {
                if (dS(c) > tau) continue;
                const pr = [c, ...L.pred[c]].filter(u => cells.includes(u) && dS(u) <= tau - 1);
                const row = [{ name: X(c, tau), coef: 1 }, ...pr.map(u => ({ name: v(X(u, tau - 1)), coef: -1 }))];
                cons.push({ name: `fl_${i}_${c}_${tau}`, vars: row, bnds: { type: 3, ub: 0, lb: 0 } });
                if (c !== goal && blocked(c, tau, i)) cons.push({ name: `ob_${i}_${c}_${tau}`, vars: [{ name: X(c, tau), coef: 1 }], bnds: { type: 3, ub: 0, lb: 0 } });

                for (let sft = 0; sft < Lk && tau + sft <= H; sft++) {
                    cons.push({ name: `oc_${i}_${c}_${tau}_${sft}`, vars: [{ name: v(Y(c, tau + sft)), coef: 1 }, { name: X(c, tau), coef: -1 }], bnds: { type: 2, lb: 0, ub: 0 } });
                }
            }
            const row = [{ name: X(SINK, tau), coef: 1 }];
            if (dS(goal) <= tau - 1) row.push({ name: v(X(goal, tau - 1)), coef: -1 });
            if (tau > 1) row.push({ name: X(SINK, tau - 1), coef: -1 });
            cons.push({ name: `sk_${i}_${tau}`, vars: row, bnds: { type: 3, ub: 0, lb: 0 } });
        }
        s._cells = cells; s._X = X; s._Y = Y;
    }

    const allCells = new Set(); for (const s of sub.specs) for (const c of s._cells) allCells.add(c);
    for (const c of allCells) for (let tau = 0; tau <= H; tau++) {
        const row = [];
        for (const s of sub.specs) if (vars.has(s._Y(c, tau))) row.push({ name: s._Y(c, tau), coef: 1 });
        if (row.length > 1) cons.push({ name: `cf_${c}_${tau}`, vars: row, bnds: { type: 3, ub: 1, lb: 0 } });
        for (const s of sub.specs) if (vars.has(s._Y(c, tau)) && c !== s.train.waypoints[0] && blocked(c, tau, s.train.id) && tau > 0) cons.push({ name: `oby_${s.train.id}_${c}_${tau}`, vars: [{ name: s._Y(c, tau), coef: 1 }], bnds: { type: 3, ub: 0, lb: 0 } });
    }
    const lp = { name: 'repair', objective: { direction: glpk.GLP_MIN, name: 'obj', vars: obj.length ? obj : [{ name: binaries[0], coef: 0 }] }, subjectTo: cons, binaries };
    const t0 = process.hrtime.bigint();
    const r = await glpk.solve(lp, { msglev: glpk.GLP_MSG_OFF, tmlim: TIME_LIMIT, presol: true });
    const cpu = Number(process.hrtime.bigint() - t0) / 1e6;
    const st = r.result.status;
    const status = st === glpk.GLP_OPT ? 'optimal' : st === glpk.GLP_FEAS ? 'feasible(TL)' : st === glpk.GLP_NOFEAS ? 'infeasible' : 'no-solution(TL)';
    let objVal = null, valid = null;
    if (st === glpk.GLP_OPT || st === glpk.GLP_FEAS) {
        objVal = H * sub.specs.length + r.result.z;
        valid = validate(L, sub, r.result.vars, H);
    }
    return { cpu, status, obj: objVal, valid, nVars: binaries.length, nCons: cons.length };
}

function validate(L, sub, vals, H) {
    const paths = sub.specs.map(s => {
        const seq = [];
        for (let tau = 0; tau <= H; tau++) {
            let c = null;
            for (const x of s._cells) if (vals[s._X(x, tau)] > 0.5) { c = x; break; }
            if (c === null) break;
            seq.push(c);
        }
        return { s, seq };
    });
    const occ = new Map();
    for (const { s, seq } of paths) {
        let body = s.start.body.slice();
        for (let tau = 1; tau < seq.length; tau++) {
            const nh = seq[tau];
            if (nh !== body[0]) {
                if (nh === body[1]) return false;
                body = [nh, ...body.slice(0, body.length - 1)];
            }
            for (const c of body) if (c >= 0) {
                if (!sub.res.cellFree(c, sub.t + tau, s.train.id) && c !== s.train.waypoints[0]) return false;
                const k = `${tau}:${c}`;
                if (occ.has(k) && occ.get(k) !== s.train.id) return false;
                occ.set(k, s.train.id);
            }
        }
    }
    return true;
}

async function main() {
    const t0 = Date.now();
    const G = (await import('glpk.js/node')).default;
    const glpk = await G();
    const { defs, thresholds, index } = detectorSetup();
    const sel = io.readJSON(io.out('pilot', 'selection.json'));
    const di = index[sel.detector.selected];
    for (const cfg of CFGS) {
        const ci = E.configs.findIndex(c => c.layout === cfg.layout && c.K === cfg.K && c.L === cfg.L);
        const seeds = ci >= 0 ? io.seedsFor(E.mainSet, ci, 33) : Array.from({ length: 33 }, (_, i) => 2290 + i);
        const list = instancesFor(cfg, seeds, 10).list;
        for (const { seed, inst } of list) {
            const att = chooseAttack(cfg.layout, inst, seed, { nCand: E.attackerCandidates, params });
            const before = captured.length;
            const origRun = Simulation.prototype.run;
            Simulation.prototype.run = function () { this._capture = true; this._cfg = cfgName(cfg); this._seed = seed; return origRun.call(this); };
            runSim({ inst, layoutName: cfg.layout, seed, attackType: 'replay', targets: att.targets, detectorDefs: defs, responseName: sel.response.selected, responseOpts: { detectorIndex: di, threshold: thresholds[di], hClear: E.hClear }, params });
            Simulation.prototype.run = origRun;
            void before;
        }
    }
    io.log('captured sub-problems', captured.length);
    const rows = [];
    for (const sub of captured.slice(0, 40)) {
        const a = astarSolve(sub.layout, sub);
        const H = Math.max(15, Math.min(60, Math.ceil(a.ok ? a.obj / sub.specs.length : 40) + 12));
        const m = await milpSolve(glpk, sub.layout, sub, H);
        rows.push({ config: sub.cfg, seed: sub.seed, t: sub.t, nAffected: sub.specs.length, horizon: H, astarCpuMs: a.cpu, astarObj: a.ok ? a.obj : null, astarOk: a.ok ? 1 : 0, milpCpuMs: m.cpu, milpStatus: m.status, milpObj: m.obj, milpValidMultiWagon: m.valid === null ? null : (m.valid ? 1 : 0), milpVars: m.nVars, milpCons: m.nCons, gapPct: (m.obj !== null && a.ok && m.obj > 0) ? 100 * (a.obj - m.obj) / m.obj : null });
        io.log(sub.cfg, 'nAff', sub.specs.length, 'A*', a.cpu.toFixed(2), 'ms obj', a.obj, '| MILP', m.status, m.cpu.toFixed(0), 'ms obj', m.obj, 'valid', m.valid, 'vars', m.nVars);
    }
    io.writeCSV(io.out('milp', 'milp_vs_astar.csv'), rows);
    io.log('done in', ((Date.now() - t0) / 1000).toFixed(1), 's');
}

main();
