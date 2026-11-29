'use strict';

const fs = require('fs');
const { Resvg } = require('@resvg/resvg-js');
const io = require('../src/io');

const W = 1420;
const H = 864;
const FONT = 'Arial, Helvetica, sans-serif';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const fmt = (s) => esc(s).replace(/_([a-zA-Z0-9]+(?:-(?:mis|abs|conf))?)/g, '<tspan dy="2.5" font-size="74%">$1</tspan><tspan dy="-2.5">&#8203;</tspan>');

function drawTrain(cells, opts) {
    const { fill, stroke, dash, label, dir, wagonCount } = opts;
    let out = '';
    const dashAttr = dash ? `stroke-dasharray="${dash}"` : '';
    const fillOp = opts.fillOpacity != null ? opts.fillOpacity : 1;

    for (let i = 0; i < cells.length - 1; i++) {
        const a = cells[i], b = cells[i + 1];
        out += `<line x1="${a.cx}" y1="${a.cy}" x2="${b.cx}" y2="${b.cy}" stroke="${stroke}" stroke-width="3.2" ${dashAttr}/>`;
    }

    for (let i = cells.length - 1; i >= 0; i--) {
        const c = cells[i];
        const isTractor = i === 0;
        const rx = isTractor ? 7 : 3;
        const w = isTractor ? 24 : 21;
        const h = isTractor ? 24 : 21;
        out += `<rect x="${c.cx - w / 2}" y="${c.cy - h / 2}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" fill-opacity="${fillOp}" stroke="${stroke}" stroke-width="${isTractor ? 2.2 : 1.7}" ${dashAttr}/>`;
        if (isTractor) {

            if (dir === 'up') {
                out += `<line x1="${c.cx - 6}" y1="${c.cy - h / 2 + 3.5}" x2="${c.cx + 6}" y2="${c.cy - h / 2 + 3.5}" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round"/>`;
            } else if (dir === 'right') {
                out += `<line x1="${c.cx + w / 2 - 3.5}" y1="${c.cy - 6}" x2="${c.cx + w / 2 - 3.5}" y2="${c.cy + 6}" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round"/>`;
            } else if (dir === 'left') {
                out += `<line x1="${c.cx - w / 2 + 3.5}" y1="${c.cy - 6}" x2="${c.cx - w / 2 + 3.5}" y2="${c.cy + 6}" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round"/>`;
            } else if (dir === 'down') {
                out += `<line x1="${c.cx - 6}" y1="${c.cy + h / 2 - 3.5}" x2="${c.cx + 6}" y2="${c.cy + h / 2 - 3.5}" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round"/>`;
            }
            if (label) {
                out += `<text x="${c.cx}" y="${c.cy + 4}" font-size="10.5" font-weight="bold" fill="${opts.labelColor || '#ffffff'}" text-anchor="middle">${label}</text>`;
            }
        }
    }
    return out;
}

