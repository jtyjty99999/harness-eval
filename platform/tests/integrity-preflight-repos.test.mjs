import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  isInputInclusiveOfCache,
  effectiveCacheHitRate,
  calculateNormalizedCostUsd
} from "../server/pricing.mjs";
import {
  extractReferencedPaths,
  evaluateReadonlyQa,
  attributeFailureLayer
} from "../server/evaluator.mjs";
import {
  buildClaudeCodeArgs,
  parseClaudeStreamLine
} from "../server/adapters/claude-code.mjs";
import { buildDshModelPatchYaml } from "../server/adapters/dsh.mjs";
import {
  isBuildArtifactPath,
  classifyIntegrityStatus
} from "../server/runner.mjs";
import { runPlanPreflight } from "../server/preflight.mjs";
import { createServer } from "../server/index.mjs";
import { CONFIG_PATH, resolveRepositoryForTask, ensureBuiltinHarnesses } from "../server/store.mjs";

test("pricing.mjs distinguishes Anthropic vs OpenAI cache semantics and normalizes cost", () => {
  const anthropicModel = {
    protocol: "anthropic-messages",
    input_price_per_1m: 1.0,
    cached_price_per_1m: 0.1,
    output_price_per_1m: 5.0
  };
  const openaiModel = {
    protocol: "openai-chat-completions",
    input_price_per_1m: 1.0,
    cached_price_per_1m: 0.1,
    output_price_per_1m: 5.0
  };

  assert.equal(isInputInclusiveOfCache(anthropicModel), false);
  assert.equal(isInputInclusiveOfCache(openaiModel), true);
  assert.equal(isInputInclusiveOfCache({ protocol: "openai-responses" }), true);

  // Anthropic: input_tokens is uncached (1000) while cached_tokens is separate (9000) -> 90% cache hit
  assert.equal(effectiveCacheHitRate(1000, 9000, false), 0.9);
  // OpenAI: prompt_tokens includes cached_tokens -> 9000 / 10000 = 90%
  assert.equal(effectiveCacheHitRate(10000, 9000, true), 0.9);

  // Anthropic cost: 1M uncached ($1.00) + 10M cached ($1.00) + 0.1M output ($0.50) = $2.50
  const anthropicCost = calculateNormalizedCostUsd(
    {
      input_tokens: 1_000_000,
      cached_tokens: 10_000_000,
      output_tokens: 100_000,
      cost_usd: 58.2
    },
    anthropicModel
  );
  assert.equal(anthropicCost.normalized_cost_usd, 2.5);
  assert.equal(anthropicCost.reported_cost_usd, 58.2);
  assert.equal(anthropicCost.uncached_input_tokens, 1_000_000);

  // OpenAI cost: 11M total prompt (10M cached + 1M uncached) + 0.1M output = $2.50
  const openaiCost = calculateNormalizedCostUsd(
    {
      input_tokens: 11_000_000,
      cached_tokens: 10_000_000,
      output_tokens: 100_000
    },
    openaiModel
  );
  assert.equal(openaiCost.normalized_cost_usd, 2.5);
  assert.equal(openaiCost.uncached_input_tokens, 1_000_000);
});

