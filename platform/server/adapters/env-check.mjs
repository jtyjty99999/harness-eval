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

export function checkEnvironmentHealth(repoLocalPath, configuredJavaHome = "") {
  const claude = checkCmd("claude", ["--version"]);
  const dsh = checkCmd("dsh", ["--version"]);
  const node = checkCmd("node", ["-v"]);
  const pnpm = checkCmd("pnpm", ["-v"]);
  const java = checkJava(configuredJavaHome);
  const git = checkCmd("git", ["--version"]);

  const repoExists = Boolean(repoLocalPath && fs.existsSync(path.join(repoLocalPath, ".git")));
  let repoHead = null;
  if (repoExists) {
    try {
      repoHead = execFileSync("git", ["-C", repoLocalPath, "rev-parse", "--short", "HEAD"], {
        encoding: "utf-8",
        timeout: 3000
      }).trim();
    } catch {
      repoHead = "unknown";
    }
  }

  return {
    checked_at: new Date().toISOString(),
    tools: { claude, dsh, node, pnpm, java, git },
    repo: {
      path: repoLocalPath,
      ready: repoExists,
      head: repoHead
    }
  };
}
