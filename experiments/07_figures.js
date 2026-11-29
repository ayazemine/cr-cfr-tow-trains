'use strict';

const fs = require('fs');
const { Resvg } = require('@resvg/resvg-js');
const io = require('../src/io');
const S = require('../src/stats');
const { runSim, chooseAttack } = require('../src/runner');
const { instancesFor } = require('../src/scenarios');
const { detectorSetup } = require('../src/detsetup');
const { Simulation, bodyAt } = require('../src/core/simulator');
const { getLayout } = require('../src/core/layout');

const E = io.config('experiment.json');
const FONT = 'font-family="Arial, Helvetica, sans-serif"';
const COL = { undefended: '#d62728', estop: '#ff7f0e', single_cell: '#9467bd', full_replan: '#1f77b4', crcfr_a: '#2ca02c', crcfr_c: '#17becf', crcfr_d: '#8c564b', nominal: '#7f7f7f' };
const NAME = { undefended: 'Undefended (trust telemetry)', estop: 'Detector + E-stop', single_cell: 'KF χ² + single-cell quarantine', full_replan: 'Detector + full-fleet SA replan', crcfr_a: 'CR-CFR (local repair)', crcfr_c: 'CR-CFR-C (reach-set variant)', crcfr_d: 'CR-CFR-D (quarantine + local freeze)', nominal: 'Attack-free reference' };

function save(name, svg) {
    fs.writeFileSync(io.out('figures', name + '.svg'), svg);
    const png = new Resvg(svg, { fitTo: { mode: 'zoom', value: 2 }, font: { loadSystemFonts: true } }).render().asPng();
    fs.writeFileSync(io.out('figures', name + '.png'), png);
}
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

