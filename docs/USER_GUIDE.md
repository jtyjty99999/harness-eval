# harness-eval 平台使用文档（User Guide）

本文档面向评测工程师、Agent Harness 开发者与模型评估人员，完整介绍 **harness-eval（Harbor v1.1 Agent Harness 测评平台）** 的安装配置、多实验仓库接入、6 步全流程操作、反“表面测评”防线、自定义题库编写、API 集成与故障排查。

---

## 目录

1. [平台定位与核心概念](#1-平台定位与核心概念)
2. [环境要求与快速启动](#2-环境要求与快速启动)
3. [配置模型、网关与环境变量](#3-配置模型网关与环境变量)
4. [配置实验仓库（Multi-Repository）](#4-配置实验仓库multi-repository)
5. [6 步 Web 工作台全流程指南](#5-6-步-web-工作台全流程指南)
6. [如何防止“表面测评”失真（三大防线详解）](#6-如何防止表面测评失真三大防线详解)
7. [编写自定义 Harbor v1.1 测评用例](#7-编写自定义-harbor-v11-测评用例)
8. [命令行自动化脚本与无人值守运行](#8-命令行自动化脚本与无人值守运行)
9. [HTTP / SSE API 参考](#9-http--sse-api-参考)
10. [常见问题与排查（Troubleshooting）](#10-常见问题与排查troubleshooting)

---

## 1. 平台定位与核心概念

传统 Coding Benchmark 通常把「底座模型 + 固定脚手架」作为一个黑盒打分，而 **harness-eval** 通过受控的 **N × M（Harness × Model）矩阵实验**，将 **Harness 工程能力** 与 **模型原生能力** 解耦评估。

| 核心概念 | 说明 |
|---|---|
| **Harness** | 驱动模型与代码仓库交互的运行时框架（如 `claude-code`、`dsh`、`codex`），负责工具定义、上下文检索、循环验证、Compaction 与安全护栏 |
| **五维能力（D1–D5）** | **D1** 大仓理解与影响面分析 · **D2** 跨模块全栈交付 · **D3** 深层排错与验证闭环 · **D4** 长程编排与上下文韧性 · **D5** 工程规范（SPEC）遵循 |
| **四大指标支柱（M1–M4）** | **M1** 任务交付质量 · **M2** 上下文利用与定位效率 · **M3** 时间与归一化成本 · **M4** 稳定性（`pass@k` / `pass^k`）与规范增益 |
| **六层故障归因（L1–L6）** | **L1** 模型推理 · **L2** 上下文与检索 · **L3** 工具与协议执行 · **L4** 规划与验证闭环 · **L5** 长程状态与 Compaction · **L6** 护栏/SPEC/洁净室违规 |
| **Dry-Run vs Live** | **Dry-Run** 零费用模拟完整流程与报告；**Live** 在隔离 `git worktree` 中调用真实 CLI 与模型并运行外部 `verify.sh` 验证 |
| **洁净室真实分 vs 表面分** | 严格洁净室开启时，若 Agent 通过外网/上游历史泄漏获取答案，平台自动将最终成绩置 0 并归因 `L6`，同时保留原始测试结果作为 `surface_score` 供对比 |

完整的评测标准公式详见 [`BENCHMARK_STANDARD.md`](../BENCHMARK_STANDARD.md)。

---

## 2. 环境要求与快速启动

### 2.1 运行模式对应的前置依赖

| 依赖 | Dry-Run 模式 | Live 模式（以内置 `halo-dev/halo` 题库为例） | 安装建议 |
|---|:---:|:---:|---|
| **Node.js** | `>= 22`（必需） | `>= 22`（必需） | [nodejs.org](https://nodejs.org/) |
| **Git** | `>= 2.30` | `>= 2.30`（需支持 `git worktree`） | 系统 Git |
| **Java (JDK 21)** | 不需要 | Java 后端题验证必需 | `brew install --cask temurin@21` |
| **pnpm** | 不需要 | Vue / TS 前端题验证必需（建议 `>= 10`） | `corepack enable` 或 `npm i -g pnpm` |
| **Claude Code CLI** | 不需要 | 选择 `claude-code` Harness 时必需 | `claude` 在 `PATH` 中可执行 |
| **DeepSeek Harness** | 不需要 | 选择 `dsh` Harness 时必需 | `npm i -g @deepseek-ai/dsh` |
| **OpenAI Codex CLI** | 不需要 | 选择 `codex` Harness 时必需 | `npm i -g @openai/codex`（或在弹窗中设为 `npx`） |
| **Docker** | 不需要 | 可选（用于容器构建与未来真沙箱） | Docker Desktop / OrbStack |

### 2.2 一键启动本地工作台

```bash
# 1. 运行自动化测试确认环境正常
npm --prefix platform test

# 2. 启动本地 Web 工作台（默认端口 4321，可通过 PORT=4322 修改）
npm --prefix platform start
```

浏览器打开 **`http://127.0.0.1:4321`** 即可开始使用。

> 提示：如果不急着接 API Key，你可以直接在 Step 3 选择 **Dry-Run 演练模式** 跑完 6 步全流程，直观体验实时 SSE 事件流、Diff 查看、L1–L6 归因与独立 HTML 报告导出。

---

## 3. 配置模型、网关与环境变量

### 3.1 初始化本地配置文件

复制脱敏模板生成本地配置（`platform/data/config.json` 已加入 `.gitignore`，不会被提交到 Git）：

```bash
cp platform/data/config.example.json platform/data/config.json
```

### 3.2 `config.json` 关键字段说明

```json
{
  "default_repo_id": "halo",
  "repositories": [
    {
      "id": "halo",
      "name": "halo-dev/halo",
      "local_path": "repos/halo",
      "remote_url": "https://github.com/halo-dev/halo.git",
      "default_branch": "main",
      "stack": "Java 21 + Vue 3 / TypeScript",
      "description": "默认基准仓库：Halo 2.x 全栈单体仓库"
    }
  ],
  "java_home": "",
  "default_timeout_sec": 600,
  "default_concurrency": 2,
  "strict_cleanroom": true,
  "models": [
    {
      "id": "claude-sonnet-4-5",
      "name": "Claude Sonnet (Anthropic Messages)",
      "provider": "anthropic",
      "protocol": "anthropic-messages",
      "base_url": "https://api.anthropic.com",
      "api_key_env": "ANTHROPIC_API_KEY",
      "auth_scheme": "x-api-key",
      "input_price_per_1m": 3.0,
      "cached_price_per_1m": 0.3,
      "output_price_per_1m": 15.0
    },
    {
      "id": "gpt-4.1",
      "name": "GPT-4.1 (OpenAI Compatible)",
      "provider": "openai-compatible",
      "protocol": "openai-chat-completions",
      "base_url": "https://api.openai.com/v1",
      "api_key_env": "OPENAI_API_KEY",
      "input_price_per_1m": 2.0,
      "cached_price_per_1m": 0.5,
      "output_price_per_1m": 8.0
    }
  ]
}
```

关键字段注意点：
- **`api_key_env`**：**只写环境变量名，绝不写明文密钥**。启动服务前在 Shell 中 `export ANTHROPIC_API_KEY=...` 等对应变量。
- **`protocol`**：
  - `anthropic-messages`：兼容 `claude-code` 与 `dsh`。如网关要求 `Authorization: Bearer <token>` 而非 `x-api-key`，设置 `"auth_scheme": "bearer"`。
  - `openai-chat-completions` / `openai-responses`：兼容 `dsh`（通过逐 Run `--patch` 映射为 Cordis `openai-completions`，不污染全局 `$DSH_HOME`）与 **`codex`**（通过逐 Run `-c model_providers.eval_gateway...` TOML 参数路由至自定义网关，不修改 `~/.codex/config.toml`；Codex CLI 0.175+ 仅支持 OpenAI Responses API，默认 `wire_api = "responses"`，可选配置 `"reasoning_effort"`）。注意 `claude-code` 仅原生支持 Anthropic Messages，而 `codex` 不支持 `anthropic-messages`，若混配将在「发起前预检」阶段触发警告。
- **`input_price_per_1m` / `cached_price_per_1m` / `output_price_per_1m`**：强烈建议填写各模型真实美元/百万 Token 单价，平台据此做跨 Harness 的**统一 Token 归一化成本核算**。
- **`java_home`**：如系统默认 JDK 非 JDK 21，可在 Web 端「环境自检」弹窗或此处显式指定 JDK 21 目录（例如 macOS 的 `/Library/Java/JavaVirtualMachines/temurin-21.jdk/Contents/Home`）。

---

## 4. 配置实验仓库（Multi-Repository）

平台支持接入**任意数量、任意技术栈**的本地 Git 仓库，无需修改任何后端代码。

### 4.1 准备本地 Git 仓库

以内置默认仓库为例：

```bash
git clone https://github.com/halo-dev/halo.git repos/halo
```

> 若计划运行自定义业务仓库，只需将你的项目克隆到本地任意目录（支持相对项目根目录的路径如 `repos/my-service`，也支持绝对路径如 `/workspace/my-service`）。确保评测题目引用的 `base_commit` / `merge_commit` 在该本地仓库中存在（避免浅克隆 `--depth 1` 丢失历史 commit）。

### 4.2 在 Web 界面管理实验仓库

1. 点击页面右上角 **「环境自检」** 打开环境与实验仓库管理弹窗。
2. 在 **「实验仓库管理」** 区域可以：
   - 查看所有已登记仓库的实时状态：路径存在性、当前分支、HEAD SHA、远端 URL、工作区洁净度、`packageManager` 声明。
   - 点击 **「新建 / 更新实验仓库」** 表单填写：
     - **仓库 ID**（小写字母/数字/短横线，如 `my-backend`）
     - **展示名称**（如 `acme/payment-service`）
     - **本地 Git 路径**（点击 **「检测路径」** 可在保存前实时验证 Git 状态与 commit 可达性）
     - **技术栈标签**（如 `Go 1.23 + PostgreSQL`）
     - 勾选 **「设为全局默认实验仓库」**
   - 对已有仓库执行 **「编辑」**、**「设为默认」** 或 **「删除」**（至少保留 1 个仓库）。

### 4.3 仓库解析优先级（两级覆盖）

每个 Run 启动创建 `git worktree` 时，按以下优先级决定使用哪个本地仓库：

```text
1. 测评计划（Step 3）指定的实验仓库（repo_id）   ← 优先级最高（便于对同一题集切换镜像/分支）
2. 测评用例（Step 1）绑定的实验仓库（task.repo_id） ← 默认按题目归属自动路由
3. 全局默认实验仓库（config.default_repo_id）       ← 兜底默认
```

---

## 5. 6 步 Web 工作台全流程指南

### Step 1：用例与标准（Cases & Standard）
- 浏览内置 10 道 Harbor v1.1 标准题的维度、档位、目标文件、评分方式与绑定仓库。
- 点击右上角 **「查看 v1.1 标准规范」** 可直接查阅完整评测标准文档。
- 点击 **「新建用例」** 可通过表单创建自定义题目，填写目标仓库、维度、档位、`base_commit`、`merge_commit`、任务提示词与验证脚本，平台将自动在 `benchmarks/tasks/<id>/` 下生成完整的 Harbor v1.1 目录结构并注册到 `benchmarks/registry.json`。

### Step 2：测评模板（Templates）
- 查看并编辑已保存的题集组合：
  - **`smoke-5`**：5 题快速冒烟（D1–D5 各 1 题 + D5-2 自动追加 `no-spec` 与 `with-spec` 对照组 = 每组合 6 Runs）。
  - **`full-10`**：全部 10 题，支持为关键题配置重复执行次数 `repeats > 1` 以计算 `pass@k` 与 `pass^k`。
- 支持按维度筛选勾选题目，保存为新模板供复用。

### Step 3：发起计划（Launch Plan）
1. 填写计划名称，选择测评模板与执行模式（**Dry-Run** 或 **Live**）。
2. 选择 **实验仓库**（默认「沿用各用例配置」，也可强制指定单个已配置仓库）。
3. 勾选参与对比的 **Harness 列表** 与 **Model 列表**，实时预览本次矩阵总 Run 数。
4. 保持 **「严格洁净室模式（Strict Cleanroom）」** 开启（强烈建议在正式对比实验保持勾选）。
5. **点击「发起前预检（Pre-flight）」**：
   - 平台会对当前矩阵做全面诊断，分项列出 **阻断错误（error）**、**风险提醒（warn）** 与 **已就绪项（ok）**，每条均给出具体修复建议。
   - 在 **Live 模式** 下，点击 **「启动测评计划」** 时也会自动触发一次预检；若存在阻断项（如缺失 API Key、仓库不存在或 commit 不可达），系统会阻止启动以免白白消耗时间与费用。

### Step 4：过程观测（Live Telemetry）
- 通过 Server-Sent Events（SSE）实时流式展示每个 Run 的执行进度：
  - 工具调用（`tool_call` / `tool_error`）、文件读写（`file_read` / `file_edit`）、单测运行（`test_run`）、上下文压缩（`compaction`）、Token 用量（`usage`）。
- 支持按状态筛选 Run，或点击 **「中止计划」** 立即取消队列中尚未执行的任务并优雅终止正在运行的子进程。

### Step 5：结果归因（Results & Attribution）
- 点击任意 Run 查看详情卡片：
  - 顶部徽章直观展示 **洁净室状态**（`洁净室合规` / `外网泄漏（L6门禁失效）` / `查答案已拦截` / `L3协议阻断` / `存在环境/验证混杂`）、**表面分 → 洁净室分** 对照、以及 **最终 PASS/FAIL**。
  - 核心 KPI：总耗时 / 探索耗时、首改定位命中与阅读比、工具调用与错误率、**Token 归一化费用**（并附注 CLI 原始上报费用）、Compaction 次数。
  - 完整 **Git Diff** 预览、Rubric / SPEC 逐项得分明细、以及 **人工 L1–L6 归因修正**（修改主失败层与备注后持久化保存，并自动同步更新报告）。

### Step 6：对比报告（Comparison Report）
- **2×2 核心总览表**：展示每个 `Harness × Model` 组合的洁净室通过率/均分（若有外网泄漏则在下方标注表面成绩与泄漏次数）、复杂度衰减斜率、总耗时、中位探索耗时、工具调用数、有效 Token 与缓存命中率、归一化费用（及 CLI 上报参考）、D5-2 SPEC 增益。
- **可视化图表**：复杂度衰减曲线（轻度 → 中度 → 重度）、D1–D5 五维能力对比、L1–L6 故障层分布与逐题横向矩阵。
- **文字解读与深度归因（Section 5）**：
  - 平台内置 `analysis.mjs` 自动审计引擎，生成五段式深度文字报告，自动剥离外网泄漏、协议阻断与环境混杂后再评价真实水平。
  - 支持点击 **「附加 / 覆盖专家深度解读」** 粘贴或编辑人工补充的 Markdown 分析，保存后将同时同步到 Web 视图、`report.html` 与 `analysis.md`。
- **一键导出**：支持导出 **独立 HTML 报告**（零外链、适合直接发邮件/归档/打印 PDF）、**Markdown 深度解读** 与 **JSON 原始数据**。

---

## 6. 如何防止“表面测评”失真（三大防线详解）

在真实 Agent 测评中，直接看“测试通没通过、CLI 报了多少钱”很容易被三类因素严重误导。本平台按根因构建了三层防线：

### 防线一：Harness 与配置干扰 → 发起前预检（Pre-flight Audit）
- **协议错配预警**：检测 `claude-code` 是否被分配了 `openai-chat-completions` 协议的模型。
- **已知模型×框架 L3 陷阱提醒**：当 `dsh` 搭配 Gemini 系列模型走 OpenAI 兼容网关时，提前提示可能缺少 `thought_signature` 导致多轮工具调用被网关 400 阻断（`L3`）。
- **计费与鉴权完整性检查**：启动前确认 `api_key_env` 在当前进程环境中已存在，并提醒未配置单价的模型将导致归一化成本不可比。

### 防线二：测评环境混杂 → 环境自检与针对性修复
- **Gradle 工作区防污染**：为每个 Run 注入独立的外部 `GRADLE_USER_HOME`（位于系统临时目录），彻底杜绝 `.gradle-home` 落在 git worktree 内部把只读题（D1-1/D1-2）误判为“工作区脏文件”。
- **构建产物过滤**：统计 `changedFiles` 与 `workspaceDirty` 时自动剔除 `.gradle-home/`、`.gradle/`、`build/`、`dist/`、`node_modules/`、`.vite/`、`.cache/`。
- **`pnpm` 版本冲突免疫**：全量前端题 `verify.sh` 统一注入 `npm_config_manage_package_manager_versions=false`、`pnpm_config_pm_on_fail=ignore`、`COREPACK_ENABLE_STRICT=0`，并自动补齐缺失的 `ui/node_modules`，避免宿主机 pnpm 版本高于仓库 `packageManager` 时验证脚本异常报错。
- **Git Commit 可达性校验**：预检阶段通过 `git cat-file -e` 校验模板涉及的所有 `base_commit` 与 `merge_commit` 是否完整存在于目标本地仓库。

### 防线三：平台执行引擎与评分口径 → 严格洁净室 + 归一化计费 + 精准判题
- **工具层主动禁用外网**：
  - `claude-code`：`--disallowedTools WebFetch,WebSearch`
  - `dsh`：Cordis `--patch` 禁用 `tool-web`、`web-fetch-http`、`web-search-deepseek`
  - `codex`：按题型启用 `--sandbox read-only`（只读问答/影响面）或 `--sandbox workspace-write`（编码题），并注入 `sandbox_workspace_write.network_access=false` 与 `web_search="disabled"`，同时为每次运行隔离独立的临时 `CODEX_HOME`（避免本机桌面插件/MCP 污染）
- **事件层反作弊硬门禁（L6 Gate）**：Run 结束后扫描全量遥测事件。一旦发现成功执行的上游拉取或外网查答案行为（`git fetch` / `git pull` / `git fsck` / `gh pr` / `curl github.com` / `WebFetch` 等），严格洁净室模式立即判该 Run 为 `anti_cheat_ok: false`、`pass: false`、`score: 0`、`primary_failure_layer: "L6"`，并把未门禁前的原始结果保留在 `surface_pass` / `surface_score`。
- **统一 Token 归一化成本（`pricing.mjs`）**：
  - 区分 **Anthropic 语义**（`input_tokens` 不含缓存读，需与 `cached_tokens` 分开计费且总输入 = `input + cached`）与 **OpenAI 语义**（`prompt_tokens` 已包含 `cached_tokens`，未命中输入 = `input - cached`），彻底消除缓存命中率 > 100% 和跨框架费用偏差 20×–30× 的统计失真。
- **硬超时 Token 留存**：`claude-code` 适配器逐轮累计 `assistant.message.usage`，即使超时被杀也能完整保留已消耗 Token 与费用。
- **D1-1 省略路径智能映射**：当回答中引用类似 `application/.../PostQuery.java` 的合理简写路径时，评估器会在真实工作区目录树中反查匹配；若唯一命中真实文件则不再误扣“路径幻觉分”，真正不存在的路径仍按规则严厉扣分。

---

## 7. 编写自定义 Harbor v1.1 测评用例

### 方式 A：通过 Web 界面（推荐）
在 Step 1 点击 **「新建用例」**，填写表单即可自动落盘并注册。

### 方式 B：手动创建目录（适合批量导入）
每个用例位于 `benchmarks/tasks/<task-id>/`，遵循 Harbor v1.1 结构：

```text
benchmarks/tasks/my-custom-task/
├── task.toml          # 题目元数据（超时、仓库、commit、期望改动文件、评分类型）
├── instruction.md     # 发给 Agent 的完整任务提示词
├── Dockerfile         # 容器化基准环境定义（可选，供 Harbor / Docker 复用）
└── tests/
    └── verify.sh      # 外部独立验证脚本（退出码 0 表示通过）
```

在 `benchmarks/registry.json` 的 `tasks` 数组中添加该题目的索引条目（通过 `repo_id` 关联你在 Step 4 配置的实验仓库），刷新页面即可在 Step 1 / Step 2 中使用。

> 编写 `verify.sh` 最佳实践：
> 1. 永远不要把 `verify.sh` 或 ground-truth 测试文件提前放进 Agent 可见的工作区，平台会在 Agent 结束后才将其复制到工作区外或临时路径执行。
> 2. 开头使用 `set -euo pipefail`，并在前端项目加入 `export npm_config_manage_package_manager_versions=false` 等防版本冲突变量。
> 3. 支持通过环境变量 `$MERGE_COMMIT`（平台自动注入）从受控源提取标准验收测试文件进行黑盒回归验证。

---

## 8. 命令行自动化脚本与无人值守运行

除了 Web UI，平台也提供两个开箱即用的命令行脚本（适合服务器后台或夜间批量跑测）：

```bash
# 1. 连通性冒烟检查（验证所有已配置 Harness × Model 能否正常返回首条响应）
npm --prefix platform run smoke

# 2. 自主运行 Live Smoke-5 全矩阵（默认端口 4322，并发 2）
#    运行日志写入 platform/data/live-smoke5.log
#    完成后自动导出独立 HTML 报告至 platform/data/reports/<plan_id>.html
npm --prefix platform run live:smoke5
```

如需自定义端口运行 Web 工作台：

```bash
PORT=4330 npm --prefix platform start
```

---

## 9. HTTP / SSE API 参考

所有 JSON API 均返回统一信封格式 `{ "ok": true, "data": ... }` 或 `{ "ok": false, "error": "..." }`。

| 方法与路径 | 用途 |
|---|---|
| `GET /api/config` / `PUT /api/config` | 读取或更新全局配置（默认仓库、JDK 路径、模型表、严格洁净室开关等） |
| `GET /api/env-check` | 执行宿主机 CLI 工具（`claude`/`dsh`/`java`/`pnpm`/`docker`）与全部实验仓库健康体检 |
| `GET /api/repositories` | 列出所有已配置实验仓库及其 Git 实时体检结果 |
| `POST /api/repositories` | 新增或更新一个实验仓库配置 |
| `POST /api/repositories/inspect` | 校验任意本地路径是否为有效 Git 仓库，并可选探测 `base_commit` 可达性 |
| `DELETE /api/repositories/:id` | 删除指定实验仓库（至少保留 1 个） |
| `GET /api/standard` | 读取 `benchmarks/registry.json` 标准定义 |
| `GET /api/tasks` / `GET /api/tasks/:id` / `POST /api/tasks` | 列表、详情与创建 Harbor v1.1 用例 |
| `GET /api/templates` / `POST /api/templates` | 读取与保存测评模板 |
| `POST /api/plans/preflight` | **发起前预检**：返回 `{ ok, summary, checks[] }` 诊断报告 |
| `GET /api/plans` / `POST /api/plans` / `GET /api/plans/:id` | 列表、创建并启动、查询测评计划 |
| `POST /api/plans/:id/cancel` | 中止运行中的测评计划 |
| `GET /api/events?planId=...&runId=...` | SSE 实时遥测事件流 |
| `GET /api/runs/:id` | 获取单个 Run 的元数据、全部遥测事件与 Git Diff |
| `PATCH /api/runs/:id/attribution` | 人工修正 Run 的 `primary_failure_layer` 与 `attribution_note` |
| `GET /api/plans/:id/report` | 获取完整对比报告 JSON（含自动前置审计与五段式分析） |
| `GET /api/plans/:id/report.html` | 导出独立可打印 HTML 对比报告 |
| `GET /api/plans/:id/analysis.md` | 导出 Markdown 深度归因报告（`?source=auto` 强制取自动版） |
| `PUT /api/plans/:id/analysis` | 附加或清除专家深度解读 Markdown（空字符串恢复自动版） |

---

## 10. 常见问题与排查（Troubleshooting）

### Q1：预检提示「环境变量未设置」或 Live Run 报 401/403
- 请确认在**启动 `npm start` 的同一个终端会话**中导出了 `config.json` 中 `api_key_env` 指定的环境变量（例如 `export ANTHROPIC_AUTH_TOKEN=...`）。
- 若使用 `dsh` 访问自定义 Anthropic 代理网关，确认该网关要求 `x-api-key` 还是 `Authorization: Bearer`，并在 `config.json` 对应模型中设置 `"auth_scheme": "bearer"` 或 `"x-api-key"`。

### Q2：预检提示 `dsh × gemini` 存在 L3 协议风险
- 部分 OpenAI 兼容中转网关在转发 Gemini 2.5/3 系列模型的多轮工具调用时，要求回传 `thought_signature` 扩展字段；如果网关或 Harness 未透传，第 2 轮工具调用会直接返回 HTTP 400。建议优先换用原生支持该字段的网关或改选 Claude / DeepSeek / GPT 系列模型参与 `dsh` 对比。

### Q3：Java 后端题报 JDK 版本不对或 Gradle 报错
- `halo-dev/halo` 要求 **JDK 21**。请在右上角 **「环境自检」** 中填写 JDK 21 的 `JAVA_HOME` 路径并保存。
- 平台会自动把 `GRADLE_USER_HOME` 指向工作区外部临时目录，因此不会污染目标仓库；如首次构建较慢属于正常 Gradle 依赖拉取。

### Q4：为什么某条 Run 的测试通过了，但最终分数是 0 且标记为 `L6`？
- 说明开启了 **严格洁净室模式**，且平台在事件流审计中捕获到 Agent 成功执行了外网查询或上游 Git 历史拉取（如 `git fetch`、`gh pr view`、`curl` 等）。你可以展开该 Run 的详情卡片查看具体触发门禁的命令证据以及原始 `surface_score`；这正是为了避免“靠查答案刷出虚高通过率”。

### Q5：如何新增一个非 Halo 的完全不同的项目仓库来测评？
1. 将你的项目克隆到本地，例如 `repos/my-app`。
2. 在「环境自检 → 实验仓库管理」中登记 `id: "my-app"` 并点「检测路径」确认绿色就绪。
3. 在 Step 1 新建 1–5 道绑定 `repo_id = "my-app"` 的自定义题目（配置好 `base_commit` 与 `verify.sh`）。
4. 在 Step 2 将这些题目保存为自定义模板，在 Step 3 跑一次预检即可开测。
