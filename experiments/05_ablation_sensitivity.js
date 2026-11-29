'use strict';

const { runSim, chooseAttack } = require('../src/runner');
const { instancesFor, cfgName } = require('../src/scenarios');
const { detectorSetup } = require('../src/detsetup');
const { thresholdAtFPR, eventMetrics } = require('../src/eval');
const S = require('../src/stats');
const io = require('../src/io');
const { getLayout } = require('../src/core/layout');

const E = io.config('experiment.json');
const params = { hClear: E.hClear, rManual: E.rManual };
const ABL_CFGS = [{ layout: 'LAY-A', K: 8, L: 3 }, { layout: 'LAY-B', K: 12, L: 3 }, { layout: 'LAY-C', K: 10, L: 3 }];

function scenarios(set, n) {
    const out = [];
    ABL_CFGS.forEach(cfg => {
        const ci = E.configs.findIndex(c => c.layout === cfg.layout && c.K === cfg.K && c.L === cfg.L);
        const seeds = set === 'main' ? io.seedsFor(E.mainSet, ci, 33) : io.seedsFor('calibration', ci, 20);
        for (const x of instancesFor(cfg, seeds, n).list) out.push({ cfg, ...x });
    });
    return out;
}

function calibrate(defs, calibScen, extra = {}) {
    const scores = defs.map(() => []);
    for (const s of calibScen) {
        const { sim } = runSim({ inst: s.inst, layoutName: s.cfg.layout, landmarks: extra.landmarks, seed: s.seed, detectorDefs: defs, params: { ...params, ...(extra.params || {}) }, logScores: true });
        sim.labelLog.forEach((r, t) => { for (let k = 0; k < r.act.length; k++) if (r.act[k]) defs.forEach((_, di) => scores[di].push(sim.scoreLog[di][t][k])); });
    }
    return scores.map(v => thresholdAtFPR(v, E.fprTarget));
}

function detectionEval(defs, thr, mainScen, extra = {}) {
    const runs = [];
    for (const s of mainScen) {
        for (const type of ['replay', 'adaptive']) {
            const { sim } = runSim({ inst: s.inst, layoutName: s.cfg.layout, landmarks: extra.landmarks, seed: s.seed, attackType: type, targets: s.att.targets, detectorDefs: defs, params: { ...params, ...(extra.params || {}) }, logScores: true });
            runs.push({ scores: sim.scoreLog, labels: sim.labelLog, targets: s.att.targets.map(g => ({ k: g.k, ta: g.ta, te: g.ta + g.stall + g.extra })) });
        }
    }
    return defs.map((d, di) => {
        const ev = eventMetrics(runs, di, thr[di]);
        return { detRate: ev.detRate, meanLatency: ev.latencies.length ? S.mean(ev.latencies) : null, falseAlarmsPerHour: ev.falseAlarmsPerHour, nEvents: ev.nEvents };
    });
}

