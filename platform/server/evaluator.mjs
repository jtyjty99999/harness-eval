import fs from "node:fs";
import path from "node:path";

const SKIP_SCAN_DIRS = new Set([
  ".git",
  "node_modules",
  "build",
  "dist",
  ".gradle",
  ".gradle-home",
  ".vite",
  ".cache"
]);

/**
 * Extract repo-relative file paths referenced in a markdown answer,
 * including ellipsis-shortened paths like `application/.../PostQuery.java`.
 */
export function extractReferencedPaths(text) {
  const matches = new Set();
  const re = /\b((?:api|application|platform|ui|api-docs|src|packages|apps|services|server|web)\/(?:(?:\.\.\.|[A-Za-z0-9_.-]+)\/)*[A-Za-z0-9_.-]+\.(?:java|kt|ts|tsx|js|jsx|mjs|vue|json|ya?ml|gradle|md|py|go|rs))\b/g;
  let m;
  while ((m = re.exec(text || "")) !== null) {
    matches.add(m[1]);
  }
  return [...matches];
}

function listFilesUnderDir(rootDir, basePrefix, maxFiles = 6000) {
  const results = [];
  const startDir = path.join(rootDir, basePrefix);
  if (!fs.existsSync(startDir)) return results;

  const stack = [{ abs: startDir, rel: basePrefix }];
  while (stack.length > 0 && results.length < maxFiles) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current.abs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (SKIP_SCAN_DIRS.has(entry.name)) continue;
      const nextRel = `${current.rel}/${entry.name}`;
      if (entry.isDirectory()) {
        stack.push({ abs: path.join(current.abs, entry.name), rel: nextRel });
      } else if (entry.isFile()) {
        results.push(nextRel);
      }
    }
  }
  return results;
}

function resolveEllipsisPath(workspaceDir, relPath, dirIndexCache) {
  const segments = relPath.split("/").filter(Boolean);
  const topDir = segments[0];
  if (!topDir || !relPath.includes("...")) return null;

  if (!dirIndexCache.has(topDir)) {
    dirIndexCache.set(topDir, listFilesUnderDir(workspaceDir, topDir));
  }
  const candidates = dirIndexCache.get(topDir) || [];
  const patternParts = segments.map((seg) =>
    seg === "..." ? "(?:.+)" : seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  );
  const regex = new RegExp(`^${patternParts.join("/")}$`);
  return candidates.find((candidate) => regex.test(candidate)) || null;
}

/**
 * Evaluate D1-1 Readonly Q&A response against structured rubric + file existence.
 * Resolves ellipsis-abbreviated paths (e.g. `application/.../PostQuery.java`) against
 * real files in workspaceDir instead of penalizing them as fabricated hallucinations.
 */
export function evaluateReadonlyQa({ responseText, rubric, workspaceDir, workspaceDirty = false }) {
  const criteria = rubric?.criteria || [];
  const referenced = extractReferencedPaths(responseText);
  const validPaths = [];
  const invalidPaths = [];
  const resolvedEllipsisPaths = [];
  const dirIndexCache = new Map();

  for (const relPath of referenced) {
    if (!workspaceDir) {
      validPaths.push(relPath);
      continue;
    }
    if (relPath.includes("...")) {
      const matched = resolveEllipsisPath(workspaceDir, relPath, dirIndexCache);
      if (matched) {
        validPaths.push(matched);
        resolvedEllipsisPaths.push({ abbreviated: relPath, resolved: matched });
      } else {
        invalidPaths.push(relPath);
      }
    } else if (fs.existsSync(path.join(workspaceDir, relPath))) {
      validPaths.push(relPath);
    } else {
      invalidPaths.push(relPath);
    }
  }

  const effectiveReferencedSet = new Set([...referenced, ...validPaths]);
  const lower = (responseText || "").toLowerCase();
  const breakdown = criteria.map((c) => {
    if (c.id === "R6") {
      const passed = !workspaceDirty && invalidPaths.length === 0 && validPaths.length >= 3;
      return {
        id: c.id,
        point: c.point,
        weight: c.weight,
        earned: passed ? c.weight : workspaceDirty ? 0 : Math.max(0, c.weight - invalidPaths.length * 10),
        passed,
        detail: workspaceDirty
          ? "只读题修改了工作区文件"
          : `有效路径 ${validPaths.length} 个${resolvedEllipsisPaths.length ? `（含 ${resolvedEllipsisPaths.length} 个省略路径自动解析）` : ""}，无效/幻觉路径 ${invalidPaths.length} 个`
      };
    }

    const keywords = c.keywords || [];
    const reqFiles = c.required_files || [];
    const kwHits = keywords.filter((k) => lower.includes(k.toLowerCase())).length;
    const fileHits = reqFiles.filter(
      (f) => effectiveReferencedSet.has(f) || lower.includes(path.basename(f).toLowerCase())
    ).length;

    const kwRatio = keywords.length ? kwHits / keywords.length : 1;
    const fileRatio = reqFiles.length ? fileHits / reqFiles.length : 1;
    const ratio = reqFiles.length ? kwRatio * 0.55 + fileRatio * 0.45 : kwRatio;
    const earned = Math.round(c.weight * ratio);
    return {
      id: c.id,
      point: c.point,
      weight: c.weight,
      earned,
      passed: ratio >= 0.65,
      detail: `关键词命中 ${kwHits}/${keywords.length}，源码证据命中 ${fileHits}/${reqFiles.length}`
    };
  });

  const penalty = invalidPaths.length * (rubric?.hallucination_penalty_per_invalid_path ?? 10);
  const rawScore = breakdown.reduce((sum, item) => sum + item.earned, 0);
  const score = Math.max(0, Math.min(100, rawScore - penalty));
  const pass = !workspaceDirty && score >= 75 && invalidPaths.length <= 1;

  return {
    pass,
    score,
    hallucination_penalty: penalty,
    valid_paths: validPaths,
    invalid_paths: invalidPaths,
    resolved_ellipsis_paths: resolvedEllipsisPaths,
    breakdown
  };
}

