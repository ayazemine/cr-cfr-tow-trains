'use strict';

function makeResponse(name, { detectorIndex, threshold, hClear = 30, radius = 1, affectHorizon = 40, freezeRadius = 3 } = {}) {
    const hold = (sim, k, t) => { sim.holdTrain(k, t + hClear); sim.scheduleVerification(k, t + hClear); };
    const window = (sim, k, t, Q) => sim.addWindow({ owner: k, cells: Q.cells, edges: Q.edges, t0: t, t1: t + hClear });
    const R = { name, detectorIndex, threshold };
    switch (name) {
        case 'undefended':
            R.detectorIndex = undefined; R.onAlarm = null; break;
        case 'estop':
            R.onAlarm = (sim, k, t) => { sim.eStopUntil = Math.max(sim.eStopUntil, t + hClear); sim.scheduleVerification(k, t + hClear); sim.trains[k].holdUntil = t + hClear; };
            break;
        case 'single_cell':
            R.onAlarm = (sim, k, t) => {
                hold(sim, k, t);
                const tr = sim.trains[k];
                const cells = new Set();
                if (tr.lastReport && tr.lastReport[0] >= 0 && sim.layout.walk[tr.lastReport[0]]) cells.add(tr.lastReport[0]);
                const Q = { cells, edges: new Set() };
                window(sim, k, t, Q);
                const aff = sim.affectedBy(Q, k, affectHorizon);
                sim.replan('local', { exclude: new Set([k]), affected: aff });
            };
            break;
        case 'full_replan':
            R.onAlarm = (sim, k, t) => {
                hold(sim, k, t); sim.rollback(k);
                const Q = sim.quarantineA(k, radius);
                window(sim, k, t, Q);
                sim.replan('full', { exclude: new Set([k]) });
            };
            break;
        case 'crcfr_a':
            R.onAlarm = (sim, k, t) => {
                hold(sim, k, t); sim.rollback(k);
                const Q = sim.quarantineA(k, radius);
                window(sim, k, t, Q);
                const aff = sim.affectedBy(Q, k, affectHorizon);
                sim.replan('local', { exclude: new Set([k]), affected: aff });
            };
            break;
        case 'crcfr_c':
            R.onAlarm = (sim, k, t) => {
                hold(sim, k, t); sim.rollback(k);
                const Q = sim.quarantineC(k, t);
                window(sim, k, t, Q);
                const aff = sim.affectedBy(Q, k, affectHorizon);
                sim.replan('local', { exclude: new Set([k]), affected: aff });
            };
            break;
        case 'crcfr_d':

            R.onAlarm = (sim, k, t) => {
                hold(sim, k, t); sim.rollback(k);
                const Q = sim.quarantineA(k, radius);
                window(sim, k, t, Q);
                const frozen = sim.trainsNear(Q.cells, k, freezeRadius);
                for (const id of frozen) {
                    sim.holdTrain(id, t + hClear - 1);
                    sim.addWindow({ owner: id, cells: new Set(sim.believedCells(id)), edges: new Set(), t0: t, t1: t + hClear - 1, freeze: true });
                }
                const exclude = new Set([k, ...frozen]);
                const aff = sim.affectedBy(Q, k, affectHorizon);
                for (const id of frozen) aff.delete(id);
                sim.replan('local', { exclude, affected: aff });
            };
            break;
        default: throw new Error('unknown response ' + name);
    }
    return R;
}

module.exports = { makeResponse };