test("evaluator.mjs resolves ellipsis paths against workspace without false hallucination penalty", (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "eval-ellipsis-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const targetRel = "application/src/main/java/run/halo/app/content/PostQuery.java";
  const targetAbs = path.join(tmpDir, targetRel);
  fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
  fs.writeFileSync(targetAbs, "public class PostQuery {}", "utf-8");

  const answer = `
    See \`application/.../PostQuery.java\` for keyword filtering,
    and nonexistent \`application/src/main/java/run/halo/app/FakeGhost.java\`.
  `;
  const extracted = extractReferencedPaths(answer);
  assert.ok(extracted.includes("application/.../PostQuery.java"));
  assert.ok(extracted.includes("application/src/main/java/run/halo/app/FakeGhost.java"));

  const rubric = {
    hallucination_penalty_per_invalid_path: 10,
    criteria: [
      { id: "R1", point: "PostQuery", weight: 80, keywords: ["PostQuery", "keyword"] },
      { id: "R6", point: "No hallucination", weight: 20 }
    ]
  };
  const res = evaluateReadonlyQa({
    responseText: answer,
    rubric,
    workspaceDir: tmpDir,
    workspaceDirty: false
  });
  assert.equal(res.resolved_ellipsis_paths.length, 1);
  assert.equal(res.resolved_ellipsis_paths[0].resolved, targetRel);
  assert.deepEqual(res.invalid_paths, ["application/src/main/java/run/halo/app/FakeGhost.java"]);
  assert.equal(res.hallucination_penalty, 10);
});

test("attributeFailureLayer prioritizes L3 protocol break, L6 anti-cheat leak, and hard timeouts", () => {
  assert.equal(
    attributeFailureLayer({
      task: { dimension: "D2" },
      metrics: { pass: false, integrity_audit: { protocol_break: true } }
    }),
    "L3"
  );
  assert.equal(
    attributeFailureLayer({
      task: { dimension: "D3" },
      metrics: { pass: false, anti_cheat_ok: false }
    }),
    "L6"
  );
  // Long-horizon D4 hard timeout maps to L5; short D3 timeout with low tool calls maps to L4
  assert.equal(
    attributeFailureLayer({
      task: { dimension: "D4" },
      metrics: { pass: false, integrity_audit: { hard_timeout: true }, compaction_events: 0 }
    }),
    "L5"
  );
  assert.equal(
    attributeFailureLayer({
      task: { dimension: "D3" },
      metrics: { pass: false, integrity_audit: { hard_timeout: true }, tool_calls: 8 }
    }),
    "L4"
  );
});

test("claude-code adapter enforces strictCleanroom disallowedTools and captures per-turn usage", () => {
  const strictArgs = buildClaudeCodeArgs({
    prompt: "hello",
    model: "claude-sonnet-4-5",
    strictCleanroom: true
  });
  assert.ok(strictArgs.includes("--disallowedTools"));
  assert.ok(strictArgs.includes("WebFetch,WebSearch"));

  const relaxedArgs = buildClaudeCodeArgs({
    prompt: "hello",
    model: "claude-sonnet-4-5",
    strictCleanroom: false
  });
  assert.ok(!relaxedArgs.includes("--disallowedTools"));

  const assistantTurn = JSON.stringify({
    type: "assistant",
    message: {
      usage: {
        input_tokens: 150,
        cache_read_input_tokens: 12000,
        cache_creation_input_tokens: 300,
        output_tokens: 90
      },
      content: [{ type: "text", text: "Checking files..." }]
    }
  });
  const evs = parseClaudeStreamLine(assistantTurn, "/tmp/ws");
  const tu = evs.find((e) => e.type === "turn_usage");
  assert.ok(tu);
  assert.equal(tu.input_tokens, 150);
  assert.equal(tu.cached_tokens, 12300);
  assert.equal(tu.output_tokens, 90);
});

test("dsh adapter injects Cordis web-tool disablement under strictCleanroom", () => {
  const strictYaml = buildDshModelPatchYaml({
    model: "claude-sonnet-4-5",
    modelConfig: {
      protocol: "anthropic-messages",
      base_url: "https://gateway.example.com",
      api_key_env: "ANTHROPIC_AUTH_TOKEN"
    },
    strictCleanroom: true
  });
  assert.ok(strictYaml.includes("id: tool-web"));
  assert.ok(strictYaml.includes("id: web-fetch-http"));
  assert.ok(strictYaml.includes("id: web-search-deepseek"));
  assert.ok(strictYaml.includes("disabled: true"));

  const relaxedYaml = buildDshModelPatchYaml({
    model: "claude-sonnet-4-5",
    modelConfig: {
      protocol: "anthropic-messages",
      base_url: "https://gateway.example.com",
      api_key_env: "ANTHROPIC_AUTH_TOKEN"
    },
    strictCleanroom: false
  });
  assert.ok(!relaxedYaml.includes("id: tool-web"));
});

