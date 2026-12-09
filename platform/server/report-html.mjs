function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const SERIES_COLORS_LIGHT = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100"];

/**
 * Render a standalone, printable HTML comparative report for a plan.
 */
export function renderStandaloneReportHtml(report) {
  const combos = report.combos || [];
  const modeLabel = report.mode === "dry-run" ? "DRY-RUN 演练数据（非真实模型分数）" : "LIVE 实测数据";

  // Build SVG for complexity decay curve
  const xMap = { 轻度: 80, 中度: 300, 重度: 520 };
  const yScale = (v) => 195 - (Math.max(0, Math.min(100, v)) / 100) * 165;

  const decayPaths = combos
    .map((c, idx) => {
      const color = SERIES_COLORS_LIGHT[idx % SERIES_COLORS_LIGHT.length];
      const pts = ["轻度", "中度", "重度"]
        .map((tier) => ({ tier, val: c.tiers?.[tier]?.avg_score }))
        .filter((p) => p.val != null);
      if (pts.length === 0) return "";
      const poly = pts.map((p) => `${xMap[p.tier]},${yScale(p.val).toFixed(1)}`).join(" ");
      const dots = pts
        .map(
          (p) =>
            `<circle cx="${xMap[p.tier]}" cy="${yScale(p.val).toFixed(1)}" r="5" fill="${color}" stroke="#ffffff" stroke-width="2" />
             <text x="${xMap[p.tier]}" y="${(yScale(p.val) - 10).toFixed(1)}" text-anchor="middle" font-size="11" fill="#18202c" font-family="ui-monospace,monospace">${p.val}</text>`
        )
        .join("");
      return `<polyline fill="none" stroke="${color}" stroke-width="2.5" points="${poly}" />${dots}`;
    })
    .join("");

  const comboSummaryRows = combos
    .map(
      (c, idx) => `<tr>
        <td><span class="dot" style="background:${SERIES_COLORS_LIGHT[idx % 4]}"></span><strong>${escapeHtml(c.label)}</strong></td>
        <td class="num">${c.passed_runs}/${c.completed_runs} (${Math.round(c.pass_rate * 100)}%)</td>
        <td class="num"><strong>${c.avg_score}</strong></td>
        <td class="num">${c.decay_slope_pp != null ? `${c.decay_slope_pp > 0 ? "+" : ""}${c.decay_slope_pp} pp` : "—"}</td>
        <td class="num">${c.total_wall_time_sec}s</td>
        <td class="num">${c.total_tool_calls}</td>
        <td class="num">${(c.total_tokens / 1_000_000).toFixed(2)}M (${Math.round(c.cache_hit_rate * 100)}% cache)</td>
        <td class="num">$${c.total_cost_usd.toFixed(4)}</td>
        <td class="num">${c.spec_delta_pp != null ? `${c.spec_delta_pp >= 0 ? "+" : ""}${c.spec_delta_pp} pp` : "—"}</td>
      </tr>`
    )
    .join("");

  const dimRows = ["D1", "D2", "D3", "D4", "D5"]
    .map((dim) => {
      const cells = combos
        .map((c) => {
          const d = c.dimensions?.[dim];
          if (!d || d.count === 0) return `<td class="num muted">—</td>`;
          return `<td class="num"><strong>${d.avg_score}</strong> <span class="muted">(${d.passed}/${d.count})</span></td>`;
        })
        .join("");
      return `<tr><td><strong>${dim}</strong></td>${cells}</tr>`;
    })
    .join("");

  const taskRows = (report.task_matrix || [])
    .map((row) => {
      const cells = combos
        .map((c) => {
          const cell = row.cells?.[c.key];
          if (!cell) return `<td class="num muted">—</td>`;
          const badge = cell.pass
            ? `<span class="badge pass">PASS</span>`
            : `<span class="badge fail">FAIL ${cell.failure_layer || ""}</span>`;
          return `<td class="num">${badge} <strong>${cell.avg_score ?? "—"}</strong><div class="sub">${cell.avg_wall_time_sec ?? 0}s · ${cell.avg_tool_calls ?? 0} tools</div></td>`;
        })
        .join("");
      const varTag = row.variant && row.variant !== "default" ? ` <span class="tag">${escapeHtml(row.variant)}</span>` : "";
      return `<tr>
        <td><strong>${escapeHtml(row.code)}</strong>${varTag}<div class="sub">${escapeHtml(row.title)}</div></td>
        <td>${escapeHtml(row.dimension)} · ${escapeHtml(row.tier)}</td>
        ${cells}
      </tr>`;
    })
    .join("");

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>测评对比报告 · ${escapeHtml(report.plan_name)}</title>
<style>
  body { margin: 0; padding: 32px 24px; background: #f5f7fa; color: #161d29; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", sans-serif; line-height: 1.55; }
  .wrap { max-width: 1120px; margin: 0 auto; }
  h1 { font-size: 26px; margin: 0 0 8px; }
  h2 { font-size: 18px; margin: 28px 0 12px; border-bottom: 1px solid #dce2ec; padding-bottom: 6px; }
  .meta { color: #56647a; font-size: 13px; margin-bottom: 20px; display: flex; flex-wrap: wrap; gap: 16px; }
  .mode-pill { display: inline-block; padding: 2px 10px; border-radius: 999px; font-weight: 600; font-size: 12px; background: ${report.mode === "dry-run" ? "#fef3c7" : "#d1fae5"}; color: ${report.mode === "dry-run" ? "#92400e" : "#065f46"}; }
  .card { background: #ffffff; border: 1px solid #dce2ec; border-radius: 10px; padding: 18px; margin-bottom: 18px; overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { padding: 10px 12px; border-bottom: 1px solid #edf0f5; text-align: left; vertical-align: top; }
  th { font-size: 12px; color: #56647a; background: #f8fafc; }
  .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .muted { color: #7a879b; }
  .sub { font-size: 11.5px; color: #6c7a90; margin-top: 2px; }
  .dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 7px; vertical-align: middle; }
  .badge { display: inline-block; padding: 1px 6px; border-radius: 4px; font-size: 11px; font-weight: 600; margin-right: 4px; }
  .badge.pass { background: #dcfce7; color: #166534; }
  .badge.fail { background: #fee2e2; color: #991b1b; }
  .tag { display: inline-block; padding: 1px 6px; border-radius: 4px; font-size: 11px; background: #eef2ff; color: #3730a3; }
  .legend { display: flex; flex-wrap: wrap; gap: 16px; margin-bottom: 10px; font-size: 12.5px; }
</style>
</head>
<body>
<div class="wrap">
  <h1>Agent Harness 测评对比报告：${escapeHtml(report.plan_name)}</h1>
  <div class="meta">
    <span class="mode-pill">${modeLabel}</span>
    <span>模板：${escapeHtml(report.template_name || report.template_id)}</span>
    <span>完成进度：${report.completed_runs}/${report.total_runs} Runs</span>
    <span>基准仓库：halo-dev/halo（标准 v1.1 / Harbor v1.1）</span>
    <span>导出时间：${new Date().toISOString()}</span>
  </div>

  <h2>1. 2×2 矩阵核心总览（M1 质量 · M3 效率与成本 · 复杂度衰减斜率）</h2>
  <div class="card">
    <table>
      <thead>
        <tr>
          <th>Harness × Model 组合</th>
          <th class="num">通过率</th>
          <th class="num">均分</th>
          <th class="num">重度-轻度斜率</th>
          <th class="num">总耗时</th>
          <th class="num">工具调用</th>
          <th class="num">Token / 缓存命中</th>
          <th class="num">估算费用</th>
          <th class="num">D5-2 SPEC 增益</th>
        </tr>
      </thead>
      <tbody>${comboSummaryRows}</tbody>
    </table>
  </div>

  <h2>2. 复杂度衰减曲线（轻度 → 中度 → 重度）</h2>
  <div class="card">
    <div class="legend">
      ${combos
        .map(
          (c, i) =>
            `<span><span class="dot" style="background:${SERIES_COLORS_LIGHT[i % 4]}"></span>${escapeHtml(c.label)}</span>`
        )
        .join("")}
    </div>
    <svg viewBox="0 0 600 230" width="100%" style="max-width:680px;height:auto" role="img" aria-label="复杂度衰减曲线">
      <line x1="50" y1="30" x2="560" y2="30" stroke="#e2e8f0" stroke-dasharray="3 3" />
      <line x1="50" y1="112" x2="560" y2="112" stroke="#e2e8f0" stroke-dasharray="3 3" />
      <line x1="50" y1="195" x2="560" y2="195" stroke="#94a3b8" />
      <text x="42" y="34" text-anchor="end" font-size="11" fill="#64748b">100</text>
      <text x="42" y="116" text-anchor="end" font-size="11" fill="#64748b">50</text>
      <text x="42" y="199" text-anchor="end" font-size="11" fill="#64748b">0</text>
      <text x="80" y="216" text-anchor="middle" font-size="12" fill="#334155">轻度</text>
      <text x="300" y="216" text-anchor="middle" font-size="12" fill="#334155">中度</text>
      <text x="520" y="216" text-anchor="middle" font-size="12" fill="#334155">重度</text>
      ${decayPaths}
    </svg>
  </div>

  <h2>3. 五维能力得分对比（D1–D5）</h2>
  <div class="card">
    <table>
      <thead>
        <tr>
          <th>能力维度</th>
          ${combos.map((c) => `<th class="num">${escapeHtml(c.label)}</th>`).join("")}
        </tr>
      </thead>
      <tbody>${dimRows}</tbody>
    </table>
  </div>

  <h2>4. 逐题横向明细</h2>
  <div class="card">
    <table>
      <thead>
        <tr>
          <th>用例</th>
          <th>维度 / 档位</th>
          ${combos.map((c) => `<th class="num">${escapeHtml(c.label)}</th>`).join("")}
        </tr>
      </thead>
      <tbody>${taskRows}</tbody>
    </table>
  </div>
</div>
</body>
</html>`;
}
