'use strict';
const fs = require('fs');
const io = require('../src/io');
const S = require('../src/stats');

const DET = { rule: 'Rule-based kinematic filter', kf: 'Kalman χ² (CV-KF)', cusum: 'CUSUM schedule deviation', ae: 'MLP autoencoder', kflm: 'KF χ² + landmark residual', propA: 'Proposed (residual fusion + EWMA)', propB: 'Variant B (sequential LLR)' };
const RESP = { nominal: 'Attack-free reference', undefended: 'Undefended (Gündüz Mengübaş et al., 2025a,b)', estop: 'Detector + plant-wide E-stop', single_cell: 'KF χ² + single-cell quarantine', full_replan: 'Detector + full-fleet SA replan', crcfr_a: 'CR-CFR (proposed)', crcfr_c: 'CR-CFR-C (reach-set variant)', crcfr_d: 'CR-CFR-D (quarantine + local freeze)' };
const f = (v, d = 1) => {
    if (v === null || v === undefined || v === '' || Number.isNaN(Number(v))) return '–';
    const num = Number(v);
    const clean = Math.abs(num) < 0.5 * Math.pow(10, -d) ? 0 : num;
    return clean.toFixed(d);
};
const pct = (v, d = 1) => (v === null || v === '' || Number.isNaN(Number(v)) ? '–' : f(100 * Number(v), d) + '%');
const pfmt = (p) => (p === '' || p === null ? '–' : p < 0.001 ? '<0.001' : Number(p).toFixed(3));

function emit(name, caption, header, rows) {
    const texEsc = (s) => String(s).replace(/%/g, '\\%').replace(/&/g, '\\&').replace(/_/g, '\\_').replace(/χ²/g, '$\\chi^2$').replace(/≥/g, '$\\geq$').replace(/±/g, '$\\pm$').replace(/×/g, '$\\times$').replace(/</g, '$<$');
    const tex = [
        '\\begin{table}[htbp]', '\\centering', `\\caption{${texEsc(caption)}}`, `\\label{tab:${name}}`, '\\scriptsize', '\\resizebox{\\textwidth}{!}{%',
        `\\begin{tabular}{${header.map((_, i) => (i === 0 ? 'l' : i === 1 ? 'l' : 'r')).join('')}}`, '\\toprule',
        header.map(texEsc).join(' & ') + ' \\\\', '\\midrule',
        ...rows.map(r => r.map(texEsc).join(' & ') + ' \\\\'), '\\bottomrule', '\\end{tabular}}', '\\end{table}'
    ].join('\n');
    fs.writeFileSync(io.out('tables', name + '.tex'), tex + '\n');
    return tex;
}

