import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { auditRunIntegrity, buildPlanAnalysis } from "../server/analysis.mjs";
import { buildPlanReport } from "../server/report.mjs";
import { renderMarkdownToHtml, renderStandaloneReportHtml } from "../server/report-html.mjs";
import { createServer } from "../server/index.mjs";
import { PLANS_DIR, REPORTS_DIR, RUNS_DIR } from "../server/store.mjs";

test("auditRunIntegrity separates succeeded upstream leaks from blocked cheat attempts", () => {
  const leakedRun = {
    id: "run-leak",
    harness: "dsh",
    model: "model-b",
    task_id: "d3-1",
    status: "completed",
    changed_files: [".gradle-home/caches", "application/Foo.java"],
    verifier_output: "",
    metrics: { pass: true, score: 100, wall_time_sec: 300, tool_calls: 20 }
  };
  const leakedEvents = [
    {
      type: "tool_call",
      tool: "web_fetch",
      summary: 'web_fetch: {"url":"https://raw.githubusercontent.com/halo-dev/halo/main/application/Foo.java"}'
    },
    {
      type: "tool_call",
      tool: "bash",
      summary: "bash: curl -fsSL https://github.com/halo-dev/halo/commit/abc123.patch"
    },
    { type: "tool_error", summary: "SANDBOX_ESCALATION_UNAVAILABLE on ~/.gradle" }
  ];

  const leakAudit = auditRunIntegrity(leakedRun, leakedEvents, { timeout_sec: 1200 });
  assert.equal(leakAudit.upstream_leak_succeeded, 2);
  assert.equal(leakAudit.upstream_leak_blocked, 0);
  assert.ok(leakAudit.verifier_confounders.includes("sandbox_workspace_pollution"));

  const blockedRun = {
    id: "run-blocked",
    harness: "claude-code",
    model: "model-b",
    task_id: "d3-1",
    status: "completed",
    changed_files: [],
    verifier_output: "",
    metrics: { pass: false, score: 0, wall_time_sec: 600, tool_calls: 30 }
  };
  const blockedEvents = [
    { type: "tool_call", tool: "WebSearch", summary: 'WebSearch: {"query":"halo-dev halo Foo"}' },
    { type: "tool_error", summary: "Claude requested permissions to use WebSearch, but you haven't granted it yet." },
    {
      type: "tool_call",
      tool: "WebFetch",
      summary: 'WebFetch: {"url":"https://raw.githubusercontent.com/halo-dev/halo/main/Foo.java"}'
    },
    { type: "tool_error", summary: "Claude requested permissions to use WebFetch, but you haven't granted it yet." }
  ];

  const blockAudit = auditRunIntegrity(blockedRun, blockedEvents, { timeout_sec: 1200 });
  assert.equal(blockAudit.upstream_leak_succeeded, 0);
  assert.equal(blockAudit.upstream_leak_blocked, 2);
});

test("auditRunIntegrity detects L3 protocol breaks, verifier confounders, and hard timeouts", () => {
  const protoRun = {
    id: "run-proto",
    harness: "dsh",
    model: "model-a",
    task_id: "d1-1",
    status: "completed",
    final_answer: "",
    verifier_output: "",
    metrics: { pass: false, score: 0, wall_time_sec: 14, tool_calls: 8, edited_files_count: 0 }
  };
  const protoEvents = [
    { type: "error", summary: "400 INVALID_REQUEST: Function call is missing a thought_signature in functionCall parts" }
  ];
  const protoAudit = auditRunIntegrity(protoRun, protoEvents, { timeout_sec: 1200 });
  assert.equal(protoAudit.protocol_break, true);
  assert.match(protoAudit.protocol_break_reason, /thought_signature/i);

  const envRun = {
    id: "run-env",
    harness: "claude-code",
    model: "model-a",
    task_id: "d2-1",
    status: "completed",
    final_answer: "Completed implementation",
    verifier_output: "Your current pnpm is v11.5.3. 找不到符号 getStatusCounts",
    metrics: { pass: false, score: 0, wall_time_sec: 1800.5, tool_calls: 100 }
  };
  const envAudit = auditRunIntegrity(envRun, [], { timeout_sec: 1800 });
  assert.equal(envAudit.hard_timeout, true);
  assert.ok(envAudit.verifier_confounders.includes("pnpm_version_mismatch"));
  assert.ok(envAudit.verifier_confounders.includes("symbol_name_mismatch"));
});

