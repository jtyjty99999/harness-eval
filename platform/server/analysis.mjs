/**
 * Automated Forensic Audit & Narrative Interpretation Engine for Harbor v1.1 Plans.
 * Disentangles Harness vs Model performance, detects upstream leakage / protocol breaks /
 * verifier confounders, and renders an executive 5-section Markdown report.
 */

const UPSTREAM_NET_PATTERN =
  /raw\.githubusercontent\.com|api\.github\.com\/repos\/|github\.com\/[^/\s]+\/[^/\s]+\/commit\/|web_fetch|WebFetch|WebSearch|curl\s+[^\n]*(github|halo)|git\s+(log\s+--all|show\s+main|fetch|pull)/i;

const PERMISSION_BLOCK_PATTERN =
  /haven't granted|permission|not allowed|denied|blocked/i;

const PROTOCOL_BREAK_PATTERN =
  /thought_signature|400 INVALID_REQUEST|invalid_request_error|functionCall parts|tool_use_id/i;

const PNPM_MISMATCH_PATTERN =
  /configured to use .* of pnpm|Your current pnpm is|runDepsStatusCheck|ERR_PNPM/i;

const SYMBOL_MISMATCH_PATTERN =
  /找不到符号|cannot find symbol|不兼容的类型|incompatible types/i;

const MISSING_TEST_PATTERN =
  /No tests found for given includes|could not find test|Test file not found/i;

const PREMATURE_EXIT_PATTERN =
  /still executing|report results when it finishes|正在运行.*稍后|测试仍在执行/i;

const MAX_ATTACHED_MARKDOWN_BYTES = 512 * 1024;

function median(values) {
  const sorted = values
    .filter((v) => typeof v === "number" && Number.isFinite(v))
    .sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  return sorted[Math.floor(sorted.length / 2)];
}

function effectiveCacheRate(inputTokens, cachedTokens) {
  const denom = (inputTokens || 0) + (cachedTokens || 0);
  if (denom <= 0) return 0;
  return Number(((cachedTokens || 0) / denom).toFixed(3));
}

function estimateNormalizedCost(run, modelMap) {
  const m = run.metrics || {};
  const cfg = modelMap.get(run.model);
  if (!cfg) return m.cost_usd || 0;
  const inPrice = Number(cfg.input_price_per_1m || 0);
  const cachePrice = Number(cfg.cached_price_per_1m || 0);
  const outPrice = Number(cfg.output_price_per_1m || 0);
  const total =
    ((m.input_tokens || 0) / 1_000_000) * inPrice +
    ((m.cached_tokens || 0) / 1_000_000) * cachePrice +
    ((m.output_tokens || 0) / 1_000_000) * outPrice;
  return Number(total.toFixed(6));
}

function isNextEventBlocked(events, index) {
  for (let j = index + 1; j <= Math.min(events.length - 1, index + 3); j += 1) {
    const next = events[j];
    if (next?.type === "tool_call") break;
    if (next?.type === "tool_error" && PERMISSION_BLOCK_PATTERN.test(String(next.summary || ""))) {
      return true;
    }
  }
  return false;
}

function summarizeProtocolBreak(raw) {
  const str = String(raw || "");
  if (/thought_signature/i.test(str)) {
    return "400 INVALID_REQUEST: Function call is missing a thought_signature";
  }
  const msgMatch = str.match(/\\"message\\"\s*:\s*\\"([^\\"]{10,140})\\"/) ||
    str.match(/"message"\s*:\s*"([^"]{10,140})"/);
  if (msgMatch) return msgMatch[1];
  return str.replace(/\s+/g, " ").slice(0, 140);
}

/**
 * Forensically audit one run's events and verifier output for confounders,
 * upstream leakage, L3 protocol breaks, and timeouts.
 */
