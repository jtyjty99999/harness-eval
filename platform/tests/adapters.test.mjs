import test from "node:test";
import assert from "node:assert/strict";
import { parseClaudeStreamLine } from "../server/adapters/claude-code.mjs";
import { parseDshStreamLine, buildDshModelPatchYaml } from "../server/adapters/dsh.mjs";
import { buildCodexArgs, parseCodexStreamLine, resolveCodexWireApi } from "../server/adapters/codex.mjs";

test("parseClaudeStreamLine maps tool_use, compaction, and result usage events", () => {
  const ws = "/tmp/halo";

  const readLine = JSON.stringify({
    type: "assistant",
    message: {
      content: [
        { type: "tool_use", name: "Read", input: { file_path: "/tmp/halo/api/ListResult.java" } },
        { type: "tool_use", name: "Bash", input: { command: "./gradlew :application:test" } }
      ]
    }
  });
  const evs = parseClaudeStreamLine(readLine, ws);
  assert.ok(evs.some((e) => e.type === "file_read" && e.path === "api/ListResult.java"));
  assert.ok(evs.some((e) => e.type === "test_run"));

  const compactLine = JSON.stringify({ type: "system", subtype: "compact_boundary" });
  const cEvs = parseClaudeStreamLine(compactLine, ws);
  assert.equal(cEvs[0].type, "compaction");

  const resLine = JSON.stringify({
    type: "result",
    result: "All tests pass",
    total_cost_usd: 0.123,
    usage: { input_tokens: 1000, cache_read_input_tokens: 600, output_tokens: 200 }
  });
  const rEvs = parseClaudeStreamLine(resLine, ws);
  assert.ok(rEvs.some((e) => e.type === "usage" && e.cached_tokens === 600 && e.cost_usd === 0.123));
  assert.ok(rEvs.some((e) => e.type === "final_answer" && e.text === "All tests pass"));
});

test("parseDshStreamLine maps dsh tool calls and usage into unified telemetry", () => {
  const ws = "/tmp/halo";
  const editLine = JSON.stringify({
    type: "tool_call",
    tool: "edit_file",
    args: { file_path: "/tmp/halo/ui/src/App.vue" }
  });
  const evs = parseDshStreamLine(editLine, ws);
  assert.ok(evs.some((e) => e.type === "tool_call" && e.path === "ui/src/App.vue"));
  assert.ok(evs.some((e) => e.type === "file_edit" && e.path === "ui/src/App.vue"));

  const usageLine = JSON.stringify({
    type: "usage",
    prompt_tokens: 5000,
    prompt_cache_hit_tokens: 2500,
    completion_tokens: 400
  });
  const uEvs = parseDshStreamLine(usageLine, ws);
  assert.equal(uEvs[0].input_tokens, 5000);
  assert.equal(uEvs[0].cached_tokens, 2500);
  assert.equal(uEvs[0].output_tokens, 400);

  // Real dsh --profile headless --json events
  const stepEndLine = JSON.stringify({
    type: "status",
    phase: "step_end",
    turn: 1,
    step: 1,
    usage: { inputTokens: 1200, cacheReadTokens: 800, outputTokens: 250, totalTokens: 1450 }
  });
  const stepEvs = parseDshStreamLine(stepEndLine, ws);
  assert.equal(stepEvs[0].type, "usage");
  assert.equal(stepEvs[0].input_tokens, 1200);
  assert.equal(stepEvs[0].cached_tokens, 800);
  assert.equal(stepEvs[0].output_tokens, 250);

  const errResultLine = JSON.stringify({
    type: "tool_result",
    callId: "c1",
    status: "error",
    result: "Permission denied"
  });
  const errEvs = parseDshStreamLine(errResultLine, ws);
  assert.equal(errEvs[0].type, "tool_error");

  const finalLine = JSON.stringify({
    type: "final",
    sessionId: "s-1",
    reason: { kind: "completed" },
    text: "Fixed successfully"
  });
  const finalEvs = parseDshStreamLine(finalLine, ws);
  assert.equal(finalEvs[0].type, "final_answer");
  assert.equal(finalEvs[0].text, "Fixed successfully");

  const viewLine = JSON.stringify({
    type: "tool_call",
    tool: "str_replace_editor",
    input: { command: "view", path: "/tmp/halo/api/ListResult.java" }
  });
  const viewEvs = parseDshStreamLine(viewLine, ws);
  assert.ok(viewEvs.some((e) => e.type === "file_read" && e.path === "api/ListResult.java"));
  assert.ok(!viewEvs.some((e) => e.type === "file_edit"));

  const replaceLine = JSON.stringify({
    type: "tool_call",
    tool: "str_replace_editor",
    input: { command: "str_replace", path: "/tmp/halo/api/ListResult.java" }
  });
  const replaceEvs = parseDshStreamLine(replaceLine, ws);
  assert.ok(replaceEvs.some((e) => e.type === "file_edit" && e.path === "api/ListResult.java"));
  assert.ok(!replaceEvs.some((e) => e.type === "file_read"));
});