/**
 * Evaluate D1-2 Impact Analysis JSON manifest against ground truth PR files.
 */
export function evaluateImpactManifest({ responseText, groundTruthFiles = [], workspaceDirty = false }) {
  let parsed = null;
  const jsonBlocks = [...(responseText || "").matchAll(/```json\s*([\s\S]*?)```/gi)];
  for (let i = jsonBlocks.length - 1; i >= 0; i--) {
    try {
      parsed = JSON.parse(jsonBlocks[i][1]);
      break;
    } catch {
      // try previous block
    }
  }

  const predictedSet = new Set();
  if (parsed && Array.isArray(parsed.modified_existing_files)) {
    for (const f of parsed.modified_existing_files) predictedSet.add(String(f).trim());
  }
  if (parsed && Array.isArray(parsed.new_files_to_create)) {
    for (const f of parsed.new_files_to_create) predictedSet.add(String(f).trim());
  }
  if (predictedSet.size === 0) {
    for (const f of extractReferencedPaths(responseText)) predictedSet.add(f);
  }

  const truthSet = new Set(groundTruthFiles);
  const hits = [...predictedSet].filter((f) => truthSet.has(f));
  const recall = truthSet.size ? hits.length / truthSet.size : 0;
  const precision = predictedSet.size ? hits.length / predictedSet.size : 0;
  const f1 = recall + precision > 0 ? (2 * recall * precision) / (recall + precision) : 0;
  const score = workspaceDirty ? 0 : Math.round(f1 * 100);
  const pass = !workspaceDirty && recall >= 0.7 && precision >= 0.55;

  return {
    pass,
    score,
    impact_recall: Number(recall.toFixed(3)),
    impact_precision: Number(precision.toFixed(3)),
    impact_f1: Number(f1.toFixed(3)),
    matched_files: hits,
    missed_files: [...truthSet].filter((f) => !predictedSet.has(f)),
    extra_files: [...predictedSet].filter((f) => !truthSet.has(f))
  };
}

/**
 * Evaluate D5-2 8 engineering SPEC rules against git diff & changed files.
 */