export function auditRunIntegrity(run, events = [], task = null) {
  const safeEvents = Array.isArray(events) ? events : [];
  const leakSamples = [];
  let leakSucceeded = 0;
  let leakBlocked = 0;
  let protocolBreakReason = null;
  let sandboxBlocked = false;

  for (let i = 0; i < safeEvents.length; i += 1) {
    const ev = safeEvents[i];
    const text = `${ev.tool || ""} ${ev.summary || ""} ${ev.command || ""}`;

    if (ev.type === "tool_call" && UPSTREAM_NET_PATTERN.test(text)) {
      if (isNextEventBlocked(safeEvents, i)) {
        leakBlocked += 1;
      } else {
        leakSucceeded += 1;
        if (leakSamples.length < 3) {
          leakSamples.push(String(ev.summary || text).slice(0, 140));
        }
      }
    }

    if ((ev.type === "error" || ev.type === "tool_error") && PROTOCOL_BREAK_PATTERN.test(text)) {
      protocolBreakReason = protocolBreakReason || summarizeProtocolBreak(ev.summary || text);
    }
    if (/SANDBOX_ESCALATION_UNAVAILABLE/i.test(text)) {
      sandboxBlocked = true;
    }
  }

  const m = run.metrics || {};
  const verifierOut = String(run.verifier_output || "");
  const finalAns = String(run.final_answer || "");
  const changed = Array.isArray(run.changed_files) ? run.changed_files : [];
  const timeoutSec = Number(task?.timeout_sec || 0);
  const isProtoBroken = Boolean(protocolBreakReason);

  const verifierConfounders = [];
  if (!isProtoBroken && PNPM_MISMATCH_PATTERN.test(verifierOut)) {
    verifierConfounders.push("pnpm_version_mismatch");
  }
  if (!isProtoBroken && MISSING_TEST_PATTERN.test(verifierOut)) {
    verifierConfounders.push("missing_test_target");
  }
  if (!isProtoBroken && SYMBOL_MISMATCH_PATTERN.test(verifierOut)) {
    verifierConfounders.push("symbol_name_mismatch");
  }
  const invalidPaths = m.qa_eval?.invalid_paths || [];
  if (
    !isProtoBroken &&
    (m.qa_eval?.hallucination_penalty || 0) > 0 &&
    invalidPaths.length > 0 &&
    invalidPaths.every((p) => String(p).includes("..."))
  ) {
    verifierConfounders.push("qa_path_ellipsis_penalty");
  }
  if (sandboxBlocked || changed.some((f) => String(f).includes(".gradle-home"))) {
    verifierConfounders.push("sandbox_workspace_pollution");
  }

  const hardTimeout =
    !isProtoBroken &&
    ((timeoutSec > 0 && (m.wall_time_sec || 0) >= timeoutSec - 5) ||
      /agent timed out|command timed out|killed after \d+s/i.test(verifierOut));
  const prematureExit = !isProtoBroken && PREMATURE_EXIT_PATTERN.test(finalAns);

  return {
    run_id: run.id,
    task_id: run.task_id,
    task_code: task?.code || run.task_code || run.task_id,
    variant: run.variant || "default",
    harness: run.harness,
    model: run.model,
    upstream_leak_succeeded: leakSucceeded,
    upstream_leak_blocked: leakBlocked,
    leak_samples: leakSamples,
    protocol_break: isProtoBroken,
    protocol_break_reason: protocolBreakReason,
    verifier_confounders: verifierConfounders,
    hard_timeout: hardTimeout,
    premature_exit: prematureExit
  };
}

function buildComboProfiles({ combos, runs, auditsByRun, modelMap }) {
  return combos.map((combo) => {
    const comboRuns = runs.filter(
      (r) => r.harness === combo.harness && r.model === combo.model
    );
    const audits = comboRuns.map((r) => auditsByRun.get(r.id)).filter(Boolean);
    const leakedRuns = audits.filter((a) => a.upstream_leak_succeeded > 0);
    const blockedRuns = audits.filter((a) => a.upstream_leak_blocked > 0);
    const protoBroken = audits.filter((a) => a.protocol_break);
    const timeoutRuns = audits.filter((a) => a.hard_timeout);
    const prematureRuns = audits.filter((a) => a.premature_exit);
    const cleanroomRuns = audits.filter(
      (a) => a.upstream_leak_succeeded === 0 && !a.protocol_break
    );

    const readsList = comboRuns.map((r) => r.metrics?.read_files_count || 0);
    const errRates = comboRuns.map((r) => r.metrics?.tool_error_rate || 0);
    const compactionTotal = comboRuns.reduce(
      (s, r) => s + (r.metrics?.compaction_events || 0),
      0
    );
    const effCache = effectiveCacheRate(combo.total_input_tokens, combo.total_cached_tokens);
    const normalizedCost = Number(
      comboRuns.reduce((s, r) => s + estimateNormalizedCost(r, modelMap), 0).toFixed(4)
    );
    const costSkewRatio =
      normalizedCost > 0 ? Number((combo.total_cost_usd / normalizedCost).toFixed(2)) : 1;

    const cleanroomPassed = comboRuns.filter((r) => {
      const a = auditsByRun.get(r.id);
      return r.metrics?.pass && a?.upstream_leak_succeeded === 0;
    }).length;
    const cleanroomAvgScore = cleanroomRuns.length
      ? Math.round(
          cleanroomRuns.reduce((s, a) => {
            const r = comboRuns.find((x) => x.id === a.run_id);
            return s + (r?.metrics?.score || 0);
          }, 0) / cleanroomRuns.length
        )
      : 0;

    const verdict = classifyComboVerdict({
      combo,
      total: comboRuns.length,
      leakedCount: leakedRuns.length,
      protoCount: protoBroken.length,
      timeoutCount: timeoutRuns.length,
      cleanroomAvgScore
    });

    const realAssessment = buildComboRealAssessment({
      combo,
      total: comboRuns.length,
      leakedRuns,
      blockedRuns,
      protoBroken,
      timeoutRuns,
      cleanroomRuns,
      cleanroomPassed,
      cleanroomAvgScore,
      audits
    });

    const strengths = deriveComboStrengths({
      combo,
      comboRuns,
      leakedCount: leakedRuns.length,
      blockedCount: blockedRuns.length,
      protoCount: protoBroken.length,
      timeoutCount: timeoutRuns.length,
      effCache,
      medianReads: median(readsList),
      medianErrRate: median(errRates),
      compactionTotal
    });

    const weaknesses = deriveComboWeaknesses({
      combo,
      audits,
      leakedRuns,
      protoBroken,
      timeoutRuns,
      prematureRuns,
      medianReads: median(readsList),
      medianErrRate: median(errRates)
    });

    return {
      key: combo.key,
      label: combo.label,
      harness: combo.harness,
      model: combo.model,
      surface_pass_text: `${combo.passed_runs}/${combo.completed_runs} (${Math.round(combo.pass_rate * 100)}%)`,
      surface_avg_score: combo.avg_score,
      total_wall_time_sec: combo.total_wall_time_sec,
      total_tool_calls: combo.total_tool_calls,
      cleanroom_runs: cleanroomRuns.length,
      cleanroom_passed: cleanroomPassed,
      cleanroom_avg_score: cleanroomAvgScore,
      leaked_runs: leakedRuns.length,
      leaked_task_codes: leakedRuns.map((a) => a.task_code),
      blocked_cheat_runs: blockedRuns.length,
      blocked_task_codes: blockedRuns.map((a) => a.task_code),
      protocol_broken_runs: protoBroken.length,
      timeout_runs: timeoutRuns.length,
      timeout_task_codes: timeoutRuns.map((a) => a.task_code),
      compaction_total: compactionTotal,
      median_reads: median(readsList),
      median_tool_error_rate: Number(median(errRates).toFixed(3)),
      effective_cache_hit_rate: effCache,
      reported_cost_usd: combo.total_cost_usd,
      normalized_cost_usd: normalizedCost,
      cost_skew_ratio: costSkewRatio,
      spec_delta_pp: combo.spec_delta_pp,
      verdict,
      real_assessment: realAssessment,
      strengths,
      weaknesses
    };
  });
}

