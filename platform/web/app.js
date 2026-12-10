const state = {
  tab: "tasks",
  standard: null,
  config: null,
  tasks: [],
  templates: [],
  plans: [],
  selectedTaskId: null,
  selectedTemplateId: null,
  selectedPlanId: null,
  selectedLiveRunId: null,
  selectedResultRunId: null,
  planRunsCache: new Map(),
  liveEvents: [],
  sse: null
};

const SERIES_VARS = ["var(--series-0)", "var(--series-1)", "var(--series-2)", "var(--series-3)"];
const LAYER_NAMES = {
  L1: "L1 Prompt & 指令体系",
  L2: "L2 上下文检索与代码理解",
  L3: "L3 工具定义与执行沙箱",
  L4: "L4 执行循环与验证闭环",
  L5: "L5 长任务编排与上下文韧性",
  L6: "L6 安全护栏与知识注入"
};

function $(id) {
  return document.getElementById(id);
}

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => {
    el.hidden = true;
  }, 2800);
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...opts
  });
  const json = await res.json();
  if (!res.ok || !json.ok) {
    throw new Error(json.error || `HTTP ${res.status}`);
  }
  return json.data;
}

// Theme switcher
function initTheme() {
  try {
    const saved = localStorage.getItem("he-theme");
    if (saved) document.documentElement.setAttribute("data-theme", saved);
  } catch {
    // ignore
  }
  $("theme-toggle").addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme");
    const next = cur === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem("he-theme", next);
    } catch {
      // ignore
    }
  });
}

// Navigation
function switchTab(tab) {
  state.tab = tab;
  document.querySelectorAll(".step-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tab);
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.hidden = panel.id !== `tab-${tab}`;
  });
  if (tab === "live") refreshLiveView();
  if (tab === "results") refreshResultsView();
  if (tab === "report") refreshReportView();
}

// ---------- STEP 1: TASKS & STANDARD ----------
function renderDimensionStrip() {
  const dims = state.standard?.dimensions || [];
  $("dim-summary-strip").innerHTML = dims
    .map((d) => {
      const count = state.tasks.filter((t) => t.dimension === d.id).length;
      return `<div class="dim-card">
        <div class="dim-card-head">
          <span class="pill accent">${esc(d.id)}</span>
          <span class="muted-xs">${count} 题 · ${esc((d.layers || []).join("+"))}</span>
        </div>
        <div class="dim-card-title">${esc(d.name)}</div>
        <div class="dim-card-desc">${esc(d.focus)}</div>
      </div>`;
    })
    .join("");
}

function renderTaskList() {
  const filter = $("task-dim-filter").value;
  const filtered = filter === "ALL" ? state.tasks : state.tasks.filter((t) => t.dimension === filter);
  $("task-count").textContent = filtered.length;

  $("task-list").innerHTML = filtered
    .map(
      (t) => `<div class="list-item ${state.selectedTaskId === t.id ? "selected" : ""}" data-task-id="${esc(t.id)}">
        <div class="list-item-row">
          <span class="item-title">${esc(t.code)} · ${esc(t.title)}</span>
          ${t.smoke ? '<span class="pill good">Smoke</span>' : ""}
        </div>
        <div class="item-meta">
          <span class="pill accent">${esc(t.dimension)}</span>
          <span class="pill muted-pill">${esc(t.tier)}</span>
          <span>${esc(t.stack)}</span>
          ${t.pr_number ? `<span>PR #${t.pr_number}</span>` : ""}
        </div>
      </div>`
    )
    .join("");

  $("task-list").querySelectorAll(".list-item").forEach((el) => {
    el.addEventListener("click", () => {
      state.selectedTaskId = el.dataset.taskId;
      renderTaskList();
      renderTaskDetail();
    });
  });
}

function renderTaskDetail() {
  const task = state.tasks.find((t) => t.id === state.selectedTaskId);
  if (!task) {
    $("task-detail-empty").hidden = false;
    $("task-detail").hidden = true;
    return;
  }
  $("task-detail-empty").hidden = true;
  $("task-detail").hidden = false;

  const prLink = task.pr_url
    ? `<a href="${esc(task.pr_url)}" target="_blank" rel="noopener">halo-dev/halo#${task.pr_number || "PR"}</a>`
    : "自定义 / 仓库基线";

  $("task-detail").innerHTML = `
    <div class="panel-header">
      <span>${esc(task.code)} · ${esc(task.title)}</span>
      <span class="pill accent">${esc(task.task_dir)}</span>
    </div>
    <div class="detail-body">
      <div class="kpi-grid">
        <div class="kpi-tile"><div class="kpi-label">维度 / 档位</div><div class="kpi-val" style="font-size:15px">${esc(task.dimension)} · ${esc(task.tier)}</div></div>
        <div class="kpi-tile"><div class="kpi-label">技术栈 / 形态</div><div class="kpi-val" style="font-size:15px">${esc(task.stack)} · ${esc(task.mode)}</div></div>
        <div class="kpi-tile"><div class="kpi-label">真值来源 PR</div><div class="kpi-val" style="font-size:14px">${prLink}</div></div>
        <div class="kpi-tile"><div class="kpi-label">超时 / Harness 层</div><div class="kpi-val" style="font-size:14px">${task.timeout_sec}s · ${esc((task.layers || []).join("+"))}</div></div>
      </div>

      <div>
        <div class="field"><span>真值基线 Commit</span></div>
        <div class="item-meta" style="margin-top:4px">
          <code>base: ${esc(task.base_commit)}</code>
          ${task.merge_commit ? `<code>merge: ${esc(task.merge_commit)}</code>` : ""}
        </div>
      </div>

      <div>
        <div class="sub-tabs" id="task-file-tabs">
          <button class="sub-tab-btn active" data-doc="instruction">instruction.md</button>
          <button class="sub-tab-btn" data-doc="toml">task.toml (Harbor v1.1)</button>
          <button class="sub-tab-btn" data-doc="verify">tests/verify.sh</button>
          <button class="sub-tab-btn" data-doc="expected">真值文件 (${(task.expected_files || []).length})</button>
          ${task.spec_rules ? '<button class="sub-tab-btn" data-doc="spec">tests/spec-rules.md</button>' : ""}
          ${task.rubric ? '<button class="sub-tab-btn" data-doc="rubric">tests/rubric.json</button>' : ""}
        </div>
        <pre id="task-doc-viewer" class="code-box" style="margin-top:10px">${esc(task.instruction)}</pre>
      </div>
    </div>
  `;

  const docs = {
    instruction: task.instruction,
    toml: task.task_toml,
    verify: task.verify_sh,
    expected: (task.expected_files || []).join("\n") || "(无)",
    spec: task.spec_rules || "",
    rubric: task.rubric ? JSON.stringify(task.rubric, null, 2) : ""
  };
  $("task-file-tabs").querySelectorAll(".sub-tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("task-file-tabs").querySelectorAll(".sub-tab-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      $("task-doc-viewer").textContent = docs[btn.dataset.doc] || "";
    });
  });
}

// ---------- STEP 2: TEMPLATES ----------
function renderTemplateList() {
  $("template-list").innerHTML = state.templates
    .map(
      (tpl) => `<div class="list-item ${state.selectedTemplateId === tpl.id ? "selected" : ""}" data-tpl-id="${esc(tpl.id)}">
        <div class="list-item-row">
          <span class="item-title">${esc(tpl.name)}</span>
          <span class="pill accent">${tpl.task_runs.length} 题</span>
        </div>
        <div class="item-meta"><span>${esc(tpl.description || tpl.id)}</span></div>
      </div>`
    )
    .join("");

  $("template-list").querySelectorAll(".list-item").forEach((el) => {
    el.addEventListener("click", () => {
      loadTemplateIntoForm(el.dataset.tplId);
    });
  });
}

