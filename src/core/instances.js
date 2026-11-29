'use strict';

const { RNG } = require('./rng');
const { Reservations, planFleetSA } = require('./planner');

function generateInstance(layout, cfg, seed) {
    const { K, L } = cfg;
    const dwell = cfg.dwell ?? 3, slack = cfg.slack ?? 10;
    const gap = cfg.gap ?? [3, 7];
    const maxAttempts = cfg.maxAttempts ?? 25;
    let rejected = 0;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const rng = new RNG(seed * 7919 + attempt * 104729 + K * 31 + L);
        const trains = [];
        let t = 0;
        for (let k = 0; k < K; k++) {
            const entry = rng.pick(layout.depots);
            const exit = rng.pick(layout.depots);
            const segA = rng.int(0, layout.segments.length - 1);
            let segB = rng.int(0, layout.segments.length - 2);
            if (segB >= segA) segB++;
            const s1 = rng.pick(layout.segments[segA].cells);
            const s2 = rng.pick(layout.segments[segB].cells);
            const sp = layout.d(entry, s1) + layout.d(s1, s2) + layout.d(s2, exit);
            const release = t;
            t += rng.int(gap[0], gap[1]);
            trains.push({
                id: k, L, entry, exit, stations: [s1, s2], waypoints: [s1, s2, exit],
                dwell, release, due: release + 1 + sp + 2 * dwell + slack, spLen: sp
            });
        }
        const base = new Reservations(layout.N);
        const specs = trains.map(tr => ({ train: tr, start: { t: 0, body: new Array(L).fill(-1), wp: 0, dw: 0 }, mode: 'full' }));
        const sol = planFleetSA(layout, specs, base, rng.fork('sa'), { saIters: cfg.saIters ?? 8 });
        if (sol.eval.fails === 0) {
            const order = sol.order.map(s => s.train.id);
            order.forEach((id, i) => { trains[id].priority = i; });
            return { layout: layout.name, cfg, seed, attempt, rejected, trains, plans: sol.plans, order, nominalPlannedTard: sol.eval.tard };
        }
        rejected++;
    }
    return null;
}

module.exports = { generateInstance };
