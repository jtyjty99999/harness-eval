# harness-eval

[![Node.js](https://img.shields.io/badge/Node.js-22%2B%20ESM-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Harbor](https://img.shields.io/badge/Harbor-v1.1%20Compatible-0b5fff)](https://github.com/harbor-framework/harbor)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-0%20runtime%20deps-16a34a)](#architecture)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

**Local Coding Agent Harness Evaluation Platform & Harbor v1.1 Benchmark Suite.**

Evaluate and compare **Harness × Model** matrices (e.g., `Claude Code` vs `DeepSeek Harness (dsh)` across multiple LLMs) on real-world full-stack pull requests from [`halo-dev/halo`](https://github.com/halo-dev/halo) (Java 21 Spring Boot WebFlux + Vue 3 / TypeScript) with isolated `git worktree` sandboxes, real-time SSE telemetry, L1–L6 Harness failure attribution, and standalone HTML comparison reports.

> 中文说明：面向 AI 编程 Agent Harness（Claude Code、DeepSeek Harness 等）的本地端到端测评平台与 **Harbor v1.1** 标准题库，覆盖「测评标准管理 → 用例编写 → 2×2 矩阵执行 → 过程遥测 → L1–L6 归因 → 独立对比报告」完整闭环。

---

## Why `harness-eval`?

Most coding benchmarks evaluate **model + fixed scaffold** as a single black box. `harness-eval` decouples **Harness Engineering** from **Base Model Capability** via controlled **N × M (`Harness × Model`)** experiments:

- **Real-world monorepo tasks (Harbor v1.1)**: 10 real merged PR tasks from `halo-dev/halo` spanning Java 21 backend, OpenAPI contracts, and Vue 3 / TypeScript frontend.
- **5 Capability Dimensions (D1–D5) × 4 Metric Pillars (M1–M4)**:
  - **D1** Large-Repo Understanding & Impact Analysis (read-only Q&A rubric + impact manifest F1)
  - **D2** Cross-Module Full-Stack Feature Delivery
  - **D3** Deep Debugging & Verification Loop
  - **D4** Long-Horizon Orchestration & Context Resilience (multi-stage full-stack & cross-package refactoring)
  - **D5** Engineering SPEC Compliance & Knowledge Injection (including A/B `no-spec` vs `with-spec` contrast)
- **6-Layer Harness Attribution (L1–L6)**: Attribute failures to Tool Execution (`L3`), Context Discovery (`L2`), Verification Loop (`L4`), Long-Horizon State/Compaction (`L5`), Guardrails/SPEC (`L6`), or Base Model Reasoning (`L1`).
- **Isolated `git worktree` Execution**: Every run executes in its own detached worktree at the task's exact `base_commit`, then runs external `tests/verify.sh` using ground-truth PR test files (anti-cheat isolation).
- **Zero-Dependency Local Workbench**: Pure Node.js ESM server + interactive 6-step Web UI (`http://127.0.0.1:4321`) with live SSE event stream, Git Diff viewer, manual attribution review, and one-click printable HTML report export.

---

## Quick Start

### 1. Run Tests & Launch the Workbench (Dry-Run ready immediately)

```bash
cd platform
npm test      # Run unit & end-to-end HTTP API tests (10/10)
npm start     # Start local workbench at http://127.0.0.1:4321
```

Open **`http://127.0.0.1:4321`** to explore the 6-step workflow immediately in **Dry-Run** mode (zero API cost, full SSE streaming, diff inspection, and HTML report generation):

1. **用例与标准 (Cases & Standard)** — Inspect all 10 Harbor v1.1 tasks, or create new tasks with automatic Harbor folder generation.
2. **测评模板 (Templates)** — Customize `smoke-5` (5 tasks, 1 per dimension + D5-2 SPEC A/B) or `full-10` (10 tasks with stability repeats `pass@k` / `pass^k`).
3. **发起计划 (Launch Plan)** — Select any `Harness × Model` matrix in **Dry-Run** or **Live** mode.
4. **过程观测 (Live Telemetry)** — Stream tool calls, file reads/edits, test runs, and compaction events via SSE.
5. **结果归因 (Results & Attribution)** — Inspect M1–M4 metrics, Rubric/SPEC breakdowns, Git Diffs, and persist manual L1–L6 attribution.
6. **对比报告 (Comparison Report)** — View 2×2 scorecards, complexity decay curves, 5D charts, L1–L6 failure distributions, and export standalone HTML/JSON reports.

---

## Setting Up Live Evaluation Mode

### Prerequisites

Click **「环境自检 (Env Check)」** in the top-right corner of the Web UI to verify:

| Dependency | Requirement | Install / Setup |
|---|---|---|
| **Node.js** | `>= 22` (24 LTS recommended) | [nodejs.org](https://nodejs.org/) |
| **pnpm** | `>= 10` | `corepack enable` or `npm i -g pnpm` |
| **Java (JDK 21)** | Required by `halo-dev/halo` Gradle tests | `brew install --cask temurin@21` |
| **Git** | `>= 2.30` (worktree support) | System Git |
| **Claude Code CLI** | `claude` in `PATH` | [Claude Code docs](https://docs.anthropic.com/en/docs/claude-code) |
| **DeepSeek Harness** | `dsh` in `PATH` (optional) | `npm i -g @deepseek-ai/dsh` |

### Step 1: Clone the Benchmark Repository (`halo-dev/halo`)

```bash
git clone https://github.com/halo-dev/halo.git repos/halo
```

> Make sure the `base_commit` and `merge_commit` SHAs referenced in `benchmarks/registry.json` are available in `repos/halo` (a full clone includes them automatically).

### Step 2: Configure Models & Gateways (Sanitized Config Template)

Copy the example config and edit it for your own endpoints and environment variable names (never hardcode API keys in JSON):

```bash
cp platform/data/config.example.json platform/data/config.json
```

`platform/data/config.json` is listed in `.gitignore` and will never be committed.

Supported `dsh` gateway protocols via per-run Cordis `--patch` YAML (without mutating global `$DSH_HOME` profiles):
- **`anthropic-messages`** (standard `x-api-key` via `apiKeyEnv`, or `auth_scheme: "bearer"` for gateways requiring `Authorization: Bearer <env>`).
- **`openai-chat-completions`** (mapped to `openai-completions` with `base_url` and `api_key_env`).

### Step 3: Verify Connectivity & Run Live Smoke-5

```bash
# Export your gateway tokens first, e.g.:
export ANTHROPIC_AUTH_TOKEN="..."
export OPENAI_API_KEY="..."

# 1. Verify all Harness × Model cells respond cleanly
npm --prefix platform run smoke

# 2. Run the autonomous Live Smoke-5 × 2×2 suite (24 runs, concurrency=2)
#    Boots workbench on PORT (default 4322), logs to platform/data/live-smoke5.log,
#    and saves a standalone HTML report to platform/data/reports/<plan_id>.html
npm --prefix platform run live:smoke5
```

---

## Benchmark Suite (10 Real `halo-dev/halo` PR Tasks · Harbor v1.1)

| Code | Dim | Tier | Stack | Mode | Reference PR | Smoke-5 |
|---|---|---|---|---|---|:---:|
| `D1-1` | D1 | Light | Java + Vue | Read-only Q&A (Rubric) | Architecture baseline | Yes |
| `D1-2` | D1 | Medium | Java + OpenAPI + Vue | Impact Manifest (F1) | `halo#10783` | — |
| `D2-1` | D2 | Heavy | Java + Vue | Full-stack Feature | `halo#10786` | Yes |
| `D2-2` | D2 | Medium | Java + YAML + Vue | Full-stack + RBAC | `halo#10780` | — |
| `D3-1` | D3 | Medium | Java | Backend Bugfix | `halo#10014` | Yes |
| `D3-2` | D3 | Medium | Vue / TS | Frontend Bugfix | `halo#10791` | — |
| `D4-1` | D4 | Heavy | Java + Vue | 3-Stage Full-stack Delivery | `halo#10783` | Yes |
| `D4-2` | D4 | Heavy | Vue / TS | Cross-package Refactoring | `halo#10778` | — |
| `D5-1` | D5 | Light | Java | Implicit Reactive Convention | `halo#9932` | — |
| `D5-2` | D5 | Medium | Vue / TS | Explicit SPEC A/B Contrast | `halo#10417` | Yes |

For the full evaluation specification, metric formulas (M1–M4), L1–L6 attribution taxonomy, and G1–G4 anti-cheat guardrails, see [`BENCHMARK_STANDARD.md`](./BENCHMARK_STANDARD.md) or open [`harness-benchmark-standard.html`](./harness-benchmark-standard.html).

---

## Architecture & Directory Structure

```text
harness-eval/
├── BENCHMARK_STANDARD.md            # v1.1 evaluation specification (D1–D5 × M1–M4, L1–L6, G1–G4)
├── harness-benchmark-standard.html  # Interactive visual standard & 10-task catalog
├── benchmarks/
│   ├── registry.json                # Task & dimension registry
│   ├── templates/
│   │   ├── smoke-5.json             # 5-task smoke suite (1 per dim + D5-2 SPEC A/B)
│   │   └── full-10.json             # Full 10-task suite with stability repeats
│   └── tasks/<task-id>/             # Harbor v1.1 task packages (task.toml, instruction.md, Dockerfile, tests/verify.sh)
└── platform/
    ├── package.json                 # Zero runtime dependencies (Node.js ESM)
    ├── data/
    │   └── config.example.json      # Sanitized config template (copy to config.json locally)
    ├── scripts/
    │   ├── smoke-connectivity.mjs   # 2×2 live connectivity smoke check
    │   └── run-live-smoke5.mjs      # Autonomous Live Smoke-5 runner + standalone HTML export
    ├── server/
    │   ├── index.mjs                # HTTP + SSE API server & static frontend host
    │   ├── store.mjs                # Atomic JSON/JSONL persistence + Harbor writer
    │   ├── runner.mjs               # Isolated git worktree scheduler & verifier runner
    │   ├── evaluator.mjs            # Rubric QA, Impact F1, D5-2 SPEC checker, M2 metrics, L1–L6 attribution
    │   ├── report.mjs               # 2×2 matrix, decay slope, pass@k/pass^k, SPEC delta aggregator
    │   ├── report-html.mjs          # Standalone printable HTML report exporter
    │   └── adapters/                # claude-code, dsh, dry-run simulator, env-check
    ├── web/                         # 6-step SPA workbench (light/dark themes + inline SVG charts)
    └── tests/                       # node:test unit & HTTP integration test suite
```

---

## Security & Open-Source Hygiene

- **No secrets on disk**: `dsh` Cordis `--patch` files read API keys dynamically from `process.env` at runtime and delete temporary patch files upon exit.
- **No private endpoints or local paths**: `platform/data/config.json`, `repos/`, and runtime artifacts (`platform/data/plans/`, `platform/data/runs/`, `platform/data/reports/`) are gitignored.
- **Sandboxed evaluation**: Every live run operates inside a fresh detached `git worktree` and is verified externally against ground-truth PR tests.

## License

[MIT](./LICENSE)
