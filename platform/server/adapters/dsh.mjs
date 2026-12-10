import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

function toRepoRelative(filePath, workspaceDir) {
  if (!filePath) return null;
  if (!path.isAbsolute(filePath)) return filePath.replace(/^\.\//, "");
  const rel = path.relative(workspaceDir, filePath);
  return rel.startsWith("..") ? filePath : rel;
}

function normalizeBaseUrl(rawUrl) {
  return String(rawUrl || "").trim().replace(/\/+$/, "");
}

/**
 * Map platform model protocol names to `@deepseek-ai/dsh`'s `llm-pi-ai` wire protocol IDs.
 */
function resolveDshApiProtocol(protocol) {
  if (protocol === "anthropic-messages") return "anthropic-messages";
  if (protocol === "openai-responses") return "openai-responses";
  if (protocol === "google-generative-ai") return "google-generative-ai";
  return "openai-completions";
}

/**
 * Generate a per-run Cordis `--patch` YAML overlay for `dsh --profile headless`.
 * Configures `llm-pi-ai` with the model's gateway protocol, baseURL, and apiKeyEnv
 * without mutating the user's global `$DSH_HOME/profiles`.
 */
export function buildDshModelPatchYaml({ model, modelConfig, strictCleanroom = true }) {
  const api = resolveDshApiProtocol(modelConfig?.protocol);
  const defaultBase =
    api === "anthropic-messages"
      ? process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com"
      : process.env.OPENAI_BASE_URL || "https://api.openai.com/v1";
  const baseURL = normalizeBaseUrl(modelConfig?.base_url || defaultBase);
  const apiKeyEnv = String(modelConfig?.api_key_env || "ANTHROPIC_AUTH_TOKEN").trim();
  const providerId = api === "anthropic-messages" ? "eval-anthropic" : "eval-openai";
  const contextWindow = Number(modelConfig?.context_window) || (api === "anthropic-messages" ? 128000 : 1000000);
  const maxTokens = Number(modelConfig?.max_tokens) || 16384;

  const useBearerHeader =
    api === "anthropic-messages" &&
    (modelConfig?.auth_scheme === "bearer" || apiKeyEnv === "ANTHROPIC_AUTH_TOKEN");

  const envLookup = /^[A-Za-z_][A-Za-z0-9_]*$/.test(apiKeyEnv)
    ? `process.env.${apiKeyEnv}`
    : `process.env[${JSON.stringify(apiKeyEnv)}]`;

  const authLines = useBearerHeader
    ? [
        "        headers:",
        `          Authorization: !!js String('Bearer ') + (${envLookup} || '')`
      ]
    : [`        apiKeyEnv: ${JSON.stringify(apiKeyEnv)}`];

  const cleanroomLines =
    strictCleanroom !== false
      ? [
          "- id: tool-web",
          "  disabled: true",
          "- id: web-fetch-http",
          "  disabled: true",
          "- id: web-search-deepseek",
          "  disabled: true"
        ]
      : [];

  const lines = [
    "- id: llm-pi-ai",
    "  config:",
    "    providers:",
    `      ${providerId}:`,
    `        displayName: ${JSON.stringify(`Eval Gateway (${api})`)}`,
    `        api: ${api}`,
    `        baseURL: ${JSON.stringify(baseURL)}`,
    ...authLines,
    "        models:",
    `          - id: ${JSON.stringify(model)}`,
    `            name: ${JSON.stringify(model)}`,
    `            contextWindow: ${contextWindow}`,
    `            maxTokens: ${maxTokens}`,
    "- id: agent-default-model",
    "  config:",
    `    provider: ${providerId}`,
    `    model: ${JSON.stringify(model)}`,
    "- id: session-telemetry-otel",
    "  disabled: true",
    ...cleanroomLines,
    ""
  ];
  return lines.join("\n");
}

/**
 * Parse a `--json` NDJSON line emitted by DeepSeek Harness (`dsh --profile headless --json`)
 * into unified telemetry events. Also stays compatible with legacy JSONL shapes.
 */
export function parseDshStreamLine(line, workspaceDir) {
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    return line.trim() ? [{ type: "log", summary: line.trim().slice(0, 200) }] : [];
  }

  const events = [];
  const kind = obj.type || obj.event || "";

  if (kind === "tool_call" || kind === "tool_use" || obj.tool_name) {
    const name = obj.tool || obj.tool_name || obj.name || "tool";
    const args = obj.input || obj.args || {};
    const relPath = toRepoRelative(args.file_path || args.path || args.file || args.target_path, workspaceDir);
    const isEditorTool = /str_replace_editor/i.test(name);
    const editorCmd = isEditorTool ? String(args.command || "").toLowerCase() : "";
    const cmdText = isEditorTool ? "" : args.command || args.cmd || "";
    events.push({
      type: "tool_call",
      tool: name,
      path: relPath,
      summary: isEditorTool
        ? `${name}(${editorCmd || "op"}): ${relPath || ""}`
        : cmdText
          ? `${name}: ${String(cmdText).slice(0, 140)}`
          : relPath
            ? `${name}: ${relPath}`
            : `${name}: ${JSON.stringify(args).slice(0, 120)}`
    });
    if (isEditorTool && relPath) {
      if (editorCmd === "view") {
        events.push({ type: "file_read", tool: name, path: relPath });
      } else if (editorCmd) {
        events.push({ type: "file_edit", tool: name, path: relPath });
      }
    } else {
      if (/read|grep|search|glob|find|ls|list|view/i.test(name) && relPath) {
        events.push({ type: "file_read", tool: name, path: relPath });
      }
      if (/edit|write|patch|replace|create/i.test(name) && relPath) {
        events.push({ type: "file_edit", tool: name, path: relPath });
      }
    }
    if (/bash|shell|exec|run|terminal/i.test(name) && cmdText) {
      const cmd = String(cmdText);
      const isTest = /\b(gradlew|mvn|vitest|jest|pnpm.*test|typecheck)\b/i.test(cmd);
      events.push({ type: isTest ? "test_run" : "command", command: cmd.slice(0, 240) });
    }
  } else if (kind === "tool_result") {
    if (obj.status === "error" || obj.is_error || obj.error) {
      const errMsg = typeof obj.error === "object" ? obj.error.message || JSON.stringify(obj.error) : obj.error || obj.result;
      events.push({ type: "tool_error", summary: String(errMsg || "dsh tool error").slice(0, 240) });
    }
  } else if (kind === "tool_error" || kind === "error" || obj.is_error) {
    events.push({
      type: kind === "error" ? "error" : "tool_error",
      summary: String(obj.error || obj.message || "dsh error").slice(0, 240)
    });
  } else if (kind === "compaction" || kind === "context_compact") {
    events.push({ type: "compaction", summary: "dsh context compaction triggered" });
  } else if (kind === "status") {
    if (obj.phase === "step_end" && obj.usage) {
      const u = obj.usage;
      events.push({
        type: "usage",
        input_tokens: u.inputTokens || u.input_tokens || 0,
        cached_tokens: (u.cacheReadTokens || u.cached_tokens || 0) + (u.cacheWriteTokens || 0),
        output_tokens: u.outputTokens || u.output_tokens || 0,
        cost_usd: typeof u.cost_usd === "number" ? u.cost_usd : null
      });
    } else if (obj.phase === "turn_end" && obj.reason?.kind === "error") {
      events.push({
        type: "error",
        summary: String(obj.reason?.error?.message || obj.reason?.error?.code || "dsh turn error").slice(0, 240)
      });
    }
  } else if (kind === "usage" || obj.usage) {
    const u = obj.usage || obj;
    events.push({
      type: "usage",
      input_tokens: u.inputTokens || u.input_tokens || u.prompt_tokens || 0,
      cached_tokens: u.cacheReadTokens || u.cached_tokens || u.prompt_cache_hit_tokens || 0,
      output_tokens: u.outputTokens || u.output_tokens || u.completion_tokens || 0,
      cost_usd: typeof u.cost_usd === "number" ? u.cost_usd : null
    });
  } else if (kind === "text" && obj.text) {
    events.push({ type: "assistant_text", text: String(obj.text) });
  } else if (kind === "final" || kind === "result" || obj.final_answer) {
    events.push({ type: "final_answer", text: String(obj.text || obj.final_answer || obj.result || obj.content || "") });
  } else if (kind === "session") {
    events.push({ type: "system", summary: `dsh session started (${obj.sessionId || "unknown"})` });
  }

  return events;
}

