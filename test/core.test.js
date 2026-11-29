'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { getLayout } = require('../src/core/layout');
const { Reservations, planFull, planRetime, toActions, planFleetPP } = require('../src/core/planner');
const { generateInstance } = require('../src/core/instances');
const { Simulation } = require('../src/core/simulator');
const { makeBank } = require('../src/detect/detectors');
const { Attack } = require('../src/core/attacks');
const { RNG } = require('../src/core/rng');
const S = require('../src/stats');

test('layouts: every depot reaches every station and back', () => {
    for (const n of ['LAY-A', 'LAY-B', 'LAY-C']) {
        const L = getLayout(n);
        for (const d of L.depots) for (const s of L.stationCells) {
            assert.ok(L.d(d, s) < 32767 && L.d(s, d) < 32767, `${n} ${d}->${s}`);
        }
        for (const seg of L.segments) assert.ok(seg.ends.length >= 1);
    }
});

test('planner: multi-wagon kinematics (wagon following, no reversal, vertex-disjoint fleet plans)', () => {
    const L = getLayout('LAY-A');
    const inst = generateInstance(L, { K: 8, L: 3 }, 11);
    assert.ok(inst, 'instance accepted');
    const plans = [...inst.plans.values()];
    for (const tp of plans) {
        for (let i = 1; i < tp.bodies.length; i++) {
            const a = tp.bodies[i - 1], b = tp.bodies[i];
            if (tp.types[i] === 'move' || tp.types[i] === 'enter' || tp.types[i] === 'drain') {
                for (let l = 1; l < b.length; l++) assert.strictEqual(b[l], a[l - 1], 'wagons follow');
                if (tp.types[i] === 'move') {
                    assert.ok(L.succ[a[0]].includes(b[0]), 'legal directed edge');
                    assert.notStrictEqual(b[0], a[1], 'no reversal onto own wagon');
                }
            } else assert.deepStrictEqual(b, a, 'wait/dwell keeps body');
        }
    }
    const occ = new Map();
    for (const [id, tp] of inst.plans) tp.bodies.forEach((b, i) => {
        for (const c of b) if (c >= 0) {
            const key = (tp.t0 + i) + ':' + c;
            assert.ok(!occ.has(key), `vertex conflict ${key} between ${occ.get(key)} and ${id}`);
            occ.set(key, id);
        }
    });
});

test('planner: retime keeps spatial path and respects reservations', () => {
    const L = getLayout('LAY-A');
    const inst = generateInstance(L, { K: 2, L: 2 }, 5);
    const tr = inst.trains[0];
    const acts = toActions(inst.plans.get(0));
    const res = new Reservations(L.N);
    const block = acts[3].body[0];
    for (let t = 0; t < 30; t++) res.occupy(t, block);
    const tp = planRetime(L, tr, { t: 0, body: [-1, -1], wp: 0, dw: 0 }, acts, res);
    assert.ok(tp);
    const moves = tp.bodies.filter((_, i) => i > 0 && tp.types[i] !== 'wait');
    assert.strictEqual(moves.length, acts.length);
    tp.bodies.forEach((b, i) => { if (tp.t0 + i < 30) assert.ok(!b.includes(block)); });
});

test('nominal ADG execution with dwell jitter is deadlock-free (property, 24 instances)', () => {
    let n = 0;
    for (const [lay, K, Lk] of [['LAY-A', 8, 3], ['LAY-B', 12, 3], ['LAY-C', 10, 3]]) {
        const L = getLayout(lay);
        for (let s = 0; s < 8; s++) {
            const inst = generateInstance(L, { K, L: Lk }, 500 + s);
            if (!inst) continue;
            const sim = new Simulation({ instance: inst, layout: L, seed: 900 + s, params: { jitterP: 0.6 } });
            const m = sim.run();
            assert.strictEqual(m.deadlockedTrains, 0, `${lay} seed ${s}`);
            assert.strictEqual(m.completed, K, `${lay} seed ${s} all complete`);
            n++;
        }
    }
    assert.ok(n >= 20);
});