function fig2() {
    const rows = io.readCSV(io.out('routing', 'summary.csv')).filter(r => r.attack === 'replay' && r.nAtt === 1);
    const resps = ['undefended', 'estop', 'single_cell', 'full_replan', io.readJSON(io.out('pilot', 'selection.json')).response.selected];
    const cfgs = [...new Set(rows.map(r => r.config))];
    const W = 1300, H = 760, ml = 80, mt = 70, pw = W - ml - 30, ph1 = 330, ph2 = 200, gap = 90;
    const rawMaxT = Math.max(...rows.filter(r => resps.includes(r.response)).map(r => r.ciHi));
    const maxT = Math.ceil(rawMaxT / 500) * 500;
    const yT = (v) => mt + ph1 - (v / maxT) * ph1;
    const yD = (v) => mt + ph1 + gap + ph2 - v * ph2;
    const gw = pw / cfgs.length, bw = (gw - 16) / resps.length;
    let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" ${FONT}><rect width="100%" height="100%" fill="white"/>`;
    s += `<text x="${ml}" y="28" font-size="18" font-weight="bold">Total JIT tardiness and deadlock rate under the stealthy replay attack (30 paired runs per configuration)</text>`;

    resps.forEach((r, i) => { const x = ml + i * 245; s += `<rect x="${x}" y="40" width="14" height="14" fill="${COL[r]}"/><text x="${x + 20}" y="52" font-size="13">${esc(NAME[r])}</text>`; });
    for (let k = 0; k <= 5; k++) { const v = maxT * k / 5, y = yT(v); s += `<line x1="${ml}" x2="${ml + pw}" y1="${y}" y2="${y}" stroke="#ddd"/><text x="${ml - 8}" y="${y + 4}" font-size="11" text-anchor="end">${v.toFixed(0)}</text>`; }
    for (let k = 0; k <= 4; k++) { const v = k / 4, y = yD(v); s += `<line x1="${ml}" x2="${ml + pw}" y1="${y}" y2="${y}" stroke="#ddd"/><text x="${ml - 8}" y="${y + 4}" font-size="11" text-anchor="end">${(v * 100).toFixed(0)}%</text>`; }
    s += `<text transform="translate(22,${mt + ph1 / 2}) rotate(-90)" font-size="13" text-anchor="middle">Mean total tardiness (s), 95% bootstrap CI</text>`;
    s += `<text transform="translate(22,${mt + ph1 + gap + ph2 / 2}) rotate(-90)" font-size="13" text-anchor="middle">Runs with ≥1 deadlock</text>`;
    cfgs.forEach((c, ci) => {
        const x0 = ml + ci * gw + 8;
        resps.forEach((r, ri) => {
            const row = rows.find(x => x.config === c && x.response === r);
            if (!row) return;
            const x = x0 + ri * bw;
            s += `<rect x="${x}" y="${yT(row.meanTardiness)}" width="${bw - 2}" height="${mt + ph1 - yT(row.meanTardiness)}" fill="${COL[r]}"/>`;
            s += `<line x1="${x + bw / 2 - 1}" x2="${x + bw / 2 - 1}" y1="${yT(row.ciLo)}" y2="${yT(row.ciHi)}" stroke="black"/>`;
            s += `<rect x="${x}" y="${yD(row.deadlockRate)}" width="${bw - 2}" height="${mt + ph1 + gap + ph2 - yD(row.deadlockRate)}" fill="${COL[r]}"/>`;
        });
        s += `<text x="${x0 + gw / 2 - 8}" y="${mt + ph1 + 18}" font-size="11.5" text-anchor="middle">${c}</text>`;
        s += `<text x="${x0 + gw / 2 - 8}" y="${mt + ph1 + gap + ph2 + 18}" font-size="11.5" text-anchor="middle">${c}</text>`;
    });
    s += `<line x1="${ml}" x2="${ml}" y1="${mt}" y2="${mt + ph1}" stroke="black"/><line x1="${ml}" x2="${ml + pw}" y1="${mt + ph1}" y2="${mt + ph1}" stroke="black"/>`;
    s += `<line x1="${ml}" x2="${ml}" y1="${mt + ph1 + gap}" y2="${mt + ph1 + gap + ph2}" stroke="black"/><line x1="${ml}" x2="${ml + pw}" y1="${mt + ph1 + gap + ph2}" y2="${mt + ph1 + gap + ph2}" stroke="black"/>`;
    s += '</svg>';
    save('Fig2_tardiness_deadlock', s);
}