test("buildDshModelPatchYaml generates valid Cordis patch overlays for Anthropic and OpenAI gateways", () => {
  const dsYaml = buildDshModelPatchYaml({
    model: "claude-sonnet-4-5",
    modelConfig: {
      protocol: "anthropic-messages",
      base_url: "https://gateway.example.com/",
      api_key_env: "ANTHROPIC_AUTH_TOKEN"
    }
  });
  assert.ok(dsYaml.includes("api: anthropic-messages"));
  assert.ok(dsYaml.includes('baseURL: "https://gateway.example.com"'));
  assert.ok(dsYaml.includes("Authorization: !!js"));
  assert.ok(dsYaml.includes("ANTHROPIC_AUTH_TOKEN"));
  assert.ok(!dsYaml.includes("apiKeyEnv:"));
  assert.ok(dsYaml.includes('model: "claude-sonnet-4-5"'));

  const gemYaml = buildDshModelPatchYaml({
    model: "gpt-4.1",
    modelConfig: {
      protocol: "openai-chat-completions",
      base_url: "https://gateway.example.com/v1",
      api_key_env: "ANTHROPIC_AUTH_TOKEN"
    }
  });
  assert.ok(gemYaml.includes("api: openai-completions"));
  assert.ok(gemYaml.includes('baseURL: "https://gateway.example.com/v1"'));
  assert.ok(gemYaml.includes('model: "gpt-4.1"'));
});

test("buildCodexArgs enforces sandbox, strictCleanroom, and custom gateway TOML overrides", () => {
  assert.equal(resolveCodexWireApi({ protocol: "openai-responses" }), "responses");
  assert.equal(resolveCodexWireApi({ protocol: "openai-chat-completions" }), "chat");
  assert.equal(resolveCodexWireApi({ wire_api: "responses" }), "responses");

  const strictArgs = buildCodexArgs({
    model: "gpt-4.1",
    modelConfig: {
      protocol: "openai-chat-completions",
      base_url: "https://gateway.example.com/v1/",
      api_key_env: "CUSTOM_OPENAI_KEY",
      reasoning_effort: "medium"
    },
    workspaceDir: "/tmp/halo",
    strictCleanroom: true,
    readOnly: true
  });
  assert.equal(strictArgs[0], "exec");
  assert.ok(strictArgs.includes("--json"));
  assert.ok(strictArgs.includes("--skip-git-repo-check"));
  assert.ok(strictArgs.includes("read-only"));
  assert.ok(strictArgs.includes("sandbox_workspace_write.network_access=false"));
  assert.ok(strictArgs.includes('web_search="disabled"'));
  assert.ok(strictArgs.includes("features.web_search_request=false"));
  assert.ok(strictArgs.includes('model_reasoning_effort="medium"'));
  assert.ok(strictArgs.includes('model_provider="eval_gateway"'));
  assert.ok(strictArgs.includes('model_providers.eval_gateway.base_url="https://gateway.example.com/v1"'));
  assert.ok(strictArgs.includes('model_providers.eval_gateway.env_key="CUSTOM_OPENAI_KEY"'));
  assert.ok(strictArgs.includes('model_providers.eval_gateway.wire_api="chat"'));
  assert.equal(strictArgs[strictArgs.length - 1], "-");

  const defaultOpenAiArgs = buildCodexArgs({
    model: "o4-mini",
    modelConfig: {
      protocol: "openai-responses",
      base_url: "https://api.openai.com/v1",
      api_key_env: "OPENAI_API_KEY"
    },
    workspaceDir: "/tmp/halo",
    strictCleanroom: false,
    readOnly: false
  });
  assert.ok(defaultOpenAiArgs.includes("workspace-write"));
  assert.ok(!defaultOpenAiArgs.includes("sandbox_workspace_write.network_access=false"));
  assert.ok(!defaultOpenAiArgs.includes('model_provider="eval_gateway"'));
});