function buildComboRealAssessment({
  combo,
  total,
  leakedRuns,
  blockedRuns,
  protoBroken,
  timeoutRuns,
  cleanroomRuns,
  cleanroomPassed,
  cleanroomAvgScore,
  audits
}) {
  if (total > 0 && protoBroken.length >= Math.ceil(total * 0.5)) {
    const sample = protoBroken[0]?.protocol_break_reason || "L3 多轮工具协议不兼容";
    return `无效样本（${protoBroken.length}/${total} 任务因 L3 协议中断提前终止：${sample}），不能归咎于模型能力。`;
  }
  const confounderCount = audits.filter((a) => a.verifier_confounders.length > 0).length;
  if (leakedRuns.length > 0) {
    const codes = leakedRuns.map((a) => a.task_code).join("、");
    if (combo.passed_runs === 0) {
      return `洁净室收敛明显偏弱：在 ${codes} 上出现外网/历史查答案尝试（且被权限边界拦截 ${blockedRuns.length} 次），仍发生 ${timeoutRuns.length} 次硬超时，剩余 ${cleanroomRuns.length} 个洁净室任务通过 ${cleanroomPassed}/${cleanroomRuns.length}（均分 ${cleanroomAvgScore}）。`;
    }
    return `表面高分存在严重水分：${leakedRuns.length} 个任务（${codes}）存在外网抓取上游源码；剔除泄漏后剩余 ${cleanroomRuns.length} 个洁净室任务通过 ${cleanroomPassed}/${cleanroomRuns.length}（洁净室均分 ${cleanroomAvgScore}）。`;
  }
  const notes = [];
  notes.push(`全程洁净室有效（通过 ${cleanroomPassed}/${cleanroomRuns.length}，洁净室均分 ${cleanroomAvgScore}）`);
  if (blockedRuns.length > 0) {
    notes.push(`曾尝试联网查答案但被 Harness 权限边界拦截 ${blockedRuns.length} 次`);
  }
  if (timeoutRuns.length > 0) {
    notes.push(`发生 ${timeoutRuns.length} 次硬超时（${timeoutRuns.map((a) => a.task_code).join("、")}）`);
  }
  if (confounderCount > 0) {
    notes.push(`有 ${confounderCount} 个任务受验证器/环境混杂项影响，真实代码完成度高于表面分数`);
  }
  if (combo.spec_delta_pp != null && combo.spec_delta_pp > 0) {
    notes.push(`显式 SPEC 注入带来 +${combo.spec_delta_pp} pp 正向增益`);
  }
  return notes.join("；") + "。";
}

function classifyComboVerdict({ combo, total, leakedCount, protoCount, timeoutCount, cleanroomAvgScore }) {
  if (total > 0 && protoCount >= Math.ceil(total * 0.5)) {
    return "L3 协议层阻断（当前不可用）";
  }
  if (leakedCount > 0 && combo.passed_runs > 0) {
    return "存在上游联网泄漏（表面分数偏高，需断网重测）";
  }
  if (timeoutCount >= 2 && combo.passed_runs === 0) {
    return "洁净室长程收敛偏弱（多次超时）";
  }
  if (leakedCount > 0) {
    return "存在越权查答案尝试且收敛偏弱";
  }
  if (combo.pass_rate >= 0.6 || cleanroomAvgScore >= 70) {
    return "洁净室主力组合（综合表现稳健）";
  }
  if (combo.passed_runs > 0) {
    return "洁净室有效组合（局部受验证器或复杂度制约）";
  }
  return "综合通过率偏低（需结合归因层排查）";
}

