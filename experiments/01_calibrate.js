'use strict';

const { runSim, chooseAttack } = require('../src/runner');
const { instancesFor, cfgName } = require('../src/scenarios');
const { MLPAutoencoder } = require('../src/detect/autoencoder');
const { thresholdAtFPR, eventMetrics, stepMetrics } = require('../src/eval');
const { mean } = require('../src/stats');
const io = require('../src/io');
const path = require('path');

const E = io.config('experiment.json');
const params = { hClear: E.hClear, rManual: E.rManual };

function grids() {
    const A = [];
    for (const wKin of [0.3, 0.4]) for (const wSpat of [0.45, 0.6]) for (const alpha of [0.5, 0.65, 0.8]) for (const beta of [0.15, 0.28]) {
        const wPlan = +(1 - wKin - wSpat).toFixed(2);
        if (wPlan < 0) continue;
        A.push({ type: 'propA', label: `propA|wk${wKin}|ws${wSpat}|a${alpha}|b${beta}`, params: { wKin, wSpat, wPlan, alpha, beta } });
    }
    const B = [];
    for (const drift of [0.3, 0.5, 0.8]) for (const wUnexp of [1.0, 1.5, 2.5]) {
        B.push({ type: 'propB', label: `propB|d${drift}|u${wUnexp}`, params: { drift, wUnexp } });
    }
    return { A, B };
}

function main() {
    const t0 = Date.now();
    const scen = [];
    E.configs.forEach((cfg, ci) => {
        const r = instancesFor(cfg, io.seedsFor('calibration', ci, 20), E.nCalibPerConfig);
        for (const x of r.list) scen.push({ cfg, ...x });
    });
    io.log('calibration scenarios', scen.length);

    const collect = [];
    for (const s of scen.filter((_, i) => i % 2 === 0)) {
        runSim({ inst: s.inst, layoutName: s.cfg.layout, seed: s.seed, detectorDefs: [{ type: 'ae', params: { collect } }], params });
    }
    io.log('AE windows', collect.length);
    const ae = new MLPAutoencoder([16, 12, 4, 12, 16], 3);
    const sub = collect.filter((_, i) => i % 3 === 0);
    const losses = ae.fit(sub, { epochs: 30, lr: 0.003, batch: 64 });
    io.log('AE loss first/last', losses[0].toFixed(4), losses.at(-1).toFixed(4));

    const { A, B } = grids();
    const baseDefs = [
        { type: 'rule', label: 'rule' }, { type: 'kf', label: 'kf' }, { type: 'cusum', label: 'cusum' },
        { type: 'ae', label: 'ae', params: { model: ae } }, { type: 'kflm', label: 'kflm' }
    ];
    const defs = baseDefs.concat(A, B);

    const clean = [];
    for (const s of scen) {
        const { sim } = runSim({ inst: s.inst, layoutName: s.cfg.layout, seed: s.seed, detectorDefs: defs, params, logScores: true });
        clean.push({ scores: sim.scoreLog, labels: sim.labelLog, targets: [] });
    }
    const thr = {};
    defs.forEach((d, di) => {
        const vals = [];
        for (const run of clean) for (let t = 0; t < run.labels.length; t++) {
            const { act } = run.labels[t];
            for (let k = 0; k < act.length; k++) if (act[k]) vals.push(run.scores[di][t][k]);
        }
        thr[d.label] = thresholdAtFPR(vals, E.fprTarget);
    });
    io.log('thresholds set');

    const attacked = [];
    for (const s of scen) {
        const att = chooseAttack(s.cfg.layout, s.inst, s.seed, { nCand: E.attackerCandidates, params });
        for (const type of ['replay', 'adaptive']) {
            const { sim } = runSim({ inst: s.inst, layoutName: s.cfg.layout, seed: s.seed, attackType: type, targets: att.targets, detectorDefs: defs, params, logScores: true });
            const targets = att.targets.map(g => ({ k: g.k, ta: g.ta, te: g.ta + g.stall + g.extra }));
            attacked.push({ scores: sim.scoreLog, labels: sim.labelLog, targets, type, cfg: cfgName(s.cfg) });
        }
    }
    const rows = defs.map((d, di) => {
        const ev = eventMetrics(attacked, di, thr[d.label]);
        const sm = stepMetrics(clean, di, thr[d.label]);
        return { detector: d.label, type: d.type, threshold: thr[d.label], detRate: ev.detRate, meanLatency: ev.latencies.length ? mean(ev.latencies) : null, faPerHourClean: eventMetrics(clean, di, thr[d.label]).falseAlarmsPerHour, cleanFPR: sm.fpr };
    });
    const pickBest = (type) => rows.filter(r => r.type === type).sort((a, b) => (b.detRate - a.detRate) || ((a.meanLatency ?? 99) - (b.meanLatency ?? 99)) || (a.faPerHourClean - b.faPerHourClean))[0];
    const bestA = pickBest('propA'), bestB = pickBest('propB');
    const calib = {
        createdAt: new Date().toISOString(), fprTarget: E.fprTarget, nScenarios: scen.length,
        thresholds: Object.fromEntries(['rule', 'kf', 'cusum', 'ae', 'kflm'].map(k => [k, thr[k]])),
        propA: { ...defs.find(d => d.label === bestA.detector).params, threshold: bestA.threshold, label: bestA.detector },
        propB: { ...defs.find(d => d.label === bestB.detector).params, threshold: bestB.threshold, label: bestB.detector },
        ae: ae.toJSON(), aeLoss: { first: losses[0], last: losses.at(-1), epochs: losses.length, nTrain: sub.length }
    };
    io.writeJSON(path.join(io.ROOT, 'config', 'calibration.json'), calib);
    io.writeCSV(io.out('calibration', 'calibration_grid.csv'), rows);
    io.log('best propA', bestA.detector, bestA.detRate.toFixed(3), 'best propB', bestB.detector, bestB.detRate.toFixed(3));
    for (const r of rows.slice(0, 5)) io.log(r.detector, 'thr', r.threshold.toFixed(3), 'det', r.detRate.toFixed(3), 'lat', r.meanLatency?.toFixed(2), 'fa/h', r.faPerHourClean.toFixed(2));
    io.log('done in', ((Date.now() - t0) / 1000).toFixed(1), 's');
}

main();
