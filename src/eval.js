'use strict';

const { quantile, rocAuc, prAuc } = require('./stats');

function flatten(run, di) {
    const s = [], y = [];
    for (let t = 0; t < run.labels.length; t++) {
        const { lab, act } = run.labels[t];
        const row = run.scores[di][t];
        for (let k = 0; k < act.length; k++) if (act[k]) { s.push(row[k]); y.push(lab[k]); }
    }
    return { s, y };
}

function thresholdAtFPR(cleanScores, target) {
    if (!cleanScores.length) return Infinity;
    const q = quantile(cleanScores, 1 - target);
    const above = cleanScores.filter(v => v >= q).length / cleanScores.length;
    if (above <= target) return q;
    const greater = cleanScores.filter(v => v > q);
    if (greater.length) return Math.min(...greater);
    return Math.max(...cleanScores) > 0 ? Math.max(...cleanScores) : 1e-9;
}

function stepMetrics(runs, di, thr) {
    let tp = 0, fp = 0, tn = 0, fn = 0;
    for (const run of runs) {
        for (let t = 0; t < run.labels.length; t++) {
            const { lab, act } = run.labels[t];
            const row = run.scores[di][t];
            for (let k = 0; k < act.length; k++) {
                if (!act[k]) continue;
                const a = row[k] >= thr;
                if (lab[k]) { if (a) tp++; else fn++; } else { if (a) fp++; else tn++; }
            }
        }
    }
    const precision = tp + fp ? tp / (tp + fp) : 0, recall = tp + fn ? tp / (tp + fn) : 0;
    return { tp, fp, tn, fn, precision, recall, f1: precision + recall ? 2 * precision * recall / (precision + recall) : 0, fpr: fp + tn ? fp / (fp + tn) : 0 };
}

function eventMetrics(runs, di, thr, grace = 5) {
    let det = 0, n = 0;
    const lat = [];
    let falseOnsets = 0, cleanSteps = 0;
    for (const run of runs) {
        for (const g of run.targets || []) {
            n++;
            let first = null;
            for (let t = 0; t < run.labels.length; t++) {
                const tt = t + 1;
                if (tt < g.ta || tt > g.te + grace) continue;
                if (run.scores[di][t][g.k] >= thr) { first = tt; break; }
            }
            if (first !== null) { det++; lat.push(first - g.ta); }
        }

        const K = run.labels.length ? run.labels[0].act.length : 0;
        const prev = new Uint8Array(K);
        for (let t = 0; t < run.labels.length; t++) {
            const { lab, act } = run.labels[t];
            for (let k = 0; k < K; k++) {
                const inAtt = (run.targets || []).some(g => g.k === k && t + 1 >= g.ta && t + 1 <= g.te + grace);
                if (!act[k] || inAtt) { prev[k] = 0; continue; }
                cleanSteps++;
                const a = run.scores[di][t][k] >= thr ? 1 : 0;
                if (a && !prev[k]) falseOnsets++;
                prev[k] = a;
            }
        }
    }
    return { nEvents: n, detected: det, detRate: n ? det / n : NaN, latencies: lat, falseAlarmsPerHour: cleanSteps ? falseOnsets / (cleanSteps / 3600) : 0 };
}

function aucMetrics(runs, di) {
    const S = [], Y = [];
    for (const run of runs) { const f = flatten(run, di); for (let i = 0; i < f.s.length; i++) { S.push(f.s[i]); Y.push(f.y[i]); } }
    return { rocAuc: rocAuc(S, Y), prAuc: prAuc(S, Y) };
}

module.exports = { flatten, thresholdAtFPR, stepMetrics, eventMetrics, aucMetrics };
