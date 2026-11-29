'use strict';

const { runSim, chooseAttack } = require('../src/runner');
const { instancesFor, cfgName } = require('../src/scenarios');
const { detectorSetup } = require('../src/detsetup');
const { stepMetrics, eventMetrics, aucMetrics } = require('../src/eval');
const S = require('../src/stats');
const io = require('../src/io');

const E = io.config('experiment.json');
const params = { hClear: E.hClear, rManual: E.rManual };

function main() {
    const t0 = Date.now();
    const { defs, thresholds } = detectorSetup();
    const runsRows = [], byCfg = [], attacks = [];
    const pooled = {};
    let trace = null;
    E.configs.forEach((cfg, ci) => {
        const r = instancesFor(cfg, io.seedsFor(E.mainSet, ci, 33), E.nMainPerConfig);
        io.log(cfgName(cfg), 'instances', r.list.length, 'rejected seeds', r.rejectedSeeds, 'rejected attempts', r.rejectedAttempts);
        const runsByType = Object.fromEntries(E.attackTypes.map(a => [a, []]));
        for (const { seed, inst } of r.list) {
            const att = chooseAttack(cfg.layout, inst, seed, { nCand: E.attackerCandidates, params });
            attacks.push({ config: cfgName(cfg), seed, ...att.targets[0], attackerBestDamage: att.bestDamage });
            const targets = att.targets.map(g => ({ k: g.k, ta: g.ta, te: g.ta + g.stall + g.extra }));
            for (const type of E.attackTypes) {
                const { sim } = runSim({ inst, layoutName: cfg.layout, seed, attackType: type, targets: att.targets, detectorDefs: defs, params, logScores: true });
                const run = { scores: sim.scoreLog, labels: sim.labelLog, targets };
                runsByType[type].push(run);
                defs.forEach((d, di) => {
                    const ev = eventMetrics([run], di, thresholds[di]);
                    const sm = stepMetrics([run], di, thresholds[di]);
                    runsRows.push({ config: cfgName(cfg), seed, attack: type, detector: d.label, detected: ev.detected, latency: ev.latencies[0] ?? null, stepRecall: sm.recall, stepFPR: sm.fpr, stepPrecision: sm.precision, falseAlarmsPerHour: ev.falseAlarmsPerHour });
                });
                if (!trace && type === 'replay' && cfg.layout === 'LAY-A' && cfg.K === 8) {
                    const k = targets[0].k;
                    trace = { config: cfgName(cfg), seed, k, ta: targets[0].ta, te: targets[0].te, thresholds: Object.fromEntries(defs.map((d, i) => [d.label, thresholds[i]])), series: Object.fromEntries(defs.map((d, di) => [d.label, sim.scoreLog[di].map(row => row[k])])), healthy: Object.fromEntries(defs.map((d, di) => [d.label, sim.scoreLog[di].map(row => { let m = 0; row.forEach((v, j) => { if (j !== k) m = Math.max(m, v); }); return m; })])) };
                }
            }
        }
        for (const type of E.attackTypes) {
            defs.forEach((d, di) => {
                const runs = runsByType[type];
                const sm = stepMetrics(runs, di, thresholds[di]);
                const ev = eventMetrics(runs, di, thresholds[di]);
                const au = aucMetrics(runs, di);
                byCfg.push({ config: cfgName(cfg), attack: type, detector: d.label, n: runs.length, precision: sm.precision, recall: sm.recall, f1: sm.f1, fpr: sm.fpr, detRate: ev.detRate, meanLatency: ev.latencies.length ? S.mean(ev.latencies) : null, falseAlarmsPerHour: ev.falseAlarmsPerHour, rocAuc: au.rocAuc, prAuc: au.prAuc });
                const key = type + '|' + d.label;
                const P = pooled[key] || (pooled[key] = { tp: 0, fp: 0, tn: 0, fn: 0, det: 0, n: 0, lat: [], faW: 0, auc: [], pr: [] });
                P.tp += sm.tp; P.fp += sm.fp; P.tn += sm.tn; P.fn += sm.fn; P.det += ev.detected; P.n += ev.nEvents; P.lat.push(...ev.latencies);
                P.faW += ev.falseAlarmsPerHour; P.auc.push(au.rocAuc); P.pr.push(au.prAuc);
            });
        }
        io.log(cfgName(cfg), 'done', ((Date.now() - t0) / 1000).toFixed(0), 's');
    });
    const nCfg = E.configs.length;
    const pooledRows = Object.entries(pooled).map(([key, P]) => {
        const [attack, detector] = key.split('|');
        const precision = P.tp + P.fp ? P.tp / (P.tp + P.fp) : 0, recall = P.tp + P.fn ? P.tp / (P.tp + P.fn) : 0;
        const [lo, hi] = S.wilson(P.det, P.n);
        return { attack, detector, nEvents: P.n, precision, recall, f1: precision + recall ? 2 * precision * recall / (precision + recall) : 0, fpr: P.fp / (P.fp + P.tn), detRate: P.det / P.n, detRateLo: lo, detRateHi: hi, meanLatency: P.lat.length ? S.mean(P.lat) : null, sdLatency: P.lat.length ? S.sd(P.lat) : null, falseAlarmsPerHour: P.faW / nCfg, rocAuc: S.mean(P.auc.filter(v => !isNaN(v))), prAuc: S.mean(P.pr.filter(v => !isNaN(v))) };
    });

    const sel = io.readJSON(io.out('pilot', 'selection.json')).detector.selected;
    const statsRows = [];
    for (const type of E.attackTypes) {
        const mine = runsRows.filter(r => r.attack === type && r.detector === sel);
        const ps = [], tmp = [];
        for (const d of defs.map(x => x.label).filter(l => l !== sel)) {
            const other = runsRows.filter(r => r.attack === type && r.detector === d);
            const mc = S.mcnemar(mine.map(r => r.detected), other.map(r => r.detected));
            const fpA = mine.map(r => r.stepFPR), fpB = other.map(r => r.stepFPR);
            const wf = S.wilcoxon(fpA, fpB);
            tmp.push({ attack: type, proposed: sel, baseline: d, propDet: S.mean(mine.map(r => r.detected)), baseDet: S.mean(other.map(r => r.detected)), mcnemarB: mc.n10, mcnemarC: mc.n01, pMcNemar: mc.p, propFPR: S.mean(fpA), baseFPR: S.mean(fpB), pWilcoxonFPR: wf.p });
            ps.push(mc.p);
        }
        const adj = S.holm(ps);
        tmp.forEach((r, i) => { r.pMcNemarHolm = adj[i]; statsRows.push(r); });
    }
    io.writeCSV(io.out('detection', 'runs.csv'), runsRows);
    io.writeCSV(io.out('detection', 'summary_by_config.csv'), byCfg);
    io.writeCSV(io.out('detection', 'summary_pooled.csv'), pooledRows);
    io.writeCSV(io.out('detection', 'stats.csv'), statsRows);
    io.writeCSV(io.out('detection', 'attacks.csv'), attacks);
    io.writeJSON(io.out('detection', 'trace.json'), trace);
    io.log('done in', ((Date.now() - t0) / 1000).toFixed(1), 's');
}

main();
