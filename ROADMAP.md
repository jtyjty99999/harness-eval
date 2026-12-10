# 产品功能规划路线图（Roadmap）

本文档全景展示 **harness-eval（Harbor v1.1 Agent Harness 测评平台）** 的 **已实现能力** 与 **分阶段演进路线（P0 → P3）**，方便评估当前成熟度、规划迭代优先级或发起社区贡献。

---

## 一、已实现能力清单（Shipped ✅）

### 1. 测评标准与 Harbor v1.1 题库底座
- ✅ **D1–D5 五维能力 × M1–M4 四大指标 × L1–L6 六层 Harness 归因体系**：完整文档化（[`BENCHMARK_STANDARD.md`](./BENCHMARK_STANDARD.md) 与交互式规范页 [`harness-benchmark-standard.html`](./harness-benchmark-standard.html)）。
- ✅ **10 道真实全栈 PR 题库（Harbor v1.1）**：覆盖 Java 21 Spring Boot WebFlux + Vue 3 / TypeScript，包含只读架构问答（Rubric）、影响面清单（F1）、全栈功能交付、深层 Bug 修复、长程多阶段重构与显式 SPEC 对照（`no-spec` vs `with-spec`）。
- ✅ **Web 端可视化用例 authoring**：支持在线新建题目并自动生成标准 Harbor v1.1 目录结构（`task.toml`、`instruction.md`、`Dockerfile`、`tests/verify.sh`），且支持按题绑定指定实验仓库。
- ✅ **测评模板管理**：内置 `smoke-5`（快速全维度冒烟 + D5-2 SPEC A/B）与 `full-10`（含多轮稳定性重复 `pass@k` / `pass^k`），支持 Web 端克隆与自定义模板。

### 2. 多实验仓库管理（Multi-Repository）
- ✅ **可配置多实验仓库注册表**：不再写死单一 `halo-dev/halo` 仓库，支持在「环境自检 & 仓库管理」中增删改查任意本地 Git 仓库，设置默认仓库，并向下兼容旧版 `repo_local_path`。
- ✅ **Git 仓库体检（Inspect API）**：一键探测本地路径、分支、HEAD SHA、远端 URL、工作区洁净度、`packageManager`（pnpm 版本冲突预警）与指定 `base_commit` 可达性。
- ✅ **两级仓库覆盖路由**：按「计划级 `repo_id` 覆盖 > 用例级 `repo_id` > 全局 `default_repo_id`」自动解析，同一平台可并行评测多套不同技术栈的业务仓库。

### 3. 执行引擎与反“表面测评”体系（Anti-Surface-Eval）
- ✅ **发起前预检系统（Pre-flight Audit）**：`POST /api/plans/preflight` 与 Step 3 交互式预检面板，在 Live 测评启动前自动识别并提醒三大类干扰源：
  - **Harness / 配置干扰**：`claude-code` 协议不匹配、`dsh × Gemini` 多轮 tool-call 的 `thought_signature` L3 协议风险、缺失模型单价配置、环境变量 Key 未导出、严格洁净室被关闭。
  - **测评环境混杂**：宿主机 `claude`/`dsh`/`java`/`pnpm`/`docker` 缺失、仓库 `packageManager` 与宿主机 `pnpm` 版本不匹配、题目 `base_commit`/`merge_commit` 不可达。
- ✅ **三大主流 Harness 原生适配器**：内置 `claude-code`、`dsh`（DeepSeek Harness）、`codex`（OpenAI Codex CLI `codex exec --json`，支持只读/写沙箱、自定义 OpenAI 兼容网关 TOML 覆盖与 `npx` 拉起）以及 `dry-run` 确定性演练模拟器。
- ✅ **双层严格洁净室（Strict Cleanroom）防查答案机制**：
  - **工具层拦截**：`claude-code` 自动注入 `--disallowedTools WebFetch,WebSearch`；`dsh` 通过逐 Run Cordis `--patch` 自动禁用 `tool-web`、`web-fetch-http`、`web-search-deepseek`；`codex` 自动启用 `--sandbox read-only|workspace-write` + `sandbox_workspace_write.network_access=false` + `web_search="disabled"`。
  - **事件层硬门禁（L6 Gate）**：Run 结束后自动执行 `auditRunIntegrity`，若捕获到 `git fetch` / `gh pr` / `curl` / `WebFetch` 等外网/上游历史泄漏且执行成功，在严格洁净室下强制 `anti_cheat_ok = false`、`pass = false`、`score = 0`、`primary_failure_layer = L6`，同时保留 `surface_pass` / `surface_score` 以透明对照「表面分 vs 洁净室真实分」。
