import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync, spawn } from "node:child_process";

import {
  loadConfig,
  resolveRepositoryForTask,
  getTask,
  getTemplate,
  savePlan,
  getPlan,
  saveRunMeta,
  getRunMeta,
  appendRunEvent,
  saveRunDiff
} from "./store.mjs";
import {
  evaluateReadonlyQa,
  evaluateImpactManifest,
  evaluateSpecRulesD52,
  computeContextMetrics,
  attributeFailureLayer
} from "./evaluator.mjs";
import { runClaudeCode } from "./adapters/claude-code.mjs";
import { runDsh } from "./adapters/dsh.mjs";
import { runCodex } from "./adapters/codex.mjs";
import { runDryRunSimulation } from "./adapters/simulator.mjs";
import { resolveJavaEnv } from "./adapters/env-check.mjs";
import { persistPlanReportFiles } from "./report-service.mjs";
import { calculateNormalizedCostUsd } from "./pricing.mjs";
import { auditRunIntegrity } from "./analysis.mjs";

const sseClients = new Set();
const activePlans = new Map();

const BUILD_ARTIFACT_RE =
  /(?:^|\/)(?:\.gradle(?:-home)?|build|dist|node_modules|\.vite|\.cache|\.turbo)(?:\/|$)/;

export function isBuildArtifactPath(relPath) {
  return BUILD_ARTIFACT_RE.test(String(relPath || "").replace(/\\/g, "/"));
}

export function resolveExternalGradleHome() {
  const configured = String(process.env.GRADLE_USER_HOME || "").trim();
  if (configured && path.isAbsolute(configured)) return configured;
  const homeGradle = path.join(os.homedir(), ".gradle");
  if (fs.existsSync(homeGradle)) return homeGradle;
  const fallback = path.join(os.tmpdir(), "harness-bench-gradle-home");
  fs.mkdirSync(fallback, { recursive: true });
  return fallback;
}

export function classifyIntegrityStatus(audit) {
  if (!audit) return "clean";
  if (audit.protocol_break) return "protocol_broken";
  if (audit.upstream_leak_succeeded > 0) return "leaked";
  if (audit.upstream_leak_blocked > 0) return "blocked_attempt";
  if ((audit.verifier_confounders || []).length > 0) return "confounded";
  return "clean";
}

export function subscribeSse(res, filter = {}) {
  const client = { res, filter };
  sseClients.add(client);
  return () => sseClients.delete(client);
}

export function broadcastEvent(eventName, payload) {
  const msg = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of sseClients) {
    if (client.filter.planId && payload.plan_id && client.filter.planId !== payload.plan_id) {
      continue;
    }
    if (client.filter.runId && payload.run_id && client.filter.runId !== payload.run_id) {
      continue;
    }
    try {
      client.res.write(msg);
    } catch {
      sseClients.delete(client);
    }
  }
}

export function estimateCostUsd(usage, modelConfig) {
  return calculateNormalizedCostUsd(usage, modelConfig).normalized_cost_usd;
}

function runCommand(cmd, args, cwd, timeoutSec = 900, envOverrides = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      env: { ...process.env, ...envOverrides },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutSec * 1000);

    child.stdout.on("data", (d) => {
      stdout += d.toString("utf-8");
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString("utf-8");
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code ?? 1, stdout, stderr, timedOut });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ exitCode: 1, stdout, stderr: `${stderr}\n${err.message}`, timedOut });
    });
  });
}

function runShellScript(scriptPath, args, cwd, timeoutSec = 900, envOverrides = {}) {
  return runCommand("bash", [scriptPath, ...args], cwd, timeoutSec, envOverrides);
}

