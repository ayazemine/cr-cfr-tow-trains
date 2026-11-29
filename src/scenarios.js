'use strict';

const { getInstance } = require('./runner');

function instancesFor(cfg, seeds, n) {
    const out = [];
    let rejectedSeeds = 0, rejectedAttempts = 0;
    for (const seed of seeds) {
        const inst = getInstance(cfg.layout, { K: cfg.K, L: cfg.L }, seed);
        if (!inst) { rejectedSeeds++; continue; }
        rejectedAttempts += inst.rejected;
        out.push({ seed, inst });
        if (out.length >= n) break;
    }
    return { list: out, rejectedSeeds, rejectedAttempts };
}

const cfgName = (c) => `${c.layout}-K${c.K}-L${c.L}`;

module.exports = { instancesFor, cfgName };