function renderTemplateTaskPicker(selectedMap = new Map()) {
  const rows = state.tasks
    .map((t) => {
      const entry = selectedMap.get(t.id);
      const checked = Boolean(entry);
      const runs = entry?.runs ?? 1;
      const specContrast = Boolean(entry?.spec_contrast);
      const supportsSpec = Boolean(t.spec_rules);
      return `<tr>
        <td><input type="checkbox" class="tpl-chk" data-task-id="${esc(t.id)}" ${checked ? "checked" : ""} /></td>
        <td><strong>${esc(t.code)}</strong> ${esc(t.title)}</td>
        <td><span class="pill accent">${esc(t.dimension)}</span> ${esc(t.tier)}</td>
        <td class="num"><input type="number" class="tpl-runs" data-task-id="${esc(t.id)}" value="${runs}" min="1" max="5" style="width:62px" /></td>
        <td>${
          supportsSpec
            ? `<label class="check-row"><input type="checkbox" class="tpl-spec" data-task-id="${esc(t.id)}" ${specContrast ? "checked" : ""} /> 无/有 SPEC 对照</label>`
            : '<span class="muted-xs">—</span>'
        }</td>
      </tr>`;
    })
    .join("");

  $("tpl-task-picker").innerHTML = `<table>
    <thead><tr><th>选</th><th>用例</th><th>维度 / 档位</th><th class="num">重复次数 n</th><th>规范对照</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function loadTemplateIntoForm(tplId) {
  state.selectedTemplateId = tplId;
  renderTemplateList();
  const tpl = state.templates.find((t) => t.id === tplId);
  if (!tpl) {
    $("tpl-form-title").textContent = "新建测评模板";
    $("tpl-name").value = "";
    $("tpl-id").value = "";
    $("tpl-desc").value = "";
    renderTemplateTaskPicker(new Map());
    return;
  }
  $("tpl-form-title").textContent = `编辑模板：${tpl.name}`;
  $("tpl-name").value = tpl.name;
  $("tpl-id").value = tpl.id;
  $("tpl-desc").value = tpl.description || "";
  const map = new Map(tpl.task_runs.map((tr) => [tr.task_id, tr]));
  renderTemplateTaskPicker(map);
}

// ---------- STEP 3: LAUNCH PLAN ----------
function renderLaunchOptions() {
  const tplSelect = $("plan-template");
  tplSelect.innerHTML = state.templates
    .map((t) => `<option value="${esc(t.id)}">${esc(t.name)} (${t.task_runs.length} 题)</option>`)
    .join("");
  if (state.selectedTemplateId && state.templates.some((t) => t.id === state.selectedTemplateId)) {
    tplSelect.value = state.selectedTemplateId;
  }

  $("plan-harnesses").innerHTML = (state.config?.harnesses || [])
    .map(
      (h) => `<label class="check-row">
        <input type="checkbox" name="harness" value="${esc(h.id)}" checked />
        <span><strong>${esc(h.name)}</strong> <span class="muted-xs">${esc(h.description || "")}</span></span>
      </label>`
    )
    .join("");

  $("plan-models").innerHTML = (state.config?.models || [])
    .map(
      (m) => `<label class="check-row">
        <input type="checkbox" name="model" value="${esc(m.id)}" checked />
        <span><strong>${esc(m.name)}</strong> <span class="muted-xs">($${m.input_price_per_1m}/1M in)</span></span>
      </label>`
    )
    .join("");

  if (!$("plan-name").value) {
    $("plan-name").value = `Smoke-5 2×2 对比 (${new Date().toLocaleDateString("zh-CN")})`;
  }

  renderRepositorySelects();
  updateLaunchPreview();
}

function renderRepositorySelects() {
  const repos = state.config?.repositories || [];
  const defaultId = state.config?.default_repo_id || repos[0]?.id || "";
  const defaultRepo = repos.find((r) => r.id === defaultId) || repos[0];
  if ($("brand-repo-sub") && defaultRepo) {
    $("brand-repo-sub").textContent = `Standard v1.1 · Harbor v1.1 · ${defaultRepo.name}`;
  }

  const planRepoSel = $("plan-repo");
  if (planRepoSel) {
    const prev = planRepoSel.value;
    planRepoSel.innerHTML = [
      `<option value="">跟随用例所属仓库（默认：${esc(defaultRepo?.name || "未配置")}）</option>`,
      ...repos.map(
        (r) => `<option value="${esc(r.id)}">${esc(r.name)} (${esc(r.local_path)})${r.id === defaultId ? " [默认]" : ""}</option>`
      )
    ].join("");
    if (prev && repos.some((r) => r.id === prev)) planRepoSel.value = prev;
  }

  const ntRepoSel = $("nt-repo");
  if (ntRepoSel) {
    const prev = ntRepoSel.value;
    ntRepoSel.innerHTML = repos
      .map(
        (r) => `<option value="${esc(r.id)}">${esc(r.name)}${r.id === defaultId ? " [默认]" : ""}</option>`
      )
      .join("");
    if (prev && repos.some((r) => r.id === prev)) {
      ntRepoSel.value = prev;
    } else if (defaultId) {
      ntRepoSel.value = defaultId;
    }
  }
}

function updateLaunchPreview() {
  const tpl = state.templates.find((t) => t.id === $("plan-template").value);
  const harnesses = [...document.querySelectorAll('input[name="harness"]:checked')].map((el) => el.value);
  const models = [...document.querySelectorAll('input[name="model"]:checked')].map((el) => el.value);
  const mode = $("plan-mode").value;
  const repoId = $("plan-repo")?.value || state.config?.default_repo_id;
  const activeRepo = (state.config?.repositories || []).find((r) => r.id === repoId);

  if (!tpl) {
    $("launch-preview").textContent = "请先创建或选择一个测评模板。";
    return;
  }
  const perComboRuns = tpl.task_runs.reduce((s, tr) => s + (tr.runs || 1) * (tr.spec_contrast ? 2 : 1), 0);
  const combos = harnesses.length * models.length;
  const totalRuns = perComboRuns * combos;

  $("launch-preview").innerHTML = `
    <strong>执行矩阵预览：</strong>
    ${harnesses.length} Harness × ${models.length} Model = <strong>${combos} 组组合</strong>，
    每组 <strong>${perComboRuns} Runs</strong>，合计 <strong>${totalRuns} 次隔离运行</strong>
    ${activeRepo ? ` · 仓库：<code>${esc(activeRepo.name)}</code>` : ""}。
    <div class="muted-xs" style="margin-top:4px">${
      mode === "dry-run"
        ? "当前为 Dry-Run 演练模式：将实时推流过程事件并生成完整对比报告，不消耗真实 API 额度。"
        : "当前为 Live 实测模式：建议先点击下方「发起前预检」，检查实验仓库、环境依赖、外网防泄漏与协议兼容性。"
    }</div>
  `;
}

function renderPlanHistory() {
  if (!state.plans.length) {
    $("plan-history-list").innerHTML = '<div class="empty-state">尚未发起测评计划。</div>';
    return;
  }
  $("plan-history-list").innerHTML = state.plans
    .map((p) => {
      const pillClass =
        p.status === "completed" ? "good" : p.status === "running" ? "accent" : p.status === "cancelled" ? "warn" : "muted-pill";
      return `<div class="list-item" data-plan-id="${esc(p.id)}">
        <div class="list-item-row">
          <span class="item-title">${esc(p.name)}</span>
          <span class="pill ${pillClass}">${esc(p.status)}</span>
        </div>
        <div class="item-meta">
          <span class="pill muted-pill">${esc(p.execution_mode)}</span>
          <span>${p.progress?.completed || 0}/${p.progress?.total || 0} Runs</span>
          <span>PASS ${p.progress?.passed || 0}</span>
        </div>
      </div>`;
    })
    .join("");

  $("plan-history-list").querySelectorAll(".list-item").forEach((el) => {
    el.addEventListener("click", () => {
      state.selectedPlanId = el.dataset.planId;
      syncPlanSelectors();
      switchTab("report");
    });
  });
}

function syncPlanSelectors() {
  const options = state.plans.length
    ? state.plans.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} [${esc(p.execution_mode)} · ${esc(p.status)}]</option>`).join("")
    : '<option value="">暂无测评计划</option>';

  for (const id of ["live-plan-select", "results-plan-select", "report-plan-select"]) {
    const sel = $(id);
    sel.innerHTML = options;
    if (state.selectedPlanId && state.plans.some((p) => p.id === state.selectedPlanId)) {
      sel.value = state.selectedPlanId;
    } else if (state.plans.length) {
      state.selectedPlanId = state.plans[0].id;
      sel.value = state.selectedPlanId;
    }
  }
}

// ---------- STEP 4: LIVE TELEMETRY ----------
async function refreshLiveView() {
  syncPlanSelectors();
  const planId = $("live-plan-select").value;
  if (!planId) {
    $("live-progress-card").innerHTML = '<div class="empty-state">请先在步骤 3 发起一个测评计划。</div>';
    $("live-run-list").innerHTML = "";
    $("live-event-stream").innerHTML = "";
    return;
  }

  const { plan, runs } = await api(`/api/plans/${encodeURIComponent(planId)}`);
  state.planRunsCache.set(planId, runs);
  renderLiveProgress(plan);
  renderLiveRunList(runs);

  if (!state.selectedLiveRunId || !runs.some((r) => r.id === state.selectedLiveRunId)) {
    const active = runs.find((r) => r.status === "running") || runs[0];
    state.selectedLiveRunId = active ? active.id : null;
  }
  if (state.selectedLiveRunId) {
    const detail = await api(`/api/runs/${encodeURIComponent(state.selectedLiveRunId)}`);
    state.liveEvents = detail.events || [];
    renderLiveEvents(detail.meta);
  }
}