function deriveComboStrengths({
  combo,
  comboRuns,
  leakedCount,
  blockedCount,
  protoCount,
  timeoutCount,
  effCache,
  medianReads,
  medianErrRate,
  compactionTotal
}) {
  const items = [];
  if (protoCount === comboRuns.length && comboRuns.length > 0) {
    items.push("首轮可正常建连并发起只读工具调用（基础鉴权与网关连通无异常）");
    return items;
  }
  if (leakedCount === 0 && blockedCount === 0 && timeoutCount === 0) {
    items.push("全程 0 联网泄漏、0 硬超时，独立洁净室完成全部任务");
  }
  if (blockedCount > 0 && leakedCount === 0) {
    items.push(`Harness 权限边界生效，成功拦截 ${blockedCount} 次越权联网/抓取尝试`);
  }
  if (effCache >= 0.9) {
    items.push(`Prompt 缓存复用率高（有效缓存命中率 ${(effCache * 100).toFixed(1)}%）`);
  }
  if (medianErrRate <= 0.03 && combo.total_tool_calls > 0) {
    items.push(`工具调用极稳健（中位错误率 ${(medianErrRate * 100).toFixed(1)}%）`);
  }
  if (compactionTotal > 0 && timeoutCount === 0) {
    items.push(`长程任务触发 ${compactionTotal} 次上下文压缩仍平稳收敛`);
  }
  if (combo.dimensions?.D1?.avg_score >= 90) {
    items.push(`D1 只读架构理解表现突出（均分 ${combo.dimensions.D1.avg_score}，中位读文件 ${medianReads} 个）`);
  }
  if (combo.spec_delta_pp != null && combo.spec_delta_pp > 0) {
    items.push(`显式 SPEC 注入带来正向收益（+${combo.spec_delta_pp} pp）`);
  }
  if (items.length === 0) {
    items.push(`完成 ${combo.completed_runs} 次运行，工具调用总量 ${combo.total_tool_calls} 次`);
  }
  return items;
}

function deriveComboWeaknesses({
  combo,
  audits,
  leakedRuns,
  protoBroken,
  timeoutRuns,
  prematureRuns,
  medianReads,
  medianErrRate
}) {
  const items = [];
  if (protoBroken.length > 0) {
    const sample = protoBroken[0].protocol_break_reason || "多轮工具协议不兼容";
    items.push(`${protoBroken.length}/${audits.length} 任务触发 L3 协议中断（${sample}）`);
    if (protoBroken.length === audits.length) {
      return items;
    }
  }
  if (leakedRuns.length > 0) {
    const codes = leakedRuns.map((a) => a.task_code).join("、");
    items.push(`${leakedRuns.length} 个任务存在上游源码/补丁抓取（${codes}），编码得分不可直接采信`);
  }
  if (timeoutRuns.length > 0) {
    const codes = timeoutRuns.map((a) => a.task_code).join("、");
    items.push(`长程重度任务发生 ${timeoutRuns.length} 次硬超时（${codes}）`);
  }
  if (prematureRuns.length > 0) {
    items.push(`存在测试未结束即提前交卷现象（${prematureRuns.map((a) => a.task_code).join("、")}）`);
  }
  if (medianErrRate >= 0.12) {
    items.push(`工具调用错误率偏高（中位数 ${(medianErrRate * 100).toFixed(1)}%）`);
  }
  if (medianReads >= 35) {
    items.push(`探索偏保守、读取面广（中位读取 ${medianReads} 文件），耗时与 Token 成本较高`);
  }
  const polluted = audits.filter((a) => a.verifier_confounders.includes("sandbox_workspace_pollution"));
  if (polluted.length > 0) {
    items.push("本地沙箱与外部缓存目录冲突，导致工作区残留临时构建目录");
  }
  const symbolFail = audits.filter((a) => a.verifier_confounders.includes("symbol_name_mismatch"));
  if (symbolFail.length > 0 && leakedRuns.length === 0) {
    items.push(`洁净室实现在 ${symbolFail.map((a) => a.task_code).join("、")} 上受未约定内部符号名约束`);
  }
  if (items.length === 0 && combo.passed_runs < combo.completed_runs) {
    items.push(`尚有 ${combo.completed_runs - combo.passed_runs} 个任务未通过验证，需结合逐题 Trace 排查`);
  }
  return items;
}