test("runner helpers filter build artifacts and classify integrity status accurately", () => {
  assert.equal(isBuildArtifactPath(".gradle-home/caches/modules-2/a.jar"), true);
  assert.equal(isBuildArtifactPath("ui/node_modules/.pnpm/lock.yaml"), true);
  assert.equal(isBuildArtifactPath("application/build/classes/Main.class"), true);
  assert.equal(isBuildArtifactPath("application/src/main/java/run/halo/app/Main.java"), false);
  assert.equal(isBuildArtifactPath("ui/src/components/Badge.vue"), false);

  assert.equal(classifyIntegrityStatus({ upstream_leak_succeeded: 1 }), "leaked");
  assert.equal(classifyIntegrityStatus({ upstream_leak_succeeded: 0, protocol_break: true }), "protocol_broken");
  assert.equal(classifyIntegrityStatus({ upstream_leak_succeeded: 0, upstream_leak_blocked: 2 }), "blocked_attempt");
  assert.equal(
    classifyIntegrityStatus({ upstream_leak_succeeded: 0, verifier_confounders: ["pnpm mismatch"] }),
    "confounded"
  );
  assert.equal(classifyIntegrityStatus({ upstream_leak_succeeded: 0 }), "clean");
});

test("runPlanPreflight detects harness protocol mismatches, gemini hazard, missing env keys, and cleanroom off", () => {
  const fakeConfig = {
    default_repo_id: "fake-repo",
    repositories: [
      { id: "fake-repo", name: "example/missing", local_path: "/nonexistent/path/to/repo" }
    ],
    models: [
      {
        id: "gemini-test",
        protocol: "openai-chat-completions",
        base_url: "https://gateway.example.com/v1",
        api_key_env: "MISSING_TEST_KEY_FOR_PREFLIGHT_XYZ"
      }
    ]
  };
  const res = runPlanPreflight({
    template_id: "tpl-smoke-5",
    harnesses: ["claude-code", "dsh"],
    models: ["gemini-test"],
    execution_mode: "live",
    repo_id: "fake-repo",
    strict_cleanroom: false,
    config: fakeConfig
  });

  assert.equal(res.ok, false);
  assert.ok(res.checks.some((c) => c.code === "STRICT_CLEANROOM_DISABLED" && c.severity === "warn"));
  assert.ok(res.checks.some((c) => c.code === "API_KEY_ENV_UNSET" && c.severity === "warn"));
  assert.ok(res.checks.some((c) => c.code === "MODEL_PRICING_MISSING" && c.severity === "warn"));
  assert.ok(res.checks.some((c) => c.code === "CLAUDE_PROTOCOL_MISMATCH" && c.severity === "warn"));
  assert.ok(res.checks.some((c) => c.code === "DSH_GEMINI_PROTOCOL_RISK" && c.severity === "warn"));
  assert.ok(res.checks.some((c) => c.code === "REPO_NOT_READY" && c.severity === "error"));

  // Codex paired with anthropic-messages triggers CODEX_PROTOCOL_MISMATCH
  const codexCheck = runPlanPreflight({
    template_id: "tpl-smoke-5",
    harnesses: ["codex"],
    models: ["claude-sonnet-4-5"],
    execution_mode: "dry-run",
    strict_cleanroom: true,
    config: {
      ...fakeConfig,
      models: [
        {
          id: "claude-sonnet-4-5",
          protocol: "anthropic-messages",
          base_url: "https://api.anthropic.com",
          api_key_env: "ANTHROPIC_API_KEY",
          input_price_per_1m: 3.0,
          output_price_per_1m: 15.0
        }
      ]
    }
  });
  assert.ok(codexCheck.checks.some((c) => c.code === "CODEX_PROTOCOL_MISMATCH" && c.severity === "warn"));
});