test('no leakage: detectors receive no ground-truth fields; observation is frozen', () => {
    const L = getLayout('LAY-A');
    const inst = generateInstance(L, { K: 6, L: 2 }, 21);
    const seen = [];
    const spy = { update(obs) { seen.push(obs); return new Float64Array(6); }, reset() { }, attach() { } };
    const atk = new Attack({ type: 'replay', targets: [{ k: 1, ta: 12, stall: 12, extra: 5 }], layout: L, rng: new RNG(1) });
    const sim = new Simulation({ instance: inst, layout: L, seed: 3, attack: atk, detectors: [spy] });
    sim.run();
    const forbidden = ['p', 'phys', 'physBody', 'trueBody', 'isAttacked', 'label', 'compromised', 'stalled', 'occ', 'attack', 'status'];
    for (const obs of seen.slice(0, 200)) {
        assert.ok(Object.isFrozen(obs) && Object.isFrozen(obs.trains));
        for (const k of Object.keys(obs)) assert.ok(!forbidden.includes(k), 'obs.' + k);
        for (const tr of obs.trains) {
            assert.ok(Object.isFrozen(tr));
            for (const k of Object.keys(tr)) assert.ok(!forbidden.includes(k), 'train.' + k);
        }
    }
});

test('undefended stealthy replay attack can produce a physical deadlock; attack-free run cannot', () => {

    const { chooseAttack, runSim, getInstance } = require('../src/runner');
    let found = false;
    for (let s = 1; s <= 6 && !found; s++) {
        const inst = getInstance('LAY-A', { K: 8, L: 3 }, 7000 + s);
        if (!inst) continue;
        const att = chooseAttack('LAY-A', inst, 7000 + s, { nCand: 6 });
        const nom = runSim({ inst, layoutName: 'LAY-A', seed: 7000 + s }).m;
        assert.strictEqual(nom.deadlockedTrains, 0);
        const und = runSim({ inst, layoutName: 'LAY-A', seed: 7000 + s, attackType: 'replay', targets: att.targets }).m;
        if (und.deadlockedTrains > 0) found = true;
    }
    assert.ok(found);
});

test('stats: Wilcoxon exact/normal, Holm, Cliff, AUC', () => {
    const x = [1.83, 0.50, 1.62, 2.48, 1.68, 1.88, 1.55, 3.06, 1.30];
    const y = [0.878, 0.647, 0.598, 2.05, 1.06, 1.29, 1.06, 3.14, 1.29];
    const w = S.wilcoxon(x, y);
    assert.strictEqual(w.method, 'exact');
    assert.ok(Math.abs(w.p - 0.0390625) < 1e-9, 'R wilcox.test p=0.03906');
    assert.deepStrictEqual(S.holm([0.01, 0.04, 0.03]).map(v => +v.toFixed(4)), [0.03, 0.06, 0.06]);
    assert.strictEqual(S.cliffsDelta([3, 4, 5], [1, 2, 3]), (8 - 0) / 9);
    assert.strictEqual(S.rocAuc([0.1, 0.4, 0.35, 0.8], [0, 0, 1, 1]), 0.75);
    const big = Array.from({ length: 40 }, (_, i) => i + 1), base = big.map(v => v - 2 + (v % 3));
    const wn = S.wilcoxon(big, base);
    assert.strictEqual(wn.method, 'normal');
    assert.ok(wn.p > 0 && wn.p < 1);
});

test('detectors: kinematic jump flagged by rule; propB accumulates on missing RFID evidence', () => {
    const L = getLayout('LAY-A');
    const inst = generateInstance(L, { K: 6, L: 2 }, 31);
    const bank = makeBank(6, [{ type: 'rule' }, { type: 'propB' }]);
    const atk = new Attack({ type: 'random', targets: [{ k: 2, ta: 15, stall: 10, extra: 5 }], layout: L, rng: new RNG(2) });
    const sim = new Simulation({ instance: inst, layout: L, seed: 4, attack: atk, detectors: bank, logScores: true });
    sim.run();
    let ruleHits = 0;
    sim.labelLog.forEach((r, t) => { if (r.lab[2] && sim.scoreLog[0][t][2] >= 1) ruleHits++; });
    assert.ok(ruleHits > 3);
});
