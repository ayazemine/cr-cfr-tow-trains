'use strict';

const INF = 32767;

class Layout {
    constructor(spec) {
        this.spec = spec;
        this.name = spec.name;
        this.W = spec.W; this.H = spec.H;
        const N = (this.N = this.W * this.H);
        this.walk = new Uint8Array(N);
        this.isArtery = new Uint8Array(N);
        this.isAisle = new Uint8Array(N);
        this.isJunction = new Uint8Array(N);
        this.laneDir = new Int8Array(N);
        this.oneway = new Int8Array(N);
        for (const a of spec.arteries) {
            for (let x = a.x0; x <= a.x1; x++) {
                const c = this.id(x, a.y);
                this.walk[c] = 1; this.isArtery[c] = 1; this.laneDir[c] = a.dir;
            }
        }
        for (const s of spec.aisles) {
            for (let y = s.y0; y <= s.y1; y++) {
                const c = this.id(s.x, y);
                this.walk[c] = 1; this.isAisle[c] = 1;
                if (this.isArtery[c]) this.isJunction[c] = 1;
                else this.oneway[c] = s.oneway || 0;
            }
        }
        this.succ = Array.from({ length: N }, () => []);
        this.pred = Array.from({ length: N }, () => []);
        for (let c = 0; c < N; c++) {
            if (!this.walk[c]) continue;
            const [x, y] = this.xy(c);
            if (this.isArtery[c]) {
                const nx = x + this.laneDir[c];
                if (this.inb(nx, y)) {
                    const n = this.id(nx, y);
                    if (this.isArtery[n]) this._edge(c, n);
                }
            }
            if (this.isAisle[c]) {
                for (const dy of [-1, 1]) {
                    const ny = y + dy;
                    if (!this.inb(x, ny)) continue;
                    const n = this.id(x, ny);
                    if (!this.isAisle[n]) continue;
                    const ow = this.oneway[c] || this.oneway[n];
                    if (ow && ow !== dy) continue;
                    this._edge(c, n);
                }
            }
        }
        this.cells = [];
        for (let c = 0; c < N; c++) if (this.walk[c]) this.cells.push(c);
        this._buildSegments();
        this._buildDistances();
        this.depots = spec.depots.map(([x, y]) => this.id(x, y));
        this.stationCells = [];
        for (const seg of this.segments) for (const c of seg.cells) this.stationCells.push(c);
        this.setLandmarks(spec.landmarks ?? 8);
    }
    _edge(a, b) { this.succ[a].push(b); this.pred[b].push(a); }
    id(x, y) { return y * this.W + x; }
    xy(c) { return [c % this.W, Math.floor(c / this.W)]; }
    inb(x, y) { return x >= 0 && y >= 0 && x < this.W && y < this.H; }
    manhattan(a, b) {
        const ax = a % this.W, ay = (a - ax) / this.W, bx = b % this.W, by = (b - bx) / this.W;
        return Math.abs(ax - bx) + Math.abs(ay - by);
    }
    d(a, b) { return this.dist[a * this.N + b]; }

    _buildSegments() {
        this.segments = [];
        this.segOf = new Int32Array(this.N).fill(-1);
        const cols = [...new Set(this.spec.aisles.map(a => a.x))];
        for (const x of cols) {
            let run = [];
            const flush = (yEnd) => {
                if (run.length) {
                    const [, y0] = this.xy(run[0]);
                    const above = this.id(x, y0 - 1), below = this.id(x, yEnd);
                    const ends = [];
                    if (this.inb(x, y0 - 1) && this.isJunction[above]) ends.push(above);
                    if (this.inb(x, yEnd) && this.isJunction[below]) ends.push(below);
                    const idx = this.segments.length;
                    this.segments.push({ idx, x, cells: run.slice(), ends });
                    for (const c of run) this.segOf[c] = idx;
                }
                run = [];
            };
            for (let y = 0; y < this.H; y++) {
                const c = this.id(x, y);
                if (this.isAisle[c] && !this.isJunction[c]) run.push(c);
                else flush(y);
            }
            flush(this.H);
        }
    }

