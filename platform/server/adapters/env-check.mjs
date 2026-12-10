import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const LOCAL_JDK21_HOME = path.join(os.homedir(), ".local", "jdks", "jdk-21", "Contents", "Home");
const HOMEBREW_JDK21_HOME = "/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home";
const HOMEBREW_JDK21_BIN = "/opt/homebrew/opt/openjdk@21/bin";
const INTEL_BREW_JDK21_HOME = "/usr/local/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home";

export function resolveJavaEnv(configuredJavaHome = "") {
  const candidates = [
    configuredJavaHome,
    process.env.JAVA_HOME,
    LOCAL_JDK21_HOME,
    HOMEBREW_JDK21_HOME,
    INTEL_BREW_JDK21_HOME,
    "/opt/homebrew/opt/openjdk@21",
    "/usr/local/opt/openjdk@21"
  ].filter(Boolean);

  for (const home of candidates) {
    const javaBin = path.join(home, "bin", "java");
    if (fs.existsSync(javaBin)) {
      return {
        JAVA_HOME: home,
        javaBin,
        PATH: `${path.join(home, "bin")}:${process.env.PATH || ""}`
      };
    }
  }
  if (fs.existsSync(path.join(HOMEBREW_JDK21_BIN, "java"))) {
    return {
      JAVA_HOME: HOMEBREW_JDK21_HOME,
      javaBin: path.join(HOMEBREW_JDK21_BIN, "java"),
      PATH: `${HOMEBREW_JDK21_BIN}:${process.env.PATH || ""}`
    };
  }
  return { JAVA_HOME: process.env.JAVA_HOME || "", javaBin: "java", PATH: process.env.PATH || "" };
}

function checkCmd(cmd, args = ["--version"], env = process.env) {
  try {
    const out = execFileSync(cmd, args, {
      encoding: "utf-8",
      timeout: 5000,
      env,
      stdio: ["ignore", "pipe", "pipe"]
    });
    const text = (out || "").trim();
    return { available: true, version: text.split("\n")[0].slice(0, 100) || "ok" };
  } catch (err) {
    const stderr = err?.stderr ? String(err.stderr).trim().split("\n")[0] : "";
    // `java -version` prints to stderr with exit code 0, caught only on non-zero exit
    return { available: false, version: stderr || "未安装或不在 PATH 中" };
  }
}

function checkJava(configuredJavaHome = "") {
  const jEnv = resolveJavaEnv(configuredJavaHome);
  try {
    const res = execFileSync(jEnv.javaBin, ["-version"], {
      encoding: "utf-8",
      timeout: 5000,
      env: { ...process.env, JAVA_HOME: jEnv.JAVA_HOME, PATH: jEnv.PATH },
      stdio: ["ignore", "pipe", "pipe"]
    });
    const line = (res || "").trim().split("\n")[0];
    return { available: true, version: line || jEnv.javaBin };
  } catch (err) {
    const stderr = err?.stderr ? String(err.stderr).trim().split("\n")[0] : "";
    if (err?.status === 0 && stderr) {
      return { available: true, version: stderr.slice(0, 100) };
    }
    if (/openjdk version|java version/i.test(stderr)) {
      return { available: true, version: stderr.slice(0, 100) };
    }
    return { available: false, version: stderr || "未安装 JDK 21" };
  }
}

function parseMajor(ver) {
  const m = String(ver || "").match(/(\d+)\./);
  return m ? Number(m[1]) : null;
}

function detectRepoPackageManager(repoPath) {
  const candidates = [
    path.join(repoPath, "package.json"),
    path.join(repoPath, "ui", "package.json")
  ];
  for (const pkgPath of candidates) {
    if (!fs.existsSync(pkgPath)) continue;
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
      if (pkg?.packageManager) {
        return {
          package_manager: String(pkg.packageManager),
          package_json: path.relative(repoPath, pkgPath) || "package.json"
        };
      }
    } catch {
      // ignore invalid package.json
    }
  }
  return { package_manager: null, package_json: null };
}

/**
 * Inspect a local git repository for benchmark readiness, optional base_commit existence,
 * and packageManager (e.g. pnpm) version compatibility with the host.
 */