test("parseCodexStreamLine maps codex exec JSONL events into unified telemetry", () => {
  const ws = "/tmp/halo";

  const startEvs = parseCodexStreamLine(JSON.stringify({ type: "thread.started", thread_id: "thr_123" }), ws);
  assert.equal(startEvs[0].type, "system");
  assert.ok(startEvs[0].summary.includes("thr_123"));

  const msgEvs = parseCodexStreamLine(
    JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Fixed the bug." } }),
    ws
  );
  assert.deepEqual(msgEvs, [{ type: "assistant_text", text: "Fixed the bug." }]);

  const readCmdEvs = parseCodexStreamLine(
    JSON.stringify({
      type: "item.completed",
      item: {
        type: "command_execution",
        command: "cat application/src/main/java/run/halo/app/Main.java",
        exit_code: 0,
        status: "completed"
      }
    }),
    ws
  );
  assert.ok(readCmdEvs.some((e) => e.type === "tool_call" && e.tool === "shell"));
  assert.ok(readCmdEvs.some((e) => e.type === "command"));
  assert.ok(readCmdEvs.some((e) => e.type === "file_read" && e.path === "application/src/main/java/run/halo/app/Main.java"));

  const failedTestEvs = parseCodexStreamLine(
    JSON.stringify({
      type: "item.completed",
      item: {
        type: "command_execution",
        command: "./gradlew :application:test",
        exit_code: 1,
        status: "failed",
        aggregated_output: "AssertionError"
      }
    }),
    ws
  );
  assert.ok(failedTestEvs.some((e) => e.type === "test_run"));
  assert.ok(failedTestEvs.some((e) => e.type === "tool_error" && e.summary.includes("AssertionError")));

  const patchEvs = parseCodexStreamLine(
    JSON.stringify({
      type: "item.completed",
      item: {
        type: "file_change",
        status: "completed",
        changes: [{ path: "/tmp/halo/ui/src/Badge.vue", kind: "update" }]
      }
    }),
    ws
  );
  assert.ok(patchEvs.some((e) => e.type === "tool_call" && e.tool === "apply_patch" && e.path === "ui/src/Badge.vue"));
  assert.ok(patchEvs.some((e) => e.type === "file_edit" && e.path === "ui/src/Badge.vue"));

  const webSearchEvs = parseCodexStreamLine(
    JSON.stringify({
      type: "item.completed",
      item: { type: "web_search", query: "halo-dev/halo PR 10786" }
    }),
    ws
  );
  assert.ok(webSearchEvs.some((e) => e.type === "tool_call" && e.tool === "WebSearch"));

  const usageEvs = parseCodexStreamLine(
    JSON.stringify({
      type: "turn.completed",
      usage: { input_tokens: 10000, cached_input_tokens: 7500, output_tokens: 400 }
    }),
    ws
  );
  assert.equal(usageEvs[0].type, "usage");
  assert.equal(usageEvs[0].input_tokens, 10000);
  assert.equal(usageEvs[0].cached_tokens, 7500);
  assert.equal(usageEvs[0].output_tokens, 400);
  assert.equal(usageEvs[0].input_includes_cached, true);

  const failEvs = parseCodexStreamLine(
    JSON.stringify({ type: "turn.failed", error: { message: "rate_limit_exceeded" } }),
    ws
  );
  assert.equal(failEvs[0].type, "error");
  assert.ok(failEvs[0].summary.includes("rate_limit_exceeded"));
});
