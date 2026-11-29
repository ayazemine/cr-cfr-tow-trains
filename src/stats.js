'use strict';

const { RNG } = require('./core/rng');

function mean(a) { return a.length ? a.reduce((s, v) => s + v, 0) / a.length : NaN; }
function sd(a) { if (a.length < 2) return 0; const m = mean(a); return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1)); }
function median(a) { const s = a.slice().sort((x, y) => x - y); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN; }
function quantile(a, q) {
    const s = a.slice().sort((x, y) => x - y);
    if (!s.length) return NaN;
    const pos = (s.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
    return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

function normCdf(z) {

    const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
    return z >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

function wilcoxon(x, y) {
    const d = [];
    for (let i = 0; i < x.length; i++) { const v = x[i] - y[i]; if (v !== 0) d.push(v); }
    const n = d.length;
    if (n === 0) return { n: 0, W: 0, p: 1, method: 'none' };
    const abs = d.map((v, i) => ({ a: Math.abs(v), s: Math.sign(v), i })).sort((p, q) => p.a - q.a);
    const ranks = new Array(n);
    let ties = false, tieCorr = 0;
    for (let i = 0; i < n;) {
        let j = i;
        while (j + 1 < n && abs[j + 1].a === abs[i].a) j++;
        const r = (i + j + 2) / 2;
        const tcount = j - i + 1;
        if (tcount > 1) { ties = true; tieCorr += tcount ** 3 - tcount; }
        for (let k = i; k <= j; k++) ranks[k] = r;
        i = j + 1;
    }
    let Wp = 0;
    for (let k = 0; k < n; k++) if (abs[k].s > 0) Wp += ranks[k];
    const Wm = n * (n + 1) / 2 - Wp;
    const W = Math.min(Wp, Wm);
    if (n <= 25 && !ties) {

        const max = n * (n + 1) / 2;
        let dist = new Float64Array(max + 1); dist[0] = 1;
        for (let k = 1; k <= n; k++) {
            const nd = new Float64Array(max + 1);
            for (let s = 0; s <= max; s++) if (dist[s]) { nd[s] += dist[s]; if (s + k <= max) nd[s + k] += dist[s]; }
            dist = nd;
        }
        const total = 2 ** n;
        let cum = 0;
        for (let s = 0; s <= W; s++) cum += dist[s];
        return { n, W, Wp, p: Math.min(1, 2 * cum / total), method: 'exact' };
    }
    const mu = n * (n + 1) / 4;
    const sigma = Math.sqrt(n * (n + 1) * (2 * n + 1) / 24 - tieCorr / 48);
    const z = (Math.abs(Wp - mu) - 0.5) / sigma;
    return { n, W, Wp, z, p: Math.min(1, 2 * (1 - normCdf(z))), method: 'normal' };
}

function holm(ps) {
    const m = ps.length;
    const idx = ps.map((p, i) => [p, i]).sort((a, b) => a[0] - b[0]);
    const adj = new Array(m);
    let run = 0;
    idx.forEach(([p, i], r) => { run = Math.max(run, Math.min(1, (m - r) * p)); adj[i] = run; });
    return adj;
}

function cliffsDelta(x, y) {
    let gt = 0, lt = 0;
    for (const a of x) for (const b of y) { if (a > b) gt++; else if (a < b) lt++; }
    return (gt - lt) / (x.length * y.length);
}
function cliffsMagnitude(d) { const a = Math.abs(d); return a < 0.147 ? 'negligible' : a < 0.33 ? 'small' : a < 0.474 ? 'medium' : 'large'; }

function bootstrapCI(a, { B = 2000, alpha = 0.05, seed = 12345, stat = mean } = {}) {
    if (!a.length) return [NaN, NaN];
    const rng = new RNG(seed);
    const vals = [];
    for (let b = 0; b < B; b++) {
        const s = new Array(a.length);
        for (let i = 0; i < a.length; i++) s[i] = a[Math.floor(rng.next() * a.length)];
        vals.push(stat(s));
    }
    return [quantile(vals, alpha / 2), quantile(vals, 1 - alpha / 2)];
}

function pairedBootstrapCI(x, y, opts = {}) { return bootstrapCI(x.map((v, i) => v - y[i]), opts); }

function wilson(k, n, z = 1.959964) {
    if (n === 0) return [NaN, NaN];
    const p = k / n, den = 1 + z * z / n;
    const c = (p + z * z / (2 * n)) / den, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / den;
    return [Math.max(0, c - h), Math.min(1, c + h)];
}

function mcnemar(a, b) {
    let n01 = 0, n10 = 0;
    for (let i = 0; i < a.length; i++) { if (a[i] && !b[i]) n10++; else if (!a[i] && b[i]) n01++; }
    const n = n01 + n10;
    if (n === 0) return { n01, n10, p: 1 };
    const k = Math.min(n01, n10);
    let cum = 0;
    for (let i = 0; i <= k; i++) cum += binom(n, i);
    return { n01, n10, p: Math.min(1, 2 * cum / 2 ** n) };
}
function binom(n, k) { let r = 1; for (let i = 1; i <= k; i++) r = r * (n - k + i) / i; return r; }

function rocAuc(scores, labels) {
    const pos = [], neg = [];
    for (let i = 0; i < scores.length; i++) (labels[i] ? pos : neg).push(scores[i]);
    if (!pos.length || !neg.length) return NaN;
    const all = pos.map(v => [v, 1]).concat(neg.map(v => [v, 0])).sort((a, b) => a[0] - b[0]);
    let rankSum = 0;
    for (let i = 0; i < all.length;) {
        let j = i;
        while (j + 1 < all.length && all[j + 1][0] === all[i][0]) j++;
        const r = (i + j + 2) / 2;
        for (let k = i; k <= j; k++) if (all[k][1]) rankSum += r;
        i = j + 1;
    }
    return (rankSum - pos.length * (pos.length + 1) / 2) / (pos.length * neg.length);
}

function prAuc(scores, labels) {
    const idx = scores.map((s, i) => i).sort((a, b) => scores[b] - scores[a]);
    const P = labels.reduce((s, v) => s + (v ? 1 : 0), 0);
    if (!P) return NaN;
    let tp = 0, fp = 0, ap = 0, prevR = 0;
    for (let q = 0; q < idx.length;) {
        let r = q;
        while (r + 1 < idx.length && scores[idx[r + 1]] === scores[idx[q]]) r++;
        for (let k = q; k <= r; k++) { if (labels[idx[k]]) tp++; else fp++; }
        const rec = tp / P, prec = tp / (tp + fp);
        ap += (rec - prevR) * prec; prevR = rec;
        q = r + 1;
    }
    return ap;
}

module.exports = { mean, sd, median, quantile, wilcoxon, holm, cliffsDelta, cliffsMagnitude, bootstrapCI, pairedBootstrapCI, wilson, mcnemar, rocAuc, prAuc, normCdf };