function renderLiveProgress(plan) {
  const total = Math.max(1, plan.progress?.total || 0);
  const completed = plan.progress?.completed || 0;
  const pct = Math.round((completed / total) * 100);
  $("cancel-plan-btn").hidden = plan.status !== "running";
  $("live-dot").hidden = plan.status !== "running";

  $("live-progress-card").innerHTML = `
    <div class="list-item-row">
      <div>
        <strong>${esc(plan.name)}</strong>
        <span class="pill ${plan.execution_mode === "dry-run" ? "warn" : "good"}" style="margin-left:8px">${esc(plan.execution_mode)}</span>
        <span class="pill accent" style="margin-left:6px">${esc(plan.status)}</span>
      </div>
      <div class="muted-xs">${completed}/${plan.progress?.total || 0} 完成 (${pct}%) · PASS ${plan.progress?.passed || 0} · FAIL ${plan.progress?.failed || 0} · 运行中 ${plan.progress?.running || 0}</div>
    </div>
    <div class="progress-bar-track"><div class="progress-bar-fill" style="width:${pct}%"></div></div>
  `;
}

function renderLiveRunList(runs) {
  $("live-run-list").innerHTML = runs
    .map((r) => {
      const badge =
        r.status === "running"
          ? '<span class="pill accent">RUNNING</span>'
          : r.status === "queued"
            ? '<span class="pill muted-pill">QUEUED</span>'
            : r.metrics?.pass
              ? `<span class="pill good">PASS ${r.metrics.score}</span>`
              : `<span class="pill bad">FAIL ${r.metrics?.score ?? 0}</span>`;
      return `<div class="list-item ${state.selectedLiveRunId === r.id ? "selected" : ""}" data-run-id="${esc(r.id)}">
        <div class="list-item-row">
          <span class="item-title">${esc(r.task_code)} ${r.variant !== "default" ? `[${esc(r.variant)}]` : ""}</span>
          ${badge}
        </div>
        <div class="item-meta"><span>${esc(r.harness)} × ${esc(r.model)}</span>${r.attempt > 1 ? `<span>#${r.attempt}</span>` : ""}</div>
      </div>`;
    })
    .join("");

  $("live-run-list").querySelectorAll(".list-item").forEach((el) => {
    el.addEventListener("click", async () => {
      state.selectedLiveRunId = el.dataset.runId;
      renderLiveRunList(runs);
      const detail = await api(`/api/runs/${encodeURIComponent(state.selectedLiveRunId)}`);
      state.liveEvents = detail.events || [];
      renderLiveEvents(detail.meta);
    });
  });
}

function renderLiveEvents(runMeta) {
  if (runMeta) {
    $("live-stream-title").textContent = `过程事件流 · ${runMeta.task_code} (${runMeta.harness} × ${runMeta.model})`;
  }

  const container = $("live-event-stream");
  if (!state.liveEvents.length) {
    container.innerHTML = '<div class="empty-state">等待事件到达...</div>';
    return;
  }
  container.innerHTML = state.liveEvents
    .slice(-150)
    .map((ev) => {
      const time = ev.ts ? new Date(ev.ts).toLocaleTimeString("zh-CN", { hour12: false }) : "";
      const msg = ev.summary || ev.command || ev.path || (ev.type === "usage" ? `tokens in=${ev.input_tokens} cached=${ev.cached_tokens} out=${ev.output_tokens}` : ev.text?.slice(0, 180) || "");
      return `<div class="trace-row ${esc(ev.type)}">
        <span class="trace-ts">${esc(time)}</span>
        <span class="trace-tag">${esc(ev.type)}</span>
        <span class="trace-msg">${esc(msg)}</span>
      </div>`;
    })
    .join("");
  container.scrollTop = container.scrollHeight;
}

// ---------- STEP 5: RESULTS & ATTRIBUTION ----------
async function refreshResultsView() {
  syncPlanSelectors();
  const planId = $("results-plan-select").value;
  if (!planId) {
    $("results-run-list").innerHTML = "";
    $("run-detail-empty").hidden = false;
    $("run-detail").hidden = true;
    return;
  }
  const { runs } = await api(`/api/plans/${encodeURIComponent(planId)}`);
  state.planRunsCache.set(planId, runs);
  const statusFilter = $("results-status-filter").value;
  const filtered = runs.filter((r) => {
    if (statusFilter === "PASS") return r.metrics?.pass === true;
    if (statusFilter === "FAIL") return r.metrics && !r.metrics.pass;
    return true;
  });
  $("results-count").textContent = filtered.length;

  $("results-run-list").innerHTML = filtered
    .map((r) => {
      const pass = r.metrics?.pass;
      const badge =
        r.status === "running" || r.status === "queued"
          ? `<span class="pill muted-pill">${esc(r.status)}</span>`
          : pass
            ? `<span class="pill good">PASS ${r.metrics.score}</span>`
            : `<span class="pill bad">FAIL ${r.metrics?.score ?? 0} ${esc(r.metrics?.primary_failure_layer || "")}</span>`;
      return `<div class="list-item ${state.selectedResultRunId === r.id ? "selected" : ""}" data-run-id="${esc(r.id)}">
        <div class="list-item-row">
          <span class="item-title">${esc(r.task_code)} · ${esc(r.harness)} × ${esc(r.model)}</span>
          ${badge}
        </div>
        <div class="item-meta">
          <span>${esc(r.dimension)} · ${esc(r.tier)}</span>
          ${r.variant !== "default" ? `<span class="pill accent">${esc(r.variant)}</span>` : ""}
          ${r.metrics ? `<span>${r.metrics.wall_time_sec}s · ${r.metrics.tool_calls} tools · $${r.metrics.cost_usd}</span>` : ""}
        </div>
      </div>`;
    })
    .join("");

  $("results-run-list").querySelectorAll(".list-item").forEach((el) => {
    el.addEventListener("click", () => {
      state.selectedResultRunId = el.dataset.runId;
      refreshResultsView();
    });
  });

  if (state.selectedResultRunId && filtered.some((r) => r.id === state.selectedResultRunId)) {
    const detail = await api(`/api/runs/${encodeURIComponent(state.selectedResultRunId)}`);
    renderRunDetail(detail);
  } else if (filtered.length) {
    state.selectedResultRunId = filtered[0].id;
    const detail = await api(`/api/runs/${encodeURIComponent(state.selectedResultRunId)}`);
    renderRunDetail(detail);
  } else {
    $("run-detail-empty").hidden = false;
    $("run-detail").hidden = true;
  }
}

function formatDiffHtml(diffText) {
  if (!diffText) return '<span class="muted-xs">无代码改动（只读任务或未产生 diff）</span>';
  return diffText
    .split("\n")
    .map((line) => {
      if (line.startsWith("+") && !line.startsWith("+++")) return `<div class="diff-add">${esc(line)}</div>`;
      if (line.startsWith("-") && !line.startsWith("---")) return `<div class="diff-del">${esc(line)}</div>`;
      return `<div>${esc(line)}</div>`;
    })
    .join("");
}

function renderRunDetail({ meta, events, diff }) {
  $("run-detail-empty").hidden = true;
  $("run-detail").hidden = false;
  const m = meta.metrics || {};

  let evalDetailHtml = "";
  if (m.qa_eval?.breakdown) {
    evalDetailHtml = `<div class="table-wrap"><table>
      <thead><tr><th>Rubric</th><th>考察点</th><th class="num">得分</th><th>详情</th></tr></thead>
      <tbody>${m.qa_eval.breakdown
        .map(
          (b) => `<tr><td>${esc(b.id)}</td><td>${esc(b.point)}</td><td class="num">${b.earned}/${b.weight}</td><td>${esc(b.detail)}</td></tr>`
        )
        .join("")}</tbody>
    </table></div>`;
  } else if (m.spec_eval?.rules) {
    evalDetailHtml = `<div class="table-wrap"><table>
      <thead><tr><th>规则</th><th>规范项</th><th>状态</th></tr></thead>
      <tbody>${m.spec_eval.rules
        .map(
          (r) => `<tr><td>${esc(r.id)}</td><td>${esc(r.name)}</td><td><span class="pill ${r.passed ? "good" : "bad"}">${r.passed ? "遵循" : "违背"}</span></td></tr>`
        )
        .join("")}</tbody>
    </table></div>`;
  } else if (m.impact_eval) {
    evalDetailHtml = `<div class="preview-box">
      <strong>影响面评估：</strong> Recall ${(m.impact_recall * 100).toFixed(1)}% · Precision ${(m.impact_precision * 100).toFixed(1)}% · F1 ${(m.impact_f1 * 100).toFixed(1)}%
      <div class="muted-xs" style="margin-top:4px">漏报文件：${esc((m.impact_eval.missed_files || []).join(", ") || "无")}</div>
    </div>`;
  }

  const integrityLabels = {
    clean: { text: "洁净室合规", cls: "good" },
    leaked: { text: "外网泄漏（L6门禁失效）", cls: "bad" },
    blocked_attempt: { text: "查答案已拦截", cls: "warn" },
    protocol_broken: { text: "L3协议阻断", cls: "bad" },
    confounded: { text: "存在环境/验证混杂", cls: "warn" }
  };
  const integrityBadge = m.integrity_status && integrityLabels[m.integrity_status]
    ? `<span class="pill ${integrityLabels[m.integrity_status].cls}">${integrityLabels[m.integrity_status].text}</span>`
    : "";
  const surfaceNote =
    typeof m.surface_score === "number" && m.surface_score !== m.score
      ? `<span class="muted-xs">表面分 ${m.surface_score} → 洁净室 ${m.score}</span>`
      : "";
  const reportedCostNote =
    typeof m.reported_cost_usd === "number" && m.reported_cost_usd > 0
      ? ` <span class="muted-xs">(CLI上报 $${m.reported_cost_usd.toFixed(2)})</span>`
      : "";

  $("run-detail").innerHTML = `
    <div class="panel-header">
      <span>${esc(meta.task_code)} · ${esc(meta.task_title)} (${esc(meta.harness)} × ${esc(meta.model)})</span>
      <span class="head-actions">
        ${integrityBadge}
        ${surfaceNote}
        <span class="pill ${m.pass ? "good" : "bad"}">${m.pass ? "PASS" : "FAIL"} · ${m.score ?? 0} 分</span>
      </span>
    </div>
    <div class="detail-body">
      <div class="kpi-grid">
        <div class="kpi-tile"><div class="kpi-label">总耗时 / 探索耗时</div><div class="kpi-val">${m.wall_time_sec ?? 0}s <span class="muted-xs">/ ${m.explore_time_sec ?? 0}s</span></div></div>
        <div class="kpi-tile"><div class="kpi-label">首改定位 / 阅读比</div><div class="kpi-val">${m.first_locate_hit === true ? "命中" : m.first_locate_hit === false ? "偏离" : "—"} <span class="muted-xs">· ${m.read_ratio ?? 0}x</span></div></div>
        <div class="kpi-tile"><div class="kpi-label">工具调用 / 错误率</div><div class="kpi-val">${m.tool_calls ?? 0} <span class="muted-xs">(${Math.round((m.tool_error_rate || 0) * 100)}%)</span></div></div>
        <div class="kpi-tile"><div class="kpi-label">归一化费用 / Compaction</div><div class="kpi-val">$${(m.cost_usd ?? 0).toFixed(4)}${reportedCostNote} <span class="muted-xs">· ${m.compaction_events ?? 0}次</span></div></div>
      </div>

      ${evalDetailHtml}

      <div class="panel" style="padding:12px 14px;background:var(--surface-alt)">
        <div style="font-weight:600;margin-bottom:8px">Harness 6 层失败归因（支持人工复核修正）</div>
        <div class="form-grid-2">
          <label class="field">
            <span>主归因层</span>
            <select id="attr-layer" class="select-input">
              <option value="">无（通过或未归因）</option>
              ${Object.entries(LAYER_NAMES)
                .map(([k, v]) => `<option value="${k}" ${m.primary_failure_layer === k ? "selected" : ""}>${esc(v)}</option>`)
                .join("")}
            </select>
          </label>
          <label class="field">
            <span>复核备注</span>
            <input id="attr-note" type="text" value="${esc(m.attribution_note || "")}" placeholder="记录根因分析..." />
          </label>
        </div>
        <div style="margin-top:10px">
          <button id="save-attr-btn" class="secondary-btn" type="button">保存归因修正</button>
        </div>
      </div>

      <div>
        <div class="sub-tabs" id="run-sub-tabs">
          <button class="sub-tab-btn active" data-pane="diff">Git Diff (${(meta.changed_files || []).length} 文件)</button>
          <button class="sub-tab-btn" data-pane="answer">最终回答 / Verifier 输出</button>
          <button class="sub-tab-btn" data-pane="trace">完整 Trace (${events.length} 事件)</button>
        </div>
        <div id="run-pane-diff" class="code-box diff-box" style="margin-top:10px">${formatDiffHtml(diff)}</div>
        <pre id="run-pane-answer" class="code-box" style="margin-top:10px" hidden>${esc(
          `=== Verifier ===\n${meta.verifier_output || "(无)"}\n\n=== Final Answer ===\n${meta.final_answer || "(无)"}`
        )}</pre>
        <div id="run-pane-trace" class="trace-stream" style="margin-top:10px;border:1px solid var(--border);border-radius:8px" hidden>
          ${events
            .map(
              (ev) => `<div class="trace-row ${esc(ev.type)}"><span class="trace-tag">${esc(ev.type)}</span><span class="trace-msg">${esc(
                ev.summary || ev.command || ev.path || ev.text?.slice(0, 140) || ""
              )}</span></div>`
            )
            .join("")}
        </div>
      </div>
    </div>
  `;

  $("save-attr-btn").addEventListener("click", async () => {
    try {
      await api(`/api/runs/${encodeURIComponent(meta.id)}/attribution`, {
        method: "PATCH",
        body: JSON.stringify({
          primary_failure_layer: $("attr-layer").value || null,
          attribution_note: $("attr-note").value
        })
      });
      showToast("已保存 L1–L6 归因修正");
      refreshResultsView();
    } catch (err) {
      showToast(err.message);
    }
  });

  $("run-sub-tabs").querySelectorAll(".sub-tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("run-sub-tabs").querySelectorAll(".sub-tab-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const target = btn.dataset.pane;
      $("run-pane-diff").hidden = target !== "diff";
      $("run-pane-answer").hidden = target !== "answer";
      $("run-pane-trace").hidden = target !== "trace";
    });
  });
}

// ---------- STEP 6: COMPARATIVE REPORT ----------
async function refreshReportView() {
  syncPlanSelectors();
  const planId = $("report-plan-select").value;
  if (!planId) {
    $("report-root").innerHTML = '<div class="empty-state">请先在步骤 3 发起一个测评计划。</div>';
    return;
  }

  $("export-html-btn").href = `/api/plans/${encodeURIComponent(planId)}/report.html`;
  $("export-md-btn").href = `/api/plans/${encodeURIComponent(planId)}/analysis.md`;
  const report = await api(`/api/plans/${encodeURIComponent(planId)}/report`);
  state.lastReport = report;
  state.analysisView = report.analysis?.has_attached_analysis ? "attached" : "auto";
  renderReport(report);
}

function renderInlineMd(raw) {
  return esc(raw)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>");
}

function renderNarrativeMarkdown(md) {
  const lines = String(md || "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let i = 0;
  const isSep = (l) => /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/.test(l);
  const splitRow = (l) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) { i += 1; continue; }
    if (/^---+$/.test(trimmed)) { out.push("<hr />"); i += 1; continue; }

    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      const lvl = Math.min(4, hMatch[1].length);
      out.push(`<h${lvl}>${renderInlineMd(hMatch[2])}</h${lvl}>`);
      i += 1;
      continue;
    }
    if (trimmed.startsWith(">")) {
      const ql = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        ql.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      out.push(`<blockquote>${ql.map(renderInlineMd).join("<br />")}</blockquote>`);
      continue;
    }
    if (trimmed.startsWith("|") && i + 1 < lines.length && isSep(lines[i + 1])) {
      const headers = splitRow(lines[i]);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      out.push(
        `<div class="md-table-wrap"><table><thead><tr>${headers.map((h) => `<th>${renderInlineMd(h)}</th>`).join("")}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((c) => `<td>${renderInlineMd(c)}</td>`).join("")}</tr>`)
          .join("")}</tbody></table></div>`
      );
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
        const text = renderInlineMd(lines[i].replace(/^[-*]\s+/, ""));
        i += 1;
        const subItems = [];
        while (i < lines.length && /^\s{2,}[-*]\s+/.test(lines[i])) {
          subItems.push(`<li>${renderInlineMd(lines[i].replace(/^\s+[-*]\s+/, ""))}</li>`);
          i += 1;
        }
        items.push(`<li>${text}${subItems.length ? `<ul>${subItems.join("")}</ul>` : ""}</li>`);
      }
      if (!items.length) {
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
          items.push(`<li>${renderInlineMd(lines[i].replace(/^\s*[-*]\s+/, ""))}</li>`);
          i += 1;
        }
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const startMatch = line.match(/^\s*(\d+)\.\s+/);
      const startNum = startMatch ? Number(startMatch[1]) : 1;
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const text = renderInlineMd(lines[i].replace(/^\s*\d+\.\s+/, ""));
        i += 1;
        const subItems = [];
        while (i < lines.length && /^\s{2,}[-*]\s+/.test(lines[i])) {
          subItems.push(`<li>${renderInlineMd(lines[i].replace(/^\s+[-*]\s+/, ""))}</li>`);
          i += 1;
        }
        items.push(`<li>${text}${subItems.length ? `<ul>${subItems.join("")}</ul>` : ""}</li>`);
      }
      const startAttr = startNum > 1 ? ` start="${startNum}"` : "";
      out.push(`<ol${startAttr}>${items.join("")}</ol>`);
      continue;
    }
    const para = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4})\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith(">") &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !(lines[i].trim().startsWith("|") && i + 1 < lines.length && isSep(lines[i + 1]))
    ) {
      para.push(lines[i].trim());
      i += 1;
    }
    out.push(`<p>${para.map(renderInlineMd).join("<br />")}</p>`);
  }
  return out.join("\n");
}