function buildShopFloorSchematic() {

    const gx = 56, gy = 136, cell = 34;
    const cols = 11, rows = 11;
    const cx = (c) => gx + c * cell + cell / 2;
    const cy = (r) => gy + r * cell + cell / 2;

    const isArtery = (r) => r === 1 || r === 2 || r === 8 || r === 9;
    const isAisle = (c, r) => (c === 2 || c === 5 || c === 8) && r >= 3 && r <= 7;
    const isJunc = (c, r) => (c === 2 || c === 5 || c === 8) && isArtery(r);
    const isWalk = (c, r) => isArtery(r) || isAisle(c, r);

    const qCells = new Set([
        '5,7', '5,6', '5,5', '5,4', '5,3',
        '5,8', '4,8', '6,8'
    ]);

    let s = '';

    s += `<rect x="${gx - 10}" y="${gy - 10}" width="${cols * cell + 20}" height="${rows * cell + 20}" rx="8" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1.2"/>`;

    const racks = [
        { c: 0, r: 3, w: 2, h: 5, txt: 'Supermarket', ty: 0.5 },
        { c: 3, r: 3, w: 2, h: 5, txt: 'Line-Side', ty: 0.2 },
        { c: 6, r: 3, w: 2, h: 5, txt: 'Workstations', ty: 0.78 },
        { c: 9, r: 3, w: 2, h: 5, txt: 'Buffers', ty: 0.5 }
    ];
    for (const rk of racks) {
        const rx = gx + rk.c * cell + 4;
        const ry = gy + rk.r * cell + 4;
        const rw = rk.w * cell - 8;
        const rh = rk.h * cell - 8;
        s += `<rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" rx="5" fill="#e2e8f0" stroke="#94a3b8" stroke-width="1" stroke-dasharray="3,2"/>`;
        s += `<text x="${rx + rw / 2}" y="${ry + rh * rk.ty + 3}" font-size="9.2" font-weight="bold" fill="#475569" text-anchor="middle">${rk.txt}</text>`;
    }

    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            if (!isWalk(c, r)) continue;
            const x = gx + c * cell;
            const y = gy + r * cell;
            const key = `${c},${r}`;
            let fill = '#f1f5f9';
            if (isJunc(c, r)) fill = '#dbe4ee';
            else if (isAisle(c, r)) fill = '#fefce8';
            if (qCells.has(key)) fill = '#fecaca';

            s += `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" fill="${fill}" stroke="#cbd5e1" stroke-width="0.9"/>`;

            if (isArtery(r) && !isJunc(c, r)) {
                const arrow = (r === 1 || r === 8) ? '→' : '←';
                s += `<text x="${cx(c)}" y="${cy(r) + 3.5}" font-size="11" fill="#94a3b8" text-anchor="middle">${arrow}</text>`;
            }
        }
    }

    s += `<rect x="${gx + 5 * cell - 2}" y="${gy + 3 * cell - 2}" width="${cell + 4}" height="${5 * cell + 4}" rx="4" fill="none" stroke="#dc2626" stroke-width="1.8" stroke-dasharray="5,3"/>`;

    const lx = cx(5), ly = cy(2);
    s += `<polygon points="${lx},${ly + 10} ${lx - 15},${cy(5) - 6} ${lx + 15},${cy(5) - 6}" fill="#10b981" fill-opacity="0.22" stroke="#059669" stroke-width="1.2" stroke-dasharray="3,2"/>`;

    s += `<circle cx="${cx(5)}" cy="${cy(5) - 11}" r="5.5" fill="none" stroke="#059669" stroke-width="2"/>`;
    s += `<circle cx="${cx(5)}" cy="${cy(5) - 11}" r="2.2" fill="#059669"/>`;

    const rfids = [[2, 2], [5, 2], [5, 8], [8, 2]];
    for (const [rc, rr] of rfids) {
        s += `<circle cx="${cx(rc)}" cy="${cy(rr)}" r="12.5" fill="none" stroke="#1d4ed8" stroke-width="2.6"/>`;
        s += `<circle cx="${cx(rc)}" cy="${cy(rr)}" r="15.5" fill="none" stroke="#3b82f6" stroke-width="0.9" stroke-dasharray="2,2"/>`;
    }

    s += drawTrain(
        [{ cx: cx(5), cy: cy(5) }, { cx: cx(5), cy: cy(6) }, { cx: cx(5), cy: cy(7) }],
        { fill: '#b91c1c', stroke: '#7f1d1d', dir: 'up', label: 'k' }
    );

    s += drawTrain(
        [{ cx: cx(5), cy: cy(3) }, { cx: cx(5), cy: cy(4) }],
        { fill: '#fee2e2', fillOpacity: 0.65, stroke: '#dc2626', dash: '4,2', dir: 'up', label: 'k̃', labelColor: '#991b1b' }
    );

    s += `<path d="M ${cx(5) + 13} ${cy(5)} L ${cx(5) + 22} ${cy(5)} Q ${cx(5) + 26} ${cy(5)} ${cx(5) + 26} ${cy(5) - 4} L ${cx(5) + 26} ${cy(3) + 4} Q ${cx(5) + 26} ${cy(3)} ${cx(5) + 22} ${cy(3)} L ${cx(5) + 20} ${cy(3)}" fill="none" stroke="#dc2626" stroke-width="1.8" stroke-dasharray="3,2" marker-end="url(#arrRed)"/>`;

    s += drawTrain(
        [{ cx: cx(5), cy: cy(2) }, { cx: cx(6), cy: cy(2) }, { cx: cx(7), cy: cy(2) }],
        { fill: '#1d4ed8', stroke: '#1e3a8a', dir: 'left', label: 'm' }
    );

    s += drawTrain(
        [{ cx: cx(2), cy: cy(8) }, { cx: cx(1), cy: cy(8) }, { cx: cx(0), cy: cy(8) }],
        { fill: '#0f766e', stroke: '#134e4a', dir: 'right', label: 'j' }
    );

    const jx0 = cx(2) + 15, jy0 = cy(8) + 4, jxTurn = cx(8), jyEnd = cy(4) + 14;
    s += `<path d="M ${jx0} ${jy0} L ${jxTurn - 20} ${jy0} Q ${jxTurn} ${jy0} ${jxTurn} ${jy0 - 20} L ${jxTurn} ${jyEnd}" fill="none" stroke="#16a34a" stroke-width="2.4" stroke-dasharray="6,3" marker-end="url(#arrGreen)"/>`;

    const drawX = (x, y) => {
        return `<circle cx="${x}" cy="${y}" r="8" fill="#ffffff" stroke="#dc2626" stroke-width="1.5"/>` +
               `<line x1="${x - 4.2}" y1="${y - 4.2}" x2="${x + 4.2}" y2="${y + 4.2}" stroke="#dc2626" stroke-width="2.2" stroke-linecap="round"/>` +
               `<line x1="${x + 4.2}" y1="${y - 4.2}" x2="${x - 4.2}" y2="${y + 4.2}" stroke="#dc2626" stroke-width="2.2" stroke-linecap="round"/>`;
    };
    s += drawX(cx(5), gy + 3 * cell);
    s += drawX(cx(5), gy + 8 * cell - 2);

    s += `<rect x="${gx}" y="${gy + 2}" width="136" height="20" rx="4" fill="#ffffff" stroke="#cbd5e1" stroke-width="1"/>`;
    s += `<text x="${gx + 68}" y="${gy + 15.5}" font-size="9.5" font-weight="bold" fill="#334155" text-anchor="middle">1 pixel = 1.5 m | Δt = 1 s</text>`;

    s += `<rect x="${gx + 6 * cell + 4}" y="${gy + 2}" width="158" height="20" rx="4" fill="#ecfdf5" stroke="#10b981" stroke-width="1"/>`;
    s += `<text x="${gx + 6 * cell + 83}" y="${gy + 15.5}" font-size="9.5" font-weight="bold" fill="#065f46" text-anchor="middle">2D LiDAR Scan (d = 3 px)</text>`;

    s += `<rect x="${gx + 6 * cell + 4}" y="${gy + 3 * cell + 10}" width="60" height="36" rx="4" fill="#fef2f2" stroke="#ef4444" stroke-width="1"/>`;
    s += `<text x="${gx + 6 * cell + 34}" y="${gy + 3 * cell + 22}" font-size="8.4" font-weight="bold" fill="#991b1b" text-anchor="middle">${fmt('Forged s̃_k')}</text>`;
    s += `<text x="${gx + 6 * cell + 34}" y="${gy + 3 * cell + 33}" font-size="7.6" fill="#b91c1c" text-anchor="middle">Schedule</text>`;
    s += `<text x="${gx + 6 * cell + 34}" y="${gy + 3 * cell + 42}" font-size="7.6" fill="#b91c1c" text-anchor="middle">Replay FDI</text>`;

    s += `<rect x="${gx + 3 * cell + 4}" y="${gy + 5 * cell + 6}" width="60" height="38" rx="4" fill="#fff1f2" stroke="#9f1239" stroke-width="1"/>`;
    s += `<text x="${gx + 3 * cell + 34}" y="${gy + 5 * cell + 18}" font-size="8.4" font-weight="bold" fill="#881337" text-anchor="middle">Physical</text>`;
    s += `<text x="${gx + 3 * cell + 34}" y="${gy + 5 * cell + 29}" font-size="8.4" font-weight="bold" fill="#881337" text-anchor="middle">${fmt('Stall s_k')}</text>`;
    s += `<text x="${gx + 3 * cell + 34}" y="${gy + 5 * cell + 40}" font-size="7.6" fill="#9f1239" text-anchor="middle">${fmt('(L_k = 3 px)')}</text>`;

    s += `<rect x="${gx + 6 * cell + 2}" y="${gy + 10 * cell + 4}" width="166" height="20" rx="4" fill="#f0fdf4" stroke="#16a34a" stroke-width="1"/>`;
    s += `<text x="${gx + 6 * cell + 85}" y="${gy + 10 * cell + 17.5}" font-size="9.2" font-weight="bold" fill="#166534" text-anchor="middle">Local-Repair A* Detour (Train j)</text>`;

    s += `<rect x="${gx}" y="${gy + 10 * cell + 4}" width="174" height="20" rx="4" fill="#fef2f2" stroke="#dc2626" stroke-width="1"/>`;
    s += `<text x="${gx + 87}" y="${gy + 10 * cell + 17.5}" font-size="9.2" font-weight="bold" fill="#991b1b" text-anchor="middle">${fmt('✕ Closed Entry Edges E_in(C_s)')}</text>`;

    const ly0 = 552;
    s += `<rect x="40" y="${ly0}" width="406" height="146" rx="7" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.1"/>`;
    s += `<text x="54" y="${ly0 + 18}" font-size="10.5" font-weight="bold" fill="#1e293b">Shop-Floor Schematic Legend (Non-Reversible Narrow Aisles)</text>`;
    s += `<line x1="52" y1="${ly0 + 25}" x2="434" y2="${ly0 + 25}" stroke="#e2e8f0" stroke-width="1"/>`;

    const items = [
        { col: 0, row: 0, type: 'solidRed', text: 'Compromised tow train k (true stall)' },
        { col: 1, row: 0, type: 'dashRed', text: 'Forged telemetry report s̃_k(t)' },
        { col: 0, row: 1, type: 'blue', text: 'Healthy witness train m (2D LiDAR)' },
        { col: 1, row: 1, type: 'teal', text: 'Rerouted healthy train j (Space-Time A*)' },
        { col: 0, row: 2, type: 'quar', text: 'Multi-wagon quarantine zone Q_k' },
        { col: 1, row: 2, type: 'rfid', text: 'Passive RFID landmark reader (P_LM)' },
        { col: 0, row: 3, type: 'lidar', text: 'Anonymous neighbor LiDAR scan ray' },
        { col: 1, row: 3, type: 'xclose', text: 'Entry-edge closure E_in (Prop. 1)' }
    ];

    for (const it of items) {
        const ix = 54 + it.col * 198;
        const iy = ly0 + 42 + it.row * 26;
        if (it.type === 'solidRed') {
            s += `<rect x="${ix}" y="${iy - 9}" width="14" height="14" rx="3" fill="#b91c1c" stroke="#7f1d1d" stroke-width="1.2"/>`;
        } else if (it.type === 'dashRed') {
            s += `<rect x="${ix}" y="${iy - 9}" width="14" height="14" rx="3" fill="#fee2e2" stroke="#dc2626" stroke-width="1.4" stroke-dasharray="3,2"/>`;
        } else if (it.type === 'blue') {
            s += `<rect x="${ix}" y="${iy - 9}" width="14" height="14" rx="3" fill="#1d4ed8" stroke="#1e3a8a" stroke-width="1.2"/>`;
        } else if (it.type === 'teal') {
            s += `<rect x="${ix}" y="${iy - 9}" width="14" height="14" rx="3" fill="#0f766e" stroke="#134e4a" stroke-width="1.2"/>`;
        } else if (it.type === 'quar') {
            s += `<rect x="${ix}" y="${iy - 9}" width="14" height="14" rx="2" fill="#fecaca" stroke="#dc2626" stroke-width="1.2" stroke-dasharray="3,2"/>`;
        } else if (it.type === 'rfid') {
            s += `<circle cx="${ix + 7}" cy="${iy - 2}" r="6.5" fill="none" stroke="#1d4ed8" stroke-width="2.2"/>`;
        } else if (it.type === 'lidar') {
            s += `<polygon points="${ix + 7},${iy - 9} ${ix},${iy + 5} ${ix + 14},${iy + 5}" fill="#10b981" fill-opacity="0.35" stroke="#059669" stroke-width="1.1"/>`;
        } else if (it.type === 'xclose') {
            s += `<circle cx="${ix + 7}" cy="${iy - 2}" r="6.5" fill="#ffffff" stroke="#dc2626" stroke-width="1.2"/>`;
            s += `<line x1="${ix + 3.5}" y1="${iy - 5.5}" x2="${ix + 10.5}" y2="${iy + 1.5}" stroke="#dc2626" stroke-width="1.8"/>`;
            s += `<line x1="${ix + 10.5}" y1="${iy - 5.5}" x2="${ix + 3.5}" y2="${iy + 1.5}" stroke="#dc2626" stroke-width="1.8"/>`;
        }
        s += `<text x="${ix + 21}" y="${iy + 2}" font-size="9.5" fill="#334155">${fmt(it.text)}</text>`;
    }

    return s;
}

