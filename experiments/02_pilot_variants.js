'use strict';

const { runSim, chooseAttack } = require('../src/runner');
const { instancesFor, cfgName } = require('../src/scenarios');
const { detectorSetup } = require('../src/detsetup');
const { eventMetrics } = require('../src/eval');
const { mean } = require('../src/stats');
const io = require('../src/io');

const E = io.config('experiment.json');
const RULE = io.config('selection_rule.json');
const params = { hClear: E.hClear, rManual: E.rManual };

function decide(cands, primary, tol, secondary, tertiary) {

    const best = Math.max(...cands.map(primary));
    let pool = cands.filter(c => best - primary(c) <= tol);
    const bestS = Math.min(...pool.map(secondary));
    pool = pool.filter(c => secondary(c) - bestS <= 1e-9 || pool.length === 1 ? true : secondary(c) === bestS);
    pool.sort((a, b) => secondary(a) - secondary(b) || tertiary(a) - tertiary(b));
    return pool[0];
}

function main() {
    const t0 = Date.now();
    const { defs, thresholds, index } = detectorSetup();
    const scen = [];
    E.pilotConfigs.forEach((cfg, pi) => {
        const r = instancesFor(cfg, io.seedsFor('pilot', pi, 30), E.nPilotPerConfig);
        for (const x of r.list) scen.push({ cfg, ...x });
    });
    io.log('pilot scenarios', scen.length);
    const detRuns = [];
    const routeRows = [];
    for (const s of scen) {
        const att = chooseAttack(s.cfg.layout, s.inst, s.seed, { nCand: E.attackerCandidates, params });
        s.att = att;
        const targets = att.targets.map(g => ({ k: g.k, ta: g.ta, te: g.ta + g.stall + g.extra }));
        for (const type of ['replay', 'adaptive']) {
            const { sim } = runSim({ inst: s.inst, layoutName: s.cfg.layout, seed: s.seed, attackType: type, targets: att.targets, detectorDefs: defs, params, logScores: true });
            detRuns.push({ scores: sim.scoreLog, labels: sim.labelLog, targets, type });
        }
    }
    const detRows = ['propA', 'propB'].map(lbl => {
        const ev = eventMetrics(detRuns, index[lbl], thresholds[index[lbl]]);
        return { variant: lbl, detRate: ev.detRate, meanLatency: ev.latencies.length ? mean(ev.latencies) : 99, faPerHour: ev.falseAlarmsPerHour, nEvents: ev.nEvents };
    });
    const det = decide(detRows, r => r.detRate, RULE.detector.tieTolerance, r => r.meanLatency, r => r.faPerHour);
    io.log('detector rows', JSON.stringify(detRows), '-> selected', det.variant);

    const di = index[det.variant];
    for (const s of scen) {
        for (const resp of ['crcfr_a', 'crcfr_c', 'crcfr_d', 'undefended', 'estop']) {
            const { m } = runSim({ inst: s.inst, layoutName: s.cfg.layout, seed: s.seed, attackType: 'replay', targets: s.att.targets, detectorDefs: defs, responseName: resp, responseOpts: { detectorIndex: di, threshold: thresholds[di], hClear: E.hClear }, params });
            routeRows.push({ config: cfgName(s.cfg), seed: s.seed, response: resp, ...m });
        }
    }
    const respRows = ['crcfr_a', 'crcfr_c', 'crcfr_d', 'undefended', 'estop'].map(r => {
        const rr = routeRows.filter(x => x.response === r);
        return { variant: r, deadlockRate: mean(rr.map(x => x.deadlock)), meanTardiness: mean(rr.map(x => x.totalTardiness)), meanCpuMs: mean(rr.map(x => x.responseCpuMs)), n: rr.length };
    });

    const resp = decide(respRows.filter(r => RULE.response.candidates.includes(r.variant)), r => -r.deadlockRate, RULE.response.tieTolerance, r => r.meanTardiness, r => r.meanCpuMs);
    io.log('response rows', JSON.stringify(respRows), '-> selected', resp.variant);
    io.writeCSV(io.out('pilot', 'pilot_detection.csv'), detRows);
    io.writeCSV(io.out('pilot', 'pilot_routing_summary.csv'), respRows);
    io.writeCSV(io.out('pilot', 'pilot_routing_runs.csv'), routeRows);
    io.writeJSON(io.out('pilot', 'selection.json'), {
        createdAt: new Date().toISOString(), rule: RULE, nScenarios: scen.length,
        detector: { selected: det.variant, rows: detRows }, response: { selected: resp.variant, rows: respRows }
    });
    io.log('done in', ((Date.now() - t0) / 1000).toFixed(1), 's');
}

main();