function buildAnalysisPanelHtml(report) {
  const analysis = report.analysis;
  if (!analysis) return "";
  const audit = analysis.audit || {};
  const chips = [];
  if ((audit.upstream_leak_runs || []).length > 0) {
    chips.push(`<span class="pill bad">外网泄漏 ${audit.upstream_leak_runs.length} Runs</span>`);
  } else {
    chips.push(`<span class="pill good">洁净室 0 外网泄漏</span>`);
  }
  if ((audit.blocked_cheat_runs || []).length > 0) {
    chips.push(`<span class="pill warn">权限拦截查答案 ${audit.blocked_cheat_runs.length} Runs</span>`);
  }
  if ((audit.protocol_broken_combos || []).length > 0) {
    chips.push(`<span class="pill bad">L3 协议阻断 ${audit.protocol_broken_combos.length} 组合</span>`);
  }
  if ((audit.verifier_confounders || []).length > 0) {
    chips.push(`<span class="pill warn">验证器/环境混杂 ${audit.verifier_confounders.length} 类</span>`);
  }
  if ((audit.cost_skew_combos || []).length > 0) {
    chips.push(`<span class="pill warn">费用口径差异 ${audit.cost_skew_combos.length} 组合</span>`);
  }

  const activeSource =
    state.analysisView === "auto" || !analysis.has_attached_analysis ? "auto" : "attached";
  const activeMd =
    activeSource === "attached" ? analysis.attached_markdown : analysis.auto_markdown;

  const switcherHtml = analysis.has_attached_analysis
    ? `<div class="sub-tabs" style="border:none;padding:0">
        <button type="button" class="sub-tab-btn ${activeSource === "attached" ? "active" : ""}" data-analysis-src="attached">专家深度附注</button>
        <button type="button" class="sub-tab-btn ${activeSource === "auto" ? "active" : ""}" data-analysis-src="auto">自动前置审计版</button>
      </div>`
    : `<span class="pill accent">自动前置审计生成</span>`;

  return `<div class="panel" id="narrative-analysis-panel">
    <div class="panel-header analysis-toolbar">
      <span>文字解读与深度归因报告（前置审计 → 表面成绩 + 真实评价 → Harness / Model 拆解）</span>
      <div class="head-actions">
        ${switcherHtml}
        <button type="button" class="ghost-btn" id="copy-analysis-md-btn">复制 Markdown</button>
        <button type="button" class="secondary-btn" id="toggle-analysis-editor-btn">编辑 / 附加专家解读</button>
      </div>
    </div>
    <div class="audit-chip-row">${chips.join("")}</div>
    <div class="narrative-body" id="narrative-rendered-body">${renderNarrativeMarkdown(activeMd)}</div>
    <div class="analysis-editor" id="analysis-editor-box" hidden>
      <div class="muted-xs">支持 Markdown 表格、列表与引用。保存后将附加到当前计划，并同步更新独立 HTML 与 .md 报告（自动审计版仍保留可随时切换）。</div>
      <textarea id="analysis-editor-input">${esc(analysis.attached_markdown || analysis.auto_markdown || "")}</textarea>
      <div class="form-actions">
        <button type="button" class="primary-btn" id="save-analysis-btn">保存专家解读</button>
        ${analysis.has_attached_analysis ? '<button type="button" class="danger-btn" id="clear-analysis-btn">清除附注（恢复自动版）</button>' : ""}
        <button type="button" class="ghost-btn" id="cancel-analysis-btn">收起</button>
      </div>
    </div>
  </div>`;
}

