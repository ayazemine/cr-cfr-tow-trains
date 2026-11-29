'use strict';

const { MLPAutoencoder } = require('./autoencoder');

const evCache = new WeakMap();
class EvidenceState {
    constructor(K) {
        this.K = K;
        this.prev = new Array(K).fill(null);
        this.prev2 = new Array(K).fill(null);
        this.prevGood = new Array(K).fill(null);
        this.unexpPrev = new Set();
        this.expect = Array.from({ length: K }, () => []);
        this.missing = new Int32Array(K);
        this.glitch = new Int32Array(K);
        this.lastT = new Int32Array(K).fill(-1000);
        this.epoch = new Int32Array(K).fill(-1);
    }
}

function evidence(obs, st) {
    if (evCache.has(obs)) return evCache.get(obs);
    const L = obs.layout, K = obs.trains.length, t = obs.t;
    const ev = Array.from({ length: K }, () => ({
        present: false, step: 0, dx: 0, dy: 0, offGrid: 0, reverse: 0, wrongWay: 0,
        rfidMismatch: 0, rfidAbsent: 0, rfidConfirm: 0, lidarAbsent: 0, lidarConfirm: 0, unexplained: 0,
        lag: 0, missing: 0, active: false
    }));
    const rfidBy = new Map();
    for (const e of obs.rfid) { if (!rfidBy.has(e.k)) rfidBy.set(e.k, []); rfidBy.get(e.k).push(e); }
    for (const tr of obs.trains) {
        const e = ev[tr.id];
        e.active = tr.fmsActive;
        e.lag = tr.lag;
        const rep = tr.report;
        const prev = st.prevGood[tr.id];

        const keep = [];
        for (const x of st.expect[tr.id]) {
            const got = (rfidBy.get(tr.id) || []).some(r => r.cell === x.cell) || x.got;
            if (got) e.rfidConfirm += 1;
            else if (t - x.t >= 1) e.rfidAbsent += 1;
            else keep.push(x);
        }
        st.expect[tr.id] = keep;
        if (!rep) { st.missing[tr.id]++; e.missing = 1; continue; }
        st.missing[tr.id] = 0;
        e.present = true;
        const h = rep[0];

        e.consistent = !(h >= 0 && rep[1] >= 0 && h !== rep[1] && L.manhattan(h, rep[1]) !== 1);
        st.glitch[tr.id] = e.consistent ? 0 : st.glitch[tr.id] + 1;
        e.glitchRun = st.glitch[tr.id];
        e.gap = Math.max(1, Math.min(10, t - st.lastT[tr.id]));
        if (h >= 0) {
            e.offGrid = L.walk[h] ? 0 : 1;
            if (prev && prev[0] >= 0) {
                const ph = prev[0];
                e.step = L.manhattan(h, ph);
                const [x1, y1] = L.xy(h), [x0, y0] = L.xy(ph);
                e.dx = x1 - x0; e.dy = y1 - y0;
                if (e.step > 0 && prev[1] === h) e.reverse = 1;
                if (e.step === 1 && L.walk[h] && L.walk[ph] && !L.succ[ph].includes(h)) e.wrongWay = 1;
                if (h !== ph && L.landmarks.has(h) && e.consistent) {
                    const got = (rfidBy.get(tr.id) || []).some(r => r.cell === h);
                    st.expect[tr.id].push({ cell: h, t, got });
                }
            }
        }
        for (const r of rfidBy.get(tr.id) || []) {
            let d = h >= 0 ? L.manhattan(h, r.cell) : 9;
            if (prev && prev[0] >= 0) d = Math.min(d, L.manhattan(prev[0], r.cell));
            e.rfidMismatch = Math.max(e.rfidMismatch, d);
        }
    }

    const reported = new Map();
    for (const tr of obs.trains) {
        if (!tr.fmsActive) continue;
        for (const rep of [tr.report, st.prev[tr.id], st.prev2[tr.id]]) {
            if (rep) for (const c of rep) if (c >= 0) reported.set(c, tr.id);
        }
    }
    const unexpNow = new Set();
    for (const sc of obs.lidar) {
        const scanned = new Set(sc.scanned), occ = new Set(sc.occupied);
        for (const tr of obs.trains) {
            if (tr.id === sc.observer || !tr.report || !tr.fmsActive) continue;
            const h = tr.report[0];
            if (h < 0 || !scanned.has(h)) continue;
            if (occ.has(h)) ev[tr.id].lidarConfirm += 1; else ev[tr.id].lidarAbsent += 1;
        }
        for (const c of sc.occupied) {
            if (reported.has(c)) continue;
            unexpNow.add(c);
            if (!st.unexpPrev.has(c)) continue;
            const cands = [];
            for (const tr of obs.trains) {
                if (tr.id === sc.observer || !tr.fmsActive) continue;

                const lo = Math.max(0, tr.believed - 12), hi = Math.max(0, tr.believed - 1);
                for (let i = lo; i <= hi; i++) {
                    const b = i === 0 ? tr.listStart.body : tr.actions[i - 1].body;
                    if (b.includes(c)) { cands.push(tr.id); break; }
                }
            }
            for (const k of cands) ev[k].unexplained += 1 / cands.length;
        }
    }
    st.unexpPrev = unexpNow;
    for (const tr of obs.trains) {
        const e = ev[tr.id];

        e.kinViol = (e.offGrid || e.reverse || e.wrongWay || e.step > e.gap) && (e.consistent !== false || e.glitchRun >= 2) ? 1 : 0;
        if (e.consistent === false && e.glitchRun < 2) e.lidarAbsent = 0;
        if (tr.report) {
            st.prev2[tr.id] = st.prev[tr.id]; st.prev[tr.id] = tr.report;
            if (e.consistent !== false) { st.prevGood[tr.id] = tr.report; st.lastT[tr.id] = t; }
        }
        if (st.epoch[tr.id] !== tr.epoch) { st.epoch[tr.id] = tr.epoch; }
    }
    evCache.set(obs, ev);
    return ev;
}

