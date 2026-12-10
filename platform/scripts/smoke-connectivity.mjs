import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runClaudeCode } from "../server/adapters/claude-code.mjs";
import { runDsh } from "../server/adapters/dsh.mjs";
import { runCodex } from "../server/adapters/codex.mjs";
import { loadConfig } from "../server/store.mjs";

const cfg = loadConfig();
const ws = path.join(os.tmpdir(), "harness-smoke-ws");
fs.mkdirSync(ws, { recursive: true });
const prompt = "Do not use any tools. Reply with exactly one word: PONG";
const requestedHarnesses = process.env.SMOKE_HARNESSES
  ? new Set(process.env.SMOKE_HARNESSES.split(",").map((s) => s.trim()).filter(Boolean))
  : new Set(["claude-code", "dsh", "codex"]);
const requestedModels = process.env.SMOKE_MODELS
  ? new Set(process.env.SMOKE_MODELS.split(",").map((s) => s.trim()).filter(Boolean))
  : null;
const harnessMap = new Map((cfg.harnesses || []).map((h) => [h.id, h]));

const jobs = [];
for (const modelCfg of cfg.models) {
  if (requestedModels && !requestedModels.has(modelCfg.id)) continue;
  if (requestedHarnesses.has("claude-code") && modelCfg.protocol === "anthropic-messages") {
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
        text: res.finalText.trim().slice(0, 80),
        usage: res.usage,
        error: errors[0] || (res.exitCode !== 0 ? res.stderrText.trim().slice(0, 220) : "")
      };
    });
  }

  if (requestedHarnesses.has("dsh")) {
    jobs.push(async () => {
      const t0 = Date.now();
      const errors = [];
      const res = await runDsh({
        prompt,
        model: modelCfg.id,
        modelConfig: modelCfg,
        workspaceDir: ws,
        timeoutSec: 60,
        binary: harnessMap.get("dsh")?.binary || "dsh",
        onEvent: (ev) => {
          if (ev.type === "error") errors.push(ev.summary);
        }
      });
      return {
        cell: `dsh × ${modelCfg.id}`,
        ok: res.exitCode === 0 && /pong/i.test(res.finalText),
        exitCode: res.exitCode,
        sec: ((Date.now() - t0) / 1000).toFixed(1),
        text: res.finalText.trim().slice(0, 80),
        usage: res.usage,
        error: errors[0] || (res.exitCode !== 0 ? res.stderrText.trim().slice(0, 220) : "")
      };
    });
  }

  if (requestedHarnesses.has("codex") && modelCfg.protocol !== "anthropic-messages") {
    jobs.push(async () => {
      const t0 = Date.now();
      const errors = [];
      const res = await runCodex({
        prompt,
        model: modelCfg.id,
        modelConfig: modelCfg,
        workspaceDir: ws,
        timeoutSec: 60,
        readOnly: true,
        binary: harnessMap.get("codex")?.binary || "codex",
        onEvent: (ev) => {
          if (ev.type === "error") errors.push(ev.summary);
        }
      });
      return {
        cell: `codex × ${modelCfg.id}`,
        ok: res.exitCode === 0 && /pong/i.test(res.finalText),
        exitCode: res.exitCode,
        sec: ((Date.now() - t0) / 1000).toFixed(1),
        text: res.finalText.trim().slice(0, 80),
        usage: res.usage,
        error: errors.join(" | ") || (res.exitCode !== 0 ? res.stderrText.trim().slice(-400) : "")
      };
    });
  }
}

const results = await Promise.all(jobs.map((fn) => fn()));
for (const r of results) {
  const badge = r.ok ? "PASS" : "FAIL";
  console.log(
    `[${badge}] ${r.cell} | exit=${r.exitCode} | ${r.sec}s | text=${JSON.stringify(r.text)} | in=${r.usage.input_tokens} out=${r.usage.output_tokens}`
  );
  if (r.error) console.log(`       err: ${r.error}`);
}

const allOk = results.every((r) => r.ok);
process.exit(allOk ? 0 : 1);
