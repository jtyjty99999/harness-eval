import test from "node:test";
import assert from "node:assert/strict";
import { buildPlanReport } from "../server/report.mjs";
import { renderStandaloneReportHtml } from "../server/report-html.mjs";

test("buildPlanReport computes 2x2 metrics, decay slope, stability, and SPEC delta", () => {
  const plan = {
    id: "plan-test",
    name: "Test 2x2",
    execution_mode: "dry-run",
    template_id: "tpl-smoke-5",
    template_name: "Smoke 5",
    created_at: "2026-12-08T00:00:00.000Z"
  };
  const tasks = [
    { id: "t1", code: "D1-1", title: "QA", dimension: "D1", tier: "轻度" },
    { id: "t4", code: "D4-1", title: "Long", dimension: "D4", tier: "重度" },
    { id: "d5-2-halo-iconify-svg-sanitize", code: "D5-2", title: "SPEC", dimension: "D5", tier: "中度" }
  ];
  const runs = [
    {
      id: "r1", harness: "claude-code", model: "deepseek-v4.1-flash", task_id: "t1", variant: "default", status: "completed",
      metrics: { pass: true, score: 95, wall_time_sec: 40, explore_time_sec: 20, tool_calls: 8, input_tokens: 100000, cached_tokens: 60000, output_tokens: 5000, cost_usd: 0.01 }
    },
    {
      id: "r2", harness: "claude-code", model: "deepseek-v4.1-flash", task_id: "t4", variant: "default", status: "completed",
      metrics: { pass: true, score: 85, wall_time_sec: 200, explore_time_sec: 50, tool_calls: 30, input_tokens: 500000, cached_tokens: 300000, output_tokens: 20000, cost_usd: 0.05 }
    },
    {
      id: "r3", harness: "claude-code", model: "deepseek-v4.1-flash", task_id: "t4", variant: "default", status: "completed",
      metrics: { pass: false, score: 45, wall_time_sec: 220, explore_time_sec: 60, tool_calls: 35, input_tokens: 500000, cached_tokens: 300000, output_tokens: 20000, cost_usd: 0.05, primary_failure_layer: "L5" }
    },
    {
      id: "r4", harness: "claude-code", model: "deepseek-v4.1-flash", task_id: "d5-2-halo-iconify-svg-sanitize", variant: "no-spec", status: "completed",
      metrics: { pass: false, score: 50, spec_compliance_rate: 0.5, wall_time_sec: 80, explore_time_sec: 25, tool_calls: 12, input_tokens: 200000, cached_tokens: 100000, output_tokens: 8000, cost_usd: 0.02, primary_failure_layer: "L6" }
    },
    {
      id: "r5", harness: "claude-code", model: "deepseek-v4.1-flash", task_id: "d5-2-halo-iconify-svg-sanitize", variant: "with-spec", status: "completed",
      metrics: { pass: true, score: 100, spec_compliance_rate: 1.0, wall_time_sec: 75, explore_time_sec: 20, tool_calls: 10, input_tokens: 210000, cached_tokens: 120000, output_tokens: 8000, cost_usd: 0.02 }
    }
  ];

  const report = buildPlanReport({ plan, runs, tasks });
  assert.equal(report.combos.length, 1);
  const combo = report.combos[0];
  assert.equal(combo.passed_runs, 3);
  assert.equal(combo.decay_slope_pp, 65 - 95); // heavy avg (85+45)/2 = 65 minus light 95 = -30
  assert.equal(combo.failure_layers.L5, 1);
  assert.equal(combo.failure_layers.L6, 1);
  assert.equal(combo.spec_delta_pp, 50);
  assert.equal(combo.stability[0].pass_at_k, 1);
  assert.equal(combo.stability[0].pass_pow_k, 0);

  const html = renderStandaloneReportHtml(report);
  assert.ok(html.includes("<!doctype html>"));
  assert.ok(html.includes("claude-code × deepseek-v4.1-flash"));
});
