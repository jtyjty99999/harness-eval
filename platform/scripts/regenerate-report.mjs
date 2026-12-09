import { persistPlanReportFiles } from "../server/report-service.mjs";

const planId = process.argv[2];
if (!planId) {
  process.stderr.write("Usage: node platform/scripts/regenerate-report.mjs <planId>\n");
  process.exit(1);
}

const saved = persistPlanReportFiles(planId);
if (!saved) {
  process.stderr.write(`Plan not found: ${planId}\n`);
  process.exit(1);
}

process.stdout.write(
  JSON.stringify(
    {
      plan_id: planId,
      html_path: saved.htmlPath,
      html_bytes: Buffer.byteLength(saved.html, "utf-8"),
      md_path: saved.mdPath,
      md_bytes: Buffer.byteLength(saved.markdown, "utf-8"),
      has_attached_analysis: saved.report.analysis?.has_attached_analysis || false,
      auto_md_bytes: Buffer.byteLength(saved.report.analysis?.auto_markdown || "", "utf-8")
    },
    null,
    2
  ) + "\n"
);
