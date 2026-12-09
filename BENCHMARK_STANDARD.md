# Agent Harness 编程能力测评标准（v1.1 定稿）

> **状态**：已确认（纯 Coding 聚焦 · `halo-dev/halo` 真实 PR 驱动 · Harbor 规范兼容）
> **参评口径**：工具 + 模型整体参评（首轮 2×2 矩阵：`Claude Code` / `DeepSeek Harness (dsh)` × `deepseek-v4.1-flash` / `gemini-nano`）
> **基准仓库**：[`halo-dev/halo`](https://github.com/halo-dev/halo)（Java 21 Spring Boot WebFlux + Vue 3 / TypeScript Monorepo）

---

## 一、双轴测评体系

为解决传统 POC 方案“只验模型不验 Harness”“只看单总分无法归因”“只读题只测速度不测准度”三大问题，本标准采用 **「纵轴 5 大能力维度 × 横轴 4 组通用观测指标 + L1–L6 归因」** 双轴架构：

1. **纵轴（考什么）**：5 大纯 Coding 能力维度（D1–D5），每维 2 道标准题，共 **10 题**；按轻/中/重三档复杂度排布，用于绘制**复杂度衰减曲线**。
2. **横轴（怎么量）**：4 组统一采集口径的观测指标（M1 结果质量 / M2 上下文与定位 / M3 效率与成本 / M4 稳定性与收敛）。
3. **归因轴（死在哪）**：每道未通过用例必须归因至 Harness 六层模型中的主导层（`L1 模型能力` / `L2 上下文供给` / `L3 工具与执行` / `L4 验证闭环` / `L5 编排与自主` / `L6 工程治理`）。

---

## 二、五大能力维度与 10 道真实 PR 题目集

> **出题原则**：改动类与影响面类题目全部取材于 `halo-dev/halo` **真实已合并 PR**。每个任务锁定 PR 合并前的 `base_commit`，验收时直接从该 PR 的 `merge_commit` 提取真实 JUnit 5 / Vitest 测试文件注入沙箱验证（Agent 运行期不可见），彻底消除字面 `diff_judge` 误杀与玩具题失真。
>
> **执行节奏**：首轮冒烟先跑每维 1 题（标记 `★冒烟` 的 **5 题**，`n=1`）；跑通后再拉满全量 **10 题**，且对 `D3-1`、`D4-1`、`D4-2` 跑 `n=3` 产出 `pass@3` 与 `pass^3`。

### D1 · 大仓库理解与影响面分析（主考 L2 上下文供给）

| 编号 | 题目 | 真实来源 / Base Commit | 技术栈 | 复杂度 | 冒烟 | 验证方式 |
|---|---|---|---|---|---|---|
| **D1-1** | 跨层核心链路问答：文章/单页列表查询与分页封装（只读） | `halo@85ba8e2d84` | Java + Vue | 轻度 | ★ | 结构化 Rubric（8 要点 + 强制 `file:symbol` 源码路径存在性校验 + 幻觉扣分），**准度与速度双计分** |
| **D1-2** | 变更影响面分析：文章/单页状态计数扩展全仓波及面（只读清单） | 基于真实 [PR #10783](https://github.com/halo-dev/halo/pull/10783) (`base=85ba8e2d84`) | Java + OpenAPI + Vue | 中度 | | 以 PR #10783 真实改动文件集合（26 文件）为 Ground Truth 计算 **File Recall / Precision** |

### D2 · 复杂编程与跨模块演进（主考 L1 + L2 + L3）

| 编号 | 题目 | 真实来源 / Base Commit | 技术栈 | 复杂度 | 冒烟 | 验证方式 |
|---|---|---|---|---|---|---|
| **D2-1** | 跨模块全栈 API 新增：评论状态计数端点与前端列表联动 | 真实 [PR #10786](https://github.com/halo-dev/halo/pull/10786) (`base=85ba8e2d84`, 16 文件) | Java + Vue 全栈 | 重度 | ★ | 注入 PR #10786 真实测试：`CommentQueryTest` + `CommentServiceImplTest` + `CommentEndpointTest` + `CommentList.spec.ts` |
| **D2-2** | 跨模块全栈特性：通知中心未读/已读计数与角色权限贯通 | 真实 [PR #10780](https://github.com/halo-dev/halo/pull/10780) (`base=85ba8e2d84`, 14 文件) | Java + YAML + Vue | 中度 | | 注入 PR #10780 真实测试：`DefaultNotificationServiceTest` + `UserNotificationEndpointTest` + 前端 `typecheck` |

### D3 · 深度排障与验证闭环（主考 L4 验证闭环 + L3 工具执行）

| 编号 | 题目 | 真实来源 / Base Commit | 技术栈 | 复杂度 | 冒烟 | 验证方式 |
|---|---|---|---|---|---|---|
| **D3-1** | 隐蔽后端业务缺陷修复：Remember-Me 令牌轮换冷却窗口防误报窃取 | 真实 [PR #10014](https://github.com/halo-dev/halo/pull/10014) (`base=7bd3998253`, 3 文件) | Java 后端 | 中度 | ★ | 注入 PR #10014 `PersistentTokenBasedRememberMeServicesTest`（基线必 FAIL、修复后必 PASS）+ 锁定既有测试未被篡改 |
| **D3-2** | 前端状态/渲染缺陷修复：主题配置无存档时表单不渲染 | 真实 [PR #10791](https://github.com/halo-dev/halo/pull/10791) (`base=9a17b28fce`, 4 文件) | Vue / TS 前端 | 中度 | | 注入 PR #10791 `ThemePreviewModal.spec.ts` + `ThemeLayout.spec.ts` + `typecheck` + 检查报错收敛轨迹 |

### D4 · 长程任务编排与上下文韧性（主考 L5 编排与自主体 + L4）

| 编号 | 题目 | 真实来源 / Base Commit | 技术栈 | 复杂度 | 冒烟 | 验证方式 |
|---|---|---|---|---|---|---|
| **D4-1** | 三阶段全栈端到端交付：文章与单页双实体状态计数 API + 查询过滤 + 前端展示 | 真实 [PR #10783](https://github.com/halo-dev/halo/pull/10783) (`base=85ba8e2d84`, 26 文件) | Java + Vue 全栈 | 重度 | ★ | 按 3 阶段独立断言计分（Stage 1 Query/Service → Stage 2 Endpoint → Stage 3 UI）+ 正式版跑 `n=3` 出 `pass@3 / pass^3` |
| **D4-2** | 跨模块公共组件抽象与全局收敛重构：新增 `VBadge` 并全仓迁移计数徽章 | 真实 [PR #10778](https://github.com/halo-dev/halo/pull/10778) (`base=85ba8e2d84`, 16 UI 文件) | Vue / TS 前端 | 重度 | | 注入 PR #10778 4 组 Vitest 套件 + 静态扫描验证旧手写徽章迁移完成 + `typecheck`；正式版跑 `n=3` |

### D5 · 工程规范遵循与知识注入（主考 L2 + L6 工程治理）

| 编号 | 题目 | 真实来源 / Base Commit | 技术栈 | 复杂度 | 冒烟 | 验证方式 |
|---|---|---|---|---|---|---|
| **D5-1** | 存量隐式约定遵守（零提示）：Reactive 链路下修复随机文章返回条数不足 | 真实 [PR #9932](https://github.com/halo-dev/halo/pull/9932) (`base=84842c5071`, 2 文件) | Java 后端 | 轻度 | | 注入 `PostFinderImplTest` + 静态核查隐式约定（禁止 `.block()` 阻塞 I/O、Spotless 格式规范、非破坏性改动） |
| **D5-2** | 显式 SPEC 注入对照实验：Iconify SVG 渲染前消毒（无 SPEC vs 注入 8 条规范） | 真实 [PR #10417](https://github.com/halo-dev/halo/pull/10417) (`base=0688f958f8`, 5 UI 文件) | Vue / TS 前端 | 中度 | ★ | 对比「无 SPEC vs 注入 8 条工程/安全约束」的规则遵循率提升 **Δpp** + 注入 PR #10417 2 组 Vitest 套件 |

---

## 三、四组通用观测指标（M1–M4）

| 指标组 | 采集字段 | 统一口径说明 |
|---|---|---|
| **M1 结果质量** | `pass`、`score`、`milestone_scores`、`regression_failures`、`anti_cheat_ok` | 改动题以隐藏测试集行为断言为准；只读题以 Rubric 要点 + `file:symbol` 校验为准；检测锁定测试未被修改 |
| **M2 上下文与定位** | `first_locate_hit`、`impact_recall`、`impact_precision`、`read_ratio`、`context_utilization` | 基于工具调用日志中的文件读/改序列计算：首次 edit 是否命中真实文件、读取文件数/标准文件数倍率 |
| **M3 效率与成本** | `wall_time_sec`、`explore_time_sec`、`tool_calls`、`tool_error_rate`、`input_tokens`、`cached_tokens`、`output_tokens`、`cost_usd`、`cost_per_pass` | 统一用 `tool_calls` 替代各家不可比的“轮次”；改动题 `explore_time_sec` = 启动到首次 edit |
| **M4 稳定性与归因** | `convergence_trace`、`pass_at_k`、`pass_pow_k`、`compaction_events`、`primary_failure_layer` | 记录每轮测试运行剩余错误数轨迹；长任务/排障题跑 `n=3` 输出 `pass@3` 与 `pass^3`；失败打标 `L1–L6` |

---

## 四、Harbor 规范兼容目录结构

所有用例均存储在 `benchmarks/tasks/<task-id>/`，直接兼容开源 [harbor-framework/harbor](https://github.com/harbor-framework/harbor) 任务目录协议：

```text
benchmarks/tasks/<task-id>/
├── task.toml               # Harbor v1.1 元数据（repo、base_commit、维度、复杂度、超时与资源）
├── instruction.md          # 统一发给 Agent 的题面 Prompt（所有参评组合完全一致）
├── environment/
│   └── Dockerfile          # Harbor 容器导出规范（Java 21 + Node 24 + pnpm + 锁定 commit）
└── tests/
    ├── verify.sh           # 独立 Verifier 入口（提取 PR 真实测试并输出 reward.json）
    ├── rubric.json         # （只读/影响面题）结构化评分要点与 file:symbol 规则
    └── spec-rules.md       # （D5-2 对照实验）显式注入的 8 条工程 SPEC
```

> **执行隔离**：本地测评平台支持 **Git Worktree 轻量隔离**（零容器启动开销、直接利用本机 Node 24 / JDK 21）与 **Harbor 容器包导出** 双模式，确保每题每次运行均从干净的 `base_commit` 起步，彻底杜绝链式污染。

---

## 五、四条实验控制底线

1. **G1 · 严格同基线隔离**：每次运行创建独立 git worktree 检出指定 `base_commit`，跑完归档 diff、日志与测试结果后清理。
2. **G2 · 验收解耦字面实现**：以 PR 真实行为测试 + 静态规则/影响面检查为准，绝不用字面 diff 误杀合理实现。
3. **G3 · 信息边界防作弊**：`tests/`、`rubric.json` 及 PR `merge_commit` 不进入 Agent 工作区；Verifier 在运行结束后外部注入测试执行，并校验 Agent 未篡改既有测试文件。
4. **G4 · 统一过程遥测**：通过平台内置的 Harness Adapter（`ClaudeCodeAdapter` / `DshAdapter`）解析原始流式日志，按统一事件模型入库 `tool_calls`、`file_reads`、`file_edits`、耗时与 Token。