- ✅ **测评环境隔离与防污染**：
  - 每个 Run 独占隔离的 detached `git worktree`。
  - 自动分配工作区外部独立 `GRADLE_USER_HOME`，杜绝 `.gradle-home` 污染工作区导致只读题误判。
  - 过滤 `.gradle-home` / `build/` / `dist/` / `node_modules/` 等构建产物出 `changedFiles` 与 `workspaceDirty`。
  - 全量 `verify.sh` 统一内置 `pnpm` 版本容错与自动依赖初始化。
- ✅ **口径修复与评分精度修正**：
  - **Token 归一化计费引擎（`pricing.mjs`）**：按统一模型单价 × 实际 Token 核算 `cost_usd`，保留 CLI 原始上报为 `reported_cost_usd`，消除不同 Harness 计费口径偏差（22×–32× 失真）与 Anthropic/OpenAI 缓存双扣问题。
  - **硬超时 Token 留存**：`claude-code` 适配器逐 turn 累计 `message.usage`，即使进程超时被 SIGTERM 终止也不再丢失 Token 消耗数据。
  - **D1-1 省略路径解析**：自动将 `application/.../PostQuery.java` 等合理省略路径映射到真实工作区文件，避免误判为路径幻觉扣分。

### 4. 实时观测、深度归因与报告交付
- ✅ **6 步端到端本地工作台（Zero-Dependency Node ESM + SPA）**：用例与标准 → 测评模板 → 发起计划 → 过程观测（SSE 实时事件流）→ 结果归因（指标 + Git Diff + 人工 L1–L6 修正）→ 对比报告。
- ✅ **自动化前置审计与深度文字解读引擎（`analysis.mjs`）**：每次报告自动产出五段式深度分析（前置审计表 → 表面成绩与真实评价 → Harness / Model 控制变量拆解 → 逐题异常证据链 → 改进建议），并支持附加/替换专家 Markdown 深度解读。
- ✅ **多格式独立报告导出**：一键导出独立可打印 HTML 报告、Markdown 深度分析、JSON 原始数据，且支持命令行自主无人值守运行（`npm run smoke` / `npm run live:smoke5`）。

---

## 二、规划路线图（Planned Roadmap）

### P0 — 隔离强化与 Harness 生态扩展（近期高优先级）

| 规划项 | 解决的问题 | 关键设计要点 |
|---|---|---|
| **Docker 容器级真沙箱模式（Network-None Sandbox）** | 宿主机 `git worktree` 仅做进程/工具层拦截，无法从内核网络栈彻底阻断 `curl` / `python urllib` 等任意外连 | 基于各题已有 `Dockerfile` 增量构建镜像，执行阶段强制 `--network=none` + 仅挂载只读/隔离工作区，验证阶段按需复用预热缓存卷（Maven/Gradle/pnpm cache volume） |
| **更多主流 Harness 原生适配器** | 当前已内置 `claude-code`、`dsh`、`codex` 与 `dry-run`，需进一步覆盖更多开源编程 Agent | 新增 `opencode`、`aider`、`cline-cli` 与通用 **Custom CLI Adapter**（用户通过 JSON 配置命令行模板与 JSONL 事件映射规则即可接入任意自研 Harness） |
| **实时中断、断点续跑与失败重跑（Resume / Retry）** | 24+ Runs 的长程矩阵若中途因网关波动或单题超时中断，目前需重跑整个计划 | 支持对单个 Run 或按过滤条件（如仅失败/L3 协议阻断/超时）一键「重跑并替换原结果」，自动刷新计划聚合报告 |
| **Git 历史彻底脱敏（Shallow / Orphan Worktree Snapshot）** | 虽然已禁用远端网络与拦截 `git log`，但本地 `.git` 对象库理论上仍包含 `merge_commit` 之后的对象 | 在启动 Agent 前将 `base_commit` 导出为单 commit orphan 仓库（`git archive` + `git init`），彻底物理抹除未来 commit 历史，验证阶段再将 Agent diff 回到受控验证工作区打补丁执行 `verify.sh` |

### P1 — 评测深度、成本可控与多仓题库建设（中期核心）