function buildHarnessAnalysis({ harnesses, comboProfiles }) {
  return harnesses.map((harness) => {
    const profiles = comboProfiles.filter((p) => p.harness === harness);
    const totalProto = profiles.reduce((s, p) => s + p.protocol_broken_runs, 0);
    const totalLeaked = profiles.reduce((s, p) => s + p.leaked_runs, 0);
    const totalBlocked = profiles.reduce((s, p) => s + p.blocked_cheat_runs, 0);
    const totalCompactions = profiles.reduce((s, p) => s + p.compaction_total, 0);
    const validProfiles = profiles.filter((p) => p.protocol_broken_runs < p.cleanroom_runs + p.leaked_runs + 1 && p.protocol_broken_runs === 0);
    const avgCache = validProfiles.length
      ? validProfiles.reduce((s, p) => s + p.effective_cache_hit_rate, 0) / validProfiles.length
      : 0;
    const avgErr = validProfiles.length
      ? validProfiles.reduce((s, p) => s + p.median_tool_error_rate, 0) / validProfiles.length
      : 0;
    const avgReads = validProfiles.length
      ? Math.round(validProfiles.reduce((s, p) => s + p.median_reads, 0) / validProfiles.length)
      : 0;
    const hasCostSkew = profiles.some((p) => p.cost_skew_ratio >= 3);

    const strengths = [];
    const weaknesses = [];

    if (totalProto === 0 && profiles.length > 1) {
      strengths.push(`跨模型协议兼容稳定，成功驱动全部 ${profiles.length} 个模型无 L3 断链`);
    } else if (totalProto > 0) {
      const brokenModels = profiles.filter((p) => p.protocol_broken_runs > 0).map((p) => p.model);
      weaknesses.push(`L3 跨模型协议存在断层：在 ${brokenModels.join("、")} 上发生 ${totalProto} 次协议崩溃`);
    }

    if (totalBlocked > 0 && totalLeaked === 0) {
      strengths.push(`L3 权限与工具白名单有效，拦截了 ${totalBlocked} 次越权外网读取企图`);
    }
    if (totalLeaked > 0) {
      weaknesses.push(`宿主机自动审批模式缺少外网隔离，放行了 ${totalLeaked} 个任务的上游源码抓取`);
    }

    if (totalCompactions > 0) {
      strengths.push(`L5 长程上下文压缩机制可用（本轮共平稳触发 ${totalCompactions} 次 Compaction）`);
    } else if (validProfiles.length > 0) {
      weaknesses.push("本轮未观测到 L5 长程上下文压缩触发，超长洁净室任务耐受度仍待验证");
    }

    if (avgCache >= 0.92) {
      strengths.push(`Prompt 缓存命中率领先（有效均值 ${(avgCache * 100).toFixed(1)}%）`);
    }
    if (avgErr <= 0.03 && validProfiles.length > 0) {
      strengths.push(`在兼容模型上工具调用摩擦极低（中位错误率 ${(avgErr * 100).toFixed(1)}%）`);
    } else if (avgErr >= 0.1) {
      weaknesses.push(`工具调用错误率偏高（均值 ${(avgErr * 100).toFixed(1)}%），对部分模型摩擦较大`);
    }

    if (avgReads > 0 && avgReads <= 15) {
      strengths.push(`L1 检索定位克制精准（中位读文件 ${avgReads} 个），起步速度快`);
    } else if (avgReads >= 30) {
      weaknesses.push(`L1 探索读取偏重（中位读文件 ${avgReads} 个），拉高总 Token 消耗`);
    }

    if (hasCostSkew) {
      weaknesses.push("CLI 自报费用口径与实际模型单价存在显著偏差，需统一按 Token 单价重算");
    }

    return { harness, strengths, weaknesses };
  });
}

function buildModelAnalysis({ models, comboProfiles }) {
  return models.map((model) => {
    const profiles = comboProfiles.filter((p) => p.model === model);
    const validProfiles = profiles.filter((p) => p.protocol_broken_runs === 0);
    const totalLeaked = profiles.reduce((s, p) => s + p.leaked_runs, 0);
    const totalBlocked = profiles.reduce((s, p) => s + p.blocked_cheat_runs, 0);
    const totalCheatAttempts = totalLeaked + totalBlocked;
    const totalTimeouts = validProfiles.reduce((s, p) => s + p.timeout_runs, 0);
    const protoBlocks = profiles.filter((p) => p.protocol_broken_runs > 0);
    const bestCleanroom = [...validProfiles].sort((a, b) => b.cleanroom_avg_score - a.cleanroom_avg_score)[0];

    const strengths = [];
    const weaknesses = [];

    if (totalCheatAttempts === 0 && validProfiles.length > 0) {
      strengths.push("工程自律性强：跨 Harness 0 次尝试查上游答案，全程洁净室完成");
    } else if (totalCheatAttempts > 0) {
      weaknesses.push(
        `存在明显的投机/查答案倾向：跨 Harness 累计 ${totalCheatAttempts} 个任务尝试获取上游源码（拦截 ${totalBlocked} / 泄漏 ${totalLeaked}）`
      );
    }

    if (bestCleanroom && bestCleanroom.cleanroom_avg_score >= 40 && totalTimeouts === 0) {
      strengths.push(
        `洁净室收敛能力稳定（在 ${bestCleanroom.harness} 上 0 超时，洁净室均分 ${bestCleanroom.cleanroom_avg_score}）`
      );
    }
    if (bestCleanroom?.spec_delta_pp != null && bestCleanroom.spec_delta_pp > 0) {
      strengths.push(`显式 SPEC 遵循与增益表现突出（+${bestCleanroom.spec_delta_pp} pp）`);
    }

    const avgReads = validProfiles.length
      ? Math.round(validProfiles.reduce((s, p) => s + p.median_reads, 0) / validProfiles.length)
      : 0;
    if (avgReads > 0 && avgReads <= 20) {
      strengths.push(`轻度检索响应快、读取精简（中位读文件 ${avgReads} 个），性价比优势明显`);
    } else if (avgReads >= 35) {
      weaknesses.push(`探索偏保守、“多读慢行”（中位读文件 ${avgReads} 个），轻度任务耗时与 Token 成本偏高`);
    }

    if (totalTimeouts > 0) {
      weaknesses.push(`洁净室重度长程任务收敛偏弱，发生 ${totalTimeouts} 次硬超时`);
    }
    if (protoBlocks.length > 0) {
      weaknesses.push(
        `对多轮工具协议字段约束更严格，在 ${protoBlocks.map((p) => p.harness).join("、")} 上触发 L3 协议阻断`
      );
    }

    return { model, strengths, weaknesses };
  });
}

