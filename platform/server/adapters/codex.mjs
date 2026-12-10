import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_OPENAI_BASE = "https://api.openai.com/v1";
const TEST_CMD_RE = /\b(gradlew|mvn|vitest|jest|pytest|cargo\s+test|go\s+test|pnpm.*test|typecheck)\b/i;
const READ_CMD_RE = /^\s*(?:cat|head|tail|nl|sed|less|bat)\b/;
const REPO_FILE_TOKEN_RE = /(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[A-Za-z0-9]+/g;

function toRepoRelative(filePath, workspaceDir) {
  if (!filePath) return null;
  if (!path.isAbsolute(filePath)) return filePath.replace(/^\.\//, "");
  const rel = path.relative(workspaceDir, filePath);
  return rel.startsWith("..") ? filePath : rel;
}

function normalizeBaseUrl(rawUrl) {
  return String(rawUrl || "").trim().replace(/\/+$/, "");
}

function tomlString(value) {
  return JSON.stringify(String(value ?? ""));
}

/**
 * Resolve Codex wire API from model configuration.
 * Modern Codex CLI (0.175+) requires `wire_api = "responses"` (`"chat"` was removed upstream).
 */
export function resolveCodexWireApi(modelConfig) {
  if (modelConfig?.wire_api === "responses" || modelConfig?.wire_api === "chat") {
    return modelConfig.wire_api;
  }
  return "responses";
}

/**
 * Build CLI arguments for OpenAI Codex CLI (`codex exec --json`).
 * Configures non-interactive headless execution, OS-level sandbox isolation,
 * strict cleanroom network/web_search blocking, and optional custom OpenAI-compatible
 * gateway routing via `-c` TOML overrides without mutating `~/.codex/config.toml`.
 */
export function buildCodexArgs({
  model,
  modelConfig = null,
  workspaceDir,
  strictCleanroom = true,
  readOnly = false
}) {
  const sandboxMode = readOnly ? "read-only" : "workspace-write";
  const args = [
    "exec",
    "--json",
    "--skip-git-repo-check",
    "--sandbox",
    sandboxMode,
    "-c",
    'approval_policy="never"'
  ];

  if (workspaceDir) {
    args.push("--cd", workspaceDir);
  }

  if (model) {
    args.push("--model", model);
  }

  if (strictCleanroom !== false) {
    args.push(
      "-c",
      "sandbox_workspace_write.network_access=false",
      "-c",
      'web_search="disabled"'
    );
  }

  if (modelConfig?.reasoning_effort) {
    args.push("-c", `model_reasoning_effort=${tomlString(modelConfig.reasoning_effort)}`);
  }

  const baseUrl = normalizeBaseUrl(modelConfig?.base_url);
  const apiKeyEnv = String(modelConfig?.api_key_env || "OPENAI_API_KEY").trim();
  const needsCustomProvider =
    (baseUrl && baseUrl !== DEFAULT_OPENAI_BASE) ||
    (apiKeyEnv && apiKeyEnv !== "OPENAI_API_KEY") ||
    Boolean(modelConfig?.wire_api);

  if (needsCustomProvider && modelConfig?.protocol !== "anthropic-messages") {
    const providerId = "eval_gateway";
    const wireApi = resolveCodexWireApi(modelConfig);
    args.push(
      "-c",
      `model_provider=${tomlString(providerId)}`,
      "-c",
      `model_providers.${providerId}.name="Eval Gateway"`,
      "-c",
      `model_providers.${providerId}.base_url=${tomlString(baseUrl || DEFAULT_OPENAI_BASE)}`,
      "-c",
      `model_providers.${providerId}.env_key=${tomlString(apiKeyEnv || "OPENAI_API_KEY")}`,
      "-c",
      `model_providers.${providerId}.wire_api=${tomlString(wireApi)}`
    );
  }

  // Read full multi-line task prompt from stdin to avoid argv length limits
  args.push("-");
  return args;
}

function extractReadPathsFromShell(command, workspaceDir) {
  if (!READ_CMD_RE.test(command)) return [];
  const matches = command.match(REPO_FILE_TOKEN_RE) || [];
  const unique = new Set();
  for (const m of matches) {
    const rel = toRepoRelative(m, workspaceDir);
    if (rel && !rel.startsWith("/")) unique.add(rel);
  }
  return [...unique];
}

function parseCompletedItem(item, workspaceDir) {
  if (!item || typeof item !== "object") return [];
  const itemType = item.type || "";
  const events = [];

  if (itemType === "agent_message" && item.text) {
    events.push({ type: "assistant_text", text: String(item.text) });
    return events;
  }

  if (itemType === "command_execution") {
    const cmd = String(item.command || "").trim();
    events.push({
      type: "tool_call",
      tool: "shell",
      summary: `shell: ${cmd.slice(0, 140)}`
    });
    if (cmd) {
      const isTest = TEST_CMD_RE.test(cmd);
      events.push({ type: isTest ? "test_run" : "command", command: cmd.slice(0, 240) });
      for (const rel of extractReadPathsFromShell(cmd, workspaceDir)) {
        events.push({ type: "file_read", tool: "shell", path: rel });
      }
    }
    const failed =
      item.status === "failed" ||
      (typeof item.exit_code === "number" && item.exit_code !== 0);
    if (failed) {
      const outSnippet = String(item.aggregated_output || item.error || `exit_code=${item.exit_code}`).trim();
      events.push({
        type: "tool_error",
        summary: outSnippet.slice(0, 240) || "codex command failed"
      });
    }
    return events;
  }

  if (itemType === "file_change") {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    for (const change of changes) {
      const relPath = toRepoRelative(change?.path || change?.file_path, workspaceDir);
      if (!relPath) continue;
      events.push({
        type: "tool_call",
        tool: "apply_patch",
        path: relPath,
        summary: `apply_patch(${change?.kind || "update"}): ${relPath}`
      });
      events.push({ type: "file_edit", tool: "apply_patch", path: relPath });
    }
    if (item.status === "failed") {
      events.push({ type: "tool_error", summary: String(item.error || "apply_patch failed").slice(0, 240) });
    }
    return events;
  }

  if (itemType === "mcp_tool_call") {
    const name = item.tool || item.name || "mcp_tool";
    events.push({
      type: "tool_call",
      tool: name,
      summary: `${item.server ? `${item.server}.` : ""}${name}`
    });
    if (item.status === "failed" || item.error) {
      const msg = typeof item.error === "object" ? item.error.message || JSON.stringify(item.error) : item.error;
      events.push({ type: "tool_error", summary: String(msg || "mcp tool error").slice(0, 240) });
    }
    return events;
  }

  if (itemType === "web_search") {
    const query = String(item.query || "").slice(0, 140);
    events.push({
      type: "tool_call",
      tool: "WebSearch",
      summary: `WebSearch: ${query}`
    });
    return events;
  }

  if (itemType === "compaction") {
    events.push({ type: "compaction", summary: "codex context compaction triggered" });
    return events;
  }

  if (itemType === "error") {
    events.push({ type: "error", summary: String(item.message || "codex item error").slice(0, 240) });
  }

  return events;
}

/**
 * Parse a single JSONL line emitted by `codex exec --json` into unified telemetry events.
 */
export function parseCodexStreamLine(line, workspaceDir) {
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    return line.trim() ? [{ type: "log", summary: line.trim().slice(0, 200) }] : [];
  }

  const events = [];
  const kind = obj.type || "";

  if (kind === "thread.started") {
    events.push({
      type: "system",
      summary: `codex thread started (${obj.thread_id || "unknown"})`
    });
  } else if (kind === "item.completed") {
    events.push(...parseCompletedItem(obj.item, workspaceDir));
  } else if (kind === "turn.completed") {
    const u = obj.usage || {};
    events.push({
      type: "usage",
      input_tokens: u.input_tokens || 0,
      cached_tokens: u.cached_input_tokens || u.cached_tokens || 0,
      output_tokens: u.output_tokens || 0,
      cost_usd: null,
      input_includes_cached: true
    });
  } else if (kind === "turn.failed" || kind === "error") {
    const msg =
      typeof obj.error === "object"
        ? obj.error?.message || JSON.stringify(obj.error)
        : obj.error || obj.message || "codex turn failed";
    events.push({ type: "error", summary: String(msg).slice(0, 240) });
  } else if (kind === "context_compacted" || kind === "compaction") {
    events.push({ type: "compaction", summary: "codex context compaction triggered" });
  }

  return events;
}

function createIsolatedCodexHome({ inheritAuth = false } = {}) {
  const dir = path.join(os.tmpdir(), `harness-codex-home-${crypto.randomBytes(6).toString("hex")}`);
  fs.mkdirSync(dir, { recursive: true });
  if (inheritAuth) {
    const srcAuth = path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "auth.json");
    if (fs.existsSync(srcAuth)) {
      try {
        fs.copyFileSync(srcAuth, path.join(dir, "auth.json"));
      } catch {
        // ignore if auth.json is unreadable
      }
    }
  }
  return dir;
}

