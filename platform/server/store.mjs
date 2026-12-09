import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT_DIR = path.resolve(import.meta.dirname, "..", "..");
export const BENCHMARKS_DIR = path.join(ROOT_DIR, "benchmarks");
export const TASKS_DIR = path.join(BENCHMARKS_DIR, "tasks");
export const TEMPLATES_DIR = path.join(BENCHMARKS_DIR, "templates");
export const REGISTRY_PATH = path.join(BENCHMARKS_DIR, "registry.json");

export const DATA_DIR = path.join(import.meta.dirname, "..", "data");
export const PLANS_DIR = path.join(DATA_DIR, "plans");
export const RUNS_DIR = path.join(DATA_DIR, "runs");
export const REPORTS_DIR = path.join(DATA_DIR, "reports");
export const CONFIG_PATH = path.join(DATA_DIR, "config.json");

function ensureDirs() {
  for (const dir of [TASKS_DIR, TEMPLATES_DIR, DATA_DIR, PLANS_DIR, RUNS_DIR, REPORTS_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function readJson(filePath, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf-8"));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", "utf-8");
  fs.renameSync(tmpPath, filePath);
}

export function getDefaultConfig() {
  return {
    repo_local_path: path.join(ROOT_DIR, "repos", "halo"),
    java_home: process.env.JAVA_HOME || "",
    harnesses: [
      {
        id: "claude-code",
        name: "Claude Code",
        binary: "claude",
        description: "Local Claude Code CLI (-p --output-format stream-json)",
        supported_models: ["claude-sonnet-4-5", "deepseek-chat"],
        env_overrides: {}
      },
      {
        id: "dsh",
        name: "DeepSeek Harness (dsh)",
        binary: "dsh",
        description: "DeepSeek Harness CLI (@deepseek-ai/dsh)",
        supported_models: ["claude-sonnet-4-5", "deepseek-chat"],
        env_overrides: {}
      }
    ],
    models: [
      {
        id: "claude-sonnet-4-5",
        name: "claude-sonnet-4-5",
        provider: "anthropic",
        protocol: "anthropic-messages",
        base_url: process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com",
        api_key_env: "ANTHROPIC_API_KEY",
        input_price_per_1m: 3.0,
        cached_price_per_1m: 0.3,
        output_price_per_1m: 15.0
      },
      {
        id: "deepseek-chat",
        name: "deepseek-chat",
        provider: "openai-compatible",
        protocol: "openai-chat-completions",
        base_url: process.env.OPENAI_BASE_URL || "https://api.deepseek.com/v1",
        api_key_env: "OPENAI_API_KEY",
        input_price_per_1m: 0.14,
        cached_price_per_1m: 0.035,
        output_price_per_1m: 0.28
      }
    ]
  };
}

export function loadConfig() {
  ensureDirs();
  const saved = readJson(CONFIG_PATH);
  if (!saved) {
    const def = getDefaultConfig();
    writeJsonAtomic(CONFIG_PATH, def);
    return def;
  }
  return saved;
}

export function saveConfig(patch) {
  ensureDirs();
  const current = loadConfig();
  const updated = {
    ...current,
    ...patch
  };
  writeJsonAtomic(CONFIG_PATH, updated);
  return updated;
}

export function loadRegistry() {
  ensureDirs();
  return readJson(REGISTRY_PATH, {
    standard_version: "1.1",
    harbor_schema_version: "1.1",
    repository: { name: "halo-dev/halo", url: "https://github.com/halo-dev/halo" },
    dimensions: [],
    tasks: []
  });
}

export function listTasks() {
  const reg = loadRegistry();
  return reg.tasks.map((t) => {
    const dir = path.join(ROOT_DIR, t.task_dir || `benchmarks/tasks/${t.id}`);
    const instruction = fs.existsSync(path.join(dir, "instruction.md"))
      ? fs.readFileSync(path.join(dir, "instruction.md"), "utf-8")
      : "";
    const toml = fs.existsSync(path.join(dir, "task.toml"))
      ? fs.readFileSync(path.join(dir, "task.toml"), "utf-8")
      : "";
    const verifySh = fs.existsSync(path.join(dir, "tests", "verify.sh"))
      ? fs.readFileSync(path.join(dir, "tests", "verify.sh"), "utf-8")
      : "";
    const rubric = readJson(path.join(dir, "tests", "rubric.json"), null);
    const specRules = fs.existsSync(path.join(dir, "tests", "spec-rules.md"))
      ? fs.readFileSync(path.join(dir, "tests", "spec-rules.md"), "utf-8")
      : null;

    return {
      ...t,
      instruction,
      task_toml: toml,
      verify_sh: verifySh,
      rubric,
      spec_rules: specRules
    };
  });
}

export function getTask(taskId) {
  return listTasks().find((t) => t.id === taskId) || null;
}

function slugify(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function createTask(payload) {
  ensureDirs();
  const reg = loadRegistry();
  const code = String(payload.code || "").trim();
  const title = String(payload.title || "").trim();
  const dimension = String(payload.dimension || "D2").trim();

  if (!code || !title) {
    throw new Error("用例编号 (code) 与标题 (title) 不能为空");
  }

  const id = payload.id ? slugify(payload.id) : `${slugify(code)}-${slugify(title) || crypto.randomBytes(3).toString("hex")}`;
  if (reg.tasks.some((t) => t.id === id)) {
    throw new Error(`用例 ID "${id}" 已存在`);
  }

  const baseCommit = String(payload.base_commit || reg.repository?.default_base_commit || "HEAD").trim();
  const mergeCommit = String(payload.merge_commit || "").trim() || null;
  const mode = payload.mode || "code_edit";
  const tier = payload.tier || "中度";
  const stack = payload.stack || "Java + Vue";
  const layers = Array.isArray(payload.layers) && payload.layers.length > 0 ? payload.layers : ["L2", "L4"];
  const expectedFiles = Array.isArray(payload.expected_files)
    ? payload.expected_files.filter(Boolean)
    : String(payload.expected_files || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const testFiles = Array.isArray(payload.test_files)
    ? payload.test_files.filter(Boolean)
    : String(payload.test_files || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const verifyCmds = Array.isArray(payload.verify_cmds)
    ? payload.verify_cmds.filter(Boolean)
    : String(payload.verify_cmds || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const timeoutSec = Number(payload.timeout_sec) || 1200;
  const verifierType = payload.verifier_type || (mode.startsWith("readonly") ? "rubric_qa" : "pr_test_suite");
  const instruction = String(payload.instruction || `# 任务：${title}\n`).trim() + "\n";

  const taskDirRel = `benchmarks/tasks/${id}`;
  const taskDirAbs = path.join(ROOT_DIR, taskDirRel);
  fs.mkdirSync(path.join(taskDirAbs, "environment"), { recursive: true });
  fs.mkdirSync(path.join(taskDirAbs, "tests"), { recursive: true });

  const dimObj = reg.dimensions.find((d) => d.id === dimension);
  const taskToml = `schema_version = "1.1"

[metadata]
task_id = "${id}"
code = "${code}"
dimension = "${dimension}"
dimension_name = "${dimObj?.name || dimension}"
display_title = "${title.replace(/"/g, '\\"')}"
mode = "${mode}"
stack = "${stack}"
complexity_tier = "${tier}"
smoke = ${Boolean(payload.smoke)}
harness_layers = ${JSON.stringify(layers)}
repository_url = "${payload.repo_url || reg.repository?.url || "https://github.com/halo-dev/halo"}"
base_commit_hash = "${baseCommit}"
merge_commit_hash = "${mergeCommit || ""}"
pr_url = "${payload.pr_url || ""}"
pr_number = ${Number(payload.pr_number) || 0}

[verifier]
type = "${verifierType}"
timeout_sec = 900.0

[agent]
timeout_sec = ${timeoutSec.toFixed(1)}

[environment]
build_timeout_sec = 1800.0
os = "linux"
cpus = 4
memory_mb = 8192
storage_mb = 20480
allow_internet = false
`;

  const dockerfile = `FROM eclipse-temurin:21-jdk-jammy
RUN apt-get update && apt-get install -y git curl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL https://deb.nodesource.com/setup_24.x | bash - && apt-get install -y nodejs && npm install -g pnpm
WORKDIR /workspace
RUN git clone --filter=blob:none ${payload.repo_url || "https://github.com/halo-dev/halo.git"} . \\
    && git checkout ${baseCommit}
`;

  const verifySh = payload.verify_sh && payload.verify_sh.trim()
    ? payload.verify_sh.trim() + "\n"
    : `#!/usr/bin/env bash
set -euo pipefail
WORKSPACE_DIR="\${1:-\$(pwd)}"
cd "\$WORKSPACE_DIR"
${verifyCmds.length ? verifyCmds.join("\n") : 'echo "[VERIFY] Custom check passed"'}
`;

  fs.writeFileSync(path.join(taskDirAbs, "task.toml"), taskToml, "utf-8");
  fs.writeFileSync(path.join(taskDirAbs, "instruction.md"), instruction, "utf-8");
  fs.writeFileSync(path.join(taskDirAbs, "environment", "Dockerfile"), dockerfile, "utf-8");
  fs.writeFileSync(path.join(taskDirAbs, "tests", "verify.sh"), verifySh, "utf-8");
  fs.chmodSync(path.join(taskDirAbs, "tests", "verify.sh"), 0o755);

  if (payload.spec_rules) {
    fs.writeFileSync(path.join(taskDirAbs, "tests", "spec-rules.md"), payload.spec_rules, "utf-8");
  }
  if (payload.rubric) {
    writeJsonAtomic(path.join(taskDirAbs, "tests", "rubric.json"), payload.rubric);
  }

  const newEntry = {
    id,
    code,
    dimension,
    title,
    mode,
    stack,
    tier,
    smoke: Boolean(payload.smoke),
    layers,
    pr_number: Number(payload.pr_number) || null,
    pr_url: payload.pr_url || null,
    base_commit: baseCommit,
    merge_commit: mergeCommit,
    timeout_sec: timeoutSec,
    verifier_type: verifierType,
    expected_files: expectedFiles,
    test_files: testFiles,
    verify_cmds: verifyCmds,
    task_dir: taskDirRel
  };

  const nextReg = {
    ...reg,
    tasks: [...reg.tasks, newEntry]
  };
  writeJsonAtomic(REGISTRY_PATH, nextReg);
  return getTask(id);
}

export function listTemplates() {
  ensureDirs();
  const files = fs.readdirSync(TEMPLATES_DIR).filter((f) => f.endsWith(".json")).sort();
  return files.map((f) => readJson(path.join(TEMPLATES_DIR, f))).filter(Boolean);
}

export function getTemplate(id) {
  return listTemplates().find((t) => t.id === id) || null;
}

export function saveTemplate(payload) {
  ensureDirs();
  const name = String(payload.name || "").trim();
  if (!name) throw new Error("模板名称不能为空");
  const taskRuns = Array.isArray(payload.task_runs) ? payload.task_runs : [];
  if (taskRuns.length === 0) throw new Error("模板至少需要包含 1 道测评用例");

  const id = payload.id ? slugify(payload.id) : `tpl-${slugify(name) || crypto.randomBytes(3).toString("hex")}`;
  const template = {
    id,
    name,
    description: String(payload.description || ""),
    standard_version: "1.1",
    task_runs: taskRuns.map((tr) => ({
      task_id: tr.task_id,
      runs: Math.max(1, Math.min(5, Number(tr.runs) || 1)),
      spec_contrast: Boolean(tr.spec_contrast)
    })),
    weights: payload.weights || { D1: 0.2, D2: 0.2, D3: 0.2, D4: 0.2, D5: 0.2 },
    default_matrix: payload.default_matrix || {
      harnesses: ["claude-code", "dsh"],
      models: ["deepseek-v4.1-flash", "gemini-nano"]
    },
    updated_at: new Date().toISOString()
  };

  const filename = `${id.replace(/^tpl-/, "")}.json`;
  writeJsonAtomic(path.join(TEMPLATES_DIR, filename), template);
  return template;
}

export function listPlans() {
  ensureDirs();
  const files = fs.readdirSync(PLANS_DIR).filter((f) => f.endsWith(".json"));
  return files
    .map((f) => readJson(path.join(PLANS_DIR, f)))
    .filter(Boolean)
    .sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
}

export function getPlan(planId) {
  return readJson(path.join(PLANS_DIR, `${planId}.json`), null);
}

export function savePlan(plan) {
  ensureDirs();
  writeJsonAtomic(path.join(PLANS_DIR, `${plan.id}.json`), plan);
  return plan;
}

export function getRunDir(runId) {
  const dir = path.join(RUNS_DIR, runId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function saveRunMeta(run) {
  const dir = getRunDir(run.id);
  writeJsonAtomic(path.join(dir, "meta.json"), run);
  return run;
}

export function getRunMeta(runId) {
  return readJson(path.join(RUNS_DIR, runId, "meta.json"), null);
}

export function listRunsByPlan(planId) {
  ensureDirs();
  const plan = getPlan(planId);
  if (!plan) return [];
  return (plan.run_ids || []).map((id) => getRunMeta(id)).filter(Boolean);
}

export function appendRunEvent(runId, event) {
  const dir = getRunDir(runId);
  const line = JSON.stringify({ ts: new Date().toISOString(), ...event }) + "\n";
  fs.appendFileSync(path.join(dir, "events.jsonl"), line, "utf-8");
}

export function readRunEvents(runId) {
  const filePath = path.join(RUNS_DIR, runId, "events.jsonl");
  if (!fs.existsSync(filePath)) return [];
  const lines = fs.readFileSync(filePath, "utf-8").split("\n").filter(Boolean);
  return lines.map((l) => {
    try {
      return JSON.parse(l);
    } catch {
      return { type: "raw", message: l };
    }
  });
}

export function saveRunDiff(runId, diffText) {
  const dir = getRunDir(runId);
  fs.writeFileSync(path.join(dir, "diff.patch"), diffText || "", "utf-8");
}

export function readRunDiff(runId) {
  const filePath = path.join(RUNS_DIR, runId, "diff.patch");
  if (!fs.existsSync(filePath)) return "";
  return fs.readFileSync(filePath, "utf-8");
}

export function updateRunAttribution(runId, { primary_failure_layer, attribution_note }) {
  const meta = getRunMeta(runId);
  if (!meta) throw new Error(`Run ${runId} not found`);
  const updated = {
    ...meta,
    metrics: {
      ...(meta.metrics || {}),
      primary_failure_layer: primary_failure_layer ?? meta.metrics?.primary_failure_layer ?? null,
      attribution_note: attribution_note ?? meta.metrics?.attribution_note ?? ""
    }
  };
  return saveRunMeta(updated);
}

function assertSafePlanId(planId) {
  const clean = String(planId || "").trim();
  if (!/^[a-zA-Z0-9_-]{3,128}$/.test(clean)) {
    throw new Error("非法的 Plan ID");
  }
  return clean;
}

export function getAttachedAnalysisPath(planId) {
  return path.join(REPORTS_DIR, `attached-${assertSafePlanId(planId)}-analysis.md`);
}

export function readAttachedPlanAnalysis(planId) {
  const filePath = getAttachedAnalysisPath(planId);
  if (!fs.existsSync(filePath)) return null;
  const content = fs.readFileSync(filePath, "utf-8").trim();
  return content.length > 0 ? content + "\n" : null;
}

export function saveAttachedPlanAnalysis(planId, markdown) {
  ensureDirs();
  const filePath = getAttachedAnalysisPath(planId);
  const trimmed = String(markdown || "").trim();
  if (!trimmed) {
    fs.rmSync(filePath, { force: true });
    return null;
  }
  const tmpPath = `${filePath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, trimmed + "\n", "utf-8");
  fs.renameSync(tmpPath, filePath);
  return trimmed + "\n";
}

export function savePlanReportArtifacts(planId, { html, markdown }) {
  ensureDirs();
  const safeId = assertSafePlanId(planId);
  const htmlPath = path.join(REPORTS_DIR, `${safeId}.html`);
  const mdPath = path.join(REPORTS_DIR, `${safeId}-analysis.md`);
  if (typeof html === "string") {
    const tmpHtml = `${htmlPath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmpHtml, html, "utf-8");
    fs.renameSync(tmpHtml, htmlPath);
  }
  if (typeof markdown === "string") {
    const tmpMd = `${mdPath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmpMd, markdown, "utf-8");
    fs.renameSync(tmpMd, mdPath);
  }
  return { htmlPath, mdPath };
}
