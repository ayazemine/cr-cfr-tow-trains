'use strict';

const { runSim } = require('../src/runner');
const { instancesFor, cfgName } = require('../src/scenarios');
const S = require('../src/stats');
const io = require('../src/io');

const E = io.config('experiment.json');
const params = { hClear: E.hClear, rManual: E.rManual };

function main() {
    const rows = [];
    E.configs.forEach((cfg, ci) => {
        const name = cfgName(cfg);
        const r = instancesFor(cfg, io.seedsFor(E.mainSet, ci, 33), E.nMainPerConfig);
        const tards = [], dls = [], comp = [];
        for (const { seed, inst } of r.list) {
            const { m } = runSim({ inst, layoutName: cfg.layout, seed, params });
            tards.push(m.totalTardiness);
            dls.push(m.deadlock);
            comp.push(m.completed === cfg.K ? 1 : 0);
        }
        const row = {
            config: name, layout: cfg.layout, K: cfg.K, L: cfg.L,
            accepted: r.list.length, rejectedSeeds: r.rejectedSeeds, rejectedAttempts: r.rejectedAttempts,
            meanNominalTardiness: S.mean(tards), sdNominalTardiness: S.sd(tards),
            deadlockRuns: dls.reduce((a, b) => a + b, 0), fullCompletionRate: S.mean(comp)
        };
        rows.push(row);
        io.log(name, 'accepted', row.accepted, 'rejAtt', row.rejectedAttempts, 'meanNomTard', row.meanNominalTardiness.toFixed(1), 'dlRuns', row.deadlockRuns);
    });
    io.writeCSV(io.out('validation', 'nominal_validation.csv'), rows);
}

main();