class Base {
    constructor(name, params = {}) { this.name = name; this.params = params; this.st = null; }
    attach(shared) { this.shared = shared; }
    reset(K) { this.K = K; }
    resetTrain() { }
    ev(obs) { return evidence(obs, this.shared); }
}

class RuleDetector extends Base {
    constructor(p) { super('rule', p); }
    update(obs) {
        const ev = this.ev(obs), s = new Float64Array(this.K);
        for (let k = 0; k < this.K; k++) {
            const e = ev[k];
            if (!e.present) continue;
            s[k] = (e.offGrid || e.reverse || e.wrongWay || e.step > 1) ? 1 : 0;
        }
        return s;
    }
}

class KalmanDetector extends Base {
    constructor(p = {}) { super(p.name || 'kf', p); this.q = p.q ?? 0.08; this.r = p.r ?? 0.3; }
    reset(K) { super.reset(K); this.x = Array.from({ length: K }, () => null); this.P = Array.from({ length: K }, () => null); this.gap = new Int32Array(K); }
    resetTrain(k) { this.x[k] = null; }
    chi2(obs, k, rep) {
        const L = obs.layout;
        const [zx, zy] = L.xy(rep[0]);
        if (!this.x[k] || this.gap[k] > 3) {
            this.x[k] = [zx, zy, 0, 0];
            this.P[k] = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
            this.gap[k] = 0;
            return 0;
        }
        const n = this.gap[k] + 1; this.gap[k] = 0;
        let x = this.x[k], P = this.P[k];
        for (let s = 0; s < n; s++) {
            x = [x[0] + x[2], x[1] + x[3], x[2], x[3]];
            const F = [[1, 0, 1, 0], [0, 1, 0, 1], [0, 0, 1, 0], [0, 0, 0, 1]];
            P = add(mul(mul(F, P), tr4(F)), diag([this.q, this.q, 4 * this.q, 4 * this.q]));
        }
        const nu = [zx - x[0], zy - x[1]];
        const S = [[P[0][0] + this.r, P[0][1]], [P[1][0], P[1][1] + this.r]];
        const det = S[0][0] * S[1][1] - S[0][1] * S[1][0];
        const Si = [[S[1][1] / det, -S[0][1] / det], [-S[1][0] / det, S[0][0] / det]];
        const c2 = nu[0] * (Si[0][0] * nu[0] + Si[0][1] * nu[1]) + nu[1] * (Si[1][0] * nu[0] + Si[1][1] * nu[1]);

        const Kg = [0, 1, 2, 3].map(i => [P[i][0] * Si[0][0] + P[i][1] * Si[1][0], P[i][0] * Si[0][1] + P[i][1] * Si[1][1]]);
        x = x.map((v, i) => v + Kg[i][0] * nu[0] + Kg[i][1] * nu[1]);
        const KH = [0, 1, 2, 3].map(i => [Kg[i][0], Kg[i][1], 0, 0]);
        P = mul(sub(eye4(), KH), P);
        this.x[k] = x; this.P[k] = P;
        return c2;
    }
    update(obs) {
        const s = new Float64Array(this.K);
        for (const tr of obs.trains) {
            const k = tr.id;
            if (!tr.report || tr.report[0] < 0) { this.gap[k]++; continue; }
            s[k] = this.chi2(obs, k, tr.report);
        }
        this.last = s;
        return s;
    }
}

