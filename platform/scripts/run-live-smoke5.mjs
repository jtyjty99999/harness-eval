import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server/index.mjs";
import { loadConfig, getPlan, listRunsByPlan, listTasks } from "../server/store.mjs";
import { createPlan, startPlanExecution } from "../server/runner.mjs";
import { buildPlanReport } from "../server/report.mjs";
import { renderStandaloneReportHtml } from "../server/report-html.mjs";
import { runClaudeCode } from "../server/adapters/claude-code.mjs";
import { runDsh } from "../server/adapters/dsh.mjs";

const PORT = Number(process.env.PORT || 4322);
const CONCURRENCY = Number(process.env.CONCURRENCY || 2);
const SKIP_SMOKE = process.env.SKIP_SMOKE === "1";
const LOG_PATH = path.resolve(import.meta.dirname, "..", "data", "live-smoke5.log");

function log(line) {
  const text = String(line);
  console.log(text);
  try {
    fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
    fs.appendFileSync(LOG_PATH, `${text}\n`, "utf-8");
  } catch {
    // ignore log write failure
  }
}

async function verifyConnectivity() {
  const cfg = loadConfig();
  const ws = path.join(os.tmpdir(), "harness-smoke-ws");
  fs.mkdirSync(ws, { recursive: true });
  const prompt = "Do not use any tools. Reply with exactly one word: PONG";

  const jobs = [];
  for (const modelCfg of cfg.models) {
    jobs.push(async () => {
      const t0 = Date.now();
      const errors = [];
      const res = await runClaudeCode({
        prompt,
        model: modelCfg.id,
        workspaceDir: ws,
        timeoutSec: 60,
        envOverrides:
          modelCfg.protocol === "anthropic-messages" && modelCfg.base_url
            ? { ANTHROPIC_BASE_URL: modelCfg.base_url }
            : {},
        onEvent: (ev) => {
          if (ev.type === "error") errors.push(ev.summary);
        }
      });
      return {
        cell: `claude-code × ${modelCfg.id}`,
        ok: res.exitCode === 0 && /pong/i.test(res.finalText),
        exitCode: res.exitCode,
        sec: ((Date.now() - t0) / 1000).toFixed(1),
        text: res.finalText.trim().slice(0, 60),
        error: errors[0] || (res.exitCode !== 0 ? res.stderrText.trim().slice(0, 200) : "")
      };
    });
    jobs.push(async () => {
      const t0 = Date.now();
      const errors = [];
      const res = await runDsh({
        prompt,
        model: modelCfg.id,
        modelConfig: modelCfg,
        workspaceDir: ws,
        timeoutSec: 60,
        onEvent: (ev) => {
          if (ev.type === "error") errors.push(ev.summary);
        }
      });
      return {
        cell: `dsh × ${modelCfg.id}`,
        ok: res.exitCode === 0 && /pong/i.test(res.finalText),
        exitCode: res.exitCode,
        sec: ((Date.now() - t0) / 1000).toFixed(1),
        text: res.finalText.trim().slice(0, 60),
        error: errors[0] || (res.exitCode !== 0 ? res.stderrText.trim().slice(0, 200) : "")
      };
    });
  }

  log("[1/3] 校验 2×2 Harness × Model 连通性...");
  const results = await Promise.all(jobs.map((fn) => fn()));
  for (const r of results) {
    log(
      `  [${r.ok ? "PASS" : "FAIL"}] ${r.cell} | exit=${r.exitCode} | ${r.sec}s | text=${JSON.stringify(r.text)}`
    );
    if (r.error) log(`         err: ${r.error}`);
  }
  return results.every((r) => r.ok);
}

async function main() {
  try {
    fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
    fs.writeFileSync(LOG_PATH, `=== Live Smoke-5 Start ${new Date().toISOString()} ===\n`, "utf-8");
  } catch {
    // ignore
  }

  if (!SKIP_SMOKE) {
    const ok = await verifyConnectivity();
    if (!ok) {
      log("连通性预检未全部通过，已中止 Smoke-5 实测。");
      process.exit(1);
    }
  }

  const server = createServer();
  await new Promise((resolve) => {
    server.listen(PORT, "127.0.0.1", () => {
      log(`[2/3] 测评平台已就绪：http://127.0.0.1:${PORT}`);
      resolve();
    });
  });

  const cfg = loadConfig();
  const harnesses = process.env.HARNESSES
    ? process.env.HARNESSES.split(",").map((s) => s.trim()).filter(Boolean)
    : cfg.harnesses.map((h) => h.id);
  const models = process.env.MODELS
    ? process.env.MODELS.split(",").map((s) => s.trim()).filter(Boolean)
    : cfg.models.map((m) => m.id);

  const { plan } = createPlan({
    name: `Live Smoke-5 · ${harnesses.length}×${models.length} 实测 (${new Date().toISOString().slice(0, 16).replace("T", " ")})`,
    template_id: "tpl-smoke-5",
    harnesses,
    models,
    execution_mode: "live",
    concurrency: CONCURRENCY
  });

  log(`[3/3] 启动实测计划 ${plan.id}（共 ${plan.progress.total} runs，并发=${CONCURRENCY}）`);
  log(`      实时进度看板：http://127.0.0.1:${PORT}/?plan=${plan.id}`);
  startPlanExecution(plan.id);

  let lastSummary = "";
  while (true) {
    await new Promise((r) => setTimeout(r, 15000));
    const current = getPlan(plan.id);
    const p = current.progress;
    const summary = `status=${current.status} completed=${p.completed}/${p.total} passed=${p.passed} failed=${p.failed} running=${p.running}`;
    if (summary !== lastSummary) {
      log(`[${new Date().toLocaleTimeString("zh-CN")}] ${summary}`);
      lastSummary = summary;
    }
    if (current.status === "completed" || current.status === "cancelled") {
      break;
    }
  }

  const finalPlan = getPlan(plan.id);
  const runs = listRunsByPlan(plan.id);
  const tasks = listTasks();
  const report = buildPlanReport({ plan: finalPlan, runs, tasks });
  const html = renderStandaloneReportHtml(report);
  const reportDir = path.resolve(import.meta.dirname, "..", "data", "reports");
  fs.mkdirSync(reportDir, { recursive: true });
  const reportFile = path.join(reportDir, `${plan.id}.html`);
  fs.writeFileSync(reportFile, html, "utf-8");

  log("\n=== Live Smoke-5 · 2×2 实测汇总 ===");
  for (const cell of report.combos || []) {
    log(
      `  ${cell.label}: pass=${cell.passed_runs}/${cell.completed_runs} (${Math.round((cell.pass_rate || 0) * 100)}%) | avgScore=${cell.avg_score} | wall=${cell.total_wall_time_sec}s | totalCost=$${cell.total_cost_usd}`
    );
  }
  log(`\n独立 HTML 报告已保存：${reportFile}`);
  log(`Web 看板持续运行于：http://127.0.0.1:${PORT}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
