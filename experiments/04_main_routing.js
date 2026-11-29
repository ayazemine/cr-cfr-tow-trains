'use strict';

const { runSim, chooseAttack } = require('../src/runner');
const { instancesFor, cfgName } = require('../src/scenarios');
const { detectorSetup } = require('../src/detsetup');
const S = require('../src/stats');
const io = require('../src/io');

const E = io.config('experiment.json');
const params = { hClear: E.hClear, rManual: E.rManual };
const RESPONSES = ['undefended', 'estop', 'single_cell', 'full_replan', 'crcfr_a', 'crcfr_c', 'crcfr_d'];
const DUAL = new Set(['LAY-A-K10-L3', 'LAY-B-K12-L3']);

function main() {
    const t0 = Date.now();
    const { defs, thresholds, index } = detectorSetup();
    const sel = io.readJSON(io.out('pilot', 'selection.json'));
    const detSel = sel.detector.selected, respSel = sel.response.selected;
    const dSel = index[detSel], dKF = index.kf;
    const rows = [];
    const onlyCfg = process.argv[2] ? new Set(process.argv[2].split(',')) : null;
    E.configs.forEach((cfg, ci) => {
        const name = cfgName(cfg);
        if (onlyCfg && !onlyCfg.has(name)) return;
        const r = instancesFor(cfg, io.seedsFor(E.mainSet, ci, 33), E.nMainPerConfig);
        for (const { seed, inst } of r.list) {
            const base = { config: name, layout: cfg.layout, K: cfg.K, L: cfg.L, seed };
            const nom = runSim({ inst, layoutName: cfg.layout, seed, params }).m;
            rows.push({ ...base, attack: 'none', nAtt: 0, response: 'nominal', ...nom });
            const scen = [];
            const a1 = chooseAttack(cfg.layout, inst, seed, { nCand: E.attackerCandidates, params });
            scen.push({ attack: 'replay', nAtt: 1, targets: a1.targets }, { attack: 'adaptive', nAtt: 1, targets: a1.targets });
            if (DUAL.has(name)) {
                const a2 = chooseAttack(cfg.layout, inst, seed, { nCand: E.attackerCandidates, nAtt: 2, params });
                if (a2.targets.length === 2) scen.push({ attack: 'replay', nAtt: 2, targets: a2.targets });
            }
            for (const sc of scen) {
                for (const resp of RESPONSES) {
                    const di = resp === 'single_cell' ? dKF : dSel;
                    const { m } = runSim({ inst, layoutName: cfg.layout, seed, attackType: sc.attack, targets: sc.targets, detectorDefs: defs, responseName: resp, responseOpts: { detectorIndex: di, threshold: thresholds[di], hClear: E.hClear }, params });
                    rows.push({ ...base, attack: sc.attack, nAtt: sc.nAtt, response: resp, ...m, nominalTardiness: nom.totalTardiness });
                }
            }
        }
        io.log(name, 'done', ((Date.now() - t0) / 1000).toFixed(0), 's');
        io.writeCSV(io.out('routing', onlyCfg ? `runs_${[...onlyCfg].join('_')}.csv` : 'runs.csv'), rows);
    });
    if (onlyCfg) return;
    summarize(rows, respSel);
    io.log('done in', ((Date.now() - t0) / 1000).toFixed(1), 's');
}

function summarize(rows, respSel) {
    const summary = [], stats = [];
    const groups = new Map();
    for (const r of rows) {
        const key = `${r.config}|${r.attack}|${r.nAtt}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(r);
    }
    for (const [key, g] of groups) {
        const [config, attack, nAtt] = key.split('|');
        const resps = [...new Set(g.map(r => r.response))];
        for (const resp of resps) {
            const rr = g.filter(r => r.response === resp).sort((a, b) => a.seed - b.seed);
            const tard = rr.map(r => r.totalTardiness);
            const [lo, hi] = S.bootstrapCI(tard);
            const dl = rr.map(r => r.deadlock);
            const [wlo, whi] = S.wilson(dl.reduce((a, b) => a + b, 0), dl.length);
            summary.push({ config, attack, nAtt: +nAtt, response: resp, n: rr.length, meanTardiness: S.mean(tard), sdTardiness: S.sd(tard), ciLo: lo, ciHi: hi, medianTardiness: S.median(tard), deadlockRate: S.mean(dl), deadlockLo: wlo, deadlockHi: whi, deadlockBeforeAlarmRate: S.mean(rr.map(r => r.deadlockBeforeAlarm)), detectedRate: S.mean(rr.map(r => (r.firstTrueAlarm !== null && r.firstTrueAlarm !== '' ? 1 : 0))), meanDeadlockedTrains: S.mean(rr.map(r => r.deadlockedTrains)), meanMakespan: S.mean(rr.map(r => r.makespan)), deliveriesPerHour: S.mean(rr.map(r => r.deliveriesPerHour)), unserved: S.mean(rr.map(r => r.unservedStations)), meanAlarms: S.mean(rr.map(r => r.nAlarms)), meanFalseAlarms: S.mean(rr.map(r => r.nFalseAlarms)), meanCpuMs: S.mean(rr.map(r => r.responseCpuMs)), maxCpuMs: Math.max(...rr.map(r => r.responseCpuMs)), meanFullPlanned: S.mean(rr.map(r => r.responseFull)), timeouts: S.mean(rr.map(r => r.timeouts)), nominalTardiness: S.mean(rr.map(r => r.nominalTardiness ?? r.totalTardiness)) });
        }
        if (attack === 'none') continue;
        const mine = g.filter(r => r.response === respSel).sort((a, b) => a.seed - b.seed);
        const ps = [], tmp = [];
        for (const resp of resps.filter(x => x !== respSel)) {
            const other = g.filter(r => r.response === resp).sort((a, b) => a.seed - b.seed);
            const x = mine.map(r => r.totalTardiness), y = other.map(r => r.totalTardiness);
            const w = S.wilcoxon(x, y);
            const cd = S.cliffsDelta(x, y);
            const [dlo, dhi] = S.pairedBootstrapCI(x, y);
            const mc = S.mcnemar(mine.map(r => r.deadlock), other.map(r => r.deadlock));
            tmp.push({ config, attack, nAtt: +nAtt, proposed: respSel, baseline: resp, n: x.length, meanProp: S.mean(x), meanBase: S.mean(y), meanDiff: S.mean(x) - S.mean(y), diffCiLo: dlo, diffCiHi: dhi, relChangePct: S.mean(y) > 0 ? 100 * (S.mean(x) - S.mean(y)) / S.mean(y) : null, wilcoxonW: w.W, pWilcoxon: w.p, method: w.method, cliffsDelta: cd, magnitude: S.cliffsMagnitude(cd), dlProp: S.mean(mine.map(r => r.deadlock)), dlBase: S.mean(other.map(r => r.deadlock)), pMcNemar: mc.p });
            ps.push(w.p);
        }
        const adj = S.holm(ps);
        tmp.forEach((r, i) => { r.pHolm = adj[i]; stats.push(r); });
    }
    io.writeCSV(io.out('routing', 'summary.csv'), summary);
    io.writeCSV(io.out('routing', 'stats.csv'), stats);
}

if (require.main === module) main();
module.exports = { summarize };