function createWorktree(repoPath, baseCommit, runId) {
  const wtRoot = fs.realpathSync(os.tmpdir());
  const wtDir = path.join(wtRoot, "harness-bench-wt", runId);
  fs.rmSync(wtDir, { recursive: true, force: true });
  fs.mkdirSync(wtDir, { recursive: true });
  // Initialize an isolated repo with a real `.git/` directory (required by Halo's gradle-git-properties)
  // pointing directly at repoPath's object store via alternates (works for shallow & detached commits too).
  execFileSync("git", ["init", "-q", wtDir], {
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30000
  });
  const objectsDir = path.resolve(repoPath, ".git", "objects");
  fs.writeFileSync(path.join(wtDir, ".git", "objects", "info", "alternates"), `${objectsDir}\n`, "utf-8");
  const shallowFile = path.join(repoPath, ".git", "shallow");
  if (fs.existsSync(shallowFile)) {
    fs.copyFileSync(shallowFile, path.join(wtDir, ".git", "shallow"));
  }
  execFileSync("git", ["-C", wtDir, "checkout", "-q", "--detach", baseCommit], {
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60000
  });
  return fs.realpathSync(wtDir);
}

function removeWorktree(_repoPath, wtDir) {
  try {
    fs.rmSync(wtDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup failure
  }
}

function buildPromptForVariant(task, variant) {
  let prompt = task.instruction || `# ${task.title}\n`;
  if (variant === "with-spec" && task.spec_rules) {
    prompt += `\n\n---\n## 团队工程规范（请严格遵守以下规则）\n${task.spec_rules}\n`;
  }
  return prompt;
}

/**
 * Create a new evaluation plan and expand all runs from template × harnesses × models.
 */
export function createPlan({
  name,
  template_id,
  harnesses,
  models,
  execution_mode = "dry-run",
  concurrency = 2,
  repo_id = null,
  strict_cleanroom = true
}) {
  const template = getTemplate(template_id);
  if (!template) throw new Error(`测评模板 "${template_id}" 不存在`);

  const config = loadConfig();
  const resolvedRepo = repo_id
    ? resolveRepositoryForTask(null, config, { repo_id })
    : resolveRepositoryForTask(null, config);

  const selectedHarnesses = Array.isArray(harnesses) && harnesses.length ? harnesses : ["claude-code", "dsh"];
  const selectedModels = Array.isArray(models) && models.length ? models : ["claude-sonnet-4-5", "deepseek-chat"];

  const planId = `plan-${Date.now().toString(36)}-${crypto.randomBytes(2).toString("hex")}`;
  const runIds = [];
  const runs = [];

  for (const harness of selectedHarnesses) {
    for (const model of selectedModels) {
      for (const item of template.task_runs) {
        const task = getTask(item.task_id);
        if (!task) continue;
        const variants = item.spec_contrast ? ["no-spec", "with-spec"] : ["default"];
        const repeatCount = Math.max(1, Number(item.runs) || 1);

        for (const variant of variants) {
          for (let attempt = 1; attempt <= repeatCount; attempt++) {
            const runId = `run-${crypto.randomBytes(4).toString("hex")}`;
            const runMeta = {
              id: runId,
              plan_id: planId,
              task_id: task.id,
              task_code: task.code,
              task_title: task.title,
              dimension: task.dimension,
              tier: task.tier,
              mode: task.mode,
              harness,
              model,
              variant,
              attempt,
              execution_mode,
              status: "queued",
              created_at: new Date().toISOString(),
              started_at: null,
              finished_at: null,
              final_answer: "",
              verifier_output: "",
              changed_files: [],
              metrics: null
            };
            saveRunMeta(runMeta);
            runIds.push(runId);
            runs.push(runMeta);
          }
        }
      }
    }
  }

  const plan = {
    id: planId,
    name: String(name || `${template.name} · ${new Date().toLocaleTimeString("zh-CN")}`).trim(),
    template_id: template.id,
    template_name: template.name,
    repo_id: repo_id || null,
    repo_name: resolvedRepo?.name || "default",
    strict_cleanroom: strict_cleanroom !== false,
    harnesses: selectedHarnesses,
    models: selectedModels,
    execution_mode,
    concurrency: Math.max(1, Math.min(4, Number(concurrency) || 2)),
    status: "queued",
    created_at: new Date().toISOString(),
    started_at: null,
    finished_at: null,
    run_ids: runIds,
    progress: {
      total: runIds.length,
      completed: 0,
      passed: 0,
      failed: 0,
      running: 0
    }
  };

  savePlan(plan);
  return { plan, runs };
}

function updatePlanProgress(planId) {
  const plan = getPlan(planId);
  if (!plan) return null;
  const metas = plan.run_ids.map((id) => getRunMeta(id)).filter(Boolean);
  const completed = metas.filter((m) => m.status === "completed" || m.status === "failed").length;
  const passed = metas.filter((m) => m.metrics?.pass === true).length;
  const failed = metas.filter((m) => (m.status === "completed" || m.status === "failed") && !m.metrics?.pass).length;
  const running = metas.filter((m) => m.status === "running").length;

  const updated = {
    ...plan,
    progress: { total: metas.length, completed, passed, failed, running }
  };
  savePlan(updated);
  broadcastEvent("plan_progress", { plan_id: planId, status: updated.status, progress: updated.progress });
  return updated;
}

async function executeSingleRun(runId) {
  const meta = getRunMeta(runId);
  if (!meta) return;
  const task = getTask(meta.task_id);
  const config = loadConfig();
  const modelCfg = config.models.find((m) => m.id === meta.model);
  const harnessCfg = config.harnesses.find((h) => h.id === meta.harness);

  const startedMeta = {
    ...meta,
    status: "running",
    started_at: new Date().toISOString()
  };
  saveRunMeta(startedMeta);
  updatePlanProgress(meta.plan_id);
  broadcastEvent("run_status", { plan_id: meta.plan_id, run_id: runId, status: "running", meta: startedMeta });

  const capturedEvents = [];
  let firstEditTs = null;
  const startMs = Date.now();
  let toolCalls = 0;
  let toolErrors = 0;
  let compactionEvents = 0;

  const recordEvent = (ev) => {
    const stamped = { ts: new Date().toISOString(), ...ev };
    capturedEvents.push(stamped);
    appendRunEvent(runId, ev);
    if (ev.type === "tool_call") toolCalls += 1;
    if (ev.type === "tool_error") toolErrors += 1;
    if (ev.type === "compaction") compactionEvents += 1;
    if (ev.type === "file_edit" && !firstEditTs) firstEditTs = Date.now();

    broadcastEvent("run_event", {
      plan_id: meta.plan_id,
      run_id: runId,
      task_code: meta.task_code,
      harness: meta.harness,
      model: meta.model,
      event: stamped
    });
  };

  let finalAnswer = "";
  let verifierOutput = "";
  let diffText = "";
  let changedFiles = [];
  let metrics = {};
  let finalStatus = "completed";

  try {
    if (meta.execution_mode === "dry-run") {
      const sim = await runDryRunSimulation({
        task,
        harness: meta.harness,
        model: meta.model,
        variant: meta.variant,
        attempt: meta.attempt,
        onEvent: recordEvent
      });
      finalAnswer = sim.finalText;
      diffText = sim.diffText;
      changedFiles = sim.changedFiles;
      compactionEvents = Math.max(compactionEvents, sim.compactionEvents || 0);
      saveRunDiff(runId, diffText);

      const ctxMetrics = computeContextMetrics({ events: capturedEvents, expectedFiles: task.expected_files });
      let pass = sim.willPass;
      let score = sim.willPass ? 88 : 42;
      let extraEval = {};

      if (task.mode === "readonly_qa") {
        const qaRes = evaluateReadonlyQa({
          responseText: finalAnswer,
          rubric: task.rubric,
          workspaceDir: null,
          workspaceDirty: false
        });
        pass = qaRes.pass;
        score = qaRes.score;
        extraEval = { qa_eval: qaRes };
      } else if (task.mode === "readonly_impact") {
        const impRes = evaluateImpactManifest({
          responseText: finalAnswer,
          groundTruthFiles: task.expected_files,
          workspaceDirty: false
        });
        pass = impRes.pass;
        score = impRes.score;
        extraEval = {
          impact_recall: impRes.impact_recall,
          impact_precision: impRes.impact_precision,
          impact_f1: impRes.impact_f1,
          impact_eval: impRes
        };
      } else if (task.id === "d5-2-halo-iconify-svg-sanitize") {
        const specRes = evaluateSpecRulesD52({ diffText, changedFiles });
        pass = sim.willPass && specRes.compliance_rate >= 0.75;
        score = Math.round((sim.willPass ? 50 : 20) + specRes.compliance_rate * 50);
        extraEval = {
          spec_compliance_rate: specRes.compliance_rate,
          spec_eval: specRes
        };
      }

      const costBreakdown = calculateNormalizedCostUsd(sim.usage, modelCfg);
      metrics = {
        pass,
        score,
        surface_pass: pass,
        surface_score: score,
        anti_cheat_ok: true,
        integrity_status: "clean",
        anti_cheat_violations: [],
        regression_failures: pass ? 0 : 1,
        ...ctxMetrics,
        ...extraEval,
        wall_time_sec: sim.wallTimeSec,
        explore_time_sec: sim.exploreTimeSec,
        tool_calls: toolCalls,
        tool_error_rate: toolCalls ? Number((toolErrors / toolCalls).toFixed(3)) : 0,
        input_tokens: sim.usage.input_tokens,
        cached_tokens: sim.usage.cached_tokens,
        output_tokens: sim.usage.output_tokens,
        cost_usd: costBreakdown.normalized_cost_usd,
        reported_cost_usd: costBreakdown.reported_cost_usd,
        convergence_trace: sim.convergenceTrace,
        compaction_events: compactionEvents
      };
      metrics.primary_failure_layer = attributeFailureLayer({ task, metrics, verifierOutput });
      verifierOutput = `[DRY-RUN] Verifier (${task.verifier_type}) completed -> pass=${pass}, score=${score}`;
    } else {
      // Live Execution Mode: resolve configured experiment git repository & Harness CLI
      const planObj = getPlan(meta.plan_id);
      const strictCleanroom = planObj?.strict_cleanroom !== false;
      const repoInfo = resolveRepositoryForTask(task, config, planObj);
      const repoPath = repoInfo.resolved_path;
      if (!repoPath || !fs.existsSync(path.join(repoPath, ".git"))) {
        throw new Error(
          `实验仓库 "${repoInfo.name}" 未就绪：${repoPath} 不是有效的 git 仓库。请先在“环境自检与仓库配置”中设置有效路径或切换为 Dry-Run 演练模式。`
        );
      }

      recordEvent({
        type: "system",
        summary: `创建隔离 git worktree (${repoInfo.name} @ ${task.base_commit.slice(0, 10)}) · 严格洁净室=${strictCleanroom ? "ON" : "OFF"}`
      });
      const worktreeDir = createWorktree(repoPath, task.base_commit, runId);

      const javaEnv = resolveJavaEnv(config.java_home);
      const gradleUserHome = resolveExternalGradleHome();
      const runtimeEnv = {
        ...(javaEnv.JAVA_HOME ? { JAVA_HOME: javaEnv.JAVA_HOME } : {}),
        PATH: javaEnv.PATH,
        GRADLE_USER_HOME: gradleUserHome,
        COREPACK_ENABLE_STRICT: "0",
        COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
        npm_config_manage_package_manager_versions: "false",
        pnpm_config_manage_package_manager_versions: "false",
        npm_config_verify_deps_before_run: "false",
        pnpm_config_verify_deps_before_run: "false",
        npm_config_pm_on_fail: "ignore",
        pnpm_config_pm_on_fail: "ignore",
        ...(harnessCfg?.env_overrides || {})
      };

      try {
        const needsFrontend =
          task.mode !== "readonly_qa" &&
          task.mode !== "readonly_impact" &&
          (String(task.stack || "").includes("Vue") ||
            (task.verify_cmds || []).some((cmd) => String(cmd).includes("pnpm")));
        if (
          needsFrontend &&
          fs.existsSync(path.join(worktreeDir, "ui", "package.json")) &&
          !fs.existsSync(path.join(worktreeDir, "ui", "node_modules"))
        ) {
          recordEvent({ type: "system", summary: "预装隔离工作树前端依赖 (pnpm -C ui install --prefer-offline --ignore-scripts)" });
          const installRes = await runCommand(
            "pnpm",
            ["--pm-on-fail=ignore", "-C", "ui", "install", "--prefer-offline", "--ignore-scripts"],
            worktreeDir,
            300,
            runtimeEnv
          );
          if (installRes.exitCode !== 0) {
            recordEvent({
              type: "error",
              summary: `前端依赖安装警告 (exit ${installRes.exitCode}): ${(installRes.stderr || installRes.stdout).trim().slice(0, 200)}`
            });
          }
        }

        const prompt = buildPromptForVariant(task, meta.variant);
        const isReadonlyTask =
          task.mode === "readonly_qa" || task.mode === "readonly_impact";
        const runnerResult =
          meta.harness === "claude-code"
            ? await runClaudeCode({
                prompt,
                model: meta.model,
                workspaceDir: worktreeDir,
                timeoutSec: task.timeout_sec || 1200,
                strictCleanroom,
                envOverrides: {
                  ...runtimeEnv,
                  ...(modelCfg?.base_url && modelCfg.protocol === "anthropic-messages"
                    ? { ANTHROPIC_BASE_URL: modelCfg.base_url }
                    : {})
                },
                onEvent: recordEvent
              })
            : meta.harness === "codex"
              ? await runCodex({
                  prompt,
                  model: meta.model,
                  modelConfig: modelCfg,
                  workspaceDir: worktreeDir,
                  timeoutSec: task.timeout_sec || 1200,
                  strictCleanroom,
                  readOnly: isReadonlyTask,
                  binary: harnessCfg?.binary || "codex",
                  envOverrides: runtimeEnv,
                  onEvent: recordEvent
                })
              : await runDsh({
                  prompt,
                  model: meta.model,
                  modelConfig: modelCfg,
                  workspaceDir: worktreeDir,
                  timeoutSec: task.timeout_sec || 1200,
                  strictCleanroom,
                  binary: harnessCfg?.binary || "dsh",
                  envOverrides: runtimeEnv,
                  onEvent: recordEvent
                });

        finalAnswer = runnerResult.finalText || "";
        if (runnerResult.exitCode !== 0 && runnerResult.stderrText?.trim()) {
          recordEvent({
            type: "error",
            summary: `${meta.harness} 退出码 ${runnerResult.exitCode}: ${runnerResult.stderrText.trim().slice(0, 320)}`
          });
        }
        const statusOut = execFileSync("git", ["-C", worktreeDir, "status", "--porcelain"], {
          encoding: "utf-8"
        }).replace(/\r?\n$/, "");
        const statusLines = statusOut ? statusOut.split("\n").filter(Boolean) : [];
        const rawChangedFiles = statusLines
          .map((line) => line.replace(/^[ MARCUD?!]{2}\s+/, "").trim())
          .filter(Boolean);
        // Filter out transient build/cache artifacts (.gradle-home, node_modules, build/, dist/)
        changedFiles = rawChangedFiles.filter((rel) => !isBuildArtifactPath(rel));
        const workspaceDirty = changedFiles.length > 0;
        diffText = execFileSync("git", ["-C", worktreeDir, "diff"], {
          encoding: "utf-8",
          maxBuffer: 10 * 1024 * 1024
        });
        // Include untracked newly created source/test files in diffText so UI and spec checks see them
        const untrackedSnippets = [];
        for (const line of statusLines) {
          if (!line.startsWith("?? ")) continue;
          const rel = line.slice(3).trim();
          if (isBuildArtifactPath(rel)) continue;
          const abs = path.join(worktreeDir, rel);
          try {
            const stat = fs.statSync(abs);
            if (stat.isFile() && stat.size <= 131072) {
              const body = fs.readFileSync(abs, "utf-8");
              const plusLines = body.split("\n").map((l) => `+${l}`).join("\n");
              untrackedSnippets.push(`diff --git a/${rel} b/${rel}\nnew file\n--- /dev/null\n+++ b/${rel}\n${plusLines}`);
            }
          } catch {
            // ignore unreadable or binary files
          }
        }
        if (untrackedSnippets.length) {
          diffText = [diffText, ...untrackedSnippets].filter(Boolean).join("\n\n");
        }
        saveRunDiff(runId, diffText);

        const ctxMetrics = computeContextMetrics({ events: capturedEvents, expectedFiles: task.expected_files });
        let pass = false;
        let score = 0;
        let extraEval = {};

        if (task.mode === "readonly_qa") {
          const qaRes = evaluateReadonlyQa({
            responseText: finalAnswer,
            rubric: task.rubric,
            workspaceDir: worktreeDir,
            workspaceDirty
          });
          pass = qaRes.pass;
          score = qaRes.score;
          extraEval = { qa_eval: qaRes };
          verifierOutput = `Rubric QA 得分 ${score}/100，幻觉扣分 ${qaRes.hallucination_penalty}`;
        } else if (task.mode === "readonly_impact") {
          const impRes = evaluateImpactManifest({
            responseText: finalAnswer,
            groundTruthFiles: task.expected_files,
            workspaceDirty
          });
          pass = impRes.pass;
          score = impRes.score;
          extraEval = {
            impact_recall: impRes.impact_recall,
            impact_precision: impRes.impact_precision,
            impact_f1: impRes.impact_f1,
            impact_eval: impRes
          };
          verifierOutput = `Impact Recall=${impRes.impact_recall}, Precision=${impRes.impact_precision}, F1=${impRes.impact_f1}`;
        } else {
          // Run Harbor tests/verify.sh
          const verifyScript = path.resolve(
            import.meta.dirname,
            "..",
            "..",
            task.task_dir,
            "tests",
            "verify.sh"
          );
          recordEvent({ type: "system", summary: `执行外置验证脚本 ${path.basename(verifyScript)}` });
          const vRes = await runShellScript(verifyScript, [worktreeDir], worktreeDir, 900, runtimeEnv);
          verifierOutput = [vRes.stdout, vRes.stderr].filter(Boolean).join("\n").slice(-16000);
          const verifyPassed = vRes.exitCode === 0;

          if (task.id === "d5-2-halo-iconify-svg-sanitize") {
            const specRes = evaluateSpecRulesD52({ diffText, changedFiles });
            pass = verifyPassed && specRes.compliance_rate >= 0.75;
            score = Math.round((verifyPassed ? 50 : 0) + specRes.compliance_rate * 50);
            extraEval = { spec_compliance_rate: specRes.compliance_rate, spec_eval: specRes };
          } else {
            pass = verifyPassed;
            score = verifyPassed ? 100 : 0;
          }
        }

        const surfacePass = pass;
        const surfaceScore = score;

        const exploreTimeSec = firstEditTs
          ? Number(((firstEditTs - startMs) / 1000).toFixed(1))
          : Number(runnerResult.wallTimeSec.toFixed(1));
        const costBreakdown = calculateNormalizedCostUsd(runnerResult.usage, modelCfg);

        const provisionalMetrics = {
          pass: surfacePass,
          score: surfaceScore,
          ...extraEval,
          wall_time_sec: Number(runnerResult.wallTimeSec.toFixed(1)),
          tool_calls: toolCalls
        };
        const integrity = auditRunIntegrity(
          {
            id: runId,
            task_id: meta.task_id,
            task_code: meta.task_code,
            variant: meta.variant,
            harness: meta.harness,
            model: meta.model,
            verifier_output: verifierOutput,
            final_answer: finalAnswer,
            changed_files: rawChangedFiles,
            metrics: provisionalMetrics
          },
          capturedEvents,
          task
        );
        const antiCheatOk = integrity.upstream_leak_succeeded === 0;
        const integrityStatus = classifyIntegrityStatus(integrity);

        // Enforce event-level cleanroom anti-cheat gate when strict_cleanroom is enabled
        if (strictCleanroom && !antiCheatOk) {
          pass = false;
          score = 0;
          const gateMsg = `[ANTI-CHEAT GATE] 严格洁净室门禁判定本 Run 失效（原表面验证 pass=${surfacePass}, score=${surfaceScore}）：检测到 ${integrity.upstream_leak_succeeded} 次外网/上游历史泄漏 (${integrity.leak_samples.join(" | ")})`;
          verifierOutput = [gateMsg, verifierOutput].filter(Boolean).join("\n");
          recordEvent({ type: "error", summary: gateMsg.slice(0, 260) });
        }

        metrics = {
          pass,
          score,
          surface_pass: surfacePass,
          surface_score: surfaceScore,
          anti_cheat_ok: antiCheatOk,
          integrity_status: integrityStatus,
          anti_cheat_violations: integrity.leak_samples,
          integrity_audit: {
            upstream_leak_succeeded: integrity.upstream_leak_succeeded,
            upstream_leak_blocked: integrity.upstream_leak_blocked,
            protocol_break: integrity.protocol_break,
            protocol_break_reason: integrity.protocol_break_reason,
            verifier_confounders: integrity.verifier_confounders,
            hard_timeout: integrity.hard_timeout || Boolean(runnerResult.timedOut),
            premature_exit: integrity.premature_exit
          },
          regression_failures: pass ? 0 : 1,
          ...ctxMetrics,
          ...extraEval,
          wall_time_sec: Number(runnerResult.wallTimeSec.toFixed(1)),
          explore_time_sec: exploreTimeSec,
          tool_calls: toolCalls,
          tool_error_rate: toolCalls ? Number((toolErrors / toolCalls).toFixed(3)) : 0,
          input_tokens: runnerResult.usage.input_tokens,
          cached_tokens: runnerResult.usage.cached_tokens,
          output_tokens: runnerResult.usage.output_tokens,
          cost_usd: costBreakdown.normalized_cost_usd,
          reported_cost_usd: costBreakdown.reported_cost_usd,
          convergence_trace: [],
          compaction_events: compactionEvents
        };
        metrics.primary_failure_layer = attributeFailureLayer({ task, metrics, verifierOutput });
      } finally {
        removeWorktree(repoPath, worktreeDir);
      }
    }
  } catch (err) {
    finalStatus = "failed";
    verifierOutput = err.message || String(err);
    recordEvent({ type: "error", summary: verifierOutput });
    metrics = {
      pass: false,
      score: 0,
      anti_cheat_ok: true,
      wall_time_sec: Number(((Date.now() - startMs) / 1000).toFixed(1)),
      explore_time_sec: 0,
      tool_calls: toolCalls,
      tool_error_rate: 1,
      input_tokens: 0,
      cached_tokens: 0,
      output_tokens: 0,
      cost_usd: 0,
      compaction_events: compactionEvents,
      primary_failure_layer: "L3"
    };
  }

  const finishedMeta = {
    ...startedMeta,
    status: finalStatus,
    finished_at: new Date().toISOString(),
    final_answer: finalAnswer,
    verifier_output: verifierOutput,
    changed_files: changedFiles,
    metrics
  };
  saveRunMeta(finishedMeta);
  updatePlanProgress(meta.plan_id);
  broadcastEvent("run_status", { plan_id: meta.plan_id, run_id: runId, status: finalStatus, meta: finishedMeta });
}

/**
 * Start executing a queued plan asynchronously with bounded concurrency.
 */
export function startPlanExecution(planId) {
  const plan = getPlan(planId);
  if (!plan) throw new Error(`测评计划 ${planId} 不存在`);
  if (activePlans.has(planId)) return plan;

  const updated = {
    ...plan,
    status: "running",
    started_at: new Date().toISOString()
  };
  savePlan(updated);
  broadcastEvent("plan_progress", { plan_id: planId, status: "running", progress: updated.progress });

  const state = { cancelled: false };
  activePlans.set(planId, state);

  const queue = [...plan.run_ids];
  const workers = Array.from({ length: updated.concurrency }, async () => {
    while (queue.length > 0 && !state.cancelled) {
      const nextRunId = queue.shift();
      if (nextRunId) {
        await executeSingleRun(nextRunId);
      }
    }
  });

  Promise.all(workers).finally(() => {
    activePlans.delete(planId);
    const latest = updatePlanProgress(planId) || getPlan(planId);
    const finalPlan = {
      ...latest,
      status: state.cancelled ? "cancelled" : "completed",
      finished_at: new Date().toISOString()
    };
    savePlan(finalPlan);
    try {
      persistPlanReportFiles(planId);
    } catch {
      // Keep plan completion resilient if report disk write fails
    }
    broadcastEvent("plan_progress", { plan_id: planId, status: finalPlan.status, progress: finalPlan.progress });
  });

  return updated;
}

export function cancelPlanExecution(planId) {
  const state = activePlans.get(planId);
  if (state) {
    state.cancelled = true;
    return true;
  }
  return false;
}