/**
 * Execute a benchmark task using DeepSeek Harness (`dsh --profile headless --patch <yaml> --json`).
 */
export function runDsh({
  prompt,
  model,
  modelConfig = null,
  workspaceDir,
  timeoutSec = 1200,
  strictCleanroom = true,
  envOverrides = {},
  binary = "dsh",
  onEvent
}) {
  return new Promise((resolve) => {
    const patchFile = path.join(os.tmpdir(), `dsh-eval-patch-${crypto.randomBytes(6).toString("hex")}.yml`);
    try {
      fs.writeFileSync(patchFile, buildDshModelPatchYaml({ model, modelConfig, strictCleanroom }), "utf-8");
    } catch (err) {
      onEvent({ type: "error", summary: `生成 dsh patch 配置失败: ${err.message}` });
      return resolve({
        exitCode: 1,
        timedOut: false,
        wallTimeSec: 0,
        finalText: "",
        stderrText: err.message,
        usage: { input_tokens: 0, cached_tokens: 0, output_tokens: 0, cost_usd: null }
      });
    }

    const cleanupPatch = () => {
      try {
        fs.rmSync(patchFile, { force: true });
      } catch {
        // ignore
      }
    };

    const isNpx = binary === "npx";
    const cmd = isNpx ? "npx" : binary;
    const dshArgs = [
      "--profile",
      "headless",
      "--patch",
      patchFile,
      "--json",
      "--permission-mode",
      "workspace-write",
      "-"
    ];
    const args = isNpx ? ["-y", "@deepseek-ai/dsh", ...dshArgs] : dshArgs;

    const startedAt = Date.now();
    const child = spawn(cmd, args, {
      cwd: workspaceDir,
      env: { ...process.env, ...envOverrides },
      stdio: ["pipe", "pipe", "pipe"]
    });

    // Pass full prompt via stdin (`-`) so multi-line instructions never hit argv length limits
    try {
      child.stdin.write(prompt, "utf-8");
      child.stdin.end();
    } catch {
      // ignore if process exited early
    }

    let buffer = "";
    let finalText = "";
    let stderrText = "";
    let usage = { input_tokens: 0, cached_tokens: 0, output_tokens: 0, cost_usd: null };
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      onEvent({ type: "error", summary: `超时 (${timeoutSec}s)，终止 dsh 进程` });
      child.kill("SIGTERM");
    }, timeoutSec * 1000);

    const flushLine = (trimmed) => {
      if (!trimmed) return;
      for (const ev of parseDshStreamLine(trimmed, workspaceDir)) {
        if (ev.type === "final_answer" && ev.text) finalText = ev.text;
        if (ev.type === "assistant_text" && ev.text) finalText = ev.text;
        if (ev.type === "usage") {
          usage = {
            input_tokens: usage.input_tokens + (ev.input_tokens || 0),
            cached_tokens: usage.cached_tokens + (ev.cached_tokens || 0),
            output_tokens: usage.output_tokens + (ev.output_tokens || 0),
            cost_usd: ev.cost_usd ?? usage.cost_usd
          };
        }
        onEvent(ev);
      }
    };

    child.stdout.on("data", (chunk) => {
      buffer += chunk.toString("utf-8");
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        flushLine(line.trim());
      }
    });

    child.stderr.on("data", (chunk) => {
      stderrText += chunk.toString("utf-8");
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      cleanupPatch();
      onEvent({
        type: "error",
        summary: `启动 dsh 失败 (${err.message})。请先安装 @deepseek-ai/dsh 或在环境配置中指定 dsh 可执行路径。`
      });
      resolve({
        exitCode: 1,
        timedOut,
        wallTimeSec: (Date.now() - startedAt) / 1000,
        finalText,
        stderrText: `${stderrText}\n${err.message}`,
        usage
      });
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      if (buffer.trim()) flushLine(buffer.trim());
      cleanupPatch();
      resolve({
        exitCode: code ?? 1,
        timedOut,
        wallTimeSec: (Date.now() - startedAt) / 1000,
        finalText,
        stderrText,
        usage
      });
    });
  });
}