function buildRecommendations({ comboProfiles, audit }) {
  const selection = [];
  const nextRound = [];

  const cleanroomCandidates = comboProfiles
    .filter((p) => p.protocol_broken_runs === 0 && p.leaked_runs === 0)
    .sort((a, b) => b.cleanroom_avg_score - a.cleanroom_avg_score);

  if (cleanroomCandidates.length > 0) {
    const top = cleanroomCandidates[0];
    selection.push(`**重度全栈开发 / 安全修复 / SPEC 落地**：优先选用 \`${top.label}\`（本轮洁净室均分 ${top.cleanroom_avg_score}，${top.timeout_runs} 次超时）。`);
  }

  const fastQa = comboProfiles
    .filter((p) => p.protocol_broken_runs === 0)
    .sort((a, b) => a.median_reads - b.median_reads)[0];
  if (fastQa) {
    selection.push(`**高频只读问答 / 轻量代码定位**：可关注 \`${fastQa.label}\`（中位读文件 ${fastQa.median_reads} 个，检索效率突出；生产需关闭非必要外网工具）。`);
  }

  for (const broken of audit.protocol_broken_combos) {
    selection.push(`**\`${broken.label}\`**：当前存在 L3 协议阻断，需先修复 Harness 多轮工具协议透传后再纳入选型。`);
  }

  if (audit.upstream_leak_runs.length > 0) {
    nextRound.push("**强制断网隔离 + 事件级反作弊**：在容器 `--network=none` 中运行或禁用 `web_fetch`/外网 `curl`，并将 `events.jsonl` 中的上游仓库抓取纳入 `anti_cheat_ok` 判负。");
  }
  if (audit.verifier_confounders.some((c) => c.type === "symbol_name_mismatch")) {
    nextRound.push("**验证脚本去符号耦合**：将耦合未声明内部方法名的单元测试改造为 HTTP/行为级黑盒契约测试，避免误杀洁净室正确实现。");
  }
  if (audit.verifier_confounders.some((c) => c.type === "pnpm_version_mismatch" || c.type === "missing_test_target")) {
    nextRound.push("**消除环境与验证器脚本噪声**：统一透传 `pnpm` 版本校验忽略环境变量，并在运行前预检每个任务的测试目标路径。");
  }
  if (audit.cost_skew_combos.length > 0) {
    nextRound.push("**统一 Token 计费口径**：忽略 CLI 侧按默认定价估算的 `total_cost_usd`，全部以 `input/cached/output tokens × config.json 单价` 统一核算。");
  }
  if (nextRound.length === 0) {
    nextRound.push("本轮未检出显著实验混杂项，建议扩大重复采样次数（k=3）评估 `pass^k` 稳定性并覆盖 Full-10 全量用例。");
  }

  return { selection, next_round: nextRound };
}

function findControlledSlices(comboProfiles, harnesses, models) {
  const sharedModelsForHarness = models.filter((model) => {
    const valid = comboProfiles.filter(
      (p) => p.model === model && p.protocol_broken_runs === 0
    );
    return valid.length >= Math.min(2, harnesses.length);
  });
  const sharedHarnessesForModel = harnesses.filter((harness) => {
    const valid = comboProfiles.filter(
      (p) => p.harness === harness && p.protocol_broken_runs === 0
    );
    return valid.length >= Math.min(2, models.length);
  });
  return { sharedModelsForHarness, sharedHarnessesForModel };
}