function main() {
    const t0 = Date.now();
    const { defs, thresholds, index, calib } = detectorSetup();
    const sel = io.readJSON(io.out('pilot', 'selection.json'));
    const detSel = sel.detector.selected, respSel = sel.response.selected;
    const calibScen = scenarios('calibration', 6);
    const mainScen = scenarios('main', 30);
    for (const s of mainScen) s.att = chooseAttack(s.cfg.layout, s.inst, s.seed, { nCand: E.attackerCandidates, params });
    io.log('scenarios calib', calibScen.length, 'main', mainScen.length);

    const { threshold: _ta, label: _la, ...pA } = calib.propA;
    const { threshold: _tb, label: _lb, ...pB } = calib.propB;
    const abl = [
        { type: 'propA', label: 'A: full', params: pA },
        { type: 'propA', label: 'A: no spatial evidence (RFID/LiDAR)', params: { ...pA, useSpat: false } },
        { type: 'propA', label: 'A: no EWMA memory (alpha=1, beta=0)', params: { ...pA, alpha: 1, beta: 0 } },
        { type: 'propA', label: 'A: kinematics only', params: { ...pA, wKin: 1, wSpat: 0, wPlan: 0 } },
        { type: 'propB', label: 'B: full', params: pB },
        { type: 'propB', label: 'B: no negative evidence', params: { ...pB, useNeg: false } },
        { type: 'propB', label: 'B: no LiDAR', params: { ...pB, useLidar: false } },
        { type: 'propB', label: 'B: no RFID', params: { ...pB, useRfid: false } },
        { type: 'propB', label: 'B: kinematics only', params: { ...pB, useLidar: false, useRfid: false } }
    ];
    const thrAbl = calibrate(abl, calibScen);
    const resAbl = detectionEval(abl, thrAbl, mainScen);
    io.writeCSV(io.out('ablation', 'detector_components.csv'), abl.map((d, i) => ({ variant: d.label, threshold: thrAbl[i], ...resAbl[i] })));
    io.log('(a) done', ((Date.now() - t0) / 1000).toFixed(0));

    const selDef = [defs[index[detSel]]];
    const lmRows = [];
    for (const dens of ['low', 'default', 'full']) {
        const per = {};
        for (const cfg of ABL_CFGS) {
            const L = getLayout(cfg.layout);
            per[cfg.layout] = dens === 'default' ? L.landmarkCount : dens === 'low' ? Math.ceil(L.landmarkCount / 2) : L.landmarkCandidates.length;
        }
        const thrs = [], resAll = { detRate: [], meanLatency: [], fa: [], n: 0 };
        for (const cfg of ABL_CFGS) {
            const cs = calibScen.filter(s => s.cfg === cfg), ms = mainScen.filter(s => s.cfg === cfg);
            const thr = calibrate(selDef, cs, { landmarks: per[cfg.layout] });
            const r = detectionEval(selDef, thr, ms, { landmarks: per[cfg.layout] })[0];
            thrs.push(thr[0]);
            lmRows.push({ density: dens, config: cfgName(cfg), landmarks: per[cfg.layout], candidates: getLayout(cfg.layout).landmarkCandidates.length, threshold: thr[0], ...r });
        }
    }
    io.writeCSV(io.out('ablation', 'landmark_density.csv'), lmRows);
    io.log('(b) done', ((Date.now() - t0) / 1000).toFixed(0));

    const noiseRows = [];
    for (const [pRfidMiss, pLoss] of [[0.05, 0.03], [0.15, 0.03], [0.30, 0.03], [0.05, 0.10], [0.15, 0.10]]) {
        const r = detectionEval(selDef, [thresholds[index[detSel]]], mainScen, { params: { pRfidMiss, pLoss } })[0];
        noiseRows.push({ pRfidMiss, pLoss, ...r });
    }
    io.writeCSV(io.out('ablation', 'sensor_noise.csv'), noiseRows);
    io.log('(c) done', ((Date.now() - t0) / 1000).toFixed(0));

    const di = index[detSel];
    const routeRows = [];
    const runResp = (s, resp, thr, extraParams, hClear, tag) => {
        const { m } = runSim({ inst: s.inst, layoutName: s.cfg.layout, seed: s.seed, attackType: 'replay', targets: s.att.targets, detectorDefs: defs, responseName: resp, responseOpts: { detectorIndex: di, threshold: thr, hClear }, params: { ...params, hClear, ...extraParams } });
        routeRows.push({ study: tag.study, setting: tag.setting, response: resp, config: cfgName(s.cfg), seed: s.seed, ...m });
    };
    for (const s of mainScen) {
        for (const mult of [0.5, 0.75, 1, 1.5, 2]) for (const resp of ['estop', respSel]) runResp(s, resp, thresholds[di] * mult, {}, E.hClear, { study: 'threshold', setting: mult });
        for (const jc of [true, false]) runResp(s, respSel, thresholds[di], { junctionClosure: jc }, E.hClear, { study: 'entryClosure', setting: jc ? 'on' : 'off' });
        for (const h of [15, 30, 60]) for (const resp of ['estop', respSel]) runResp(s, resp, thresholds[di], {}, h, { study: 'hClear', setting: h });
    }
    io.writeCSV(io.out('ablation', 'routing_runs.csv'), routeRows);
    const groups = new Map();
    for (const r of routeRows) { const k = `${r.study}|${r.setting}|${r.response}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
    const summ = [];
    for (const [k, g] of groups) {
        const [study, setting, response] = k.split('|');
        summ.push({ study, setting, response, n: g.length, meanTardiness: S.mean(g.map(r => r.totalTardiness)), sdTardiness: S.sd(g.map(r => r.totalTardiness)), deadlockRate: S.mean(g.map(r => r.deadlock)), meanAlarms: S.mean(g.map(r => r.nAlarms)), meanFalseAlarms: S.mean(g.map(r => r.nFalseAlarms)), meanCpuMs: S.mean(g.map(r => r.responseCpuMs)) });
    }

    const on = routeRows.filter(r => r.study === 'entryClosure' && r.setting === 'on'), off = routeRows.filter(r => r.study === 'entryClosure' && r.setting === 'off');
    const w = S.wilcoxon(on.map(r => r.totalTardiness), off.map(r => r.totalTardiness));
    const mc = S.mcnemar(on.map(r => r.deadlock), off.map(r => r.deadlock));
    summ.push({ study: 'entryClosure', setting: 'paired on-vs-off', response: respSel, n: on.length, meanTardiness: S.mean(on.map(r => r.totalTardiness)) - S.mean(off.map(r => r.totalTardiness)), sdTardiness: w.p, deadlockRate: S.mean(on.map(r => r.deadlock)) - S.mean(off.map(r => r.deadlock)), meanAlarms: mc.p, meanFalseAlarms: null, meanCpuMs: null });
    io.writeCSV(io.out('ablation', 'routing_summary.csv'), summ);
    io.log('done in', ((Date.now() - t0) / 1000).toFixed(1), 's');
}

main();
