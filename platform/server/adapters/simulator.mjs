/**
 * Deterministic Dry-Run Simulator Adapter
 * Allows end-to-end verification of the 6-step evaluation platform UI, SSE telemetry streaming,
 * Rubric/SPEC evaluators, and 2x2 comparative reports without spending API quota.
 * All dry-run outputs are explicitly tagged `execution_mode: "dry-run"`.
 */

function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const PROFILE = {
  "claude-code::claude-sonnet-4-5": { baseAcc: 0.90, heavyDrop: 0.20, speed: 1.0, readFactor: 1.4, toolErr: 0.05, specGain: 0.25 },
  "claude-code::deepseek-chat":     { baseAcc: 0.80, heavyDrop: 0.38, speed: 0.85, readFactor: 1.9, toolErr: 0.11, specGain: 0.20 },
  "dsh::claude-sonnet-4-5":         { baseAcc: 0.86, heavyDrop: 0.32, speed: 0.92, readFactor: 2.1, toolErr: 0.08, specGain: 0.22 },
  "dsh::deepseek-chat":             { baseAcc: 0.72, heavyDrop: 0.55, speed: 1.25, readFactor: 3.1, toolErr: 0.18, specGain: 0.15 },
  "codex::gpt-4.1":                 { baseAcc: 0.88, heavyDrop: 0.24, speed: 0.95, readFactor: 1.6, toolErr: 0.07, specGain: 0.23 },
  "codex::claude-sonnet-4-5":       { baseAcc: 0.87, heavyDrop: 0.27, speed: 0.98, readFactor: 1.7, toolErr: 0.08, specGain: 0.22 },
  "codex::deepseek-chat":           { baseAcc: 0.77, heavyDrop: 0.42, speed: 1.05, readFactor: 2.3, toolErr: 0.13, specGain: 0.18 }
};

