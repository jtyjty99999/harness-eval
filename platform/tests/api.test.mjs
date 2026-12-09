import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "../server/index.mjs";
import { PLANS_DIR, REPORTS_DIR, RUNS_DIR } from "../server/store.mjs";

test("HTTP API end-to-end: tasks, templates, dry-run plan execution, attribution, and HTML report", async (t) => {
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

  // 1. List tasks & templates
  const tasksRes = await fetch(`${base}/api/tasks`).then((r) => r.json());
  assert.equal(tasksRes.ok, true);
  assert.ok(tasksRes.data.length >= 10);

  const tplRes = await fetch(`${base}/api/templates`).then((r) => r.json());
  assert.equal(tplRes.ok, true);
  assert.ok(tplRes.data.some((x) => x.id === "tpl-smoke-5"));

  // 2. Launch a quick 1x1 dry-run plan using smoke-5
  const createRes = await fetch(`${base}/api/plans`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "CI Integration Smoke",
      template_id: "tpl-smoke-5",
      harnesses: ["claude-code"],
      models: ["claude-sonnet-4-5"],
      execution_mode: "dry-run",
      concurrency: 4
    })
  }).then((r) => r.json());
  assert.equal(createRes.ok, true);
  createdPlanId = createRes.data.plan.id;
  createdRunIds = createRes.data.plan.run_ids;
  assert.equal(createdRunIds.length, 6); // 5 smoke tasks + 1 extra D5-2 spec contrast run

  // 3. Poll until completed
  let planDetail;
  for (let i = 0; i < 40; i++) {
    planDetail = await fetch(`${base}/api/plans/${createdPlanId}`).then((r) => r.json());
    if (planDetail.data.plan.status === "completed") break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.equal(planDetail.data.plan.status, "completed");
  assert.equal(planDetail.data.plan.progress.completed, 6);

  // 4. Patch attribution on first run
  const firstRunId = createdRunIds[0];
  const patchRes = await fetch(`${base}/api/runs/${firstRunId}/attribution`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ primary_failure_layer: "L2", attribution_note: "Reviewed by test" })
  }).then((r) => r.json());
  assert.equal(patchRes.ok, true);
  assert.equal(patchRes.data.metrics.primary_failure_layer, "L2");

  // 5. Fetch JSON report & standalone HTML report
  const repRes = await fetch(`${base}/api/plans/${createdPlanId}/report`).then((r) => r.json());
  assert.equal(repRes.ok, true);
  assert.equal(repRes.data.combos.length, 1);

  const htmlRes = await fetch(`${base}/api/plans/${createdPlanId}/report.html`);
  assert.equal(htmlRes.status, 200);
  const htmlText = await htmlRes.text();
  assert.ok(htmlText.includes("CI Integration Smoke"));
});