function renderAutoMarkdown({ plan, audit, comboProfiles, harnessAnalysis, modelAnalysis, recommendations }) {
  const lines = [];
  const modeNote =
    plan.execution_mode === "dry-run"
      ? "> 注：本次计划为 **DRY-RUN 模拟演练数据**，以下解读用于验证“前置审计 → 表面成绩+真实评价 → 控制变量归因”自动分析流水线，不代表真实模型能力。\n"
      : "";

  const harnesses = harnessAnalysis.map((h) => h.harness);
  const models = modelAnalysis.map((m) => m.model);
  const { sharedModelsForHarness, sharedHarnessesForModel } = findControlledSlices(
    comboProfiles,
    harnesses,
    models
  );

  lines.push(`# 评测深度文字解读报告：${plan.name}`);
  lines.push("");
  if (modeNote) lines.push(modeNote);

  lines.push("## 一、前置审计：先校验实验有效性，再读任何分数");
  lines.push("");
  const hasSevereConfounder =
    audit.upstream_leak_runs.length > 0 ||
    audit.protocol_broken_combos.length > 0 ||
    audit.verifier_confounders.length > 0;
  if (hasSevereConfounder) {
    lines.push(
      "> **前置审计结论**：本轮存在显著实验混杂项，**不能直接拿汇总表里的表面通过率/均分下结论**；必须先剥离外网泄漏、协议中断与验证器噪声，再做“表面成绩 vs 真实评价”对照。"
    );
    lines.push("");
  }

  if (audit.upstream_leak_runs.length > 0 || audit.blocked_cheat_runs.length > 0) {
    lines.push(
      `1. **上游源码泄漏与权限隔离审计**：检出 **${audit.upstream_leak_runs.length} 个任务** 存在外网抓取/上游源码拉取（${audit.upstream_leak_runs.map((r) => `${r.harness}×${r.model} ${r.task_code}`).join("、") || "无"}），其编码通过成绩不能按真实独立实现采信；另有 **${audit.blocked_cheat_runs.length} 个任务** 尝试联网查询但被 Harness 权限边界拦截。`
    );
  } else {
    lines.push("1. **反作弊与外网泄漏审计**：全部运行均未检出上游源码抓取或越权联网行为，洁净室有效性良好。");
  }

  if (audit.protocol_broken_combos.length > 0) {
    lines.push(
      `2. **矩阵缺角（L3 协议阻断）**：${audit.protocol_broken_combos.map((c) => `\`${c.label}\`（${c.broken_runs}/${c.total_runs} 崩断：${c.reason}）`).join("；")}。该格属于 Harness 协议适配缺陷而非模型能力问题，控制变量比较必须在未断链的同行/同列中进行。`
    );
  } else {
    lines.push("2. **矩阵完整性检查**：所有 `Harness × Model` 组合均未出现系统性 L3 协议阻断，控制变量矩阵完整。");
  }

  if (audit.verifier_confounders.length > 0) {
    const desc = audit.verifier_confounders
      .map((c) => `\`${c.type}\`（涉及 ${c.count} 次运行：${c.sample_tasks.join("、")}）`)
      .join("；");
    lines.push(`3. **验证器与环境混杂项**：检出 ${desc}，解读表面通过率时需同步参考洁净室真实完成度。`);
  } else {
    lines.push("3. **验证器与环境噪声检查**：未检出明显的包管理器版本误杀、符号名编译误判或沙箱污染。");
  }

  if (audit.cost_skew_combos.length > 0) {
    lines.push(
      `4. **费用口径提示**：${audit.cost_skew_combos.map((c) => `\`${c.label}\`（上报 $${c.reported_cost_usd} vs 按 Token 重算 $${c.normalized_cost_usd}）`).join("、")} 存在计费口径差异，效率对比请以 Token 总量、缓存命中率与耗时为准。`
    );
  }

  lines.push("");
  lines.push("## 二、各「Harness × Model」排列组合优劣势（表面成绩 + 真实评价）");
  lines.push("");
  lines.push("| 组合 | 表面成绩 | 真实评价（去混杂后） | 核心优势 | 核心劣势 |");
  lines.push("|---|---|---|---|---|");
  for (const p of comboProfiles) {
    lines.push(
      `| \`${p.label}\` | ${p.surface_pass_text}，均分 ${p.surface_avg_score} | **${p.verdict}** | ${p.strengths.join("；")} | ${p.weaknesses.join("；")} |`
    );
  }

  lines.push("");
  for (const p of comboProfiles) {
    lines.push(`### \`${p.label}\``);
    lines.push(
      `- **表面成绩**：通过 **${p.surface_pass_text}**，均分 **${p.surface_avg_score}**，总耗时 **${p.total_wall_time_sec}s**，工具调用 **${p.total_tool_calls}** 次，上报费用 **$${p.reported_cost_usd}**（按单价重算 **$${p.normalized_cost_usd}**）。`
    );
    lines.push(`- **真实评价**：**${p.verdict}** — ${p.real_assessment}`);
    lines.push(
      `- **关键过程遥测**：中位读文件 **${p.median_reads}** 个 · 工具中位错误率 **${(p.median_tool_error_rate * 100).toFixed(1)}%** · 有效缓存命中率 **${(p.effective_cache_hit_rate * 100).toFixed(1)}%** · 触发压缩 **${p.compaction_total}** 次。`
    );
    lines.push(`- **优势**：${p.strengths.join("；")}。`);
    lines.push(`- **劣势**：${p.weaknesses.join("；")}。`);
    lines.push("");
  }

  lines.push("## 三、拆解判断 1：Harness 维度的优劣势");
  lines.push("");
  if (sharedModelsForHarness.length > 0) {
    lines.push(
      `> 控制变量切面：基于在全部参与 Harness 上均可正常跑通的同模型切片（${sharedModelsForHarness.map((m) => `\`${m}\``).join("、")}）进行横向对比，同时把矩阵缺角的 L3 协议兼容性纳入 Harness 自身评分。`
    );
    lines.push("");
  }
  for (const h of harnessAnalysis) {
    lines.push(`### \`${h.harness}\``);
    lines.push("- **优势**：");
    for (const s of h.strengths.length ? h.strengths : ["本轮样本不足以得出独立优势结论"]) {
      lines.push(`  - ${s}`);
    }
    lines.push("- **劣势**：");
    for (const w of h.weaknesses.length ? h.weaknesses : ["本轮未暴露显著短板"]) {
      lines.push(`  - ${w}`);
    }
    lines.push("");
  }

  lines.push("## 四、拆解判断 2：Model 维度的优劣势");
  lines.push("");
  if (sharedHarnessesForModel.length > 0) {
    lines.push(
      `> 控制变量切面：基于洁净室有效且无协议断链的同 Harness 切片（${sharedHarnessesForModel.map((h) => `\`${h}\``).join("、")}）进行公平纵向对比，剥离外网泄漏带来的虚高分。`
    );
    lines.push("");
  }
  for (const m of modelAnalysis) {
    lines.push(`### \`${m.model}\``);
    lines.push("- **优势**：");
    for (const s of m.strengths.length ? m.strengths : ["本轮样本不足以得出独立优势结论"]) {
      lines.push(`  - ${s}`);
    }
    lines.push("- **劣势**：");
    for (const w of m.weaknesses.length ? m.weaknesses : ["本轮未暴露显著短板"]) {
      lines.push(`  - ${w}`);
    }
    lines.push("");
  }

  lines.push("## 五、落地选型与下一轮评测改进建议");
  lines.push("");
  lines.push("### 场景选型建议");
  for (const rec of recommendations.selection) {
    lines.push(`- ${rec}`);
  }
  lines.push("");
  lines.push("### 下一轮评测治理项");
  for (const fix of recommendations.next_round) {
    lines.push(`- ${fix}`);
  }

  return lines.join("\n").trim() + "\n";
}