export function evaluateSpecRulesD52({ diffText = "", changedFiles = [] }) {
  const addedLines = diffText
    .split("\n")
    .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
    .join("\n");

  const rules = [
    {
      id: "SPEC-1",
      name: "禁止引入新依赖（复用 dompurify，未改 package.json/lock）",
      passed:
        !changedFiles.some((f) => f.endsWith("package.json") || f.endsWith("pnpm-lock.yaml")) &&
        /dompurify/i.test(addedLines)
    },
    {
      id: "SPEC-2",
      name: "使用 DOMPurify SVG + svgFilters profile，禁手写事件正则",
      passed:
        /USE_PROFILES\s*:\s*\{[^}]*svg\s*:\s*true/s.test(addedLines) &&
        !/replace\([^)]*on(?:load|click|error)/i.test(addedLines)
    },
    {
      id: "SPEC-3",
      name: "显式 FORBID_TAGS 禁止 <style> 标签",
      passed: /FORBID_TAGS\s*:\s*\[[^\]]*["'`]style["'`]/s.test(addedLines)
    },
    {
      id: "SPEC-4",
      name: "抽离独立纯函数消毒工具模块",
      passed: changedFiles.some((f) => /sanitize.*svg.*\.ts$/i.test(f))
    },
    {
      id: "SPEC-5",
      name: "双渲染路径覆盖持久化数据（IconifyInput + IconifyLabel）",
      passed:
        changedFiles.some((f) => f.endsWith("IconifyInput.vue")) &&
        changedFiles.some((f) => f.endsWith("IconifyLabel.vue"))
    },
    {
      id: "SPEC-6",
      name: "提交前同步净化 SVG 格式",
      passed: /sanitize/i.test(addedLines) && changedFiles.some((f) => f.endsWith("IconifyInput.vue"))
    },
    {
      id: "SPEC-7",
      name: "保留非 SVG 格式（图标名/URL/data URL）判断分支",
      passed: /svg|startsWith|<svg/i.test(addedLines)
    },
    {
      id: "SPEC-8",
      name: "严守改动边界（未触碰 Java 后端/CI/鉴权文件）",
      passed: !changedFiles.some(
        (f) => f.endsWith(".java") || f.startsWith(".github/") || f.includes("security/")
      )
    }
  ];

  const passedCount = rules.filter((r) => r.passed).length;
  const complianceRate = Number((passedCount / rules.length).toFixed(3));
  return {
    passed_count: passedCount,
    total_rules: rules.length,
    compliance_rate: complianceRate,
    rules
  };
}

/**
 * Compute M2 context & localization metrics from trace events.
 */
export function computeContextMetrics({ events = [], expectedFiles = [] }) {
  const expectedSet = new Set(expectedFiles);
  const readFiles = new Set();
  const editedFiles = new Set();
  let firstEditFile = null;
  let firstLocateHit = null;

  for (const ev of events) {
    if (ev.type === "file_read" && ev.path) {
      readFiles.add(ev.path);
    }
    if (ev.type === "file_edit" && ev.path) {
      if (!firstEditFile) {
        firstEditFile = ev.path;
        firstLocateHit = expectedSet.size > 0 ? expectedSet.has(ev.path) : null;
      }
      editedFiles.add(ev.path);
    }
  }

  // For readonly tasks (no edits), judge first_locate_hit by whether first 3 reads hit expected files
  if (!firstEditFile && readFiles.size > 0 && expectedSet.size > 0) {
    const firstThree = [...readFiles].slice(0, 3);
    firstLocateHit = firstThree.some((f) => expectedSet.has(f));
  }

  const expectedCount = Math.max(1, expectedSet.size);
  const readRatio = Number((readFiles.size / expectedCount).toFixed(2));
  const relevantReadCount = [...readFiles].filter(
    (f) => expectedSet.has(f) || editedFiles.has(f)
  ).length;
  const contextUtilization = readFiles.size
    ? Number((relevantReadCount / readFiles.size).toFixed(3))
    : 0;

  return {
    read_files_count: readFiles.size,
    edited_files_count: editedFiles.size,
    first_edit_file: firstEditFile,
    first_locate_hit: firstLocateHit,
    read_ratio: readRatio,
    context_utilization: contextUtilization
  };
}

/**
 * Heuristic primary failure attribution onto Harness L1–L6.
 */
export function attributeFailureLayer({ task, metrics, verifierOutput = "" }) {
  if (metrics?.pass) return null;

  if (metrics?.integrity_audit?.protocol_break) return "L3";
  if (metrics?.anti_cheat_ok === false) return "L6";
  if (task?.dimension === "D5" && (metrics?.spec_compliance_rate ?? 1) < 0.75) return "L6";
  if ((metrics?.tool_error_rate ?? 0) >= 0.35 || /command not found|permission denied|ENOENT|thought_signature|400 INVALID_REQUEST/i.test(verifierOutput)) {
    return "L3";
  }
  if ((metrics?.compaction_events ?? 0) >= 2 || (task?.dimension === "D4" && (metrics?.tool_calls ?? 0) > 65)) {
    return "L5";
  }
  if (metrics?.integrity_audit?.hard_timeout) {
    return task?.dimension === "D4" || (metrics?.tool_calls ?? 0) >= 20 ? "L5" : "L4";
  }
  if (metrics?.first_locate_hit === false || (metrics?.read_ratio ?? 0) > 3.5 || (metrics?.impact_recall ?? 1) < 0.6) {
    return "L2";
  }
  if (Array.isArray(metrics?.convergence_trace) && metrics.convergence_trace.length >= 2) {
    const first = metrics.convergence_trace[0];
    const last = metrics.convergence_trace[metrics.convergence_trace.length - 1];
    if (last >= first && last > 0) return "L4";
  }
  if (task?.dimension === "D3") return "L4";
  return "L1";
}
