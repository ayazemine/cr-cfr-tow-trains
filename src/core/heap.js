'use strict';

class MinHeap {
    constructor() { this.k = []; this.v = []; }
    get size() { return this.k.length; }
    push(key, val) {
        const k = this.k, v = this.v;
        let i = k.length;
        k.push(key); v.push(val);
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (k[p] <= key) break;
            k[i] = k[p]; v[i] = v[p];
            i = p;
        }
        k[i] = key; v[i] = val;
    }
    pop() {
        const k = this.k, v = this.v;
        const top = v[0];
        const lk = k.pop(), lv = v.pop();
        const n = k.length;
        if (n > 0) {
            let i = 0;
            while (true) {
                let c = 2 * i + 1;
                if (c >= n) break;
                if (c + 1 < n && k[c + 1] < k[c]) c++;
                if (k[c] >= lk) break;
                k[i] = k[c]; v[i] = v[c];
                i = c;
            }
            k[i] = lk; v[i] = lv;
        }
        return top;
    }
}
module.exports = { MinHeap };