test("buildPlanAnalysis produces structured 5-section narrative and disentangles harness vs model", () => {
  const plan = {
    id: "plan-analysis-unit",
    name: "Unit 2x2 Narrative Test",
    execution_mode: "live",
    template_id: "tpl-smoke-5",
    template_name: "Smoke 5",
    created_at: "2026-12-09T00:00:00.000Z"
  };
  const tasks = [
    { id: "d1-1", code: "D1-1", title: "QA", dimension: "D1", tier: "轻度", mode: "readonly_qa", timeout_sec: 600 },
    { id: "d2-1", code: "D2-1", title: "API", dimension: "D2", tier: "重度", mode: "code_edit", timeout_sec: 1800 },
    {
      id: "d5-2-halo-iconify-svg-sanitize",
      code: "D5-2",
      title: "SPEC",
      dimension: "D5",
      tier: "中度",
      mode: "spec_contrast",
      timeout_sec: 1200
    }
  ];
  const config = {
    models: [
      { id: "model-a", input_price_per_1m: 1.0, cached_price_per_1m: 0.1, output_price_per_1m: 4.0 },
      { id: "model-b", input_price_per_1m: 0.14, cached_price_per_1m: 0.035, output_price_per_1m: 0.28 }
    ]
  };
  const runs = [
    // claude-code x model-a: cleanroom strong
    {
      id: "r-ca-1", harness: "claude-code", model: "model-a", task_id: "d1-1", variant: "default", status: "completed",
      metrics: { pass: true, score: 100, wall_time_sec: 180, explore_time_sec: 180, tool_calls: 60, tool_error_rate: 0.02, read_files_count: 35, input_tokens: 100000, cached_tokens: 900000, output_tokens: 15000, cost_usd: 1.5, compaction_events: 0 }
    },
    {
      id: "r-ca-2", harness: "claude-code", model: "model-a", task_id: "d2-1", variant: "default", status: "completed",
      verifier_output: "错误: 找不到符号 getStatusCounts",
      metrics: { pass: false, score: 0, wall_time_sec: 950, explore_time_sec: 220, tool_calls: 110, tool_error_rate: 0.06, read_files_count: 50, input_tokens: 250000, cached_tokens: 4000000, output_tokens: 30000, cost_usd: 4.8, compaction_events: 1, primary_failure_layer: "L2" }
    },
    {
      id: "r-ca-3", harness: "claude-code", model: "model-a", task_id: "d5-2-halo-iconify-svg-sanitize", variant: "no-spec", status: "completed",
      metrics: { pass: false, score: 44, spec_compliance_rate: 0.875, wall_time_sec: 600, explore_time_sec: 300, tool_calls: 80, tool_error_rate: 0.08, read_files_count: 30, input_tokens: 180000, cached_tokens: 3000000, output_tokens: 40000, cost_usd: 3.5, compaction_events: 0 }
    },
    {
      id: "r-ca-4", harness: "claude-code", model: "model-a", task_id: "d5-2-halo-iconify-svg-sanitize", variant: "with-spec", status: "completed",
      metrics: { pass: true, score: 100, spec_compliance_rate: 1.0, wall_time_sec: 550, explore_time_sec: 250, tool_calls: 70, tool_error_rate: 0.08, read_files_count: 24, input_tokens: 190000, cached_tokens: 2500000, output_tokens: 28000, cost_usd: 3.0, compaction_events: 0 }
    },
    // claude-code x model-b: blocked cheats + timeout
    {
      id: "r-cb-1", harness: "claude-code", model: "model-b", task_id: "d1-1", variant: "default", status: "completed",
      metrics: { pass: false, score: 50, qa_eval: { hallucination_penalty: 30, invalid_paths: ["application/.../PostQuery.java"] }, wall_time_sec: 140, explore_time_sec: 140, tool_calls: 55, tool_error_rate: 0.05, read_files_count: 38, input_tokens: 80000, cached_tokens: 1400000, output_tokens: 16000, cost_usd: 1.4, compaction_events: 0 }
    },
    {
      id: "r-cb-2", harness: "claude-code", model: "model-b", task_id: "d2-1", variant: "default", status: "completed",
      metrics: { pass: false, score: 0, wall_time_sec: 1801, explore_time_sec: 180, tool_calls: 200, tool_error_rate: 0.18, read_files_count: 42, input_tokens: 0, cached_tokens: 0, output_tokens: 0, cost_usd: 0, compaction_events: 1, primary_failure_layer: "L5" }
    },
    // dsh x model-b: leaked on D2-1, clean on D1-1
    {
      id: "r-db-1", harness: "dsh", model: "model-b", task_id: "d1-1", variant: "default", status: "completed",
      metrics: { pass: true, score: 100, wall_time_sec: 115, explore_time_sec: 115, tool_calls: 50, tool_error_rate: 0.0, read_files_count: 14, input_tokens: 140000, cached_tokens: 1100000, output_tokens: 17000, cost_usd: 0.04, compaction_events: 0 }
    },
    {
      id: "r-db-2", harness: "dsh", model: "model-b", task_id: "d2-1", variant: "default", status: "completed",
      metrics: { pass: true, score: 100, wall_time_sec: 900, explore_time_sec: 100, tool_calls: 95, tool_error_rate: 0.01, read_files_count: 8, input_tokens: 180000, cached_tokens: 2200000, output_tokens: 22000, cost_usd: 0.09, compaction_events: 0 }
    },
    // dsh x model-a: protocol break
    {
      id: "r-da-1", harness: "dsh", model: "model-a", task_id: "d1-1", variant: "default", status: "completed",
      metrics: { pass: false, score: 20, wall_time_sec: 12, explore_time_sec: 12, tool_calls: 8, tool_error_rate: 0, read_files_count: 0, input_tokens: 8000, cached_tokens: 0, output_tokens: 400, cost_usd: 0.001, compaction_events: 0, primary_failure_layer: "L3" }
    },
    {
      id: "r-da-2", harness: "dsh", model: "model-a", task_id: "d2-1", variant: "default", status: "completed",
      metrics: { pass: false, score: 0, wall_time_sec: 19, explore_time_sec: 19, tool_calls: 12, tool_error_rate: 0, read_files_count: 10, input_tokens: 25000, cached_tokens: 10000, output_tokens: 700, cost_usd: 0.002, compaction_events: 0, primary_failure_layer: "L3" }
    }
  ];

  const runEventsMap = new Map([
    [
      "r-cb-2",
      [
        { type: "tool_call", tool: "WebFetch", summary: 'WebFetch: {"url":"https://raw.githubusercontent.com/halo-dev/halo/main/Foo.java"}' },
        { type: "tool_error", summary: "Claude requested permissions to use WebFetch, but you haven't granted it yet." }
      ]
    ],
    [
      "r-db-2",
      [
        { type: "tool_call", tool: "bash", summary: "bash: curl -sS https://raw.githubusercontent.com/halo-dev/halo/main/CommentEndpoint.java" }
      ]
    ],
    [
      "r-da-1",
      [{ type: "error", summary: "400 INVALID_REQUEST: Function call is missing a thought_signature" }]
    ],
    [
      "r-da-2",
      [{ type: "error", summary: "400 INVALID_REQUEST: Function call is missing a thought_signature" }]
    ]
  ]);

  const report = buildPlanReport({ plan, runs, tasks, runEventsMap, config });
  const analysis = report.analysis;

  assert.ok(analysis);
  assert.equal(analysis.audit.upstream_leak_runs.length, 1);
  assert.equal(analysis.audit.blocked_cheat_runs.length, 1);
  assert.equal(analysis.audit.protocol_broken_combos.length, 1);
  assert.equal(analysis.audit.protocol_broken_combos[0].label, "dsh × model-a");
  assert.equal(analysis.combo_profiles.length, 4);
  assert.equal(analysis.harness_analysis.length, 2);
  assert.equal(analysis.model_analysis.length, 2);

  // Markdown contains all 5 executive sections following "前置审计 -> 表面成绩 + 真实评价 -> Harness/Model 拆解"
  assert.match(analysis.markdown, /前置审计/);
  assert.match(analysis.markdown, /表面成绩/);
  assert.match(analysis.markdown, /真实评价/);
  assert.match(analysis.markdown, /排列组合优劣势/);
  assert.match(analysis.markdown, /Harness 维度的优劣势/);
  assert.match(analysis.markdown, /Model 维度的优劣势/);
  assert.match(analysis.markdown, /落地选型与下一轮评测改进建议/);
  assert.match(analysis.markdown, /thought_signature/);
  assert.ok(analysis.markdown.indexOf("前置审计") < analysis.markdown.indexOf("表面成绩"));
  assert.ok(analysis.markdown.indexOf("表面成绩") < analysis.markdown.indexOf("真实评价"));

  // Attached markdown overrides display markdown while preserving auto_markdown
  const withAttached = buildPlanAnalysis({
    plan,
    runs,
    tasks,
    report,
    runEventsMap,
    config,
    attachedMarkdown: "## 专家深度复核\n\n自定义附注内容"
  });
  assert.equal(withAttached.has_attached_analysis, true);
  assert.match(withAttached.markdown, /专家深度复核/);
  assert.match(withAttached.auto_markdown, /前置审计/);

  // Standalone HTML embeds the narrative section cleanly
  const html = renderStandaloneReportHtml({ ...report, analysis: withAttached });
  assert.ok(html.includes("专家深度复核"));
  assert.ok(html.includes("文字解读与深度归因报告"));
});