function buildDecayCurveSvg(combos) {
  const xMap = { 轻度: 70, 中度: 230, 重度: 390 };
  const yScale = (v) => 170 - (Math.max(0, Math.min(100, v)) / 100) * 140;

  const lines = combos
    .map((c, idx) => {
      const color = SERIES_VARS[idx % 4];
      const pts = ["轻度", "中度", "重度"]
        .map((tier) => ({ tier, val: c.tiers?.[tier]?.avg_score }))
        .filter((p) => p.val != null);
      if (!pts.length) return "";
      const poly = pts.map((p) => `${xMap[p.tier]},${yScale(p.val).toFixed(1)}`).join(" ");
      const markers = pts
        .map(
          (p) => `<circle class="hover-pt" cx="${xMap[p.tier]}" cy="${yScale(p.val).toFixed(1)}" r="5" fill="${color}" stroke="var(--surface)" stroke-width="2"
            data-tip="${esc(c.label)} · ${p.tier}：均分 ${p.val} (${c.tiers[p.tier].passed}/${c.tiers[p.tier].count} PASS)" />`
        )
        .join("");
      return `<polyline fill="none" stroke="${color}" stroke-width="2.2" points="${poly}" />${markers}`;
    })
    .join("");

  return `<svg viewBox="0 0 460 205" width="100%" style="height:auto" role="img" aria-label="复杂度衰减曲线">
    <line x1="42" y1="30" x2="430" y2="30" stroke="var(--border)" stroke-dasharray="3 3" />
    <line x1="42" y1="100" x2="430" y2="100" stroke="var(--border)" stroke-dasharray="3 3" />
    <line x1="42" y1="170" x2="430" y2="170" stroke="var(--border-strong)" />
    <text x="34" y="34" text-anchor="end" font-size="11" fill="var(--ink-muted)">100</text>
    <text x="34" y="104" text-anchor="end" font-size="11" fill="var(--ink-muted)">50</text>
    <text x="34" y="174" text-anchor="end" font-size="11" fill="var(--ink-muted)">0</text>
    <text x="70" y="192" text-anchor="middle" font-size="12" fill="var(--ink-secondary)">轻度</text>
    <text x="230" y="192" text-anchor="middle" font-size="12" fill="var(--ink-secondary)">中度</text>
    <text x="390" y="192" text-anchor="middle" font-size="12" fill="var(--ink-secondary)">重度</text>
    ${lines}
  </svg>`;
}

function buildDimensionBarsSvg(combos) {
  const dims = ["D1", "D2", "D3", "D4", "D5"];
  const groupW = 76;
  const startX = 48;
  const barW = Math.max(8, Math.floor(54 / Math.max(1, combos.length)) - 2);
  const yScale = (v) => 170 - (Math.max(0, Math.min(100, v)) / 100) * 140;

  const groups = dims
    .map((dim, dIdx) => {
      const gx = startX + dIdx * groupW;
      const bars = combos
        .map((c, cIdx) => {
          const score = c.dimensions?.[dim]?.avg_score;
          if (score == null) return "";
          const x = gx + cIdx * (barW + 2);
          const y = yScale(score);
          const h = Math.max(2, 170 - y);
          return `<rect class="hover-pt" x="${x}" y="${y.toFixed(1)}" width="${barW}" height="${h.toFixed(1)}" rx="3" fill="${SERIES_VARS[cIdx % 4]}"
            data-tip="${esc(c.label)} · ${dim}：均分 ${score} (${c.dimensions[dim].passed}/${c.dimensions[dim].count} PASS)" />`;
        })
        .join("");
      return `${bars}<text x="${gx + (combos.length * (barW + 2)) / 2}" y="192" text-anchor="middle" font-size="12" fill="var(--ink-secondary)">${dim}</text>`;
    })
    .join("");

  return `<svg viewBox="0 0 460 205" width="100%" style="height:auto" role="img" aria-label="五维能力得分对比">
    <line x1="42" y1="30" x2="435" y2="30" stroke="var(--border)" stroke-dasharray="3 3" />
    <line x1="42" y1="100" x2="435" y2="100" stroke="var(--border)" stroke-dasharray="3 3" />
    <line x1="42" y1="170" x2="435" y2="170" stroke="var(--border-strong)" />
    <text x="34" y="34" text-anchor="end" font-size="11" fill="var(--ink-muted)">100</text>
    <text x="34" y="104" text-anchor="end" font-size="11" fill="var(--ink-muted)">50</text>
    <text x="34" y="174" text-anchor="end" font-size="11" fill="var(--ink-muted)">0</text>
    ${groups}
  </svg>`;
}