function buildStageCard(x, y, w, h, title, titleFill, borderCol, bodyBg) {
    let s = '';
    s += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="${bodyBg}" stroke="${borderCol}" stroke-width="1.6"/>`;
    s += `<path d="M ${x + 10} ${y} L ${x + w - 10} ${y} Q ${x + w} ${y} ${x + w} ${y + 10} L ${x + w} ${y + 30} L ${x} ${y + 30} L ${x} ${y + 10} Q ${x} ${y} ${x + 10} ${y} Z" fill="${titleFill}"/>`;
    s += `<text x="${x + 14}" y="${y + 20}" font-size="12.5" font-weight="bold" fill="#ffffff">${fmt(title)}</text>`;
    return s;
}

function buildSubBox(x, y, w, h, header, lines, opts = {}) {
    const bg = opts.bg || '#ffffff';
    const border = opts.border || '#cbd5e1';
    const hCol = opts.headerColor || '#0f172a';
    let s = '';
    s += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="7" fill="${bg}" stroke="${border}" stroke-width="1.2"/>`;
    s += `<text x="${x + 10}" y="${y + 18}" font-size="10.8" font-weight="bold" fill="${hCol}">${fmt(header)}</text>`;
    s += `<line x1="${x + 8}" y1="${y + 24}" x2="${x + w - 8}" y2="${y + 24}" stroke="#e2e8f0" stroke-width="1"/>`;
    lines.forEach((ln, idx) => {
        const isBold = ln.startsWith('**');
        const txt = isBold ? ln.slice(2) : ln;
        s += `<text x="${x + 10}" y="${y + 40 + idx * 16}" font-size="9.7" ${isBold ? 'font-weight="bold"' : ''} fill="${opts.textColor || '#334155'}">${fmt(txt)}</text>`;
    });
    return s;
}