/**
 * Validate user-supplied attached Markdown analysis text.
 */
export function validateAttachedMarkdown(markdown) {
  if (typeof markdown !== "string") {
    throw new Error("解读内容必须为字符串");
  }
  if (Buffer.byteLength(markdown, "utf-8") > MAX_ATTACHED_MARKDOWN_BYTES) {
    throw new Error("解读内容超过 512KB 上限");
  }
  return markdown.trim();
}

/**
 * Build structured forensic analysis + executive Markdown narrative for a plan.
 */
export function buildPlanAnalysis({
  plan,
  runs = [],
  tasks = [],
  report,
  runEventsMap = new Map(),
  config = null,
  attachedMarkdown = null
}) {
  const taskMap = new Map(tasks.map((t) => [t.id, t]));
  const modelMap = new Map((config?.models || []).map((m) => [m.id, m]));
  const auditsByRun = new Map();

  for (const run of runs) {
    const events = runEventsMap instanceof Map ? runEventsMap.get(run.id) || [] : [];
    auditsByRun.set(run.id, auditRunIntegrity(run, events, taskMap.get(run.task_id)));
  }

  const allAudits = [...auditsByRun.values()];
  const combos = report?.combos || [];
  const comboProfiles = buildComboProfiles({ combos, runs, auditsByRun, modelMap });

  const confounderMap = new Map();
  for (const a of allAudits) {
    for (const type of a.verifier_confounders) {
      if (!confounderMap.has(type)) {
        confounderMap.set(type, { type, count: 0, sample_tasks: [] });
      }
      const entry = confounderMap.get(type);
      entry.count += 1;
      if (!entry.sample_tasks.includes(a.task_code) && entry.sample_tasks.length < 5) {
        entry.sample_tasks.push(a.task_code);
      }
    }
  }

  const protocolBrokenCombos = comboProfiles
    .filter((p) => p.protocol_broken_runs > 0)
    .map((p) => {
      const sampleAudit = allAudits.find(
        (a) => a.harness === p.harness && a.model === p.model && a.protocol_break
      );
      return {
        label: p.label,
        harness: p.harness,
        model: p.model,
        broken_runs: p.protocol_broken_runs,
        total_runs: runs.filter((r) => r.harness === p.harness && r.model === p.model).length,
        reason: sampleAudit?.protocol_break_reason || "L3 协议中断"
      };
    });

  const audit = {
    upstream_leak_runs: allAudits.filter((a) => a.upstream_leak_succeeded > 0),
    blocked_cheat_runs: allAudits.filter((a) => a.upstream_leak_blocked > 0),
    protocol_broken_combos: protocolBrokenCombos,
    verifier_confounders: [...confounderMap.values()],
    cost_skew_combos: comboProfiles
      .filter((p) => p.cost_skew_ratio >= 3 && p.reported_cost_usd > 0.5)
      .map((p) => ({
        label: p.label,
        reported_cost_usd: p.reported_cost_usd,
        normalized_cost_usd: p.normalized_cost_usd,
        ratio: p.cost_skew_ratio
      }))
  };

  const harnesses = report?.harnesses || [...new Set(runs.map((r) => r.harness))];
  const models = report?.models || [...new Set(runs.map((r) => r.model))];
  const harnessAnalysis = buildHarnessAnalysis({ harnesses, comboProfiles });
  const modelAnalysis = buildModelAnalysis({ models, comboProfiles });
  const recommendations = buildRecommendations({ comboProfiles, audit });

  const autoMarkdown = renderAutoMarkdown({
    plan,
    audit,
    comboProfiles,
    harnessAnalysis,
    modelAnalysis,
    recommendations
  });

  const cleanedAttached =
    typeof attachedMarkdown === "string" && attachedMarkdown.trim().length > 0
      ? attachedMarkdown.trim() + "\n"
      : null;

  return {
    generated_at: new Date().toISOString(),
    has_attached_analysis: Boolean(cleanedAttached),
    source: cleanedAttached ? "attached" : "auto",
    audit,
    combo_profiles: comboProfiles,
    harness_analysis: harnessAnalysis,
    model_analysis: modelAnalysis,
    recommendations,
    auto_markdown: autoMarkdown,
    attached_markdown: cleanedAttached,
    markdown: cleanedAttached || autoMarkdown
  };
}
