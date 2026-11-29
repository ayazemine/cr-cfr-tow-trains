'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'results_v2');

function ensureDir(d) { fs.mkdirSync(d, { recursive: true }); return d; }
function out(...p) { const f = path.join(OUT, ...p); ensureDir(path.dirname(f)); return f; }
function writeJSON(file, obj) { fs.writeFileSync(file, JSON.stringify(obj, null, 2)); }
function readJSON(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function csvEscape(v) {
    if (v === null || v === undefined) return '';
    const s = typeof v === 'number' ? (Number.isInteger(v) ? String(v) : v.toFixed(6)) : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function writeCSV(file, rows, cols) {
    cols = cols || (rows.length ? Object.keys(rows[0]) : []);
    const lines = [cols.join(',')].concat(rows.map(r => cols.map(c => csvEscape(r[c])).join(',')));
    fs.writeFileSync(file, lines.join('\n') + '\n');
}
function readCSV(file) {
    const txt = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
    const cols = txt[0].split(',');
    return txt.slice(1).map(line => {
        const vals = []; let cur = '', q = false;
        for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
            else if (ch === '"') q = true; else if (ch === ',') { vals.push(cur); cur = ''; } else cur += ch;
        }
        vals.push(cur);
        const o = {};
        cols.forEach((c, i) => { const v = vals[i]; o[c] = v !== '' && !isNaN(Number(v)) ? Number(v) : v; });
        return o;
    });
}
function config(name) { return readJSON(path.join(ROOT, 'config', name)); }
function seedsFor(set, cfgIndex, n) {
    const s = config('seeds.json')[set];
    const stride = set === 'calibration' ? 20 : set === 'pilot' ? 30 : 33;
    const arr = [];
    for (let i = 0; arr.length < n && i < stride; i++) {
        const v = s.from + cfgIndex * stride + i;
        if (v > s.to) break;
        arr.push(v);
    }
    return arr;
}
function log(...a) { console.log(new Date().toISOString().slice(11, 19), ...a); }

module.exports = { ROOT, OUT, ensureDir, out, writeJSON, readJSON, writeCSV, readCSV, config, seedsFor, log };
