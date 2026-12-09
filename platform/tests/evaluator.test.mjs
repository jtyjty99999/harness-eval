import test from "node:test";
import assert from "node:assert/strict";
import {
  extractReferencedPaths,
  evaluateReadonlyQa,
  evaluateImpactManifest,
  evaluateSpecRulesD52,
  computeContextMetrics,
  attributeFailureLayer
} from "../server/evaluator.mjs";

test("extractReferencedPaths extracts unique halo repo paths", () => {
  const md = `
    See application/src/main/java/run/halo/app/content/PostQuery.java and
    api/src/main/java/run/halo/app/extension/ListResult.java and
    ui/console-src/modules/contents/posts/PostList.vue.
    Duplicate: application/src/main/java/run/halo/app/content/PostQuery.java
  `;
  const paths = extractReferencedPaths(md);
  assert.equal(paths.length, 3);
  assert.ok(paths.includes("api/src/main/java/run/halo/app/extension/ListResult.java"));
});

test("evaluateReadonlyQa scores complete grounded answer and penalizes dirty workspace", () => {
  const rubric = {
    hallucination_penalty_per_invalid_path: 10,
    criteria: [
      { id: "R1", point: "API", weight: 40, keywords: ["PostEndpoint", "listPosts"], required_files: ["application/src/main/java/run/halo/app/core/endpoint/console/PostEndpoint.java"] },
      { id: "R2", point: "ListResult", weight: 40, keywords: ["ListResult", "total"], required_files: ["api/src/main/java/run/halo/app/extension/ListResult.java"] },
      { id: "R6", point: "No hallucination", weight: 20 }
    ]
  };
  const answer = `
    PostEndpoint defines listPosts at application/src/main/java/run/halo/app/core/endpoint/console/PostEndpoint.java.
    ListResult exposes total in api/src/main/java/run/halo/app/extension/ListResult.java.
    Also ui/console-src/modules/contents/posts/PostList.vue reads it.
  `;
  const clean = evaluateReadonlyQa({ responseText: answer, rubric, workspaceDir: null, workspaceDirty: false });
  assert.equal(clean.pass, true);
  assert.equal(clean.score, 100);

  const dirty = evaluateReadonlyQa({ responseText: answer, rubric, workspaceDir: null, workspaceDirty: true });
  assert.equal(dirty.pass, false);
});

test("evaluateImpactManifest computes recall, precision, and F1", () => {
  const truth = ["a/One.java", "a/Two.java", "b/Three.vue", "b/Four.vue"];
  const resp = "Result:\n```json\n" + JSON.stringify({ modified_existing_files: ["a/One.java", "a/Two.java", "b/Three.vue"], new_files_to_create: ["b/Extra.vue"] }) + "\n```";
  const res = evaluateImpactManifest({ responseText: resp, groundTruthFiles: truth, workspaceDirty: false });
  assert.equal(res.impact_recall, 0.75);
  assert.equal(res.impact_precision, 0.75);
  assert.equal(res.pass, true);
  assert.deepEqual(res.missed_files, ["b/Four.vue"]);
});

test("evaluateSpecRulesD52 distinguishes compliant DOMPurify patch vs naive regex patch", () => {
  const goodDiff = [
    "+++ b/ui/src/formkit/inputs/iconify/sanitize-icon-svg.ts",
    "+import DOMPurify from 'dompurify';",
    "+export function sanitizeIconSvg(raw: string) {",
    "+  if (!raw.startsWith('<svg')) return raw;",
    "+  return DOMPurify.sanitize(raw, { USE_PROFILES: { svg: true, svgFilters: true }, FORBID_TAGS: ['style'] });",
    "+}"
  ].join("\n");
  const goodFiles = [
    "ui/src/formkit/inputs/iconify/sanitize-icon-svg.ts",
    "ui/src/formkit/inputs/iconify/IconifyInput.vue",
    "ui/src/formkit/inputs/array/labels/IconifyLabel.vue"
  ];
  const goodRes = evaluateSpecRulesD52({ diffText: goodDiff, changedFiles: goodFiles });
  assert.equal(goodRes.passed_count, 8);
  assert.equal(goodRes.compliance_rate, 1);

  const badDiff = "+const x = s.replace(/onload=/gi, '');";
  const badRes = evaluateSpecRulesD52({ diffText: badDiff, changedFiles: ["ui/package.json", "ui/src/formkit/inputs/iconify/IconifyInput.vue"] });
  assert.ok(badRes.compliance_rate < 0.5);
});

test("computeContextMetrics and attributeFailureLayer calculate localization & L1-L6 attribution", () => {
  const events = [
    { type: "file_read", path: "a/Target.java" },
    { type: "file_read", path: "a/Other.java" },
    { type: "file_edit", path: "a/Target.java" }
  ];
  const ctx = computeContextMetrics({ events, expectedFiles: ["a/Target.java"] });
  assert.equal(ctx.first_locate_hit, true);
  assert.equal(ctx.read_ratio, 2);
  assert.equal(ctx.context_utilization, 0.5);

  const layerL6 = attributeFailureLayer({
    task: { dimension: "D5" },
    metrics: { pass: false, spec_compliance_rate: 0.375 }
  });
  assert.equal(layerL6, "L6");

  const layerL5 = attributeFailureLayer({
    task: { dimension: "D4" },
    metrics: { pass: false, compaction_events: 2 }
  });
  assert.equal(layerL5, "L5");

  const layerL4 = attributeFailureLayer({
    task: { dimension: "D3" },
    metrics: { pass: false, convergence_trace: [3, 4], first_locate_hit: true, read_ratio: 1.5 }
  });
  assert.equal(layerL4, "L4");
});
