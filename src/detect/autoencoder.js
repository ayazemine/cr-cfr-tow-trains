'use strict';

const { RNG } = require('../core/rng');

class MLPAutoencoder {
    constructor(sizes, seed = 1) {
        this.sizes = sizes;
        const rng = new RNG(seed);
        this.W = []; this.b = [];
        for (let l = 0; l < sizes.length - 1; l++) {
            const nin = sizes[l], nout = sizes[l + 1], sc = Math.sqrt(1 / nin);
            this.W.push(Array.from({ length: nout }, () => Array.from({ length: nin }, () => rng.normal() * sc)));
            this.b.push(new Array(nout).fill(0));
        }
        this.mu = null; this.sd = null;
    }
    forward(x) {
        const acts = [x];
        let a = x;
        for (let l = 0; l < this.W.length; l++) {
            const z = this.W[l].map((row, i) => row.reduce((s, w, j) => s + w * a[j], this.b[l][i]));
            a = l === this.W.length - 1 ? z : z.map(Math.tanh);
            acts.push(a);
        }
        return acts;
    }
    norm(x) { return this.mu ? x.map((v, i) => (v - this.mu[i]) / this.sd[i]) : x; }
    error(x) {
        const xn = this.norm(x);
        const out = this.forward(xn).at(-1);
        let e = 0;
        for (let i = 0; i < xn.length; i++) e += (out[i] - xn[i]) ** 2;
        return e / xn.length;
    }
    fit(X, { epochs = 25, lr = 0.003, batch = 64, seed = 7 } = {}) {
        const d = X[0].length;
        this.mu = new Array(d).fill(0); this.sd = new Array(d).fill(0);
        for (const x of X) x.forEach((v, i) => { this.mu[i] += v / X.length; });
        for (const x of X) x.forEach((v, i) => { this.sd[i] += (v - this.mu[i]) ** 2 / X.length; });
        this.sd = this.sd.map(v => Math.sqrt(v) + 1e-3);
        const Xn = X.map(x => this.norm(x));
        const rng = new RNG(seed);
        const mW = this.W.map(W => W.map(r => r.map(() => 0))), vW = this.W.map(W => W.map(r => r.map(() => 0)));
        const mb = this.b.map(b => b.map(() => 0)), vb = this.b.map(b => b.map(() => 0));
        const b1 = 0.9, b2 = 0.999, eps = 1e-8;
        let step = 0;
        const losses = [];
        const idx = Xn.map((_, i) => i);
        for (let ep = 0; ep < epochs; ep++) {
            rng.shuffle(idx);
            let epLoss = 0;
            for (let s = 0; s < idx.length; s += batch) {
                const gW = this.W.map(W => W.map(r => r.map(() => 0))), gb = this.b.map(b => b.map(() => 0));
                const bs = Math.min(batch, idx.length - s);
                for (let q = 0; q < bs; q++) {
                    const x = Xn[idx[s + q]];
                    const acts = this.forward(x);
                    const out = acts.at(-1);
                    let delta = out.map((o, i) => (2 * (o - x[i])) / x.length);
                    epLoss += out.reduce((a, o, i) => a + (o - x[i]) ** 2, 0) / x.length;
                    for (let l = this.W.length - 1; l >= 0; l--) {
                        const ain = acts[l];
                        for (let i = 0; i < this.W[l].length; i++) {
                            gb[l][i] += delta[i];
                            for (let j = 0; j < ain.length; j++) gW[l][i][j] += delta[i] * ain[j];
                        }
                        if (l > 0) {
                            const nd = new Array(ain.length).fill(0);
                            for (let j = 0; j < ain.length; j++) {
                                let sum = 0;
                                for (let i = 0; i < this.W[l].length; i++) sum += this.W[l][i][j] * delta[i];
                                nd[j] = sum * (1 - ain[j] * ain[j]);
                            }
                            delta = nd;
                        }
                    }
                }
                step++;
                for (let l = 0; l < this.W.length; l++) {
                    for (let i = 0; i < this.W[l].length; i++) {
                        const g = gb[l][i] / bs;
                        mb[l][i] = b1 * mb[l][i] + (1 - b1) * g; vb[l][i] = b2 * vb[l][i] + (1 - b2) * g * g;
                        this.b[l][i] -= lr * (mb[l][i] / (1 - b1 ** step)) / (Math.sqrt(vb[l][i] / (1 - b2 ** step)) + eps);
                        for (let j = 0; j < this.W[l][i].length; j++) {
                            const gw = gW[l][i][j] / bs;
                            mW[l][i][j] = b1 * mW[l][i][j] + (1 - b1) * gw; vW[l][i][j] = b2 * vW[l][i][j] + (1 - b2) * gw * gw;
                            this.W[l][i][j] -= lr * (mW[l][i][j] / (1 - b1 ** step)) / (Math.sqrt(vW[l][i][j] / (1 - b2 ** step)) + eps);
                        }
                    }
                }
            }
            losses.push(epLoss / idx.length);
        }
        return losses;
    }
    toJSON() { return { sizes: this.sizes, W: this.W, b: this.b, mu: this.mu, sd: this.sd }; }
    static fromJSON(o) { const m = new MLPAutoencoder(o.sizes, 1); m.W = o.W; m.b = o.b; m.mu = o.mu; m.sd = o.sd; return m; }
}

module.exports = { MLPAutoencoder };