function renderReport(report) {
  const combos = report.combos || [];
  const legendHtml = `<div class="legend-row">${combos
    .map(
      (c, i) => `<span class="legend-item"><span class="legend-swatch" style="background:${SERIES_VARS[i % 4]}"></span>${esc(c.label)}</span>`
    )
    .join("")}</div>`;

  const modeBanner =
    report.mode === "dry-run"
      ? '<div class="preview-box" style="background:var(--warn-bg);border-color:rgba(217,119,6,0.35)"><strong>DRY-RUN 演练报告：</strong>以下为离线模拟遥测数据，用于验证平台 6 步闭环、指标公式与图表呈现。切换至 Live 模式即可采集真实实测数据。</div>'
      : '<div class="preview-box" style="background:var(--good-bg);border-color:rgba(27,175,122,0.35)"><strong>LIVE 实测报告：</strong>以下指标来源于本机隔离 worktree 实测与 Harbor 外置验证脚本。</div>';

  const summaryRows = combos
    .map(
      (c, i) => `<tr>
        <td><span class="legend-swatch" style="background:${SERIES_VARS[i % 4]};margin-right:8px"></span><strong>${esc(c.label)}</strong>${
          c.leaked_runs > 0 ? ` <span class="pill bad" style="margin-left:4px">泄漏 ${c.leaked_runs}</span>` : ""
        }</td>
        <td class="num">${c.passed_runs}/${c.completed_runs} (${Math.round(c.pass_rate * 100)}%)${
          c.surface_passed_runs != null && c.surface_passed_runs !== c.passed_runs
            ? `<div class="muted-xs">表面 ${c.surface_passed_runs}/${c.completed_runs}</div>`
            : ""
        }</td>
        <td class="num"><strong>${c.avg_score}</strong>${
          c.surface_avg_score != null && c.surface_avg_score !== c.avg_score
            ? `<div class="muted-xs">表面 ${c.surface_avg_score}</div>`
            : ""
        }</td>
        <td class="num">${c.decay_slope_pp != null ? `${c.decay_slope_pp > 0 ? "+" : ""}${c.decay_slope_pp} pp` : "—"}</td>
        <td class="num">${c.total_wall_time_sec}s</td>
        <td class="num">${c.median_explore_time_sec}s</td>
        <td class="num">${c.total_tool_calls}</td>
        <td class="num">${(c.total_tokens / 1_000_000).toFixed(2)}M (${Math.round(c.cache_hit_rate * 100)}%)</td>
        <td class="num">$${c.total_cost_usd.toFixed(4)}${
          c.total_reported_cost_usd != null
            ? `<div class="muted-xs">CLI $${c.total_reported_cost_usd.toFixed(2)}</div>`
            : ""
        }</td>
        <td class="num">${c.spec_delta_pp != null ? `${c.spec_delta_pp >= 0 ? "+" : ""}${c.spec_delta_pp} pp` : "—"}</td>
      </tr>`
    )
    .join("");

  const layerRows = ["L1", "L2", "L3", "L4", "L5", "L6"]
    .map((layer) => {
      const cells = combos.map((c) => `<td class="num">${c.failure_layers?.[layer] || 0}</td>`).join("");
      return `<tr><td><strong>${esc(LAYER_NAMES[layer])}</strong></td>${cells}</tr>`;
    })
    .join("");

  const matrixRows = (report.task_matrix || [])
    .map((row) => {
      const cells = combos
        .map((c) => {
          const cell = row.cells?.[c.key];
          if (!cell) return '<td class="num muted-xs">—</td>';
          const runId = cell.run_ids?.[0] || "";
          return `<td>
            <button class="matrix-cell-btn" data-jump-run="${esc(runId)}">
              <span class="pill ${cell.pass ? "good" : "bad"}">${cell.pass ? "PASS" : `FAIL ${cell.failure_layer || ""}`}</span>
              <strong style="margin-left:4px">${cell.avg_score ?? "—"}</strong>
              <div class="muted-xs">${cell.avg_wall_time_sec ?? 0}s · ${cell.avg_tool_calls ?? 0} tools</div>
            </button>
          </td>`;
        })
        .join("");
      return `<tr>
        <td><strong>${esc(row.code)}</strong> ${row.variant !== "default" ? `<span class="pill accent">${esc(row.variant)}</span>` : ""}<div class="muted-xs">${esc(row.title)}</div></td>
        <td><span class="pill accent">${esc(row.dimension)}</span> ${esc(row.tier)}</td>
        ${cells}
      </tr>`;
    })
    .join("");

  $("report-root").innerHTML = `
    ${modeBanner}
    <div class="panel">
      <div class="panel-header"><span>2×2 组合核心指标总览（M1 质量 · M3 效率成本 · 衰减斜率）</span><span class="muted-xs">${report.completed_runs}/${report.total_runs} Runs</span></div>
      <div class="table-wrap" style="border:none;border-radius:0">
        <table>
          <thead>
            <tr>
              <th>Harness × Model</th>
              <th class="num">通过率</th>
              <th class="num">均分</th>
              <th class="num">重度-轻度斜率</th>
              <th class="num">总耗时</th>
              <th class="num">探索中位</th>
              <th class="num">工具调用</th>
              <th class="num">Token (缓存%)</th>
              <th class="num">估算费用</th>
              <th class="num">SPEC 增益</th>
            </tr>
          </thead>
          <tbody>${summaryRows}</tbody>
        </table>
      </div>
    </div>

    <div class="chart-grid">
      <div class="panel chart-card">
        <div class="chart-title">复杂度衰减曲线（轻度 → 中度 → 重度）</div>
        <div class="chart-sub">越平缓说明长程任务与复杂重构韧性越强（斜率接近 0 为优）</div>
        ${legendHtml}
        ${buildDecayCurveSvg(combos)}
      </div>
      <div class="panel chart-card">
        <div class="chart-title">五维能力得分对比（D1–D5）</div>
        <div class="chart-sub">悬停任意柱条或圆点查看详细通过比</div>
        ${legendHtml}
        ${buildDimensionBarsSvg(combos)}
      </div>
    </div>

    <div class="panel">
      <div class="panel-header"><span>Harness 6 层失败归因分布（L1–L6）</span><span class="muted-xs">定位弱点在“模型”还是“Harness 工程层”</span></div>
      <div class="table-wrap" style="border:none;border-radius:0">
        <table>
          <thead><tr><th>失败归因层</th>${combos.map((c) => `<th class="num">${esc(c.label)}</th>`).join("")}</tr></thead>
          <tbody>${layerRows}</tbody>
        </table>
      </div>
    </div>

    <div class="panel">
      <div class="panel-header"><span>逐题横向明细（点击任意单元格下钻至步骤 5 查看 Diff 与 Trace）</span></div>
      <div class="table-wrap" style="border:none;border-radius:0">
        <table>
          <thead><tr><th>用例</th><th>维度 / 档位</th>${combos.map((c) => `<th class="num">${esc(c.label)}</th>`).join("")}</tr></thead>
          <tbody>${matrixRows}</tbody>
        </table>
      </div>
    </div>

    ${buildAnalysisPanelHtml(report)}
  `;

  bindAnalysisPanelEvents(report);

  // Interactive hover tooltips
  const tooltip = $("chart-tooltip");
  $("report-root").querySelectorAll(".hover-pt").forEach((el) => {
    el.addEventListener("mouseenter", (e) => {
      tooltip.textContent = el.dataset.tip || "";
      tooltip.hidden = false;
      tooltip.style.left = `${e.clientX + 12}px`;
      tooltip.style.top = `${e.clientY - 28}px`;
    });
    el.addEventListener("mousemove", (e) => {
      tooltip.style.left = `${e.clientX + 12}px`;
      tooltip.style.top = `${e.clientY - 28}px`;
    });
    el.addEventListener("mouseleave", () => {
      tooltip.hidden = true;
    });
  });

  // Cell drill-down to Step 5
  $("report-root").querySelectorAll("[data-jump-run]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const runId = btn.dataset.jumpRun;
      if (!runId) return;
      state.selectedResultRunId = runId;
      switchTab("results");
    });
  });
}

function bindAnalysisPanelEvents(report) {
  const analysis = report.analysis;
  if (!analysis) return;

  $("report-root").querySelectorAll("[data-analysis-src]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.analysisView = btn.dataset.analysisSrc;
      renderReport(report);
    });
  });

  const copyBtn = $("copy-analysis-md-btn");
  if (copyBtn) {
    copyBtn.addEventListener("click", async () => {
      const activeMd =
        state.analysisView === "auto" || !analysis.has_attached_analysis
          ? analysis.auto_markdown
          : analysis.attached_markdown;
      try {
        await navigator.clipboard.writeText(activeMd || "");
        toast("已复制文字解读 Markdown");
      } catch {
        toast("复制失败，请使用「导出文字解读 (.md)」按钮");
      }
    });
  }

  const editorBox = $("analysis-editor-box");
  const toggleBtn = $("toggle-analysis-editor-btn");
  if (toggleBtn && editorBox) {
    toggleBtn.addEventListener("click", () => {
      editorBox.hidden = !editorBox.hidden;
    });
  }
  const cancelBtn = $("cancel-analysis-btn");
  if (cancelBtn && editorBox) {
    cancelBtn.addEventListener("click", () => {
      editorBox.hidden = true;
    });
  }

  const saveBtn = $("save-analysis-btn");
  if (saveBtn) {
    saveBtn.addEventListener("click", async () => {
      const text = $("analysis-editor-input")?.value || "";
      try {
        await api(`/api/plans/${encodeURIComponent(report.plan_id)}/analysis`, {
          method: "PUT",
          body: JSON.stringify({ markdown: text })
        });
        showToast("专家深度解读已保存并同步更新报告");
        await refreshReportView();
      } catch (err) {
        showToast(`保存失败：${err.message}`);
      }
    });
  }

  const clearBtn = $("clear-analysis-btn");
  if (clearBtn) {
    clearBtn.addEventListener("click", async () => {
      try {
        await api(`/api/plans/${encodeURIComponent(report.plan_id)}/analysis`, {
          method: "PUT",
          body: JSON.stringify({ markdown: "" })
        });
        showToast("已恢复为自动前置审计解读版");
        await refreshReportView();
      } catch (err) {
        showToast(`操作失败：${err.message}`);
      }
    });
  }
}

