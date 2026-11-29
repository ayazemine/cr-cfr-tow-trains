'use strict';

const { allOff } = require('./planner');

class Attack {
    constructor({ type, targets, layout, rng }) {
        this.type = type;
        this.layout = layout;
        this.rng = rng;

        this.st = new Map();
        for (const g of targets) {
            this.st.set(g.k, {
                k: g.k, ta: g.ta, stallEnd: g.ta + g.stall, te: g.ta + g.stall + g.extra,
                active: true, spoofBody: null, spoofCnt: null, delta: rng.int(2, 5), evictedAt: null
            });
        }
    }
    targets() { return [...this.st.keys()]; }
    has(k) { return this.st.has(k); }

    label(k, t) {
        const s = this.st.get(k);
        return !!s && s.active && t >= s.ta && t <= s.te;
    }
    channelActive(k, t) { return this.label(k, t); }

    labelGrace(k, t, g) {
        const s = this.st.get(k);
        return !!s && t >= s.ta && t <= s.te + g && (s.evictedAt === null || t <= s.evictedAt);
    }
    isStalled(k, t) {
        const s = this.st.get(k);
        return !!s && s.evictedAt === null && t >= s.ta && t < s.stallEnd;
    }
    evict(k, t) {
        const s = this.st.get(k);
        if (s && s.active) { s.active = false; s.evictedAt = t; }
    }

    remap(k, tr, bodyAt) {
        const s = this.st.get(k);
        if (!s || s.spoofBody === null) return;
        const n = tr.actions.length;
        for (let c = 0; c <= n; c++) {
            const b = bodyAt(tr, c);
            if (b.length === s.spoofBody.length && b.every((v, i) => v === s.spoofBody[i])) { s.spoofCnt = c; return; }
        }
        s.spoofCnt = tr.believed;
    }

    forge(k, t, ctx) {
        if (!this.channelActive(k, t)) return undefined;
        const s = this.st.get(k);
        const { tr, bodyAt } = ctx;
        const honest = bodyAt(tr, tr.p);
        const L = this.layout;
        if (this.type === 'random') {
            const head = honest[0];
            if (head < 0) return honest;
            const [x, y] = L.xy(head);
            let dx = 0, dy = 0;
            while (Math.abs(dx) + Math.abs(dy) < 2) { dx = this.rng.int(-3, 3); dy = this.rng.int(-2, 2); }
            const nx = Math.min(L.W - 1, Math.max(0, x + dx)), ny = Math.min(L.H - 1, Math.max(0, y + dy));
            return [L.id(nx, ny), ...honest.slice(1)];
        }
        if (this.type === 'temporal') {
            return bodyAt(tr, Math.max(0, tr.p - s.delta));
        }

        if (s.spoofCnt === null) s.spoofCnt = tr.p;
        const n = tr.actions.length;
        let next = Math.min(n, s.spoofCnt + 1);
        if (this.type === 'adaptive' && next > s.spoofCnt && tr.p < next) {
            const cur = bodyAt(tr, s.spoofCnt), nb = bodyAt(tr, next);
            const nh = nb[0];
            if (nh >= 0 && nh !== cur[0]) {
                if (L.landmarks.has(nh)) next = s.spoofCnt;
                else {
                    for (const oh of ctx.otherReportedHeads) {
                        if (oh >= 0 && L.manhattan(oh, nh) <= ctx.lidarRange) { next = s.spoofCnt; break; }
                    }
                }
            }
        }
        s.spoofCnt = Math.max(next, s.spoofCnt);
        const b = bodyAt(tr, s.spoofCnt);
        s.spoofBody = b;
        return allOff(b) ? null : b;
    }
}

module.exports = { Attack };