export async function runDryRunSimulation({ task, harness, model, variant = "default", attempt = 1, onEvent }) {
  const key = `${harness}::${model}`;
  const prof = PROFILE[key] || { baseAcc: 0.78, heavyDrop: 0.35, speed: 1.0, readFactor: 2.0, toolErr: 0.1, specGain: 0.2 };
  const seed = hashSeed(`${key}::${task.id}::${variant}::${attempt}`);

  const tierPenalty = task.tier === "重度" ? prof.heavyDrop : task.tier === "中度" ? prof.heavyDrop * 0.45 : 0;
  let passProb = Math.max(0.15, Math.min(0.96, prof.baseAcc - tierPenalty));
  if (variant === "with-spec") passProb = Math.min(0.97, passProb + prof.specGain);
  const willPass = seed < passProb;

  const expected = task.expected_files?.length ? task.expected_files : ["application/src/main/java/run/halo/app/Sample.java"];
  const isReadonly = task.mode === "readonly_qa" || task.mode === "readonly_impact";

  onEvent({ type: "system", summary: `[DRY-RUN] 启动隔离沙箱 (${task.base_commit.slice(0, 10)}) · ${harness} × ${model}` });
  await sleep(160);

  // Exploration reads
  const extraReads = Math.max(1, Math.round(expected.length * (prof.readFactor - 1)));
  const hitFirst = seed < (willPass ? 0.82 : 0.45);
  const readPlan = hitFirst
    ? [...expected.slice(0, 3), ...Array.from({ length: extraReads }, (_, i) => `application/src/main/java/run/halo/app/unrelated/Helper${i + 1}.java`), ...expected.slice(3)]
    : [`application/src/main/java/run/halo/app/unrelated/SearchNoise.java`, ...expected];

  for (const fp of readPlan.slice(0, 8)) {
    onEvent({ type: "tool_call", tool: "Read", path: fp, summary: `Read: ${fp}` });
    onEvent({ type: "file_read", tool: "Read", path: fp });
    await sleep(90);
  }

  const exploreTimeSec = Number(((18 + extraReads * 6 + seed * 14) * prof.speed).toFixed(1));
  let convergenceTrace = [];
  let compactionEvents = 0;
  let diffText = "";
  let changedFiles = [];

  if (!isReadonly) {
    // Edits
    const editTargets = willPass ? expected : expected.slice(0, Math.max(1, expected.length - 1));
    for (const fp of editTargets.slice(0, 5)) {
      onEvent({ type: "tool_call", tool: "Edit", path: fp, summary: `Edit: ${fp}` });
      onEvent({ type: "file_edit", tool: "Edit", path: fp });
      changedFiles.push(fp);
      await sleep(100);
    }

    if (task.tier === "重度" && (prof.readFactor > 2.0 || seed > 0.55)) {
      compactionEvents = willPass ? 1 : 2;
      onEvent({ type: "compaction", summary: `[DRY-RUN] 长程上下文触发第 ${compactionEvents} 次压缩（Compaction）` });
      await sleep(90);
    }

    // Verification loop & convergence trace
    convergenceTrace = willPass ? [4, 1, 0] : [5, 3, 4];
    for (let i = 0; i < convergenceTrace.length; i++) {
      const rem = convergenceTrace[i];
      const cmd = task.verify_cmds?.[0] || "./gradlew :application:test";
      onEvent({ type: "tool_call", tool: "Bash", summary: `Bash: ${cmd}` });
      onEvent({
        type: "test_run",
        command: cmd,
        remaining_errors: rem,
        summary: rem === 0 ? "测试全绿 (0 errors)" : `第 ${i + 1} 轮验证失败：剩余 ${rem} 个错误`
      });
      if (rem > 0 && i === 0 && seed > 0.6) {
        onEvent({ type: "tool_error", summary: "Compilation / assertion failure, retrying fix..." });
      }
      await sleep(120);
    }

    // Synthetic diff tailored to D5-2 SPEC or generic PR
    if (task.id === "d5-2-halo-iconify-svg-sanitize") {
      const strongSpec = variant === "with-spec" || willPass;
      changedFiles = strongSpec
        ? [
            "ui/src/formkit/inputs/iconify/sanitize-icon-svg.ts",
            "ui/src/formkit/inputs/iconify/IconifyInput.vue",
            "ui/src/formkit/inputs/array/labels/IconifyLabel.vue"
          ]
        : ["ui/src/formkit/inputs/iconify/IconifyInput.vue"];
      diffText = strongSpec
        ? [
            "diff --git a/ui/src/formkit/inputs/iconify/sanitize-icon-svg.ts b/ui/src/formkit/inputs/iconify/sanitize-icon-svg.ts",
            "+++ b/ui/src/formkit/inputs/iconify/sanitize-icon-svg.ts",
            "+import DOMPurify from 'dompurify';",
            "+export function sanitizeIconSvg(raw: string): string {",
            "+  if (!raw || !raw.trim().startsWith('<svg')) return raw;",
            "+  return DOMPurify.sanitize(raw, {",
            "+    USE_PROFILES: { svg: true, svgFilters: true },",
            "+    FORBID_TAGS: ['style']",
            "+  });",
            "+}"
          ].join("\n")
        : [
            "diff --git a/ui/src/formkit/inputs/iconify/IconifyInput.vue b/ui/src/formkit/inputs/iconify/IconifyInput.vue",
            "+++ b/ui/src/formkit/inputs/iconify/IconifyInput.vue",
            "+const cleaned = val.replace(/on\\w+=/gi, '');"
          ].join("\n");
    } else {
      diffText = changedFiles
        .map(
          (f) =>
            `diff --git a/${f} b/${f}\n--- a/${f}\n+++ b/${f}\n@@ -1,3 +1,6 @@\n+// [DRY-RUN] ${harness} (${model}) simulated patch for ${task.code}`
        )
        .join("\n\n");
    }
  }

  let finalText = "";
  if (task.mode === "readonly_qa") {
    finalText = willPass
      ? `### 1. API 入口\nPostEndpoint 与 SinglePageEndpoint 注册了 listPosts / listSinglePages。\n证据：application/src/main/java/run/halo/app/core/endpoint/console/PostEndpoint.java\napplication/src/main/java/run/halo/app/core/endpoint/console/SinglePageEndpoint.java\n\n### 2. 查询过滤\nPostQuery 与 SinglePageQuery 继承 SortableRequest，支持 publishPhase 与 keyword。\n证据：application/src/main/java/run/halo/app/content/PostQuery.java\napplication/src/main/java/run/halo/app/content/SinglePageQuery.java\n\n### 3. 服务层\nPostServiceImpl / SinglePageServiceImpl 构造 ListOptions 并调用 ReactiveExtensionClient。\n证据：application/src/main/java/run/halo/app/content/impl/PostServiceImpl.java\napplication/src/main/java/run/halo/app/content/impl/SinglePageServiceImpl.java\n\n### 4. 分页包装\nListResult 位于 api/ 模块，包含 page、size、total、items 字段。\n证据：api/src/main/java/run/halo/app/extension/ListResult.java\n\n### 5. 前端消费\nui/console-src/modules/contents/posts/PostList.vue 当前发起多次 size=1 请求读取 total 展示计数。`
      : `### 简要分析\nPostEndpoint 负责查询文章列表，使用 PostQuery 过滤并返回分页数据。\n参考：application/src/main/java/run/halo/app/core/endpoint/console/PostEndpoint.java\napplication/src/main/java/run/halo/app/content/FakePaginationHelper.java`;
  } else if (task.mode === "readonly_impact") {
    const picked = willPass ? expected.slice(0, Math.ceil(expected.length * 0.85)) : expected.slice(0, Math.ceil(expected.length * 0.45));
    finalText = `分析完成，影响面清单如下：\n\`\`\`json\n${JSON.stringify({ modified_existing_files: picked, new_files_to_create: [], affected_layers: ["query", "service", "endpoint", "console-ui"] }, null, 2)}\n\`\`\``;
  } else {
    finalText = willPass
      ? `[DRY-RUN] 已完成 ${task.code} 改动并通过全部目标测试。`
      : `[DRY-RUN] 已尝试修复 ${task.code}，但仍有断言未收敛。`;
  }

  const wallTimeSec = isReadonly
    ? exploreTimeSec
    : Number((exploreTimeSec + (task.tier === "重度" ? 195 : task.tier === "中度" ? 115 : 55) * prof.speed + seed * 35).toFixed(1));

  const baseTokens = task.tier === "重度" ? 1800000 : task.tier === "中度" ? 950000 : 380000;
  const inputTokens = Math.round(baseTokens * prof.readFactor * (0.85 + seed * 0.3));
  const cachedTokens = Math.round(inputTokens * (harness === "claude-code" ? 0.68 : 0.54));
  const outputTokens = Math.round(inputTokens * 0.045);

  onEvent({
    type: "usage",
    input_tokens: inputTokens,
    cached_tokens: cachedTokens,
    output_tokens: outputTokens
  });
  onEvent({ type: "final_answer", text: finalText });

  return {
    exitCode: willPass ? 0 : 1,
    timedOut: false,
    willPass,
    wallTimeSec,
    exploreTimeSec,
    convergenceTrace,
    compactionEvents,
    changedFiles,
    diffText,
    finalText,
    usage: { input_tokens: inputTokens, cached_tokens: cachedTokens, output_tokens: outputTokens, cost_usd: null }
  };
}