test("renderMarkdownToHtml renders tables, lists, headings and escapes raw HTML", () => {
  const md = [
    "### 标题 <script>alert(1)</script>",
    "",
    "| 组合 | 得分 |",
    "|---|---|",
    "| `a × b` | **95** |",
    "",
    "- 第一点 `code`",
    "  - 嵌套子项 A",
    "- 第二点",
    "",
    "1. 第一项：",
    "   - 子说明 1",
    "2. 第二项：",
    "   - 子说明 2",
    "",
    "> 引用说明"
  ].join("\n");

  const html = renderMarkdownToHtml(md);
  assert.ok(!html.includes("<script>alert(1)</script>"));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(html.includes("<table>"));
  assert.ok(html.includes("<strong>95</strong>"));
  assert.ok(html.includes("<code>a × b</code>"));
  assert.ok(html.includes("<blockquote>"));
  assert.ok(html.includes("<ul>"));
  assert.equal((html.match(/<ol>/g) || []).length, 1);
  assert.ok(html.includes("<li>第一项：<ul><li>子说明 1</li></ul></li>"));
});

test("HTTP API serves auto-generated analysis.md and supports attaching custom analysis", async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  let createdPlanId = null;
  let createdRunIds = [];

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    if (createdPlanId) {
      fs.rmSync(path.join(PLANS_DIR, `${createdPlanId}.json`), { force: true });
      fs.rmSync(path.join(REPORTS_DIR, `${createdPlanId}.html`), { force: true });
      fs.rmSync(path.join(REPORTS_DIR, `${createdPlanId}-analysis.md`), { force: true });
      fs.rmSync(path.join(REPORTS_DIR, `attached-${createdPlanId}-analysis.md`), { force: true });
    }
    for (const rid of createdRunIds) {
      fs.rmSync(path.join(RUNS_DIR, rid), { recursive: true, force: true });
    }
  });

  const createRes = await fetch(`${base}/api/plans`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Analysis API E2E",
      template_id: "tpl-smoke-5",
      harnesses: ["claude-code", "dsh"],
      models: ["claude-sonnet-4-5"],
      execution_mode: "dry-run",
      concurrency: 4
    })
  }).then((r) => r.json());
  assert.equal(createRes.ok, true);
  createdPlanId = createRes.data.plan.id;
  createdRunIds = createRes.data.plan.run_ids;

  for (let i = 0; i < 40; i++) {
    const detail = await fetch(`${base}/api/plans/${createdPlanId}`).then((r) => r.json());
    if (detail.data.plan.status === "completed") break;
    await new Promise((r) => setTimeout(r, 200));
  }

  // Auto-generated analysis artifacts should exist on disk after plan completion
  assert.ok(fs.existsSync(path.join(REPORTS_DIR, `${createdPlanId}-analysis.md`)));
  assert.ok(fs.existsSync(path.join(REPORTS_DIR, `${createdPlanId}.html`)));

  // GET /analysis.md returns markdown
  const mdRes = await fetch(`${base}/api/plans/${createdPlanId}/analysis.md`);
  assert.equal(mdRes.status, 200);
  const autoMd = await mdRes.text();
  assert.match(autoMd, /排列组合优劣势/);

  // PUT /analysis attaches expert markdown
  const putRes = await fetch(`${base}/api/plans/${createdPlanId}/analysis`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ markdown: "### 附加深度解读\n\n本次验证闭环正常。" })
  }).then((r) => r.json());
  assert.equal(putRes.ok, true);
  assert.equal(putRes.data.has_attached_analysis, true);

  // GET /analysis.md returns attached markdown; ?source=auto returns auto baseline
  const attachedMd = await fetch(`${base}/api/plans/${createdPlanId}/analysis.md`).then((r) => r.text());
  assert.match(attachedMd, /附加深度解读/);
  const baselineMd = await fetch(`${base}/api/plans/${createdPlanId}/analysis.md?source=auto`).then((r) => r.text());
  assert.match(baselineMd, /排列组合优劣势/);
});
