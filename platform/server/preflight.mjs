import { execFileSync } from "node:child_process";

import {
  loadConfig,
  getTemplate,
  getTask,
  resolveRepositoryForTask
} from "./store.mjs";
import { checkEnvironmentHealth, inspectGitRepository } from "./adapters/env-check.mjs";

function hasGitCommit(repoPath, sha) {
  if (!repoPath || !sha) return false;
  try {
    execFileSync("git", ["-C", repoPath, "cat-file", "-e", `${sha}^{commit}`], {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5000
    });
    return true;
  } catch {
    return false;
  }
}

function makeCheck(severity, category, code, title, detail, mitigation = "") {
  return { severity, category, code, title, detail, mitigation };
}

/**
 * Run a comprehensive pre-flight audit before launching an evaluation plan.
 * Categorizes findings into:
 * - harness: Harness × Model compatibility, gateway protocol, API key env, pricing
 * - environment: local tools, git repo, commits, pnpm mismatch, JDK 21, Docker
 * - cleanroom: anti-cheat strict mode, tool blocking, network isolation
 */
export function runPlanPreflight({
  template_id,
  harnesses = [],
  models = [],
  execution_mode = "live",
  repo_id = null,
  strict_cleanroom = true,
  config = null
}) {
  const cfg = config || loadConfig();
  const checks = [];
  const template = getTemplate(template_id);

  if (!template) {
    checks.push(
      makeCheck(
        "error",
        "config",
        "TEMPLATE_NOT_FOUND",
        "测评模板不存在",
        `未找到模板 ID "${template_id}"。`,
        "请在步骤 2 创建或选择有效模板。"
      )
    );
    return finalizePreflight(checks);
  }

  const tasks = (template.task_runs || [])
    .map((item) => getTask(item.task_id))
    .filter(Boolean);

  if (!tasks.length) {
    checks.push(
      makeCheck(
        "error",
        "config",
        "EMPTY_TEMPLATE",
        "模板未包含有效用例",
        `模板 "${template.name}" 没有可执行用例。`,
        "请至少勾选 1 道测评用例。"
      )
    );
  }

  const selectedHarnesses = Array.isArray(harnesses) && harnesses.length ? harnesses : [];
  const selectedModels = Array.isArray(models) && models.length ? models : [];
  if (!selectedHarnesses.length || !selectedModels.length) {
    checks.push(
      makeCheck(
        "error",
        "config",
        "EMPTY_MATRIX",
        "执行矩阵为空",
        "请至少选择 1 个 Harness 和 1 个模型。"
      )
    );
  }

  // 1. Cleanroom & Anti-Cheat checks
  if (strict_cleanroom === false) {
    checks.push(
      makeCheck(
        "warn",
        "cleanroom",
        "STRICT_CLEANROOM_DISABLED",
        "未启用严格洁净室模式",
        "当前允许 Agent 调用外网抓取/检索工具，若在公开开源仓库（如 halo-dev/halo）测评，模型可能直接访问 GitHub 上游 PR 导致“表面高分、洁净室无效”。",
        "建议勾选「启用严格洁净室模式」：自动禁用 claude-code WebFetch/WebSearch、dsh tool-web 与 codex 外网/WebSearch，并在运行后启用事件级反作弊门禁。"
      )
    );
  } else {
    checks.push(
      makeCheck(
        "ok",
        "cleanroom",
        "STRICT_CLEANROOM_ENABLED",
        "已启用严格洁净室防护",
        "claude-code 将附加 --disallowedTools WebFetch,WebSearch；dsh 将禁用 tool-web / web-fetch-http / web-search-deepseek；codex 将启用 OS 沙箱并禁用 network_access 与 web_search；运行后自动执行事件级反作弊门禁（命中外网泄漏将判定 L6 失效并保留表面分对照）。"
      )
    );
  }

  // 2. Harness × Model compatibility, API key env, and pricing checks
  const modelMap = new Map((cfg.models || []).map((m) => [m.id, m]));
  for (const modelId of selectedModels) {
    const mCfg = modelMap.get(modelId);
    if (!mCfg) {
      checks.push(
        makeCheck(
          "warn",
          "harness",
          "MODEL_CONFIG_MISSING",
          `模型 ${modelId} 缺少配置`,
          "该模型未在 config.json 的 models 列表中定义，成本估算将退化为默认单价。",
          "在 platform/data/config.json 中补充该模型的 protocol、base_url 与单价。"
        )
      );
      continue;
    }

    if (
      typeof mCfg.input_price_per_1m !== "number" ||
      typeof mCfg.output_price_per_1m !== "number"
    ) {
      checks.push(
        makeCheck(
          "warn",
          "harness",
          "MODEL_PRICING_MISSING",
          `模型 ${modelId} 缺少定价字段`,
          "缺少 input_price_per_1m / output_price_per_1m，将使用平台默认兜底单价。",
          "补充真实每百万 Token 单价以确保统一归一化成本精确。"
        )
      );
    }

    if (execution_mode === "live" && mCfg.api_key_env && !process.env[mCfg.api_key_env]) {
      checks.push(
        makeCheck(
          "warn",
          "harness",
          "API_KEY_ENV_UNSET",
          `环境变量 ${mCfg.api_key_env} 未在当前进程中设置`,
          `模型 ${modelId} 配置使用环境变量 ${mCfg.api_key_env} 进行网关鉴权，但服务端当前进程未检测到该变量。`,
          `在启动平台前执行 export ${mCfg.api_key_env}=<your_key>（若 CLI 已通过本地登录态认证可忽略）。`
        )
      );
    }

    if (selectedHarnesses.includes("claude-code") && mCfg.protocol && mCfg.protocol !== "anthropic-messages") {
      checks.push(
        makeCheck(
          "warn",
          "harness",
          "CLAUDE_PROTOCOL_MISMATCH",
          `claude-code × ${modelId} 协议不匹配`,
          `Claude Code CLI 仅原生支持 anthropic-messages 协议，而 ${modelId} 配置为 ${mCfg.protocol}。`,
          "请确认目标网关提供 Anthropic Messages 兼容端点，或将该模型仅用于 dsh / codex。"
        )
      );
    }

    if (selectedHarnesses.includes("codex") && mCfg.protocol === "anthropic-messages") {
      checks.push(
        makeCheck(
          "warn",
          "harness",
          "CODEX_PROTOCOL_MISMATCH",
          `codex × ${modelId} 协议不匹配`,
          `OpenAI Codex CLI (0.175+) 仅支持 OpenAI Responses API (/v1/responses)，而 ${modelId} 配置为 anthropic-messages。`,
          "请为 codex 勾选支持 openai-responses 的模型（如 gpt-5 / gpt-5.3-codex / gpt-4.1 或原生 OpenAI 登录态）。"
        )
      );
    } else if (selectedHarnesses.includes("codex") && mCfg.protocol === "openai-chat-completions") {
      checks.push(
        makeCheck(
          "warn",
          "harness",
          "CODEX_RESPONSES_API_REQUIRED",
          `codex × ${modelId} 需确认网关支持 OpenAI Responses API`,
          `Codex CLI 0.175+ 已移除 wire_api="chat"，强制通过 /v1/responses 调用；而 ${modelId} 配置为 openai-chat-completions，若网关未对该模型开放 openai.responses 格式将报 400。`,
          "请先用 `SMOKE_HARNESSES=codex npm --prefix platform run smoke` 验证，或在 config.json 中为 codex 配置支持 openai-responses 的模型。"
        )
      );
    }

    if (selectedHarnesses.includes("dsh") && /gemini/i.test(modelId)) {
      checks.push(
        makeCheck(
          "warn",
          "harness",
          "DSH_GEMINI_PROTOCOL_RISK",
          `dsh × ${modelId} 存在已知 L3 工具调用协议兼容风险`,
          `dsh 的 llm-pi-ai 适配层在转发 Gemini 思考链 + 多轮 Tool Call 时，可能因缺失 thought_signature 或流式结构差异触发 400 INVALID_REQUEST，导致整组 0% 通过率（属 L3 协议层干扰，非模型能力问题）。`,
          "建议先运行 `npm --prefix platform run smoke` 做 2 轮工具调用连通性验证，确认不报 400 thought_signature 后再发起整批计划。"
        )
      );
    }
  }

  // 3. Dry-run stops before host environment checks
  if (execution_mode === "dry-run") {
    checks.push(
      makeCheck(
        "ok",
        "environment",
        "DRY_RUN_MODE",
        "Dry-Run 离线演练模式",
        "跳过本机 CLI、Git 仓库和构建工具依赖检查，可立即安全跑通全流程。"
      )
    );
    return finalizePreflight(checks);
  }

  // 4. Live mode: environment & repository checks
  const env = checkEnvironmentHealth(cfg, cfg.java_home);

  if (selectedHarnesses.includes("claude-code") && !env.tools.claude?.available) {
    checks.push(
      makeCheck(
        "error",
        "environment",
        "CLAUDE_CLI_MISSING",
        "未检测到 Claude Code CLI (claude)",
        "Live 模式已勾选 claude-code，但 PATH 中未找到 claude 可执行程序。",
        "请安装 Claude Code CLI 并确保 `claude --version` 可用。"
      )
    );
  }

  if (selectedHarnesses.includes("dsh") && !env.tools.dsh?.available) {
    checks.push(
      makeCheck(
        "error",
        "environment",
        "DSH_CLI_MISSING",
        "未检测到 DeepSeek Harness (dsh)",
        "Live 模式已勾选 dsh，但未找到 dsh 可执行程序。",
        "请安装 @deepseek-ai/dsh 或在「环境与仓库」弹窗中指定 dsh 路径。"
      )
    );
  }

  if (selectedHarnesses.includes("codex") && !env.tools.codex?.available) {
    checks.push(
      makeCheck(
        "error",
        "environment",
        "CODEX_CLI_MISSING",
        "未检测到 OpenAI Codex CLI (codex)",
        "Live 模式已勾选 codex，但未找到 codex 可执行程序。",
        "请运行 `npm i -g @openai/codex` 安装 Codex CLI，或在「环境与仓库」弹窗中将 codex 命令设为 `npx` 或绝对路径。"
      )
    );
  }

  const needsJava = tasks.some(
    (t) =>
      t.mode !== "readonly_qa" &&
      t.mode !== "readonly_impact" &&
      (/java/i.test(String(t.stack || "")) || (t.verify_cmds || []).some((c) => String(c).includes("gradlew")))
  );
  if (needsJava && !env.tools.java?.available) {
    checks.push(
      makeCheck(
        "error",
        "environment",
        "JAVA_MISSING",
        "未检测到 Java 运行环境",
        "当前模板包含需要 Gradle/Java 验证的后端用例，但未检测到 JDK。",
        "请安装 JDK 21 并在「环境与仓库」中配置 JAVA_HOME。"
      )
    );
  }

  const needsFrontend = tasks.some(
    (t) =>
      t.mode !== "readonly_qa" &&
      t.mode !== "readonly_impact" &&
      (/vue|ts|typescript|js/i.test(String(t.stack || "")) ||
        (t.verify_cmds || []).some((c) => String(c).includes("pnpm")))
  );
  if (needsFrontend && !env.tools.pnpm?.available) {
    checks.push(
      makeCheck(
        "error",
        "environment",
        "PNPM_MISSING",
        "未检测到 pnpm",
        "当前模板包含需要 pnpm 验证的前端用例，但本机未安装 pnpm。"
      )
    );
  }

  if (!env.tools.docker?.available) {
    checks.push(
      makeCheck(
        "info",
        "cleanroom",
        "HOST_WORKTREE_NO_DOCKER_FIREWALL",
        "本机未启用 Docker 容器断网隔离（当前为 git worktree 宿主隔离模式）",
        "平台将通过独立外部 GRADLE_USER_HOME + CLI 工具黑名单 + 事件级反作弊门禁保障洁净室，但宿主 Bash 仍处于宿主机网络栈。",
        "如需操作系统级完全断网，后续可使用容器隔离模式或配置本机出口防火墙。"
      )
    );
  }

  // Inspect each unique repository referenced by the selected tasks
  const planOverride = repo_id ? { repo_id } : null;
  const repoCache = new Map();
  const missingCommits = [];

  for (const task of tasks) {
    const repo = resolveRepositoryForTask(task, cfg, planOverride);
    if (!repoCache.has(repo.id)) {
      const inspection = inspectGitRepository(repo.resolved_path, {
        hostPnpmVersion: env.tools.pnpm?.version
      });
      repoCache.set(repo.id, { repo, inspection });
      if (!inspection.ready) {
        checks.push(
          makeCheck(
            "error",
            "environment",
            "REPO_NOT_READY",
            `实验仓库 "${repo.name}" 未就绪`,
            `路径 ${repo.resolved_path} 不是有效的 Git 仓库（${inspection.error || "目录不存在"}）。`,
            "请打开右上角「环境与仓库」配置正确的本地 Git 仓库路径。"
          )
        );
      } else {
        if (inspection.pnpm_mismatch) {
          checks.push(
            makeCheck(
              "warn",
              "environment",
              "PNPM_VERSION_MISMATCH",
              `仓库 ${repo.name} pnpm 版本与本机存在主版本差异`,
              `仓库声明 ${inspection.package_manager}，本机 pnpm 为 ${env.tools.pnpm?.version}。`,
              "平台执行器已自动注入 pnpm_config_manage_package_manager_versions=false、COREPACK_ENABLE_STRICT=0 与 --pm-on-fail=ignore 以防验证脚本误炸；建议仍尽量对齐主版本。"
            )
          );
        }
        checks.push(
          makeCheck(
            "ok",
            "environment",
            "REPO_READY",
            `实验仓库 "${repo.name}" 已就绪`,
            `HEAD ${inspection.head} (${inspection.branch}) · Gradle 缓存已隔离到工作树外部，不会污染 git status。`
          )
        );
      }
    }

    const cached = repoCache.get(repo.id);
    if (cached?.inspection?.ready) {
      if (task.base_commit && !hasGitCommit(repo.resolved_path, task.base_commit)) {
        missingCommits.push(`${task.code} base_commit=${task.base_commit.slice(0, 10)}`);
      }
      if (
        task.mode !== "readonly_qa" &&
        task.mode !== "readonly_impact" &&
        task.merge_commit &&
        !hasGitCommit(repo.resolved_path, task.merge_commit)
      ) {
        missingCommits.push(`${task.code} merge_commit=${task.merge_commit.slice(0, 10)}`);
      }
    }
  }

  if (missingCommits.length > 0) {
    checks.push(
      makeCheck(
        "error",
        "environment",
        "GIT_COMMITS_MISSING",
        `实验仓库缺少 ${missingCommits.length} 个任务所需 Commit`,
        `缺少以下提交对象：${missingCommits.slice(0, 6).join("、")}${missingCommits.length > 6 ? " 等" : ""}。常见原因：浅克隆 (--depth 1) 或切换到了不匹配的实验仓库。`,
        "请对实验仓库执行 `git fetch --unshallow`（或确认计划选中的实验仓库与用例匹配）。"
      )
    );
  }

  return finalizePreflight(checks);
}

function finalizePreflight(checks) {
  const blockers = checks.filter((c) => c.severity === "error");
  const warnings = checks.filter((c) => c.severity === "warn");
  const infos = checks.filter((c) => c.severity === "info" || c.severity === "ok");
  return {
    ok: blockers.length === 0,
    checked_at: new Date().toISOString(),
    summary: {
      blockers: blockers.length,
      warnings: warnings.length,
      passed: infos.length
    },
    blockers,
    warnings,
    infos,
    checks
  };
}
