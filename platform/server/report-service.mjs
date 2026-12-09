import {
  getPlan,
  listRunsByPlan,
  listTasks,
  loadConfig,
  readRunEvents,
  readAttachedPlanAnalysis,
  savePlanReportArtifacts
} from "./store.mjs";
import { buildPlanReport } from "./report.mjs";
import { renderStandaloneReportHtml } from "./report-html.mjs";

/**
 * Load a plan's full telemetry + events + attached analysis and assemble its report.
 */
export function buildFullPlanReport(planId) {
  const plan = getPlan(planId);
  if (!plan) return null;
  const runs = listRunsByPlan(planId);
  const tasks = listTasks();
  const config = loadConfig();
  const runEventsMap = new Map(runs.map((r) => [r.id, readRunEvents(r.id)]));
  const attachedMarkdown = readAttachedPlanAnalysis(planId);

  return buildPlanReport({
    plan,
    runs,
    tasks,
    runEventsMap,
    config,
    attachedMarkdown
  });
}

/**
 * Build and atomically save `<planId>.html` and `<planId>-analysis.md` to `data/reports/`.
 */
export function persistPlanReportFiles(planId) {
  const report = buildFullPlanReport(planId);
  if (!report) return null;
  const html = renderStandaloneReportHtml(report);
  const markdown = report.analysis?.markdown || "";
  const paths = savePlanReportArtifacts(planId, { html, markdown });
  return { report, html, markdown, ...paths };
}