| 规划项 | 解决的问题 | 关键设计要点 |
|---|---|---|
| **LLM-as-a-Judge 辅助评分 + 多评审一致性校验** | D1-1 / D1-2 等开放性问答目前仅靠关键词 + 路径匹配，难以评估架构洞察深度与误导性表述 | 为 Rubric 评分增加可选的「双模型盲评 Judge」通道，记录评分理由与人工抽检一致性（Cohen's Kappa），并严格区分「确定性单测分」与「主观 Judge 分」 |
| **跨仓库题库包与一键导入（Benchmark Pack）** | 新增业务仓库后，人工手写 `task.toml` / `verify.sh` 门槛仍偏高 | 提供 **PR-to-Harbor 自动出题助手**：输入任意 Git 仓库的 PR 编号或 `base_commit..merge_commit`，自动拆分测试文件与源码变更，生成 `instruction.md` 草案、`verify.sh` 骨架与 `task.toml` |
| **预算熔断与速率保护（Budget Guard & Rate Limiter）** | 多并发重度题目（如 D4-1 / D4-2）可能因死循环消耗超预期费用或触发网关 429 | 计划级 `max_budget_usd` 硬上限 + 单 Run `max_tokens` / 连续工具报错熔断器（例如连续 8 次相同错误自动提前止损并标注 L3/L4） |
| **Harbor 官方 CLI 双向互操作** | 方便与外部 Harbor 生态共享题库与评测结果 | 支持一键导出符合 `harbor-framework/harbor` 规范的完整 task bundle，以及导入外部 Harbor 结果 JSON 在本平台做可视化归因与对比 |

### P2 — 跨计划纵向演进与团队协作（中远期）

| 规划项 | 解决的问题 | 关键设计要点 |
|---|---|---|
| **跨计划历史趋势与回归大盘（Regression Leaderboard）** | 目前报告以单个 Plan 为单位，难以对比「上周 Harness v1.2 vs 本周 Harness v1.3」的演进曲线 | 增加跨 Plan 对比视图：固定题集 + 固定模型，追踪 Harness 版本演进带来的通过率、均值、探索耗时、Token 成本与 L1–L6 故障迁移瀑布图 |
| **交互式轨迹回放器（Trajectory Replay & Diff Timeline）** | Step 5 当前展示事件流列表与最终 Diff，长程任务（100+ 工具调用）排查效率仍有提升空间 | 引入时间轴滑块：按 step 回放 Agent 的阅读热力图（哪些文件被反复重读）、Compaction 发生节点、测试收敛折线与上下文膨胀曲线 |
| **多维度失败聚类与自动 Harness 调优建议** | 人工阅读数十个 Run 日志归因成本高 | 按工具错误签名、死循环模式、未命中文件分布自动聚类，输出针对 Prompt/Tool Schema/Compaction 阈值的结构化诊断建议 |
| **Webhook / CI 门禁集成** | 将 Harness 测评纳入日常研发流水线 | 提供 CLI 退出码阈值（如 `--min-pass-rate 0.8 --max-leaks 0`）、GitHub Actions 模板与企微/飞书/Slack 测评完成通知 |

### P3 — 规模化与数据资产化（远期愿景）

| 规划项 | 解决的问题 | 关键设计要点 |
|---|---|---|
| **分布式 Worker 调度器** | 单机并发受限于 JDK/Node 编译内存（通常并发 2–4 路） | 支持将多个 Run 分发至多台局域网/云端 Worker 节点执行，中心节点聚合 SSE 事件流与工件归档 |
| **可检索评测数据湖（SQLite / DuckDB 后端可选）** | 随着 Plan 数量突破数百次，纯文件扫描的跨计划统计会变慢 | 保持零依赖文件存储为默认模式，同时提供可选 SQLite 索引层，支持毫秒级 SQL 聚合查询与 Parquet 导出 |
| **多语言题库官方示例包** | 目前内置题库聚焦 Java + Vue 全栈仓库 | 增补 Python（FastAPI/PyTorch）、Go（Kubernetes/微内核）、Rust 与纯前端 Monorepo 官方示范题集，开箱展示多仓库评测范式 |

---

## 三、参与共建

如果你希望优先推进某个路线图条目或贡献新的 Harness 适配器 / 实验仓库题集，建议按以下顺序切入：
1. 阅读 [`docs/USER_GUIDE.md`](./docs/USER_GUIDE.md) 了解现有架构、适配器协议与多仓库机制。
2. 阅读 [`BENCHMARK_STANDARD.md`](./BENCHMARK_STANDARD.md) 了解 M1–M4 与 L1–L6 指标定义。
3. 在 `platform/tests/` 补充对应单元测试与 API 集成测试，确保 `npm --prefix platform test` 全量通过。