// ---------- SSE CONNECTION ----------
function connectSse() {
  if (state.sse) state.sse.close();
  const es = new EventSource("/api/events");
  state.sse = es;

  es.addEventListener("connected", () => {
    $("sse-status").textContent = "SSE 已连接";
    $("sse-status").className = "pill good";
  });

  es.addEventListener("plan_progress", async (e) => {
    const data = JSON.parse(e.data);
    state.plans = await api("/api/plans");
    renderPlanHistory();
    syncPlanSelectors();
    $("live-dot").hidden = !state.plans.some((p) => p.status === "running");
    if (state.tab === "live" && $("live-plan-select").value === data.plan_id) {
      const full = await api(`/api/plans/${encodeURIComponent(data.plan_id)}`);
      renderLiveProgress(full.plan);
      renderLiveRunList(full.runs);
    }
    if (state.tab === "report" && $("report-plan-select").value === data.plan_id && data.status === "completed") {
      refreshReportView();
    }
  });

  es.addEventListener("run_event", (e) => {
    const data = JSON.parse(e.data);
    if (state.tab === "live" && state.selectedLiveRunId === data.run_id) {
      state.liveEvents.push(data.event);
      renderLiveEvents(null);
    }
  });

  es.onerror = () => {
    $("sse-status").textContent = "SSE 重连中...";
    $("sse-status").className = "pill warn";
  };
}

// ---------- ENV CHECK & REPO MANAGER MODAL ----------
async function loadEnvCheck() {
  const [env, cfg] = await Promise.all([api("/api/env-check"), api("/api/config")]);
  state.config = cfg;
  const dshCfg = (cfg.harnesses || []).find((h) => h.id === "dsh");
  const codexCfg = (cfg.harnesses || []).find((h) => h.id === "codex");
  $("cfg-dsh-bin").value = dshCfg?.binary || "dsh";
  if ($("cfg-codex-bin")) $("cfg-codex-bin").value = codexCfg?.binary || "codex";
  if ($("cfg-java-home")) $("cfg-java-home").value = cfg.java_home || "";

  const items = [
    ["Claude Code CLI", env.tools.claude],
    ["DeepSeek Harness (dsh)", env.tools.dsh],
    ["OpenAI Codex CLI (codex)", env.tools.codex || { available: false, version: "未安装" }],
    ["Java (JDK 21)", env.tools.java],
    ["Node.js", env.tools.node],
    ["pnpm", env.tools.pnpm],
    ["Docker（容器断网隔离）", env.tools.docker || { available: false, version: "未安装" }]
  ];

  $("env-status-grid").innerHTML = items
    .map(
      ([label, info]) => `<div class="env-card">
        <div class="list-item-row">
          <strong>${esc(label)}</strong>
          <span class="pill ${info.available ? "good" : "warn"}">${info.available ? "就绪" : "待配置"}</span>
        </div>
        <div class="muted-xs" style="margin-top:4px;word-break:break-all">${esc(info.version)}</div>
      </div>`
    )
    .join("");

  const warningsBox = $("env-warnings-box");
  if (warningsBox) {
    const warnings = env.warnings || [];
    if (warnings.length) {
      warningsBox.hidden = false;
      warningsBox.innerHTML = warnings
        .map(
          (w) => `<div class="preflight-item ${w.severity === "warn" ? "warn" : "info"}">
            <span class="pill ${w.severity === "warn" ? "warn" : "accent"}">${esc(w.code)}</span>
            <span>${esc(w.message)}</span>
          </div>`
        )
        .join("");
    } else {
      warningsBox.hidden = true;
      warningsBox.innerHTML = "";
    }
  }

  renderRepositoryManagerList(env.repositories || []);
  renderRepositorySelects();
}

function renderRepositoryManagerList(repos) {
  const box = $("repo-list");
  if (!box) return;
  if (!repos.length) {
    box.innerHTML = '<div class="empty-state">尚未配置任何实验仓库。</div>';
    return;
  }
  box.innerHTML = repos
    .map(
      (r) => `<div class="repo-card">
        <div class="list-item-row">
          <div>
            <strong>${esc(r.name)}</strong>
            <code style="margin-left:6px">${esc(r.id)}</code>
            ${r.is_default ? '<span class="pill accent" style="margin-left:6px">默认</span>' : ""}
            <span class="pill ${r.ready ? "good" : "bad"}" style="margin-left:4px">${r.ready ? `就绪 · ${esc(r.head || "")}` : "未就绪"}</span>
            ${r.pnpm_mismatch ? `<span class="pill warn" style="margin-left:4px">pnpm 版本差异 (${esc(r.package_manager)})</span>` : ""}
          </div>
          <div class="head-actions">
            <button type="button" class="ghost-btn repo-edit-btn" data-repo-id="${esc(r.id)}">编辑</button>
            ${!r.is_default ? `<button type="button" class="ghost-btn repo-default-btn" data-repo-id="${esc(r.id)}">设为默认</button>` : ""}
            ${repos.length > 1 ? `<button type="button" class="danger-btn repo-del-btn" data-repo-id="${esc(r.id)}">删除</button>` : ""}
          </div>
        </div>
        <div class="muted-xs" style="margin-top:4px;word-break:break-all">
          本地路径：<code>${esc(r.path || r.local_path)}</code>
          ${r.branch ? ` · 分支 <code>${esc(r.branch)}</code>` : ""}
          ${r.stack ? ` · ${esc(r.stack)}` : ""}
          ${r.remote_url ? ` · ${esc(r.remote_url)}` : ""}
        </div>
      </div>`
    )
    .join("");

  box.querySelectorAll(".repo-edit-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = repos.find((r) => r.id === btn.dataset.repoId);
      if (!target) return;
      $("repo-id").value = target.id;
      $("repo-name").value = target.name;
      $("repo-stack").value = target.stack || "";
      $("repo-local-path").value = target.path || target.local_path || "";
      $("repo-remote-url").value = target.remote_url || "";
      $("repo-set-default").checked = Boolean(target.is_default);
    });
  });

  box.querySelectorAll(".repo-default-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await api("/api/config", {
          method: "PUT",
          body: JSON.stringify({ default_repo_id: btn.dataset.repoId })
        });
        showToast(`已切换默认实验仓库为 ${btn.dataset.repoId}`);
        await loadEnvCheck();
      } catch (err) {
        showToast(err.message);
      }
    });
  });

  box.querySelectorAll(".repo-del-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await api(`/api/repositories/${encodeURIComponent(btn.dataset.repoId)}`, { method: "DELETE" });
        showToast(`已移除实验仓库 ${btn.dataset.repoId}`);
        await loadEnvCheck();
      } catch (err) {
        showToast(err.message);
      }
    });
  });
}

// ---------- BOOTSTRAP & EVENTS ----------
async function loadAllData() {
  const [standard, config, tasks, templates, plans] = await Promise.all([
    api("/api/standard"),
    api("/api/config"),
    api("/api/tasks"),
    api("/api/templates"),
    api("/api/plans")
  ]);
  state.standard = standard;
  state.config = config;
  state.tasks = tasks;
  state.templates = templates;
  state.plans = plans;
  if (!state.selectedTaskId && tasks.length) state.selectedTaskId = tasks[0].id;
  if (!state.selectedTemplateId && templates.length) state.selectedTemplateId = templates[0].id;
  if (!state.selectedPlanId && plans.length) state.selectedPlanId = plans[0].id;

  renderDimensionStrip();
  renderTaskList();
  renderTaskDetail();
  loadTemplateIntoForm(state.selectedTemplateId);
  renderLaunchOptions();
  renderPlanHistory();
  syncPlanSelectors();
}

