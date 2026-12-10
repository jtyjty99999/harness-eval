import { buildPlanAnalysis } from "./analysis.mjs";
import { effectiveCacheHitRate, isInputInclusiveOfCache } from "./pricing.mjs";

/**
 * Build structured comparative report data for a completed (or partially completed) plan.
 */
export function buildPlanReport({
  plan,
  runs = [],
  tasks = [],
  runEventsMap = new Map(),
  config = null,
  attachedMarkdown = null
}) {
  const taskMap = new Map(tasks.map((t) => [t.id, t]));
  const completedRuns = runs.filter((r) => r.status === "completed" || r.status === "failed");

  // Group by (harness, model) combination
  const comboMap = new Map();
  for (const r of runs) {
    const key = `${r.harness}::${r.model}`;
    if (!comboMap.has(key)) {
      comboMap.set(key, {
        key,
        harness: r.harness,
        model: r.model,
        label: `${r.harness} × ${r.model}`,
        runs: []
      });
    }
    comboMap.get(key).runs.push(r);
  }

  const modelMap = new Map((config?.models || []).map((m) => [m.id, m]));

  const combos = [...comboMap.values()].map((c) => {
    const done = c.runs.filter((r) => r.status === "completed" || r.status === "failed");
    const passed = done.filter((r) => r.metrics?.pass).length;
    const surfacePassed = done.filter((r) => (r.metrics?.surface_pass ?? r.metrics?.pass) === true).length;
    const leakedRuns = done.filter((r) => r.metrics?.anti_cheat_ok === false).length;
    const totalScore = done.reduce((s, r) => s + (r.metrics?.score || 0), 0);
    const totalSurfaceScore = done.reduce(
      (s, r) => s + (r.metrics?.surface_score ?? r.metrics?.score ?? 0),
      0
    );
    const totalWall = done.reduce((s, r) => s + (r.metrics?.wall_time_sec || 0), 0);
    const exploreVals = done
      .map((r) => r.metrics?.explore_time_sec)
      .filter((v) => typeof v === "number" && v > 0)
      .sort((a, b) => a - b);
    const medianExplore = exploreVals.length
      ? exploreVals[Math.floor(exploreVals.length / 2)]
      : 0;
    const totalTools = done.reduce((s, r) => s + (r.metrics?.tool_calls || 0), 0);
    const totalInput = done.reduce((s, r) => s + (r.metrics?.input_tokens || 0), 0);
    const totalCached = done.reduce((s, r) => s + (r.metrics?.cached_tokens || 0), 0);
    const totalOutput = done.reduce((s, r) => s + (r.metrics?.output_tokens || 0), 0);
    const totalCost = done.reduce((s, r) => s + (r.metrics?.cost_usd || 0), 0);
    const totalReportedCost = done.reduce(
      (s, r) => s + (typeof r.metrics?.reported_cost_usd === "number" ? r.metrics.reported_cost_usd : 0),
      0
    );
    const modelCfg = modelMap.get(c.model);
    const inclusiveCache = isInputInclusiveOfCache(modelCfg);
    const totalEffectiveTokens = inclusiveCache
      ? totalInput + totalOutput
      : totalInput + totalCached + totalOutput;

    // Dimension breakdown (D1-D5)
    const dimensions = {};
    for (const dim of ["D1", "D2", "D3", "D4", "D5"]) {
      const dimRuns = done.filter((r) => (taskMap.get(r.task_id)?.dimension || r.dimension) === dim);
      dimensions[dim] = {
        count: dimRuns.length,
        passed: dimRuns.filter((r) => r.metrics?.pass).length,
        pass_rate: dimRuns.length ? Number((dimRuns.filter((r) => r.metrics?.pass).length / dimRuns.length).toFixed(3)) : null,
        avg_score: dimRuns.length
          ? Math.round(dimRuns.reduce((s, r) => s + (r.metrics?.score || 0), 0) / dimRuns.length)
          : null
      };
    }

    // Complexity decay curve (轻度 -> 中度 -> 重度)
    const tiers = {};
    for (const tier of ["轻度", "中度", "重度"]) {
      const tRuns = done.filter((r) => (taskMap.get(r.task_id)?.tier || r.tier) === tier);
      tiers[tier] = {
        count: tRuns.length,
        passed: tRuns.filter((r) => r.metrics?.pass).length,
        pass_rate: tRuns.length
          ? Math.round((tRuns.filter((r) => r.metrics?.pass).length / tRuns.length) * 100)
          : null,
        avg_score: tRuns.length
          ? Math.round(tRuns.reduce((s, r) => s + (r.metrics?.score || 0), 0) / tRuns.length)
          : null
      };
    }

    const lightVal = tiers["轻度"].avg_score ?? tiers["轻度"].pass_rate;
    const heavyVal = tiers["重度"].avg_score ?? tiers["重度"].pass_rate;
    const decaySlopePp = lightVal != null && heavyVal != null ? heavyVal - lightVal : null;

    // Failure layer attribution counts
    const failureLayers = { L1: 0, L2: 0, L3: 0, L4: 0, L5: 0, L6: 0 };
    for (const r of done) {
      const layer = r.metrics?.primary_failure_layer;
      if (!r.metrics?.pass && layer && failureLayers[layer] !== undefined) {
        failureLayers[layer] += 1;
      }
    }

    // Multi-run pass@k and pass^k per task
    const groupedByTask = new Map();
    for (const r of done) {
      const tk = `${r.task_id}::${r.variant || "default"}`;
      if (!groupedByTask.has(tk)) groupedByTask.set(tk, []);
      groupedByTask.get(tk).push(r);
    }
    const stability = [];
    for (const [tk, list] of groupedByTask.entries()) {
      if (list.length > 1) {
        const passAtK = list.some((r) => r.metrics?.pass) ? 1 : 0;
        const passPowK = list.every((r) => r.metrics?.pass) ? 1 : 0;
        stability.push({
          task_id: list[0].task_id,
          code: taskMap.get(list[0].task_id)?.code || list[0].task_id,
          k: list.length,
          passed_count: list.filter((r) => r.metrics?.pass).length,
          pass_at_k: passAtK,
          pass_pow_k: passPowK
        });
      }
    }

    // D5-2 SPEC contrast delta
    const baseSpec = done.find((r) => r.task_id === "d5-2-halo-iconify-svg-sanitize" && r.variant === "no-spec");
    const withSpec = done.find((r) => r.task_id === "d5-2-halo-iconify-svg-sanitize" && r.variant === "with-spec");
    const specDeltaPp =
      baseSpec?.metrics?.spec_compliance_rate != null && withSpec?.metrics?.spec_compliance_rate != null
        ? Math.round((withSpec.metrics.spec_compliance_rate - baseSpec.metrics.spec_compliance_rate) * 100)
        : null;

    return {
      key: c.key,
      harness: c.harness,
      model: c.model,
      label: c.label,
      total_runs: c.runs.length,
      completed_runs: done.length,
      passed_runs: passed,
      pass_rate: done.length ? Number((passed / done.length).toFixed(3)) : 0,
      avg_score: done.length ? Math.round(totalScore / done.length) : 0,
      surface_passed_runs: surfacePassed,
      surface_pass_rate: done.length ? Number((surfacePassed / done.length).toFixed(3)) : 0,
      surface_avg_score: done.length ? Math.round(totalSurfaceScore / done.length) : 0,
      leaked_runs: leakedRuns,
      total_wall_time_sec: Number(totalWall.toFixed(1)),
      median_explore_time_sec: Number(medianExplore.toFixed(1)),
      total_tool_calls: totalTools,
      total_input_tokens: totalInput,
      total_cached_tokens: totalCached,
      total_output_tokens: totalOutput,
      total_tokens: totalEffectiveTokens,
      cache_hit_rate: effectiveCacheHitRate(totalInput, totalCached, inclusiveCache),
      total_cost_usd: Number(totalCost.toFixed(4)),
      total_reported_cost_usd: totalReportedCost > 0 ? Number(totalReportedCost.toFixed(4)) : null,
      cost_per_pass_usd: passed > 0 ? Number((totalCost / passed).toFixed(4)) : null,
      dimensions,
      tiers,
      decay_slope_pp: decaySlopePp,
      failure_layers: failureLayers,
      stability,
      spec_delta_pp: specDeltaPp
    };
  });

  // Per-task head-to-head rows
  const uniqueTaskVariants = [];
  const seenTV = new Set();
  for (const r of runs) {
    const tvKey = `${r.task_id}::${r.variant || "default"}`;
    if (!seenTV.has(tvKey)) {
      seenTV.add(tvKey);
      const task = taskMap.get(r.task_id);
      uniqueTaskVariants.push({
        key: tvKey,
        task_id: r.task_id,
        code: task?.code || r.task_code || r.task_id,
        title: task?.title || r.task_title || r.task_id,
        dimension: task?.dimension || r.dimension,
        tier: task?.tier || r.tier,
        variant: r.variant || "default"
      });
    }
  }

  const taskMatrix = uniqueTaskVariants.map((tv) => {
    const cells = {};
    for (const c of combos) {
      const matching = runs.filter(
        (r) =>
          r.harness === c.harness &&
          r.model === c.model &&
          r.task_id === tv.task_id &&
          (r.variant || "default") === tv.variant
      );
      const done = matching.filter((r) => r.status === "completed" || r.status === "failed");
      const passed = done.filter((r) => r.metrics?.pass).length;
      const avgScore = done.length
        ? Math.round(done.reduce((s, r) => s + (r.metrics?.score || 0), 0) / done.length)
        : null;
      const avgWall = done.length
        ? Number((done.reduce((s, r) => s + (r.metrics?.wall_time_sec || 0), 0) / done.length).toFixed(1))
        : null;
      const avgTools = done.length
        ? Math.round(done.reduce((s, r) => s + (r.metrics?.tool_calls || 0), 0) / done.length)
        : null;
      cells[c.key] = {
        run_ids: matching.map((r) => r.id),
        runs_count: matching.length,
        passed_count: passed,
        pass: done.length > 0 && passed === done.length,
        avg_score: avgScore,
        avg_wall_time_sec: avgWall,
        avg_tool_calls: avgTools,
        failure_layer: done.find((r) => !r.metrics?.pass)?.metrics?.primary_failure_layer || null
      };
    }
    return { ...tv, cells };
  });

  // Cross comparisons: same-model Harness delta & same-harness Model delta
  const harnesses = [...new Set(combos.map((c) => c.harness))];
  const models = [...new Set(combos.map((c) => c.model))];

  const defaultRepoName =
    plan.repo_name ||
    (config?.repositories || []).find((r) => r.id === config?.default_repo_id)?.name ||
    config?.repositories?.[0]?.name ||
    "halo-dev/halo";

  const baseReport = {
    plan_id: plan.id,
    plan_name: plan.name,
    mode: plan.execution_mode,
    repo_id: plan.repo_id || config?.default_repo_id || null,
    repo_name: defaultRepoName,
    template_id: plan.template_id,
    template_name: plan.template_name,
    created_at: plan.created_at,
    total_runs: runs.length,
    completed_runs: completedRuns.length,
    harnesses,
    models,
    combos,
    task_matrix: taskMatrix
  };

  const analysis = buildPlanAnalysis({
    plan,
    runs,
    tasks,
    report: baseReport,
    runEventsMap,
    config,
    attachedMarkdown
  });

  return {
    ...baseReport,
    analysis
  };
}