class CusumDetector extends Base {
    constructor(p = {}) { super('cusum', p); this.k0 = p.k0 ?? 2; }
    reset(K) { super.reset(K); this.S = new Float64Array(K); }
    resetTrain(k) { this.S[k] = 0; }
    update(obs) {
        const ev = this.ev(obs);
        for (let k = 0; k < this.K; k++) {
            if (!ev[k].active) { this.S[k] = 0; continue; }
            this.S[k] = Math.max(0, this.S[k] + Math.abs(ev[k].lag) - this.k0);
        }
        return Float64Array.from(this.S);
    }
}

class AEDetector extends Base {
    constructor(p = {}) { super('ae', p); this.w = p.window ?? 4; this.model = p.model || null; this.collect = p.collect || null; }
    reset(K) { super.reset(K); this.hist = Array.from({ length: K }, () => []); }
    resetTrain(k) { this.hist[k] = []; }
    update(obs) {
        const ev = this.ev(obs), s = new Float64Array(this.K);
        for (let k = 0; k < this.K; k++) {
            const e = ev[k];
            if (!e.active) { this.hist[k] = []; continue; }
            const f = [clip(e.dx, 3) / 3, clip(e.dy, 3) / 3, clip(e.lag, 10) / 10, e.missing];
            const h = this.hist[k];
            h.push(f); if (h.length > this.w) h.shift();
            if (h.length < this.w) continue;
            const x = [].concat(...h);
            if (this.collect) this.collect.push(x);
            if (this.model) s[k] = this.model.error(x);
        }
        return s;
    }
}

class KFLMDetector extends KalmanDetector {
    constructor(p = {}) { super({ ...p, name: 'kflm' }); this.lambda = p.lambda ?? 3; }
    update(obs) {
        const c2 = super.update(obs);
        const ev = this.ev(obs), s = new Float64Array(this.K);
        for (let k = 0; k < this.K; k++) {
            const e = ev[k];
            const lm = (e.rfidMismatch >= 2 ? e.rfidMismatch : 0) + 2 * e.rfidAbsent + 1.5 * e.lidarAbsent;
            s[k] = c2[k] + this.lambda * lm;
        }
        return s;
    }
}

