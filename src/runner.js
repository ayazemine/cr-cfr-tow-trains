'use strict';

const { getLayout } = require('./core/layout');
const { generateInstance } = require('./core/instances');
const { Simulation } = require('./core/simulator');
const { Attack } = require('./core/attacks');
const { RNG } = require('./core/rng');
const { makeBank } = require('./detect/detectors');
const { makeResponse } = require('./response/responses');

const instCache = new Map();
function getInstance(layoutName, cfg, seed, landmarks) {
    const key = `${layoutName}|${cfg.K}|${cfg.L}|${seed}`;
    if (!instCache.has(key)) {
        const layout = getLayout(layoutName);
        instCache.set(key, generateInstance(layout, cfg, seed));
    }
    return instCache.get(key);
}

function candidateAttacks(layout, inst, rng, n) {
    const out = [];
    let guard = 0;
    while (out.length < n && guard++ < 50 * n) {
        const k = rng.int(0, inst.trains.length - 1);
        const tp = inst.plans.get(k);
        const times = [];
        for (let i = 1; i < tp.bodies.length; i++) {
            const h = tp.bodies[i][0];
            if (h >= 0 && layout.segOf[h] >= 0 && tp.types[i] !== 'dwell') times.push(tp.t0 + i);
        }
        if (!times.length) continue;
        out.push({ k, ta: rng.pick(times), stall: rng.int(10, 20), extra: rng.int(4, 8) });
    }
    return out;
}

function makeAttack(type, targets, layout, seed) {
    if (!type || !targets || !targets.length) return null;
    return new Attack({ type, targets, layout, rng: new RNG(seed).fork('attack:' + type) });
}

function runSim({ inst, layoutName, landmarks, seed, attackType, targets, detectorDefs = [], responseName = 'undefended', responseOpts = {}, params = {}, logScores = false }) {
    const layout = getLayout(layoutName, landmarks);
    const detectors = makeBank(inst.trains.length, detectorDefs);
    const response = makeResponse(responseName, { hClear: params.hClear ?? 30, ...responseOpts });
    const attack = makeAttack(attackType, targets, layout, seed);
    const sim = new Simulation({ instance: inst, layout, seed, attack, detectors, response, params, logScores });
    const m = sim.run();
    return { m, sim };
}

function chooseAttack(layoutName, inst, seed, { nCand = 10, nAtt = 1, params = {} } = {}) {
    const layout = getLayout(layoutName);
    const rng = new RNG(seed).fork('attacker');
    const cands = candidateAttacks(layout, inst, rng, nCand);
    const scored = cands.map(c => {
        const { m } = runSim({ inst, layoutName, seed, attackType: 'replay', targets: [c], params });
        return { c, damage: m.totalTardiness + 300 * m.deadlockedTrains, m };
    }).sort((a, b) => b.damage - a.damage);
    const chosen = [];
    for (const s of scored) {
        if (chosen.some(x => x.k === s.c.k)) continue;
        chosen.push(s.c);
        if (chosen.length >= nAtt) break;
    }
    if (nAtt === 2 && chosen.length === 2) chosen[1] = { ...chosen[1], ta: chosen[0].ta + 2 };
    return { targets: chosen, bestDamage: scored[0]?.damage ?? 0, candidates: scored.length };
}

module.exports = { getInstance, chooseAttack, runSim, candidateAttacks };