function isCustomGatewayConfig(modelConfig) {
  const baseUrl = normalizeBaseUrl(modelConfig?.base_url);
  const apiKeyEnv = String(modelConfig?.api_key_env || "OPENAI_API_KEY").trim();
  return (
    (Boolean(baseUrl) && baseUrl !== DEFAULT_OPENAI_BASE) ||
    (Boolean(apiKeyEnv) && apiKeyEnv !== "OPENAI_API_KEY") ||
    Boolean(modelConfig?.wire_api)
  );
}

/**
 * Execute a benchmark task using OpenAI Codex CLI (`codex exec --json`).
 */
export function runCodex({
  prompt,
  model,
  modelConfig = null,
  workspaceDir,
  timeoutSec = 1200,
  strictCleanroom = true,
  readOnly = false,
  envOverrides = {},
  binary = "codex",
  onEvent
}) {
  return new Promise((resolve) => {
    const isNpx = binary === "npx";
    const cmd = isNpx ? "npx" : binary;
    const codexArgs = buildCodexArgs({
      model,
      modelConfig,
      workspaceDir,
      strictCleanroom,
      readOnly
    });
    const args = isNpx ? ["-y", "@openai/codex", ...codexArgs] : codexArgs;

    // Isolate CODEX_HOME per run so user desktop plugins/MCP/browser tools never contaminate cleanroom runs
    const isolatedHome = createIsolatedCodexHome({
      inheritAuth: !isCustomGatewayConfig(modelConfig)
    });
    const cleanupHome = () => {
      try {
        fs.rmSync(isolatedHome, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    };

    const startedAt = Date.now();
    const child = spawn(cmd, args, {
      cwd: workspaceDir,
      env: { ...process.env, ...envOverrides, CODEX_HOME: isolatedHome },
      stdio: ["pipe", "pipe", "pipe"]
    });

    try {
      child.stdin.write(prompt, "utf-8");
      child.stdin.end();
    } catch {
      // ignore if process exited early
    }

    let buffer = "";
    let finalText = "";
    let stderrText = "";
    let usage = {
      input_tokens: 0,
      cached_tokens: 0,
      output_tokens: 0,
      cost_usd: null,
      input_includes_cached: true
    };
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      onEvent({ type: "error", summary: `超时 (${timeoutSec}s)，终止 codex 进程` });
      child.kill("SIGTERM");
    }, timeoutSec * 1000);

    const flushLine = (trimmed) => {
      if (!trimmed) return;
      for (const ev of parseCodexStreamLine(trimmed, workspaceDir)) {
        if ((ev.type === "assistant_text" || ev.type === "final_answer") && ev.text) {
          finalText = ev.text;
        }
        if (ev.type === "usage") {
          usage = {
            ...usage,
            input_tokens: usage.input_tokens + (ev.input_tokens || 0),
            cached_tokens: usage.cached_tokens + (ev.cached_tokens || 0),
            output_tokens: usage.output_tokens + (ev.output_tokens || 0)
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
      cleanupHome();
      onEvent({
        type: "error",
        summary: `启动 codex 失败 (${err.message})。请先安装 @openai/codex（npm i -g @openai/codex）或在「环境自检」中配置 codex 路径。`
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
      cleanupHome();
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
