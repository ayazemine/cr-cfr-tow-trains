# CR-CFR: Cyber-Resilient Conflict-Free Routing of Autonomous Tow Trains in Narrow Aisles under False Data Injection Attacks

Simulation framework, experimental datasets, and evaluation scripts for the paper:

> **Cyber-resilient conflict-free routing of autonomous tow trains in narrow aisles under false data injection attacks**  
> Emine Ayaz, Gül Gündüz Mengübaş, Muhammed Zekeriya Gündüz, and Kenneth Sörensen

## Overview

This repository implements the closed-loop **Cyber-Resilient Conflict-Free Routing (CR-CFR)** simulation framework for multi-wagon autonomous tow trains ($L_k \in \{2,3,4\}$ pixels) operating in narrow, non-reversible single-lane shop-floor aisles ($\Delta l = 1.5\text{ m}$, $\Delta t = 1\text{ s}$) under False Data Injection (FDI) localization attacks.

![CR-CFR Methodology](results_v2/figures/Fig0_CR_CFR_Methodology.png)

## Directory Structure

- `config/` — Shop-floor configurations (`experiment.json`), PRNG seed ranges (`seeds.json`), selection criteria (`selection_rule.json`), and calibrated detector thresholds (`calibration.json`).
- `src/core/` — Pixel-discretized layouts (`LAY-A`, `LAY-B`, `LAY-C`), multi-wagon kinematics, Action Dependency Graph (ADG) execution, Space-Time A* and dynamic-programming re-timing (`planner.js`), closed-loop simulator (`simulator.js`), and FDI attack models (`attacks.js`).
- `src/detect/` — Kinematic, passive RFID landmark, and neighbor 2D LiDAR anomaly detectors (`detectors.js`, `autoencoder.js`).
- `src/response/` — Belief rollback, entry-closed multi-wagon quarantine zone ($\mathcal{Q}_k$), and local route repair (`responses.js`).
- `experiments/` — Reproducible simulation scripts (`00_validate_nominal.js` to `08_tables.js`).
- `results_v2/` — Simulation outputs (`.csv`, `.json`), figures (`figures/Fig0..Fig5`), and LaTeX tables (`tables/table2..table10.tex`).
- `test/` — Unit test suite (`core.test.js`).
- `tools/` — Methodology diagram builder and consistency check script.

## Requirements and Installation

Requires **Node.js** (>= 18.0).

```bash
npm install
```

## Running the Simulation and Tests

Run unit tests and verify output consistency:

```bash
npm test
npm run consistency
```

Run individual experiment scripts:

```bash
npm run validate
npm run calibrate
npm run pilot
npm run main:detection
npm run main:routing
npm run ablation
npm run milp
npm run figures
npm run tables
```

Run the full pipeline:

```bash
npm run reproduce:all
```

## License

MIT License. See [LICENSE](LICENSE) for details.