function fig3() {
    const tr = io.readJSON(io.out('detection', 'trace.json'));
    const sel = io.readJSON(io.out('pilot', 'selection.json')).detector.selected;
    const series = [[sel, '#2ca02c', 'Proposed (' + sel + ')'], ['kf', '#1f77b4', 'Kalman χ²'], ['kflm', '#9467bd', 'KF χ² + landmark'], ['ae', '#8c564b', 'MLP autoencoder']];
    const T = Math.min(tr.series[sel].length, tr.te + 40);
    const W = 1100, H = 460, ml = 70, mt = 60, pw = W - ml - 30, ph = 320;
    const norm = (lbl, v) => Math.min(3, v / tr.thresholds[lbl]);
    const x = (t) => ml + (t / T) * pw, y = (v) => mt + ph - (v / 3) * ph;
    let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" ${FONT}><rect width="100%" height="100%" fill="white"/>`;
    s += `<text x="${ml}" y="26" font-size="17" font-weight="bold">Anomaly scores of the compromised train (${esc(tr.config)}, seed ${tr.seed}, stealthy replay attack)</text>`;
    s += `<rect x="${x(tr.ta - 1)}" y="${mt}" width="${x(tr.te) - x(tr.ta - 1)}" height="${ph}" fill="#fde0dd"/>`;
    s += `<text x="${x(tr.ta - 1) + 4}" y="${mt + 14}" font-size="12" fill="#a50f15">attack window (stall + forged telemetry)</text>`;
    s += `<line x1="${ml}" x2="${ml + pw}" y1="${y(1)}" y2="${y(1)}" stroke="#e6550d" stroke-dasharray="6,4"/><text x="${ml + pw - 4}" y="${y(1) - 5}" font-size="12" text-anchor="end" fill="#e6550d">alarm threshold (FPR ≤ ${E.fprTarget * 100}% per step)</text>`;
    for (let k = 0; k <= 3; k++) s += `<text x="${ml - 8}" y="${y(k) + 4}" font-size="11" text-anchor="end">${k}</text>`;
    for (let t = 0; t <= T; t += 10) s += `<text x="${x(t)}" y="${mt + ph + 16}" font-size="11" text-anchor="middle">${t}</text>`;
    s += `<text x="${ml + pw / 2}" y="${mt + ph + 36}" font-size="13" text-anchor="middle">time (s)</text>`;
    s += `<text transform="translate(22,${mt + ph / 2}) rotate(-90)" font-size="13" text-anchor="middle">score / threshold (clipped at 3)</text>`;
    series.forEach(([lbl, col, name], i) => {
        const pts = tr.series[lbl].slice(0, T).map((v, t) => `${x(t + 1).toFixed(1)},${y(norm(lbl, v)).toFixed(1)}`).join(' ');
        s += `<polyline points="${pts}" fill="none" stroke="${col}" stroke-width="${lbl === sel ? 2.6 : 1.6}"/>`;
        s += `<rect x="${ml + i * 205}" y="${mt + ph + 46}" width="14" height="4" fill="${col}"/><text x="${ml + i * 205 + 18}" y="${mt + ph + 52}" font-size="11.5">${esc(name)}</text>`;
    });
    const hp = tr.healthy[sel].slice(0, T).map((v, t) => `${x(t + 1).toFixed(1)},${y(norm(sel, v)).toFixed(1)}`).join(' ');
    s += `<polyline points="${hp}" fill="none" stroke="#2ca02c" stroke-width="1.2" stroke-dasharray="3,3"/>`;
    s += `<text x="${ml + 820}" y="${mt + ph + 52}" font-size="11.5">dashed: max over healthy trains</text>`;
    s += `<line x1="${ml}" x2="${ml}" y1="${mt}" y2="${mt + ph}" stroke="black"/><line x1="${ml}" x2="${ml + pw}" y1="${mt + ph}" y2="${mt + ph}" stroke="black"/></svg>`;
    save('Fig3_score_trace', s);
}