    _buildDistances() {
        const N = this.N;
        this.dist = new Int16Array(N * N).fill(INF);
        const q = new Int32Array(N);
        for (const s of this.cells) {
            const base = s * N;
            this.dist[base + s] = 0;
            let h = 0, t = 0; q[t++] = s;
            while (h < t) {
                const u = q[h++];
                const du = this.dist[base + u];
                for (const v of this.succ[u]) {
                    if (this.dist[base + v] === INF) { this.dist[base + v] = du + 1; q[t++] = v; }
                }
            }
        }
    }

    path(a, b) {
        if (this.d(a, b) >= INF) return null;
        const out = [a];
        let u = a;
        while (u !== b) {
            let best = -1;
            for (const v of this.succ[u]) if (this.d(v, b) === this.d(u, b) - 1) { best = v; break; }
            if (best < 0) return null;
            out.push(best); u = best;
        }
        return out;
    }

    setLandmarks(count) {
        const cand = new Set();
        for (const s of this.segments) for (const e of s.ends) cand.add(e);
        const cx = (this.W - 1) / 2, cy = (this.H - 1) / 2;
        const arr = [...cand].sort((a, b) => {
            const [ax, ay] = this.xy(a), [bx, by] = this.xy(b);
            const da = Math.abs(ax - cx) + Math.abs(ay - cy), db = Math.abs(bx - cx) + Math.abs(by - cy);
            return da - db || a - b;
        });
        this.landmarkCandidates = arr;
        this.landmarks = new Set(arr.slice(0, Math.min(count, arr.length)));
        this.landmarkCount = this.landmarks.size;
    }

    lidarScan(c, r) {
        const out = [];
        const [x, y] = this.xy(c);
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            for (let k = 1; k <= r; k++) {
                const nx = x + dx * k, ny = y + dy * k;
                if (!this.inb(nx, ny)) break;
                const n = this.id(nx, ny);
                if (!this.walk[n]) break;
                out.push(n);
            }
        }
        return out;
    }

    neighbors4(c) {
        const [x, y] = this.xy(c);
        const out = [];
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const nx = x + dx, ny = y + dy;
            if (this.inb(nx, ny) && this.walk[this.id(nx, ny)]) out.push(this.id(nx, ny));
        }
        return out;
    }
}

function lanePair(yUpper, x0, x1) {
    return [{ y: yUpper, dir: +1, x0, x1 }, { y: yUpper + 1, dir: -1, x0, x1 }];
}

const LAYOUT_SPECS = {
    'LAY-A': {
        name: 'LAY-A', W: 24, H: 16,
        arteries: [...lanePair(1, 1, 22), ...lanePair(7, 1, 22), ...lanePair(13, 1, 22)],
        aisles: [1, 6, 11, 16, 22].map(x => ({ x, y0: 1, y1: 14 })),
        depots: [[3, 1], [20, 2], [3, 13], [20, 14]],
        landmarks: 8
    },
    'LAY-B': {
        name: 'LAY-B', W: 32, H: 20,
        arteries: [...lanePair(1, 1, 30), ...lanePair(9, 1, 30), ...lanePair(17, 1, 30)],
        aisles: [1, 6, 11, 16, 21, 26, 30].map(x => ({ x, y0: 1, y1: 18 })),
        depots: [[3, 1], [28, 2], [3, 17], [28, 18], [14, 9]],
        landmarks: 10
    },
    'LAY-C': {
        name: 'LAY-C', W: 28, H: 18,
        arteries: [...lanePair(1, 1, 26), ...lanePair(7, 1, 26), ...lanePair(15, 1, 26)],
        aisles: [
            { x: 1, y0: 1, y1: 16 }, { x: 5, y0: 1, y1: 8 }, { x: 10, y0: 1, y1: 16 },
            { x: 14, y0: 7, y1: 16 }, { x: 19, y0: 1, y1: 16 }, { x: 23, y0: 7, y1: 16, oneway: +1 },
            { x: 26, y0: 1, y1: 16 }
        ],
        depots: [[3, 1], [24, 2], [3, 15], [24, 16]],
        landmarks: 8
    }
};

const _cache = new Map();
function getLayout(name, landmarks) {
    const key = `${name}|${landmarks ?? 'def'}`;
    if (!_cache.has(key)) {
        const spec = { ...LAYOUT_SPECS[name] };
        if (landmarks !== undefined) spec.landmarks = landmarks;
        _cache.set(key, new Layout(spec));
    }
    return _cache.get(key);
}

module.exports = { Layout, LAYOUT_SPECS, getLayout, INF };