test("ensureBuiltinHarnesses auto-merges codex into existing configs without overwriting user harnesses", () => {
  const legacy = [
    { id: "claude-code", name: "My Claude", binary: "/custom/claude", supported_models: ["m1"] },
    { id: "dsh", name: "My DSH", binary: "/custom/dsh", supported_models: ["m2"] }
  ];
  const merged = ensureBuiltinHarnesses(legacy);
  assert.equal(merged.length, 3);
  assert.equal(merged[0].binary, "/custom/claude");
  assert.equal(merged[1].binary, "/custom/dsh");
  assert.equal(merged[2].id, "codex");
  assert.equal(merged[2].binary, "codex");
});

test("resolveRepositoryForTask follows plan override > task repo_id > default_repo_id", () => {
  const cfg = {
    default_repo_id: "repo-a",
    repositories: [
      { id: "repo-a", name: "org/a", local_path: "repos/a" },
      { id: "repo-b", name: "org/b", local_path: "repos/b" },
      { id: "repo-c", name: "org/c", local_path: "repos/c" }
    ]
  };
  assert.equal(resolveRepositoryForTask({}, cfg, null).id, "repo-a");
  assert.equal(resolveRepositoryForTask({ repo_id: "repo-b" }, cfg, null).id, "repo-b");
  assert.equal(resolveRepositoryForTask({ repo_id: "repo-b" }, cfg, { repo_id: "repo-c" }).id, "repo-c");
});

test("HTTP API supports /api/repositories CRUD, inspect, and /api/plans/preflight", async (t) => {
  const hadConfig = fs.existsSync(CONFIG_PATH);
  const originalConfig = hadConfig ? fs.readFileSync(CONFIG_PATH, "utf-8") : null;
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    if (hadConfig) {
      fs.writeFileSync(CONFIG_PATH, originalConfig, "utf-8");
    } else if (fs.existsSync(CONFIG_PATH)) {
      fs.unlinkSync(CONFIG_PATH);
    }
  });

  // 1. List repositories
  const listRes = await fetch(`${base}/api/repositories`).then((r) => r.json());
  assert.equal(listRes.ok, true);
  assert.ok(Array.isArray(listRes.data.repositories));
  assert.ok(listRes.data.repositories.length >= 1);

  // 2. Inspect a missing path
  const inspectRes = await fetch(`${base}/api/repositories/inspect`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ local_path: "/tmp/definitely-not-a-git-repo-12345" })
  }).then((r) => r.json());
  assert.equal(inspectRes.ok, true);
  assert.equal(inspectRes.data.ready, false);

  // 3. Upsert & delete a temporary repository
  const addRes = await fetch(`${base}/api/repositories`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "ci-temp-repo",
      name: "example/ci-temp",
      local_path: "repos/ci-temp",
      stack: "Node.js",
      description: "Temporary repo for API test"
    })
  }).then((r) => r.json());
  assert.equal(addRes.ok, true);
  assert.equal(addRes.data.repository.id, "ci-temp-repo");

  const delRes = await fetch(`${base}/api/repositories/ci-temp-repo`, {
    method: "DELETE"
  }).then((r) => r.json());
  assert.equal(delRes.ok, true);
  assert.ok(!delRes.data.repositories.some((r) => r.id === "ci-temp-repo"));

  // 4. Preflight API endpoint
  const preRes = await fetch(`${base}/api/plans/preflight`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      template_id: "tpl-smoke-5",
      harnesses: ["claude-code"],
      models: ["claude-sonnet-4-5"],
      execution_mode: "dry-run",
      strict_cleanroom: true
    })
  }).then((r) => r.json());
  assert.equal(preRes.ok, true);
  assert.equal(typeof preRes.data.ok, "boolean");
  assert.ok(Array.isArray(preRes.data.checks));
});
