import { spawn } from "node:child_process";
import path from "node:path";

function toRepoRelative(filePath, workspaceDir) {
  if (!filePath) return null;
  if (!path.isAbsolute(filePath)) return filePath.replace(/^\.\//, "");
  const rel = path.relative(workspaceDir, filePath);
  return rel.startsWith("..") ? filePath : rel;
}

/**
 * Parse a single stream-json line from Claude Code CLI into unified telemetry events.
 */
export function parseClaudeStreamLine(line, workspaceDir) {
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    return [];
  }
  const events = [];

  if (obj.type === "assistant" && Array.isArray(obj.message?.content)) {
    for (const block of obj.message.content) {
      if (block.type === "tool_use") {
        const name = block.name || "unknown";
        const input = block.input || {};
        const relPath = toRepoRelative(input.file_path || input.path, workspaceDir);
        events.push({
          type: "tool_call",
          tool: name,
          path: relPath,
          summary: input.command
            ? `${name}: ${String(input.command).slice(0, 140)}`
            : relPath
              ? `${name}: ${relPath}`
              : `${name}: ${JSON.stringify(input).slice(0, 120)}`
        });
        if (/^(Read|Glob|Grep|LS)$/i.test(name) && relPath) {
          events.push({ type: "file_read", tool: name, path: relPath });
        }
        if (/^(Edit|Write|MultiEdit|NotebookEdit)$/i.test(name) && relPath) {
          events.push({ type: "file_edit", tool: name, path: relPath });
        }
        if (/^Bash$/i.test(name) && input.command) {
          const cmd = String(input.command);
          const isTest = /\b(gradlew|mvn|vitest|jest|pnpm.*test|typecheck)\b/i.test(cmd);
          events.push({
            type: isTest ? "test_run" : "command",
            command: cmd.slice(0, 240)
          });
        }
      } else if (block.type === "text" && block.text) {
        events.push({ type: "assistant_text", text: block.text });
      }
    }
  }

  if (obj.type === "assistant" && obj.message?.usage) {
    const u = obj.message.usage;
    events.push({
      type: "turn_usage",
      input_tokens: u.input_tokens || 0,
      cached_tokens: (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0),
      output_tokens: u.output_tokens || 0
    });
  }

  if (obj.type === "user" && Array.isArray(obj.message?.content)) {
    for (const block of obj.message.content) {
      if (block.type === "tool_result" && block.is_error) {
        events.push({
          type: "tool_error",
          summary: String(block.content || "tool error").slice(0, 240)
        });
      }
    }
  }

  if (obj.type === "system" && obj.subtype === "compact_boundary") {
    events.push({ type: "compaction", summary: "Claude Code context compaction triggered" });
  }

  if (obj.type === "result") {
    const usage = obj.usage || {};
    events.push({
      type: "usage",
      input_tokens: usage.input_tokens || 0,
      cached_tokens: (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0),
      output_tokens: usage.output_tokens || 0,
      cost_usd: typeof obj.total_cost_usd === "number" ? obj.total_cost_usd : null
    });
    if (obj.result) {
      events.push({ type: "final_answer", text: String(obj.result) });
    }
  }

  return events;
}

/**
 * Build CLI arguments for Claude Code execution, enforcing cleanroom tool restrictions when enabled.
 */
export function buildClaudeCodeArgs({ prompt, model, strictCleanroom = true }) {
  const args = [
    "-p",
    prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--permission-mode",
    "acceptEdits",
    "--allowedTools",
    "Read,Glob,Grep,Edit,Write,Bash(./gradlew:*),Bash(pnpm:*),Bash(git status:*),Bash(git diff:*)"
  ];
  if (strictCleanroom !== false) {
    args.push("--disallowedTools", "WebFetch,WebSearch");
  }
  if (model) {
    args.push("--model", model);
  }
  return args;
}

/**
 * Execute a benchmark task using local Claude Code CLI (`claude -p --output-format stream-json`).
 */
export function runClaudeCode({
  prompt,
  model,
  workspaceDir,
  timeoutSec = 1200,
  strictCleanroom = true,
  envOverrides = {},
  onEvent
}) {
  return new Promise((resolve) => {
    const args = buildClaudeCodeArgs({ prompt, model, strictCleanroom });

    const startedAt = Date.now();
    const child = spawn("claude", args, {
      cwd: workspaceDir,
      env: { ...process.env, ...envOverrides },
      stdio: ["ignore", "pipe", "pipe"]
    });

    let buffer = "";
    let finalText = "";
    let stderrText = "";
    let finalUsage = { input_tokens: 0, cached_tokens: 0, output_tokens: 0, cost_usd: null };
    let hasFinalUsage = false;
    let turnUsage = { input_tokens: 0, cached_tokens: 0, output_tokens: 0, cost_usd: null };
    let timedOut = false;

    const resolveEffectiveUsage = () => {
      if (hasFinalUsage && (finalUsage.input_tokens > 0 || finalUsage.cached_tokens > 0 || finalUsage.output_tokens > 0)) {
        return finalUsage;
      }
      return turnUsage;
    };

    const timer = setTimeout(() => {
      timedOut = true;
      onEvent({ type: "error", summary: `超时 (${timeoutSec}s)，终止 Claude Code 进程` });
      child.kill("SIGTERM");
    }, timeoutSec * 1000);

    const flushLine = (trimmed) => {
      if (!trimmed) return;
      const parsedEvents = parseClaudeStreamLine(trimmed, workspaceDir);
      for (const ev of parsedEvents) {
        if (ev.type === "final_answer") finalText = ev.text;
        if (ev.type === "assistant_text") finalText = ev.text;
        if (ev.type === "turn_usage") {
          turnUsage = {
            input_tokens: turnUsage.input_tokens + (ev.input_tokens || 0),
            cached_tokens: turnUsage.cached_tokens + (ev.cached_tokens || 0),
            output_tokens: turnUsage.output_tokens + (ev.output_tokens || 0),
            cost_usd: null
          };
          continue;
        }
        if (ev.type === "usage") {
          hasFinalUsage = true;
          finalUsage = {
            input_tokens: finalUsage.input_tokens + (ev.input_tokens || 0),
            cached_tokens: finalUsage.cached_tokens + (ev.cached_tokens || 0),
            output_tokens: finalUsage.output_tokens + (ev.output_tokens || 0),
            cost_usd: ev.cost_usd ?? finalUsage.cost_usd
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
      const text = chunk.toString("utf-8");
      stderrText += text;
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      onEvent({ type: "error", summary: `启动 claude 失败: ${err.message}` });
      resolve({
        exitCode: 1,
        timedOut,
        wallTimeSec: (Date.now() - startedAt) / 1000,
        finalText,
        stderrText: `${stderrText}\n${err.message}`,
        usage: resolveEffectiveUsage()
      });
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      if (buffer.trim()) flushLine(buffer.trim());
      const effectiveUsage = resolveEffectiveUsage();
      if (!hasFinalUsage && (effectiveUsage.input_tokens > 0 || effectiveUsage.output_tokens > 0)) {
        onEvent({
          type: "usage",
          ...effectiveUsage,
          source: "turn_usage_fallback"
        });
      }
      resolve({
        exitCode: code ?? 1,
        timedOut,
        wallTimeSec: (Date.now() - startedAt) / 1000,
        finalText,
        stderrText,
        usage: effectiveUsage
      });
    });
  });
}