export function inspectGitRepository(localPath, { baseCommit = "", hostPnpmVersion = "" } = {}) {
  const resolved = localPath ? path.resolve(localPath) : "";
  const ready = Boolean(resolved && fs.existsSync(path.join(resolved, ".git")));
  if (!ready) {
    return {
      path: localPath || "",
      resolved_path: resolved,
      ready: false,
      head: null,
      branch: null,
      dirty: false,
      remote_url: null,
      base_commit_ok: baseCommit ? false : null,
      package_manager: null,
      pnpm_mismatch: false,
      error: resolved ? `路径不存在或不是 git 仓库：${resolved}` : "未配置仓库路径"
    };
  }

  const runGit = (args) => {
    try {
      return execFileSync("git", ["-C", resolved, ...args], {
        encoding: "utf-8",
        timeout: 4000,
        stdio: ["ignore", "pipe", "pipe"]
      }).trim();
    } catch {
      return null;
    }
  };

  const head = runGit(["rev-parse", "--short", "HEAD"]) || "unknown";
  const branch = runGit(["rev-parse", "--abbrev-ref", "HEAD"]) || "detached";
  const remoteUrl = runGit(["config", "--get", "remote.origin.url"]);
  const statusOut = runGit(["status", "--porcelain"]);
  const dirty = Boolean(statusOut);

  let baseCommitOk = null;
  if (baseCommit) {
    baseCommitOk = runGit(["cat-file", "-e", `${baseCommit}^{commit}`]) !== null;
  }

  const pmInfo = detectRepoPackageManager(resolved);
  let pnpmMismatch = false;
  if (pmInfo.package_manager && /^pnpm@/i.test(pmInfo.package_manager) && hostPnpmVersion) {
    const expectedVer = pmInfo.package_manager.replace(/^pnpm@/i, "");
    const expectedMajor = parseMajor(expectedVer);
    const hostMajor = parseMajor(hostPnpmVersion);
    if (expectedMajor !== null && hostMajor !== null && expectedMajor !== hostMajor) {
      pnpmMismatch = true;
    }
  }

  return {
    path: localPath,
    resolved_path: resolved,
    ready: true,
    head,
    branch,
    dirty,
    remote_url: remoteUrl,
    base_commit_ok: baseCommitOk,
    package_manager: pmInfo.package_manager,
    package_json: pmInfo.package_json,
    pnpm_mismatch: pnpmMismatch,
    error: null
  };
}

function checkHarnessBinary(configuredBinary, fallbackCmd, npxPackage) {
  const bin = String(configuredBinary || fallbackCmd).trim() || fallbackCmd;
  if (bin === "npx") {
    const npxRes = checkCmd("npx", ["--version"]);
    return npxRes.available
      ? { available: true, version: `npx ${npxRes.version} (${npxPackage})` }
      : { available: false, version: "未找到 npx（无法按需拉起 CLI）" };
  }
  return checkCmd(bin, ["--version"]);
}

export function checkEnvironmentHealth(repoOrConfig, configuredJavaHome = "") {
  const isConfigObj = repoOrConfig && typeof repoOrConfig === "object";
  const harnessList = isConfigObj && Array.isArray(repoOrConfig.harnesses) ? repoOrConfig.harnesses : [];
  const dshBin = harnessList.find((h) => h.id === "dsh")?.binary || "dsh";
  const codexBin = harnessList.find((h) => h.id === "codex")?.binary || "codex";

  const claude = checkCmd("claude", ["--version"]);
  const dsh = checkHarnessBinary(dshBin, "dsh", "@deepseek-ai/dsh");
  const codex = checkHarnessBinary(codexBin, "codex", "@openai/codex");
  const node = checkCmd("node", ["-v"]);
  const pnpm = checkCmd("pnpm", ["-v"]);
  const docker = checkCmd("docker", ["--version"]);
  const javaHome = configuredJavaHome || (isConfigObj ? repoOrConfig.java_home || "" : "");
  const java = checkJava(javaHome);
  const git = checkCmd("git", ["--version"]);

  const hostPnpmVer = pnpm.available ? pnpm.version : "";
  const rootDir = path.resolve(import.meta.dirname, "..", "..", "..");
  const resolvePath = (p) => (p ? (path.isAbsolute(p) ? p : path.resolve(rootDir, p)) : "");

  const repoEntries =
    isConfigObj && Array.isArray(repoOrConfig.repositories) && repoOrConfig.repositories.length > 0
      ? repoOrConfig.repositories
      : [
          {
            id: "default",
            name: "default",
            local_path: isConfigObj ? repoOrConfig.repo_local_path || "" : String(repoOrConfig || ""),
            remote_url: "",
            stack: ""
          }
        ];

  const defaultRepoId = isConfigObj ? repoOrConfig.default_repo_id || repoEntries[0].id : repoEntries[0].id;
  const inspectedRepos = repoEntries.map((r) => {
    const resolved = resolvePath(r.local_path);
    const health = inspectGitRepository(resolved, { hostPnpmVersion: hostPnpmVer });
    return {
      ...r,
      ...health,
      path: r.local_path,
      is_default: r.id === defaultRepoId
    };
  });

  const activeRepo = inspectedRepos.find((r) => r.is_default) || inspectedRepos[0];

  const warnings = [];
  for (const repo of inspectedRepos) {
    if (repo.pnpm_mismatch) {
      warnings.push({
        code: "pnpm_version_mismatch",
        severity: "warn",
        repo_id: repo.id,
        message: `仓库 ${repo.name} 锁定 ${repo.package_manager}，宿主机当前 pnpm 为 v${hostPnpmVer}；平台执行器已自动注入 ignore/disable 版本校验环境变量，建议仍保持关注。`
      });
    }
  }
  if (!docker.available) {
    warnings.push({
      code: "no_docker_network_isolation",
      severity: "info",
      message: "未检测到 Docker CLI，Live 模式将在宿主机隔离 git worktree 中执行（无容器级 --network=none 隔离），请配合平台洁净室隔离与事件级反作弊门禁使用。"
    });
  }

  return {
    checked_at: new Date().toISOString(),
    tools: { claude, dsh, codex, node, pnpm, java, git, docker },
    repo: activeRepo,
    repositories: inspectedRepos,
    warnings
  };
}