function fig4() {
    const rows = io.readCSV(io.out('ablation', 'routing_summary.csv')).filter(r => r.study === 'threshold');
    const sel = io.readJSON(io.out('pilot', 'selection.json')).response.selected;
    const mults = [...new Set(rows.map(r => r.setting))].sort((a, b) => a - b);
    const W = 940, H = 420, ml = 75, mt = 60, pw = 350, ph = 280;
    const panel = (ox, key, label, fmt, fixedMax) => {
        const maxV = fixedMax || (Math.max(...rows.map(r => r[key])) * 1.1 || 1);
        const x = (i) => ox + (i / (mults.length - 1)) * pw, y = (v) => mt + ph - (v / maxV) * ph;
        let s = `<line x1="${ox}" x2="${ox}" y1="${mt}" y2="${mt + ph}" stroke="black"/><line x1="${ox}" x2="${ox + pw}" y1="${mt + ph}" y2="${mt + ph}" stroke="black"/>`;
        for (let k = 0; k <= 4; k++) { const v = maxV * k / 4; s += `<text x="${ox - 6}" y="${y(v) + 4}" font-size="11" text-anchor="end">${fmt(v)}</text><line x1="${ox}" x2="${ox + pw}" y1="${y(v)}" y2="${y(v)}" stroke="#eee"/>`; }
        mults.forEach((m, i) => { s += `<text x="${x(i)}" y="${mt + ph + 16}" font-size="11" text-anchor="middle">${m}×</text>`; });
        s += `<text x="${ox + pw / 2}" y="${mt + ph + 36}" font-size="12" text-anchor="middle">alarm threshold (× calibrated)</text><text x="${ox + pw / 2}" y="${mt - 10}" font-size="13" text-anchor="middle" font-weight="bold">${label}</text>`;
        for (const resp of ['estop', sel]) {
            const pts = mults.map((m, i) => { const r = rows.find(z => z.setting === m && z.response === resp); return `${x(i)},${y(r[key])}`; }).join(' ');
            s += `<polyline points="${pts}" fill="none" stroke="${COL[resp]}" stroke-width="2.4"/>`;
            mults.forEach((m, i) => { const r = rows.find(z => z.setting === m && z.response === resp); s += `<circle cx="${x(i)}" cy="${y(r[key])}" r="3.5" fill="${COL[resp]}"/>`; });
        }
        return s;
    };
    let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" ${FONT}><rect width="100%" height="100%" fill="white"/>`;
    s += panel(ml, 'meanTardiness', 'Mean total tardiness (s)', v => v.toFixed(0), 9000);
    s += panel(ml + pw + 100, 'deadlockRate', 'Runs with ≥1 deadlock', v => (v * 100).toFixed(0) + '%', 0.40);
    s += `<rect x="${ml}" y="${H - 22}" width="14" height="4" fill="${COL.estop}"/><text x="${ml + 20}" y="${H - 16}" font-size="12">${esc(NAME.estop)}</text>`;
    s += `<rect x="${ml + 260}" y="${H - 22}" width="14" height="4" fill="${COL[sel]}"/><text x="${ml + 280}" y="${H - 16}" font-size="12">${esc(NAME[sel])}</text></svg>`;
    save('Fig4_threshold_sensitivity', s);
}

function fig5() {
    const rows = io.readCSV(io.out('routing', 'summary.csv')).filter(r => r.attack === 'replay' && r.nAtt === 1);
    const resps = ['single_cell', 'full_replan', io.readJSON(io.out('pilot', 'selection.json')).response.selected];
    const cfgs = [...new Set(rows.map(r => r.config))];
    const W = 900, H = 420, ml = 80, mt = 50, pw = 780, ph = 290;
    const vals = rows.filter(r => resps.includes(r.response)).map(r => Math.max(0.1, r.meanCpuMs));
    const lo = Math.log10(Math.min(...vals)) - 0.2, hi = Math.log10(Math.max(...vals)) + 0.2;
    const y = (v) => mt + ph - ((Math.log10(Math.max(0.1, v)) - lo) / (hi - lo)) * ph;
    const gw = pw / cfgs.length, bw = (gw - 12) / resps.length;
    let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" ${FONT}><rect width="100%" height="100%" fill="white"/><text x="${ml}" y="24" font-size="16" font-weight="bold">Response computation time per run (log scale)</text>`;
    for (let e = Math.ceil(lo); e <= Math.floor(hi); e++) s += `<line x1="${ml}" x2="${ml + pw}" y1="${y(10 ** e)}" y2="${y(10 ** e)}" stroke="#ddd"/><text x="${ml - 6}" y="${y(10 ** e) + 4}" font-size="11" text-anchor="end">${10 ** e} ms</text>`;
    cfgs.forEach((c, ci) => {
        resps.forEach((r, ri) => { const row = rows.find(z => z.config === c && z.response === r); const x = ml + ci * gw + 6 + ri * bw; s += `<rect x="${x}" y="${y(row.meanCpuMs)}" width="${bw - 2}" height="${mt + ph - y(row.meanCpuMs)}" fill="${COL[r]}"/>`; });
        s += `<text x="${ml + ci * gw + gw / 2}" y="${mt + ph + 16}" font-size="10.5" text-anchor="middle">${c}</text>`;
    });
    resps.forEach((r, i) => { s += `<rect x="${ml + i * 260}" y="${H - 30}" width="14" height="14" fill="${COL[r]}"/><text x="${ml + i * 260 + 20}" y="${H - 18}" font-size="12">${esc(NAME[r])}</text>`; });
    s += `<line x1="${ml}" x2="${ml}" y1="${mt}" y2="${mt + ph}" stroke="black"/><line x1="${ml}" x2="${ml + pw}" y1="${mt + ph}" y2="${mt + ph}" stroke="black"/></svg>`;
    save('Fig5_response_cpu', s);
}