function main() {
    const key = {};
    const sel = io.readJSON(io.out('pilot', 'selection.json'));
    const PSEL = sel.response.selected;
    const calib = io.readJSON(require('path').join(io.ROOT, 'config', 'calibration.json'));
    key.selection = { detector: sel.detector.selected, response: sel.response.selected, pilotDetector: sel.detector.rows, pilotResponse: sel.response.rows };
    key.calibration = { fprTarget: calib.fprTarget, nScenarios: calib.nScenarios, propA: calib.propA, propB: { ...calib.propB }, aeLoss: calib.aeLoss };

    const rows2 = [
        ['LAY-A', '24 × 16', '172', '5 (10 seg., 40 px)', '30 (20 boundary)', '8 / 20 (40.0%)', '4', 'K4-L2 (8 px), K6-L2 (12 px), K8-L3 (24 px), K10-L3 (30 px)'],
        ['LAY-B', '32 × 20', '264', '7 (14 seg., 84 px)', '42 (28 boundary)', '10 / 28 (35.7%)', '5', 'K8-L3 (24 px), K12-L3 (36 px), K15-L4 (60 px)'],
        ['LAY-C', '28 × 18', '212', '7 (11 seg., 56 px, stub/1-way)', '36 (22 boundary)', '8 / 22 (36.4%)', '4', 'K6-L3 (18 px), K10-L3 (30 px)']
    ];
    emit('table2_layouts', 'Summary of the three pixel-discretized shop-floor layouts (1 pixel = 1.5 m) and the nine evaluated tow-train fleet configurations (30 held-out scenarios per configuration, 270 total).',
        ['Layout', 'Grid (W × H)', 'Walkable px', 'Narrow aisles', 'Junctions', 'RFID landmarks', 'Depots', 'Fleet configurations (total on-grid wagon pixels)'], rows2);

    const det = io.readCSV(io.out('detection', 'summary_pooled.csv'));
    const order = ['rule', 'kf', 'cusum', 'ae', 'kflm', 'propB', 'propA'];
    const rows3 = [];
    for (const a of ['random', 'temporal', 'replay', 'adaptive']) for (const d of order) {
        const r = det.find(x => x.attack === a && x.detector === d);
        rows3.push([a, DET[d], `${pct(r.detRate)} [${pct(r.detRateLo, 0)}–${pct(r.detRateHi, 0)}]`, f(r.meanLatency), f(r.falseAlarmsPerHour), pct(r.fpr, 2), f(r.precision, 3), f(r.recall, 3), f(r.f1, 3), f(r.rocAuc, 3)]);
    }
    emit('table3_detection', `Detection performance pooled over 9 configurations × 30 main-seed scenarios (thresholds calibrated on disjoint seeds to a per-step FPR of ${calib.fprTarget * 100}% on attack-free runs). Detection = alarm within [t_a, t_e + 5 s]; latency in s; FA/h = false-alarm onsets per train-hour.`,
        ['Attack', 'Detector', 'Event detection [95% CI]', 'Latency (s)', 'FA/h', 'Step FPR', 'Precision', 'Recall', 'F1', 'ROC-AUC'], rows3);
    key.detection = {};
    for (const r of det) key.detection[`${r.attack}|${r.detector}`] = r;
    const dstats = io.readCSV(io.out('detection', 'stats.csv'));
    key.detectionStats = dstats;

    const sum = io.readCSV(io.out('routing', 'summary.csv'));
    const cfgs = [...new Set(sum.map(r => r.config))];
    const rorder = ['nominal', 'undefended', 'estop', 'single_cell', 'full_replan', 'crcfr_a', 'crcfr_c', 'crcfr_d'];
    const rows4 = [];
    for (const c of cfgs) for (const resp of rorder) {
        const r = resp === 'nominal' ? sum.find(x => x.config === c && x.attack === 'none') : sum.find(x => x.config === c && x.attack === 'replay' && x.nAtt === 1 && x.response === resp);
        if (!r) continue;
        rows4.push([c, RESP[resp], `${f(r.meanTardiness, 0)} ± ${f(r.sdTardiness, 0)}`, `[${f(r.ciLo, 0)}, ${f(r.ciHi, 0)}]`, pct(r.deadlockRate, 0), f(r.meanDeadlockedTrains, 2), f(r.meanAlarms, 1), f(r.meanFalseAlarms, 1), f(r.deliveriesPerHour, 0), f(r.meanCpuMs, 1)]);
    }
    emit('table4_routing', 'Closed-loop routing resilience under the stealthy replay attack (B_att = 1, best-of-8 attacker), 30 paired runs per configuration. Tardiness: mean ± SD (s) and 95% bootstrap CI; deadlock = runs with ≥ 1 physical deadlock; CPU = response computation per run (ms).',
        ['Config', 'Strategy', 'Tardiness (s)', '95% CI', 'Deadlock', 'Deadlocked trains', 'Alarms', 'False alarms', 'Deliveries/h', 'CPU (ms)'], rows4);

    const st = io.readCSV(io.out('routing', 'stats.csv'));
    const rows5 = [];
    for (const r of st.filter(x => x.attack === 'replay' && x.nAtt === 1 && !x.baseline.startsWith('crcfr'))) {
        rows5.push([r.config, RESP[r.baseline], f(r.meanProp, 0), f(r.meanBase, 0), `${f(r.relChangePct, 1)}%`, `[${f(r.diffCiLo, 0)}, ${f(r.diffCiHi, 0)}]`, pfmt(r.pHolm), `${f(r.cliffsDelta, 2)} (${r.magnitude})`, `${pct(r.dlProp, 0)} vs ${pct(r.dlBase, 0)}`, pfmt(r.pMcNemar)]);
    }
    emit('table5_routing_stats', 'Paired comparison of CR-CFR against each baseline (stealthy replay, B_att = 1): Wilcoxon signed-rank on total tardiness with Holm correction within each configuration, Cliff\'s δ (negative favours CR-CFR), paired-bootstrap 95% CI of the mean difference, exact McNemar test on deadlock occurrence.',
        ['Config', 'Baseline', 'CR-CFR (s)', 'Baseline (s)', 'Change', 'Diff. 95% CI', 'p (Holm)', "Cliff's δ", 'Deadlock', 'p (McNemar)'], rows5);

    const rows6 = [];
    for (const [att, nA] of [['replay', 1], ['adaptive', 1], ['replay', 2]]) {
        for (const resp of ['undefended', 'estop', 'single_cell', 'full_replan', PSEL]) {
            const g = sum.filter(x => x.attack === att && x.nAtt === nA && x.response === resp);
            if (!g.length) continue;
            const w = g.reduce((a, r) => a + r.n, 0);
            rows6.push([`${att}${nA === 2 ? ' (B_att=2)' : ''}`, RESP[resp], String(g.length), f(g.reduce((a, r) => a + r.meanTardiness * r.n, 0) / w, 0), pct(g.reduce((a, r) => a + r.deadlockRate * r.n, 0) / w, 0), f(g.reduce((a, r) => a + r.meanFalseAlarms * r.n, 0) / w, 2), f(g.reduce((a, r) => a + r.meanCpuMs * r.n, 0) / w, 1)]);
        }
    }
    emit('table6_attack_types', 'Routing outcomes pooled over configurations for the replay, adaptive (landmark/LiDAR-aware) and two-train replay attacks.', ['Attack', 'Strategy', '#Configs', 'Tardiness (s)', 'Deadlock', 'False alarms', 'CPU (ms)'], rows6);

    const pooled = {};
    for (const resp of ['undefended', 'estop', 'single_cell', 'full_replan', 'crcfr_a', 'crcfr_c', 'crcfr_d']) {
        const g = sum.filter(x => x.attack === 'replay' && x.nAtt === 1 && x.response === resp);
        pooled[resp] = { meanTardiness: S.mean(g.map(r => r.meanTardiness)), deadlockRate: S.mean(g.map(r => r.deadlockRate)), cpuMs: S.mean(g.map(r => r.meanCpuMs)), maxCpuMs: Math.max(...g.map(r => r.maxCpuMs)) };
    }
    const nomG = sum.filter(x => x.attack === 'none');
    pooled.nominal = { meanTardiness: S.mean(nomG.map(r => r.meanTardiness)), deadlockRate: 0 };
    const red = (a, b) => 100 * (pooled[b].meanTardiness - pooled[a].meanTardiness) / pooled[b].meanTardiness;
    key.routingPooled = pooled;
    key.routingReductions = {
        vsUndefended: red(PSEL, 'undefended'), vsEstop: red(PSEL, 'estop'), vsSingleCell: red(PSEL, 'single_cell'), vsFullReplan: red(PSEL, 'full_replan'),
        cpuSpeedupVsFull: pooled.full_replan.cpuMs / pooled[PSEL].cpuMs
    };
    const perCfg = st.filter(x => x.attack === 'replay' && x.nAtt === 1);
    key.routingWins = {};
    for (const b of ['undefended', 'estop', 'single_cell', 'full_replan']) {
        const g = perCfg.filter(x => x.baseline === b);
        key.routingWins[b] = { nCfg: g.length, sigBetter: g.filter(x => x.pHolm < 0.05 && x.meanDiff < 0).length, sigWorse: g.filter(x => x.pHolm < 0.05 && x.meanDiff > 0).length, relRange: [Math.min(...g.map(x => x.relChangePct)), Math.max(...g.map(x => x.relChangePct))] };
    }

    try {
        const comp = io.readCSV(io.out('ablation', 'detector_components.csv'));
        emit('table7_ablation_detector', 'Detector component ablation (3 representative configurations × 30 main seeds × {replay, adaptive}); every variant re-calibrated to the same 0.2% per-step FPR budget on the 18 calibration seeds of those 3 configurations.', ['Variant', 'Threshold', 'Event detection', 'Latency (s)', 'FA/h'], comp.map(r => [r.variant, f(r.threshold, 3), pct(r.detRate), f(r.meanLatency), f(r.falseAlarmsPerHour)]));
        key.ablationDetector = comp;
        const lm = io.readCSV(io.out('ablation', 'landmark_density.csv'));
        const noise = io.readCSV(io.out('ablation', 'sensor_noise.csv'));
        emit('table8_sensors', 'Sensor sensitivity of the proposed detector: RFID landmark density (re-calibrated per density) and sensor degradation (default threshold).', ['Study', 'Setting', 'Event detection', 'Latency (s)', 'FA/h'],
            [...lm.map(r => ['Landmarks', `${r.config}: ${r.landmarks}/${r.candidates} junctions (${r.density})`, pct(r.detRate), f(r.meanLatency), f(r.falseAlarmsPerHour)]), ...noise.map(r => ['Degradation', `RFID miss ${pct(r.pRfidMiss, 0)}, packet loss ${pct(r.pLoss, 0)}`, pct(r.detRate), f(r.meanLatency), f(r.falseAlarmsPerHour)])]);
        key.landmarks = lm; key.noise = noise;
        const rs = io.readCSV(io.out('ablation', 'routing_summary.csv'));
        emit('table9_routing_sensitivity', 'Routing sensitivity (3 configurations × 30 main seeds, replay attack): alarm-threshold multiplier, Proposition-1 entry closure, and verification time H_clear.', ['Study', 'Setting', 'Strategy', 'Tardiness (s)', 'Deadlock', 'Alarms', 'False alarms', 'CPU (ms)'],
            rs.filter(r => r.setting !== 'paired on-vs-off').map(r => [r.study, String(r.setting), RESP[r.response] || r.response, f(r.meanTardiness, 0), pct(r.deadlockRate, 0), f(r.meanAlarms, 2), f(r.meanFalseAlarms, 2), f(r.meanCpuMs, 1)]));
        key.routingSensitivity = rs;
    } catch (e) { io.log('ablation tables skipped:', e.message); }

    try {
        const mi = io.readCSV(io.out('milp', 'milp_vs_astar.csv'));
        const byStatus = {};
        for (const r of mi) byStatus[r.milpStatus] = (byStatus[r.milpStatus] || 0) + 1;
        const solved = mi.filter(r => r.milpObj !== '' && r.milpObj !== null);
        key.milp = { n: mi.length, byStatus, astarCpuMean: S.mean(mi.map(r => r.astarCpuMs)), astarCpuMax: Math.max(...mi.map(r => r.astarCpuMs)), milpCpuMean: S.mean(mi.map(r => r.milpCpuMs)), milpCpuMedian: S.median(mi.map(r => r.milpCpuMs)), milpCpuMax: Math.max(...mi.map(r => r.milpCpuMs)), validRate: solved.length ? S.mean(solved.map(r => r.milpValidMultiWagon)) : null, meanGapPct: solved.filter(r => r.gapPct !== '').length ? S.mean(solved.filter(r => r.gapPct !== '').map(r => r.gapPct)) : null, nAffectedMean: S.mean(mi.map(r => r.nAffected)), varsMean: S.mean(mi.map(r => r.milpVars)) };
        emit('table10_milp', 'Exact time-expanded MILP (GLPK, 60 s solver limit) versus local-repair A* on the identical repair sub-problems captured at CR-CFR alarms.', ['Statistic', 'Value'], [
            ['Sub-problems', String(mi.length)], ['Mean affected trains', f(key.milp.nAffectedMean, 2)], ['Mean binary variables', f(key.milp.varsMean, 0)],
            ['A* CPU mean / max (ms)', `${f(key.milp.astarCpuMean, 2)} / ${f(key.milp.astarCpuMax, 2)}`], ['MILP CPU mean / median / max (ms)', `${f(key.milp.milpCpuMean, 0)} / ${f(key.milp.milpCpuMedian, 0)} / ${f(key.milp.milpCpuMax, 0)}`],
            ['MILP status', Object.entries(byStatus).map(([k, v]) => `${k}: ${v}`).join('; ')], ['MILP solutions valid under exact multi-wagon kinematics', pct(key.milp.validRate)], ['Mean gap of A* to MILP objective', key.milp.meanGapPct === null ? '–' : f(key.milp.meanGapPct, 2) + '%']]);
    } catch (e) { io.log('milp table skipped:', e.message); }

    io.writeJSON(io.out('key_numbers.json'), key);
    io.log('tables written');
}
main();