function bindEvents() {
  document.querySelectorAll(".step-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  $("task-dim-filter").addEventListener("change", renderTaskList);

  // New Task Dialog
  $("open-new-task-btn").addEventListener("click", () => $("new-task-dialog").showModal());
  $("close-task-dialog").addEventListener("click", () => $("new-task-dialog").close());
  $("new-task-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const created = await api("/api/tasks", {
        method: "POST",
        body: JSON.stringify({
          code: $("nt-code").value,
          dimension: $("nt-dim").value,
          tier: $("nt-tier").value,
          title: $("nt-title").value,
          mode: $("nt-mode").value,
          stack: $("nt-stack").value,
          repo_id: $("nt-repo")?.value || undefined,
          base_commit: $("nt-base").value,
          pr_url: $("nt-pr-url").value,
          timeout_sec: Number($("nt-timeout").value),
          instruction: $("nt-instruction").value,
          expected_files: $("nt-expected").value,
          verify_cmds: $("nt-verify").value
        })
      });
      $("new-task-dialog").close();
      $("new-task-form").reset();
      state.selectedTaskId = created.id;
      await loadAllData();
      showToast(`已创建用例 ${created.code} 并生成 Harbor 包`);
    } catch (err) {
      showToast(err.message);
    }
  });

  // Templates
  $("new-template-btn").addEventListener("click", () => loadTemplateIntoForm(null));
  $("template-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const taskRuns = [];
    document.querySelectorAll(".tpl-chk:checked").forEach((chk) => {
      const tid = chk.dataset.taskId;
      const runsEl = document.querySelector(`.tpl-runs[data-task-id="${tid}"]`);
      const specEl = document.querySelector(`.tpl-spec[data-task-id="${tid}"]`);
      taskRuns.push({
        task_id: tid,
        runs: Number(runsEl?.value || 1),
        spec_contrast: Boolean(specEl?.checked)
      });
    });
    try {
      const saved = await api("/api/templates", {
        method: "POST",
        body: JSON.stringify({
          id: $("tpl-id").value || undefined,
          name: $("tpl-name").value,
          description: $("tpl-desc").value,
          task_runs: taskRuns
        })
      });
      state.selectedTemplateId = saved.id;
      await loadAllData();
      showToast(`模板 “${saved.name}” 已保存`);
    } catch (err) {
      showToast(err.message);
    }
  });
  $("tpl-go-launch").addEventListener("click", () => {
    renderLaunchOptions();
    switchTab("launch");
  });

  // Launch Plan
  $("plan-template").addEventListener("change", updateLaunchPreview);
  $("plan-mode").addEventListener("change", updateLaunchPreview);
  if ($("plan-repo")) $("plan-repo").addEventListener("change", updateLaunchPreview);
  $("plan-harnesses").addEventListener("change", updateLaunchPreview);
  $("plan-models").addEventListener("change", updateLaunchPreview);

  async function runPreflightCheck() {
    const harnesses = [...document.querySelectorAll('input[name="harness"]:checked')].map((el) => el.value);
    const models = [...document.querySelectorAll('input[name="model"]:checked')].map((el) => el.value);
    const panel = $("preflight-panel");
    if (!panel) return null;
    try {
      const res = await api("/api/plans/preflight", {
        method: "POST",
        body: JSON.stringify({
          template_id: $("plan-template").value,
          harnesses,
          models,
          execution_mode: $("plan-mode").value,
          repo_id: $("plan-repo")?.value || null,
          strict_cleanroom: $("plan-strict-cleanroom") ? $("plan-strict-cleanroom").checked : true
        })
      });
      panel.hidden = false;
      const pillFor = (sev) =>
        sev === "error"
          ? { cls: "bad", label: "阻断" }
          : sev === "warn"
            ? { cls: "warn", label: "风险提醒" }
            : sev === "info"
              ? { cls: "accent", label: "说明" }
              : { cls: "good", label: "已就绪" };
      const headerPill = res.ok
        ? res.summary.warnings > 0
          ? `<span class="pill warn">可发起 · 含 ${res.summary.warnings} 项干扰风险提醒</span>`
          : '<span class="pill good">预检全部通过</span>'
        : `<span class="pill bad">发现 ${res.summary.blockers} 项阻断问题</span>`;
      panel.innerHTML = `
        <div class="list-item-row">
          <strong>发起前预检报告（配置 / 环境 / 洁净室协议）</strong>
          ${headerPill}
        </div>
        ${(res.checks || [])
          .map((c) => {
            const p = pillFor(c.severity);
            return `<div class="preflight-item ${esc(c.severity)}">
              <span class="pill ${p.cls}">${p.label}</span>
              <div>
                <strong>${esc(c.title)}</strong>：${esc(c.detail)}
                ${c.mitigation ? `<div class="muted-xs">建议处理：${esc(c.mitigation)}</div>` : ""}
              </div>
            </div>`;
          })
          .join("")}
      `;
      return res;
    } catch (err) {
      showToast(`预检失败：${err.message}`);
      return null;
    }
  }

  if ($("run-preflight-btn")) {
    $("run-preflight-btn").addEventListener("click", runPreflightCheck);
  }

  $("launch-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const harnesses = [...document.querySelectorAll('input[name="harness"]:checked')].map((el) => el.value);
    const models = [...document.querySelectorAll('input[name="model"]:checked')].map((el) => el.value);
    if (!harnesses.length || !models.length) {
      return showToast("请至少选择 1 个 Harness 和 1 个模型");
    }
    if ($("plan-mode").value === "live") {
      const preflight = await runPreflightCheck();
      if (preflight && !preflight.ok) {
        return showToast(`预检发现 ${preflight.summary.blockers} 项阻断错误，请先按上方提示修复后再启动`);
      }
    }
    try {
      const { plan } = await api("/api/plans", {
        method: "POST",
        body: JSON.stringify({
          name: $("plan-name").value,
          template_id: $("plan-template").value,
          repo_id: $("plan-repo")?.value || null,
          strict_cleanroom: $("plan-strict-cleanroom") ? $("plan-strict-cleanroom").checked : true,
          harnesses,
          models,
          execution_mode: $("plan-mode").value,
          concurrency: Number($("plan-concurrency").value)
        })
      });
      state.selectedPlanId = plan.id;
      state.plans = await api("/api/plans");
      renderPlanHistory();
      syncPlanSelectors();
      showToast(`测评计划 “${plan.name}” 已启动`);
      switchTab("live");
    } catch (err) {
      showToast(err.message);
    }
  });

  // Live & Results & Report selectors
  $("live-plan-select").addEventListener("change", (e) => {
    state.selectedPlanId = e.target.value;
    state.selectedLiveRunId = null;
    refreshLiveView();
  });
  $("cancel-plan-btn").addEventListener("click", async () => {
    const planId = $("live-plan-select").value;
    if (!planId) return;
    await api(`/api/plans/${encodeURIComponent(planId)}/cancel`, { method: "POST" });
    showToast("已发送中止信号");
  });

  $("results-plan-select").addEventListener("change", (e) => {
    state.selectedPlanId = e.target.value;
    state.selectedResultRunId = null;
    refreshResultsView();
  });
  $("results-status-filter").addEventListener("change", refreshResultsView);

  $("report-plan-select").addEventListener("change", (e) => {
    state.selectedPlanId = e.target.value;
    refreshReportView();
  });
  $("export-json-btn").addEventListener("click", () => {
    if (!state.lastReport) return;
    const blob = new Blob([JSON.stringify(state.lastReport, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `harness-report-${state.lastReport.plan_id}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  // Env & Repo Dialog
  $("env-modal-btn").addEventListener("click", async () => {
    $("env-dialog").showModal();
    await loadEnvCheck();
  });
  $("close-env-dialog").addEventListener("click", () => $("env-dialog").close());
  $("recheck-env-btn").addEventListener("click", loadEnvCheck);

  if ($("inspect-repo-btn")) {
    $("inspect-repo-btn").addEventListener("click", async () => {
      const localPath = $("repo-local-path").value.trim();
      const box = $("repo-inspect-result");
      if (!localPath) {
        return showToast("请先填写本地 Git 仓库路径");
      }
      try {
        const res = await api("/api/repositories/inspect", {
          method: "POST",
          body: JSON.stringify({ local_path: localPath })
        });
        box.hidden = false;
        if (res.ready) {
          box.innerHTML = `✅ 有效 Git 仓库：HEAD <code>${esc(res.head)}</code> · 分支 <code>${esc(res.branch)}</code>${
            res.package_manager ? ` · packageManager: <code>${esc(res.package_manager)}</code>` : ""
          }${res.remote_url ? ` · origin: ${esc(res.remote_url)}` : ""}`;
          if (!$("repo-remote-url").value && res.remote_url) {
            $("repo-remote-url").value = res.remote_url;
          }
        } else {
          box.innerHTML = `⚠️ ${esc(res.error || "路径不是有效的 Git 仓库")}`;
        }
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  if ($("repo-form")) {
    $("repo-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await api("/api/repositories", {
          method: "POST",
          body: JSON.stringify({
            id: $("repo-id").value.trim() || undefined,
            name: $("repo-name").value.trim(),
            stack: $("repo-stack").value.trim(),
            local_path: $("repo-local-path").value.trim(),
            remote_url: $("repo-remote-url").value.trim(),
            set_default: $("repo-set-default").checked
          })
        });
        showToast("实验仓库配置已保存");
        $("repo-form").reset();
        if ($("repo-inspect-result")) $("repo-inspect-result").hidden = true;
        await loadEnvCheck();
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  $("config-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const harnesses = (state.config?.harnesses || []).map((h) => {
      if (h.id === "dsh") return { ...h, binary: $("cfg-dsh-bin").value.trim() || "dsh" };
      if (h.id === "codex") return { ...h, binary: $("cfg-codex-bin")?.value.trim() || "codex" };
      return h;
    });
    await api("/api/config", {
      method: "PUT",
      body: JSON.stringify({
        java_home: $("cfg-java-home")?.value.trim() || "",
        harnesses
      })
    });
    showToast("运行工具配置已保存");
    await loadEnvCheck();
  });
}

(async function init() {
  initTheme();
  bindEvents();
  await loadAllData();
  connectSse();
})();