function fig1() {
    const { defs, thresholds, index } = detectorSetup();
    const sel = io.readJSON(io.out('pilot', 'selection.json'));
    const di = index[sel.detector.selected];
    const cfg = { layout: 'LAY-A', K: 8, L: 3 };
    const ci = E.configs.findIndex(c => c.layout === 'LAY-A' && c.K === 8);
    const L = getLayout('LAY-A');
    let snap = null;
    const origAdd = Simulation.prototype.addWindow;
    Simulation.prototype.addWindow = function (w) {
        origAdd.call(this, w);
        if (!snap && this.attack && this.attack.label(w.owner, this.t)) {
            snap = { t: this.t, k: w.owner, Q: [...w.cells], edges: [...w.edges], trains: this.trains.map(tr => ({ id: tr.id, body: this.physBody(tr).slice(), rep: tr.lastReport ? tr.lastReport.slice() : null, status: tr.status })) };
        }
    };
    for (const { seed, inst } of instancesFor(cfg, io.seedsFor(E.mainSet, ci, 33), 30).list) {
        const att = chooseAttack('LAY-A', inst, seed, { nCand: E.attackerCandidates, params: { hClear: E.hClear } });
        runSim({ inst, layoutName: 'LAY-A', seed, attackType: 'replay', targets: att.targets, detectorDefs: defs, responseName: sel.response.selected, responseOpts: { detectorIndex: di, threshold: thresholds[di], hClear: E.hClear }, params: { hClear: E.hClear } });
        if (snap) { snap.seed = seed; break; }
    }
    Simulation.prototype.addWindow = origAdd;
    const cs = 36, ox = 30, oy = 70;
    const W = L.W * cs + 2 * ox + 260, H = L.H * cs + oy + 40;
    const px = (c) => { const [x, y] = L.xy(c); return [ox + x * cs, oy + y * cs]; };
    let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" ${FONT}><rect width="100%" height="100%" fill="white"/>`;
    s += `<text x="${ox}" y="26" font-size="17" font-weight="bold">LAY-A pixel layout and CR-CFR quarantine at the first alarm (main seed ${snap ? snap.seed : '-'}, t = ${snap ? snap.t : '-'} s)</text>`;
    s += `<text x="${ox}" y="48" font-size="12">1 pixel = 1.5 m; arteries are one-way lane pairs (→ upper, ← lower); vertical aisles are single-lane and bidirectional</text>`;
    for (const c of L.cells) {
        const [x, y] = px(c);
        const fill = L.isJunction[c] ? '#bdbdbd' : L.isArtery[c] ? '#e0e0e0' : '#f5f5dc';
        s += `<rect x="${x}" y="${y}" width="${cs - 1}" height="${cs - 1}" fill="${fill}" stroke="#999" stroke-width="0.5"/>`;
        if (L.isArtery[c] && !L.isJunction[c]) s += `<text x="${x + cs / 2}" y="${y + cs / 2 + 4}" font-size="11" text-anchor="middle" fill="#888">${L.laneDir[c] > 0 ? '→' : '←'}</text>`;
    }
    for (const c of L.landmarks) { const [x, y] = px(c); s += `<circle cx="${x + cs / 2}" cy="${y + cs / 2}" r="6" fill="none" stroke="#08519c" stroke-width="2.5"/>`; }
    for (const c of L.depots) { const [x, y] = px(c); s += `<rect x="${x + 3}" y="${y + 3}" width="${cs - 7}" height="${cs - 7}" fill="none" stroke="#000" stroke-dasharray="3,2"/>`; }
    if (snap) {
        for (const c of snap.Q) { const [x, y] = px(c); s += `<rect x="${x}" y="${y}" width="${cs - 1}" height="${cs - 1}" fill="#fb6a4a" fill-opacity="0.45"/>`; }
        for (const e of snap.edges) { const a = Math.floor(e / L.N), b = e % L.N; const [x1, y1] = px(a), [x2, y2] = px(b); const mx = (x1 + x2) / 2 + cs / 2, my = (y1 + y2) / 2 + cs / 2; s += `<text x="${mx}" y="${my + 6}" font-size="20" text-anchor="middle" fill="#a50f15" font-weight="bold">✕</text>`; }
        for (const tr of snap.trains) {
            if (tr.status === 'done' || tr.status === 'removed') continue;
            const isK = tr.id === snap.k;
            tr.body.forEach((c, i) => { if (c < 0) return; const [x, y] = px(c); s += `<rect x="${x + 5}" y="${y + 5}" width="${cs - 11}" height="${cs - 11}" rx="${i === 0 ? 8 : 2}" fill="${isK ? '#a50f15' : '#2171b5'}"/>`; if (i === 0) s += `<text x="${x + cs / 2}" y="${y + cs / 2 + 4}" font-size="11" fill="white" text-anchor="middle">${tr.id}</text>`; });
            if (isK && tr.rep) tr.rep.forEach((c, i) => { if (c < 0) return; const [x, y] = px(c); s += `<rect x="${x + 3}" y="${y + 3}" width="${cs - 7}" height="${cs - 7}" rx="${i === 0 ? 8 : 2}" fill="none" stroke="#a50f15" stroke-width="2.5" stroke-dasharray="4,3"/>`; });
        }
    }
    const lx = ox + L.W * cs + 20;
    const leg = [
        ['#2171b5', 'healthy train (tractor rounded)', 'fill'],
        ['#a50f15', 'compromised train: true position', 'fill'],
        ['#a50f15', 'compromised train: forged report', 'dash'],
        ['#fb6a4a', 'quarantine zone Q<tspan baseline-shift="sub" font-size="9">k</tspan>', 'fill-raw'],
        ['#a50f15', 'closed aisle entry (Prop. 1)', 'cross'],
        ['#08519c', 'RFID landmark reader', 'circle'],
        ['#000', 'depot gate', 'dashbox']
    ];
    leg.forEach(([c, t, k], i) => {
        const y = oy + 10 + i * 30;
        if (k === 'fill' || k === 'fill-raw') s += `<rect x="${lx}" y="${y}" width="18" height="18" fill="${c}" fill-opacity="${c === '#fb6a4a' ? 0.45 : 1}"/>`;
        if (k === 'dash') s += `<rect x="${lx}" y="${y}" width="18" height="18" fill="none" stroke="${c}" stroke-width="2.5" stroke-dasharray="4,3"/>`;
        if (k === 'cross') s += `<text x="${lx + 9}" y="${y + 15}" font-size="16" text-anchor="middle" fill="${c}" font-weight="bold">✕</text>`;
        if (k === 'circle') s += `<circle cx="${lx + 9}" cy="${y + 9}" r="6" fill="none" stroke="${c}" stroke-width="2.5"/>`;
        if (k === 'dashbox') s += `<rect x="${lx}" y="${y}" width="18" height="18" fill="none" stroke="${c}" stroke-dasharray="3,2"/>`;
        s += `<text x="${lx + 26}" y="${y + 14}" font-size="12">${k === 'fill-raw' ? t : esc(t)}</text>`;
    });
    s += '</svg>';
    save('Fig1_layout_quarantine', s);
    return snap;
}

function main() {
    const only = process.argv[2];
    const all = { fig1, fig2, fig3, fig4, fig5 };
    for (const [n, f] of Object.entries(all)) {
        if (only && only !== n) continue;
        try { f(); io.log(n, 'ok'); } catch (e) { io.log(n, 'FAILED', e.message); }
    }
}
main();