class ProposedA extends Base {
    constructor(p = {}) {
        super('propA', p);
        this.w = { kin: p.wKin ?? 0.4, spat: p.wSpat ?? 0.45, plan: p.wPlan ?? 0.15 };
        this.alpha = p.alpha ?? 0.65; this.beta = p.beta ?? 0.28;
        this.useSpat = p.useSpat ?? true;
    }
    reset(K) { super.reset(K); this.A = new Float64Array(K); }
    resetTrain(k) { this.A[k] = 0; }
    update(obs) {
        const ev = this.ev(obs);
        for (let k = 0; k < this.K; k++) {
            const e = ev[k];
            if (!e.active) { this.A[k] = 0; continue; }
            const rKin = e.kinViol ? Math.min(1, e.offGrid + e.reverse + e.wrongWay + 0.85 * Math.max(0, e.step - 1)) : 0;
            let rSpat = 0;
            if (this.useSpat) {
                rSpat = Math.min(1, (e.rfidMismatch >= 2 ? 0.5 * e.rfidMismatch : 0) + 1.0 * e.rfidAbsent + 0.6 * e.lidarAbsent + 0.4 * e.unexplained);
            }
            const rPlan = Math.min(1, Math.abs(e.lag) / 5);
            const u = this.w.kin * rKin + this.w.spat * rSpat + this.w.plan * rPlan;
            const persist = this.A[k] > 0.15 && u > 0 ? 1 : 0;
            this.A[k] = Math.min(1, this.alpha * u + (1 - this.alpha) * this.A[k] + this.beta * persist);
        }
        return Float64Array.from(this.A);
    }
}

class ProposedB extends Base {
    constructor(p = {}) {
        super('propB', p);
        this.pMiss = p.pMiss ?? 0.05;
        this.pLidarMiss = p.pLidarMiss ?? 0.05;
        this.drift = p.drift ?? 0.4;
        this.wUnexp = p.wUnexp ?? 1.5;
        this.useNeg = p.useNeg ?? true;
        this.useRfid = p.useRfid ?? true;
        this.useLidar = p.useLidar ?? true;
        this.cap = p.cap ?? 30;
    }
    reset(K) { super.reset(K); this.S = new Float64Array(K); }
    resetTrain(k) { this.S[k] = 0; }
    update(obs) {
        const ev = this.ev(obs);
        const lAbs = Math.log((1 - 0.02) / this.pMiss);
        const lConf = Math.log(0.05 / (1 - this.pMiss));
        const lLid = Math.log((1 - 0.02) / this.pLidarMiss);
        for (let k = 0; k < this.K; k++) {
            const e = ev[k];
            if (!e.active) { this.S[k] = 0; continue; }
            let llr = 0;
            if (e.kinViol) llr += 6;
            if (this.useRfid) {
                if (e.rfidMismatch >= 2) llr += 4 + Math.min(3, e.rfidMismatch - 2);
                else if (e.rfidMismatch === 1) llr += 0.5;
                llr += lAbs * e.rfidAbsent;
                if (this.useNeg) llr += lConf * Math.min(1, e.rfidConfirm);
            }
            if (this.useLidar) {
                llr += lLid * e.lidarAbsent + this.wUnexp * e.unexplained;
                if (this.useNeg) llr -= 1.0 * Math.min(1, e.lidarConfirm);
            }

            this.S[k] = Math.min(this.cap, Math.max(0, this.S[k] + llr - this.drift));
        }
        return Float64Array.from(this.S);
    }
}

function mul(A, B) { return A.map(r => B[0].map((_, j) => r.reduce((s, v, i) => s + v * B[i][j], 0))); }
function add(A, B) { return A.map((r, i) => r.map((v, j) => v + B[i][j])); }
function sub(A, B) { return A.map((r, i) => r.map((v, j) => v - B[i][j])); }
function tr4(A) { return A[0].map((_, j) => A.map(r => r[j])); }
function diag(d) { return d.map((v, i) => d.map((_, j) => (i === j ? v : 0))); }
function eye4() { return diag([1, 1, 1, 1]); }
function clip(v, m) { return Math.max(-m, Math.min(m, v)); }

function makeBank(K, defs) {
    const shared = new EvidenceState(K);
    const ctor = { rule: RuleDetector, kf: KalmanDetector, cusum: CusumDetector, ae: AEDetector, kflm: KFLMDetector, propA: ProposedA, propB: ProposedB };
    return defs.map(d => {
        const det = new ctor[d.type](d.params || {});
        det.attach(shared); det.reset(K);
        det.label = d.label || d.type;
        return det;
    });
}

module.exports = { makeBank, RuleDetector, KalmanDetector, CusumDetector, AEDetector, KFLMDetector, ProposedA, ProposedB, MLPAutoencoder };
