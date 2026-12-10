import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { URL, pathToFileURL } from "node:url";

import {
  loadConfig,
  saveConfig,
  listRepositories,
  upsertRepository,
  deleteRepository,
  resolveRepoLocalPath,
  loadRegistry,
  listTasks,
  getTask,
  createTask,
  listTemplates,
  saveTemplate,
  listPlans,
  getPlan,
  listRunsByPlan,
  getRunMeta,
  readRunEvents,
  readRunDiff,
  updateRunAttribution,
  saveAttachedPlanAnalysis
} from "./store.mjs";
import { checkEnvironmentHealth, inspectGitRepository } from "./adapters/env-check.mjs";
import { createPlan, startPlanExecution, cancelPlanExecution, subscribeSse } from "./runner.mjs";
import { renderStandaloneReportHtml } from "./report-html.mjs";
import { validateAttachedMarkdown } from "./analysis.mjs";
import { buildFullPlanReport, persistPlanReportFiles } from "./report-service.mjs";
import { runPlanPreflight } from "./preflight.mjs";

const WEB_DIR = path.resolve(import.meta.dirname, "..", "web");
const STANDARD_DOC_PATH = path.resolve(import.meta.dirname, "..", "..", "harness-benchmark-standard.html");
const PORT = Number(process.env.PORT || 4321);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml"
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk.toString("utf-8");
      if (raw.length > 4 * 1024 * 1024) {
        reject(new Error("Payload too large"));
      }
    });
    req.on("end", () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function serveStatic(res, filePath) {
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }
  const ext = path.extname(filePath);
  res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
  fs.createReadStream(filePath).pipe(res);
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = parsedUrl.pathname;
    const method = req.method || "GET";

    try {
      // SSE Stream
      if (method === "GET" && pathname === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
          Connection: "keep-alive"
        });
        res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, ts: new Date().toISOString() })}\n\n`);
        const unsubscribe = subscribeSse(res, {
          planId: parsedUrl.searchParams.get("planId") || null,
          runId: parsedUrl.searchParams.get("runId") || null
        });
        const keepalive = setInterval(() => {
          try {
            res.write(": ping\n\n");
          } catch {
            clearInterval(keepalive);
          }
        }, 20000);
        req.on("close", () => {
          clearInterval(keepalive);
          unsubscribe();
        });
        return;
      }

      // Config & Environment Health
      if (method === "GET" && pathname === "/api/config") {
        return sendJson(res, 200, { ok: true, data: loadConfig() });
      }
      if (method === "PUT" && pathname === "/api/config") {
        const body = await readBody(req);
        return sendJson(res, 200, { ok: true, data: saveConfig(body) });
      }
      if (method === "GET" && pathname === "/api/env-check") {
        const cfg = loadConfig();
        return sendJson(res, 200, { ok: true, data: checkEnvironmentHealth(cfg, cfg.java_home) });
      }

      // Experiment Repositories CRUD & Git Inspect
      if (method === "GET" && pathname === "/api/repositories") {
        const cfg = loadConfig();
        const health = checkEnvironmentHealth(cfg, cfg.java_home);
        return sendJson(res, 200, {
          ok: true,
          data: {
            default_repo_id: cfg.default_repo_id,
            repositories: health.repositories
          }
        });
      }
      if (method === "POST" && pathname === "/api/repositories") {
        const body = await readBody(req);
        const { config: updatedCfg, repository } = upsertRepository(body);
        const inspected = inspectGitRepository(repository.resolved_path);
        return sendJson(res, 201, {
          ok: true,
          data: {
            default_repo_id: updatedCfg.default_repo_id,
            repository: { ...repository, ...inspected, path: repository.local_path }
          }
        });
      }
      if (method === "POST" && pathname === "/api/repositories/inspect") {
        const body = await readBody(req);
        const rawPath = String(body.local_path || "").trim();
        const resolved = rawPath ? resolveRepoLocalPath(rawPath) : "";
        const inspected = inspectGitRepository(resolved, {
          baseCommit: String(body.base_commit || "").trim()
        });
        return sendJson(res, 200, {
          ok: true,
          data: { ...inspected, path: rawPath }
        });
      }
      const repoDelMatch = pathname.match(/^\/api\/repositories\/([^/]+)$/);
      if (method === "DELETE" && repoDelMatch) {
        const repoId = decodeURIComponent(repoDelMatch[1]);
        const updated = deleteRepository(repoId);
        return sendJson(res, 200, {
          ok: true,
          data: {
            default_repo_id: updated.default_repo_id,
            repositories: listRepositories(updated)
          }
        });
      }

      // Standard & Tasks (Step 1)
      if (method === "GET" && pathname === "/api/standard") {
        return sendJson(res, 200, { ok: true, data: loadRegistry() });
      }
      if (method === "GET" && pathname === "/api/tasks") {
        return sendJson(res, 200, { ok: true, data: listTasks() });
      }
      if (method === "POST" && pathname === "/api/tasks") {
        const body = await readBody(req);
        const created = createTask(body);
        return sendJson(res, 201, { ok: true, data: created });
      }
      const taskMatch = pathname.match(/^\/api\/tasks\/([^/]+)$/);
      if (method === "GET" && taskMatch) {
        const task = getTask(decodeURIComponent(taskMatch[1]));
        if (!task) return sendJson(res, 404, { ok: false, error: "用例不存在" });
        return sendJson(res, 200, { ok: true, data: task });
      }

      // Templates (Step 2)
      if (method === "GET" && pathname === "/api/templates") {
        return sendJson(res, 200, { ok: true, data: listTemplates() });
      }
      if (method === "POST" && pathname === "/api/templates") {
        const body = await readBody(req);
        const saved = saveTemplate(body);
        return sendJson(res, 201, { ok: true, data: saved });
      }

      // Plans (Step 3)
      if (method === "POST" && pathname === "/api/plans/preflight") {
        const body = await readBody(req);
        const result = runPlanPreflight(body || {});
        return sendJson(res, 200, { ok: true, data: result });
      }
      if (method === "GET" && pathname === "/api/plans") {
        return sendJson(res, 200, { ok: true, data: listPlans() });
      }
      if (method === "POST" && pathname === "/api/plans") {
        const body = await readBody(req);
        const { plan, runs } = createPlan(body);
        if (body.auto_start !== false) {
          startPlanExecution(plan.id);
        }
        return sendJson(res, 201, { ok: true, data: { plan: getPlan(plan.id), runs } });
      }
      const planMatch = pathname.match(/^\/api\/plans\/([^/]+)$/);
      if (method === "GET" && planMatch) {
        const planId = decodeURIComponent(planMatch[1]);
        const plan = getPlan(planId);
        if (!plan) return sendJson(res, 404, { ok: false, error: "测评计划不存在" });
        return sendJson(res, 200, { ok: true, data: { plan, runs: listRunsByPlan(planId) } });
      }
      const planCancelMatch = pathname.match(/^\/api\/plans\/([^/]+)\/cancel$/);
      if (method === "POST" && planCancelMatch) {
        const cancelled = cancelPlanExecution(decodeURIComponent(planCancelMatch[1]));
        return sendJson(res, 200, { ok: true, data: { cancelled } });
      }

      // Runs & Telemetry (Step 4 & Step 5)
      const runMatch = pathname.match(/^\/api\/runs\/([^/]+)$/);
      if (method === "GET" && runMatch) {
        const runId = decodeURIComponent(runMatch[1]);
        const meta = getRunMeta(runId);
        if (!meta) return sendJson(res, 404, { ok: false, error: "Run 不存在" });
        return sendJson(res, 200, {
          ok: true,
          data: {
            meta,
            events: readRunEvents(runId),
            diff: readRunDiff(runId)
          }
        });
      }
      const runAttrMatch = pathname.match(/^\/api\/runs\/([^/]+)\/attribution$/);
      if (method === "PATCH" && runAttrMatch) {
        const runId = decodeURIComponent(runAttrMatch[1]);
        const body = await readBody(req);
        const updated = updateRunAttribution(runId, body);
        return sendJson(res, 200, { ok: true, data: updated });
      }

      // Comparative Report & Narrative Analysis (Step 6)
      const reportMatch = pathname.match(/^\/api\/plans\/([^/]+)\/report$/);
      if (method === "GET" && reportMatch) {
        const planId = decodeURIComponent(reportMatch[1]);
        const report = buildFullPlanReport(planId);
        if (!report) return sendJson(res, 404, { ok: false, error: "测评计划不存在" });
        return sendJson(res, 200, { ok: true, data: report });
      }
      const reportHtmlMatch = pathname.match(/^\/api\/plans\/([^/]+)\/report\.html$/);
      if (method === "GET" && reportHtmlMatch) {
        const planId = decodeURIComponent(reportHtmlMatch[1]);
        const report = buildFullPlanReport(planId);
        if (!report) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Plan Not Found");
          return;
        }
        const html = renderStandaloneReportHtml(report);
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Disposition": `inline; filename="harness-report-${planId}.html"`
        });
        res.end(html);
        return;
      }
      const analysisMdMatch = pathname.match(/^\/api\/plans\/([^/]+)\/analysis\.md$/);
      if (method === "GET" && analysisMdMatch) {
        const planId = decodeURIComponent(analysisMdMatch[1]);
        const report = buildFullPlanReport(planId);
        if (!report) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Plan Not Found");
          return;
        }
        const source = parsedUrl.searchParams.get("source");
        const md =
          source === "auto"
            ? report.analysis?.auto_markdown || ""
            : report.analysis?.markdown || "";
        res.writeHead(200, {
          "Content-Type": "text/markdown; charset=utf-8",
          "Content-Disposition": `inline; filename="harness-analysis-${planId}.md"`
        });
        res.end(md);
        return;
      }
      const analysisPutMatch = pathname.match(/^\/api\/plans\/([^/]+)\/analysis$/);
      if (method === "PUT" && analysisPutMatch) {
        const planId = decodeURIComponent(analysisPutMatch[1]);
        if (!getPlan(planId)) return sendJson(res, 404, { ok: false, error: "测评计划不存在" });
        const body = await readBody(req);
        const validated = validateAttachedMarkdown(body.markdown ?? "");
        saveAttachedPlanAnalysis(planId, validated);
        const saved = persistPlanReportFiles(planId);
        return sendJson(res, 200, { ok: true, data: saved?.report?.analysis || null });
      }

      // Preview v1.1 standard doc directly
      if (method === "GET" && pathname === "/standard-preview") {
        return serveStatic(res, STANDARD_DOC_PATH);
      }

      // Static Web UI
      const safePath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      const target = path.resolve(WEB_DIR, safePath);
      if (!target.startsWith(WEB_DIR)) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      return serveStatic(res, target);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message || String(err) });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const server = createServer();
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`[HarnessEval Platform] Running at http://127.0.0.1:${PORT}`);
  });
}