function generateSvg() {
    let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${FONT}">`;

    s += `<defs>
        <marker id="arrDark" viewBox="0 0 10 10" refX="2.2" refY="5" markerWidth="9.5" markerHeight="9.5" markerUnits="userSpaceOnUse" orient="auto">
            <path d="M 0 1.2 L 10 5 L 0 8.8 L 2.2 5 Z" fill="#334155"/>
        </marker>
        <marker id="arrBlue" viewBox="0 0 10 10" refX="2.2" refY="5" markerWidth="9.5" markerHeight="9.5" markerUnits="userSpaceOnUse" orient="auto">
            <path d="M 0 1.2 L 10 5 L 0 8.8 L 2.2 5 Z" fill="#1d4ed8"/>
        </marker>
        <marker id="arrRed" viewBox="0 0 10 10" refX="2.2" refY="5" markerWidth="9.5" markerHeight="9.5" markerUnits="userSpaceOnUse" orient="auto">
            <path d="M 0 1.2 L 10 5 L 0 8.8 L 2.2 5 Z" fill="#dc2626"/>
        </marker>
        <marker id="arrGreen" viewBox="0 0 10 10" refX="2.2" refY="5" markerWidth="9.5" markerHeight="9.5" markerUnits="userSpaceOnUse" orient="auto">
            <path d="M 0 1.2 L 10 5 L 0 8.8 L 2.2 5 Z" fill="#16a34a"/>
        </marker>
        <marker id="arrAmber" viewBox="0 0 10 10" refX="2.2" refY="5" markerWidth="9.5" markerHeight="9.5" markerUnits="userSpaceOnUse" orient="auto">
            <path d="M 0 1.2 L 10 5 L 0 8.8 L 2.2 5 Z" fill="#c2410c"/>
        </marker>
    </defs>`;

    s += `<rect width="100%" height="100%" fill="#ffffff"/>`;

    s += `<rect x="24" y="14" width="${W - 48}" height="52" rx="8" fill="#0f172a"/>`;
    s += `<text x="${W / 2}" y="37" font-size="16.5" font-weight="bold" fill="#ffffff" text-anchor="middle">Overall Methodology of the Cyber-Resilient Conflict-Free Routing (CR-CFR) Framework</text>`;
    s += `<text x="${W / 2}" y="55" font-size="11" fill="#cbd5e1" text-anchor="middle">Closed-Loop Out-of-Band Anomaly Detection, FMS Belief Rollback, Entry-Closed Multi-Wagon Quarantine, and Local-Repair Routing</text>`;

    s += buildStageCard(24, 78, 438, 640, 'Physical & Cyber Shop-Floor Layer (Pixel Grid)', '#334155', '#64748b', '#f8fafc');
    s += buildShopFloorSchematic();

    const rx = 496, rw = 900;

    s += buildStageCard(rx, 78, rw, 184, 'Stage 1: Leakage-Free Observation & Multi-Modal Anomaly Detection', '#1e40af', '#3b82f6', '#eff6ff');

    s += buildSubBox(rx + 14, 118, 248, 132, '1A. Frozen Observation Layer', [
        '• Wireless telemetry: s̃_k(t) (loss/glitch)',
        '• FMS belief p̂_k(t) & plan A_k',
        '• Out-of-band RFID hits at P_LM',
        '• Neighbor 2D LiDAR scans (S_m, O_m)',
        '**Invariant: Zero ground-truth leakage'
    ], { border: '#93c5fd', headerColor: '#1e3a8a' });

    s += buildSubBox(rx + 286, 118, 290, 132, '1B. Physical Consistency Indicators', [
        '• Glitch gate g_k(t) & kinematics e_kin',
        '• RFID spatial mismatch e_rfid-mis',
        '• Missing expected RFID hit e_rfid-abs',
        '• LiDAR phantom absence e_lid-abs',
        '**• Backward obstruction attrib. e_unexp'
    ], { border: '#93c5fd', headerColor: '#1e3a8a' });

    s += buildSubBox(rx + 600, 118, 286, 132, '1C. EWMA Fusion (propA) / LLR (propB)', [
        '• Residual fusion: u_k = w_kin r_kin + w_spat r_spat',
        '• EWMA smoothing + persistence boost z_k(t)',
        '• Calibrated threshold τ_th (FPR ≤ 0.2%)',
        '**Decision: z_k(t) > τ_th  →  Alarm (t_det)',
        '  (No alarm → continue nominal ADG)'
    ], { bg: '#ffffff', border: '#2563eb', headerColor: '#1d4ed8' });

    s += `<line x1="${rx + 263}" y1="184" x2="${rx + 277}" y2="184" stroke="#1d4ed8" stroke-width="2" marker-end="url(#arrBlue)"/>`;
    s += `<line x1="${rx + 577}" y1="184" x2="${rx + 591}" y2="184" stroke="#1d4ed8" stroke-width="2" marker-end="url(#arrBlue)"/>`;

    s += buildStageCard(rx, 304, rw, 184, 'Stage 2: FMS Belief Rollback & Entry-Closed Multi-Wagon Quarantine', '#b45309', '#f59e0b', '#fffbeb');

    s += buildSubBox(rx + 14, 344, 266, 132, '2A. Hold & FMS Belief Rollback', [
        '• Hold suspect train k for H_clear = 30 s',
        '**• Roll back belief: p̂_k ← min(p̂_k, v_k)',
        '• Revoke premature ADG lock releases',
        '• Authenticated poll of healthy fleet',
        '• Prepend unexecuted prefix (zero teleport)'
    ], { border: '#fcd34d', headerColor: '#92400e' });

    s += buildSubBox(rx + 304, 344, 278, 132, '2B. Multi-Wagon Quarantine Q_k', [
        '• Enclose union of L_k-wagon bodies b_k(i)',
        '  across verified-to-believed span [v_k, p̂_k]',
        '• Add last reported footprint s̃_k(t_det)',
        '• Expand by 1-hop walkable BFS (Variant A)',
        '**• Exclude cells occupied by healthy trains'
    ], { border: '#fcd34d', headerColor: '#92400e' });

    s += buildSubBox(rx + 606, 344, 280, 132, '2C. Aisle Entry Closure (Prop. 1)', [
        '• Identify aisle segments C_s touched by Q_k',
        '**• Block directed entry edges E_in(C_s)',
        '• Blocks external opposing entry after t_det',
        '• Keeps horizontal main arteries open',
        '• Lets ahead same-direction trains drain'
    ], { bg: '#ffffff', border: '#d97706', headerColor: '#9a3412' });

    s += `<line x1="${rx + 281}" y1="410" x2="${rx + 295}" y2="410" stroke="#c2410c" stroke-width="2" marker-end="url(#arrAmber)"/>`;
    s += `<line x1="${rx + 583}" y1="410" x2="${rx + 597}" y2="410" stroke="#c2410c" stroke-width="2" marker-end="url(#arrAmber)"/>`;

    s += buildStageCard(rx, 530, rw, 188, 'Stage 3: Local-Repair Space-Time A*, DP Re-Timing & ADG Execution', '#15803d', '#22c55e', '#f0fdf4');

    s += buildSubBox(rx + 14, 570, 248, 134, '3A. Fleet Partition & Ordering', [
        '• Non-quarantined fleet K_free = K \\ K_quar',
        '• Topological route-precedence sort',
        '• Lookahead horizon H_aff = 40 s:',
        '  - Affected K_aff (intersects Q_k / E_in)',
        '  - Unaffected K_free \\ K_aff (disjoint)'
    ], { border: '#86efac', headerColor: '#166534' });

    s += buildSubBox(rx + 286, 570, 290, 62, '3B-1. Affected Trains (K_aff): Space-Time A*', [
        '• Full L_k-wagon A* + non-reversibility O(E log E)'
    ], { bg: '#ffffff', border: '#16a34a', headerColor: '#166534' });

    s += buildSubBox(rx + 286, 642, 290, 62, '3B-2. Unaffected Trains: DP Re-Timing', [
        '• Fixed path DP wait insertion O(L N H) (< 0.2 ms)'
    ], { bg: '#ffffff', border: '#16a34a', headerColor: '#166534' });

    s += buildSubBox(rx + 600, 570, 286, 134, '3C. ADG Rebuild & Recovery', [
        '• Priority promotion & consistency check',
        '• Rebuild Action Dependency Graph (ADG)',
        '• Resume conflict-free JIT deliveries',
        '**• At t_det + H_clear: evict attacker, lift Q_k,',
        '  reset p̂_k = v_k = p_k & global re-time'
    ], { bg: '#ffffff', border: '#15803d', headerColor: '#14532d' });

    s += `<path d="M ${rx + 263} 637 L ${rx + 273} 637 L ${rx + 273} 605 Q ${rx + 273} 601 ${rx + 276} 601 L ${rx + 277} 601" fill="none" stroke="#16a34a" stroke-width="2" marker-end="url(#arrGreen)"/>`;
    s += `<path d="M ${rx + 273} 637 L ${rx + 273} 669 Q ${rx + 273} 673 ${rx + 276} 673 L ${rx + 277} 673" fill="none" stroke="#16a34a" stroke-width="2" marker-end="url(#arrGreen)"/>`;
    s += `<path d="M ${rx + 577} 601 L ${rx + 584} 601 Q ${rx + 588} 601 ${rx + 588} 605 L ${rx + 588} 637 L ${rx + 591} 637" fill="none" stroke="#16a34a" stroke-width="2" marker-end="url(#arrGreen)"/>`;
    s += `<path d="M ${rx + 577} 673 L ${rx + 584} 673 Q ${rx + 588} 673 ${rx + 588} 669 L ${rx + 588} 637" fill="none" stroke="#16a34a" stroke-width="2"/>`;

    s += `<line x1="463" y1="184" x2="487" y2="184" stroke="#1d4ed8" stroke-width="2.4" marker-end="url(#arrBlue)"/>`;
    s += `<text x="479" y="174" font-size="8.4" font-weight="bold" fill="#1e40af" text-anchor="middle">Obs.</text>`;

    s += `<line x1="${rx + 450}" y1="262" x2="${rx + 450}" y2="295" stroke="#dc2626" stroke-width="2.6" marker-end="url(#arrRed)"/>`;
    s += `<rect x="${rx + 464}" y="272" width="176" height="20" rx="10" fill="#fef2f2" stroke="#dc2626" stroke-width="1.2"/>`;
    s += `<text x="${rx + 552}" y="285.5" font-size="9.5" font-weight="bold" fill="#b91c1c" text-anchor="middle">${fmt('Alarm Triggered (z_k > τ_th)')}</text>`;

    s += `<line x1="${rx + 450}" y1="488" x2="${rx + 450}" y2="521" stroke="#c2410c" stroke-width="2.6" marker-end="url(#arrAmber)"/>`;
    s += `<rect x="${rx + 464}" y="498" width="192" height="20" rx="10" fill="#fffbeb" stroke="#d97706" stroke-width="1.2"/>`;
    s += `<text x="${rx + 560}" y="511.5" font-size="9.5" font-weight="bold" fill="#92400e" text-anchor="middle">${fmt('Install Quarantine (Q_k, E_in)')}</text>`;

    s += `<line x1="495" y1="624" x2="471" y2="624" stroke="#16a34a" stroke-width="2.4" marker-end="url(#arrGreen)"/>`;
    s += `<text x="479" y="614" font-size="8.4" font-weight="bold" fill="#166534" text-anchor="middle">ADG</text>`;

    const by = 738, bh = 108;
    s += `<rect x="24" y="${by}" width="${W - 48}" height="${bh}" rx="10" fill="#f1f5f9" stroke="#94a3b8" stroke-width="1.4"/>`;
    s += `<text x="40" y="${by + 20}" font-size="11.5" font-weight="bold" fill="#0f172a">Disjoint Seed Evaluation Protocol &amp; Headline Held-Out Performance (270 Scenarios, 3 Layouts, 9 Fleet Configurations)</text>`;

    const cards = [
        {
            x: 40, w: 315, title: '1. Bi-Level FDI Threat Model', col: '#991b1b', bg: '#fff1f2', bd: '#fca5a5',
            l1: 'Best-of-8 narrow-aisle search (CRN paired)',
            l2: 'Random, Temporal, Replay & Adaptive (B_att ∈ {1,2})'
        },
        {
            x: 379, w: 315, title: '2. Disjoint Calibration (Seeds 1–200)', col: '#1e40af', bg: '#eff6ff', bd: '#93c5fd',
            l1: '54 scenarios; all detectors tuned to FPR ≤ 0.2%',
            l2: 'MLP-AE trained on 6,134 normal 4-step windows'
        },
        {
            x: 718, w: 315, title: '3. Pre-Registered Pilot (Seeds 201–300)', col: '#92400e', bg: '#fffbeb', bd: '#fcd34d',
            l1: '30 pilot runs; lexicographic selection rule',
            l2: 'Selected: propA (81.7% det.) + crcfr_a (13.3% lock)'
        },
        {
            x: 1057, w: 323, title: '4. Held-Out Test (Seeds 2001–2300)', col: '#166534', bg: '#f0fdf4', bd: '#86efac',
            l1: '−65.3% tardiness vs. undefended; −46.8% vs. E-stop',
            l2: 'Deadlocks 91.5% → 11.9%; 4.4× faster than SA'
        }
    ];

    cards.forEach((c, idx) => {
        s += `<rect x="${c.x}" y="${by + 30}" width="${c.w}" height="66" rx="6" fill="${c.bg}" stroke="${c.bd}" stroke-width="1.2"/>`;
        s += `<text x="${c.x + 10}" y="${by + 48}" font-size="10.2" font-weight="bold" fill="${c.col}">${fmt(c.title)}</text>`;
        s += `<text x="${c.x + 10}" y="${by + 66}" font-size="9.3" fill="#334155">${fmt(c.l1)}</text>`;
        s += `<text x="${c.x + 10}" y="${by + 82}" font-size="9.3" fill="#334155">${fmt(c.l2)}</text>`;
        if (idx < cards.length - 1) {
            const ax = c.x + c.w + 3;
            s += `<line x1="${ax}" y1="${by + 63}" x2="${ax + 11}" y2="${by + 63}" stroke="#475569" stroke-width="2" marker-end="url(#arrDark)"/>`;
        }
    });

    s += '</svg>';
    return s;
}

const svg = generateSvg();
const svgPath = io.out('figures', 'Fig0_CR_CFR_Methodology.svg');
const pngPath = io.out('figures', 'Fig0_CR_CFR_Methodology.png');
fs.writeFileSync(svgPath, svg, 'utf8');
const png = new Resvg(svg, { fitTo: { mode: 'zoom', value: 2.5 }, font: { loadSystemFonts: true } }).render().asPng();
fs.writeFileSync(pngPath, png);
io.log('wrote', svgPath, svg.length, 'bytes');
io.log('wrote', pngPath, png.length, 'bytes');
