'use strict';

const path = require('path');
const io = require('./io');
const { MLPAutoencoder } = require('./detect/autoencoder');

const LABELS = { rule: 'Rule-based kinematic filter', kf: 'Kalman χ² (CV-KF)', cusum: 'CUSUM schedule deviation', ae: 'MLP autoencoder', kflm: 'KF χ² + landmark residual', propA: 'Proposed-A (residual fusion + EWMA)', propB: 'Proposed-B (sequential LLR, negative evidence)' };

function loadCalibration() { return io.readJSON(path.join(io.ROOT, 'config', 'calibration.json')); }

function detectorSetup(calib = loadCalibration()) {
    const ae = MLPAutoencoder.fromJSON(calib.ae);
    const { threshold: tA, label: _la, ...pA } = calib.propA;
    const { threshold: tB, label: _lb, ...pB } = calib.propB;
    const defs = [
        { type: 'rule', label: 'rule' },
        { type: 'kf', label: 'kf' },
        { type: 'cusum', label: 'cusum' },
        { type: 'ae', label: 'ae', params: { model: ae } },
        { type: 'kflm', label: 'kflm' },
        { type: 'propA', label: 'propA', params: pA },
        { type: 'propB', label: 'propB', params: pB }
    ];
    const thresholds = defs.map(d => (d.label === 'propA' ? tA : d.label === 'propB' ? tB : calib.thresholds[d.label]));
    const index = Object.fromEntries(defs.map((d, i) => [d.label, i]));
    return { defs, thresholds, index, calib };
}

module.exports = { detectorSetup, loadCalibration, LABELS };
