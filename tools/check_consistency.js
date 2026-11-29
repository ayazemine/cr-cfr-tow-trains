'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const assert = require('node:assert');
const io = require('../src/io');

const K = io.readJSON(io.out('key_numbers.json'));

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };

const seeds = io.config('seeds.json');
ok(seeds.calibration.to < seeds.pilot.from, 'calibration and pilot seeds disjoint');
ok(seeds.pilot.to < seeds.main.from, 'pilot and main seeds disjoint');
ok(seeds.main.to < seeds.main2.from, 'main and main2 seeds disjoint');

const sum = io.readCSV(io.out('routing', 'summary.csv'));
const cfgs = [...new Set(sum.map(r => r.config))];
for (const c of cfgs) {
    const nom = sum.find(r => r.config === c && r.attack === 'none');
    ok(nom, `nominal row for ${c}`);
    for (const r of sum.filter(x => x.config === c && x.attack !== 'none')) {
        ok(r.meanTardiness > nom.meanTardiness, `${c} ${r.attack} ${r.response}: ${r.meanTardiness} > nominal ${nom.meanTardiness}`);
    }
}

for (let t = 2; t <= 10; t++) {
    const tableFiles = fs.readdirSync(io.out('tables')).filter(f => f.startsWith(`table${t}_`) && f.endsWith('.tex'));
    ok(tableFiles.length === 1, `Table ${t} LaTeX output exists`);
}
ok(K.detection['replay|propA'].detRate > 0.9, 'Replay detection rate > 90%');
ok(K.routingReductions.vsUndefended > 60, 'Tardiness reduction vs undefended > 60%');

for (const fig of ['Fig0_CR_CFR_Methodology', 'Fig1_layout_quarantine', 'Fig2_tardiness_deadlock', 'Fig3_score_trace', 'Fig4_threshold_sensitivity', 'Fig5_response_cpu']) {
    for (const ext of ['.png', '.svg']) {
        const p = io.out('figures', fig + ext);
        ok(fs.existsSync(p) && fs.statSync(p).size > 1000, `${fig}${ext} exists and > 1 KB`);
    }
}

function walk(dir, list = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (['node_modules', 'archive_v1', '_debug_main1', '.git'].includes(e.name)) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, list);
        else list.push(full);
    }
    return list;
}
const files = walk(io.ROOT).map(f => {
    const rel = path.relative(io.ROOT, f).replace(/\\/g, '/');
    const buf = fs.readFileSync(f);
    return { path: rel, bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex') };
});
io.writeJSON(io.out('manifest.json'), { createdAt: new Date().toISOString(), node: process.version, checksPassed: checks, files });
io.log(`consistency check passed: ${checks} assertions verified; manifest written (${files.length} files)`);
