import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const DEFAULT_CHROME_MEASUREMENT_TIMEOUT_MS = 30_000;
export const DEFAULT_CHROME_MEASUREMENT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
export const CHROME_MEASUREMENT_TEST_TIMEOUT_MS = 70_000;
const CHROME_CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
] as const;

const TRANSIENT_CHROME_CODE_SIGN_RE =
  /com\.google\.Chrome\.code_sign_clone|Google Chrome Framework.*no such file/i;
const TRANSIENT_CHROME_TEARDOWN_WATCHDOG_RE = /Teardown watchdog expired/i;
const TRANSIENT_CHROME_DISPLAY_LINK_RE =
  /CVDisplayLinkCreateWithCGDisplay failed/i;
const EMPTY_OUT_PRE_RE = /<pre id="out"[^>]*>\s*<\/pre>/;
const FATAL_JS_ERROR_RE =
  /\b(?:Uncaught|SyntaxError|ReferenceError|TypeError)\b/;
const OUTPUT_PRE_RE = /<pre id="out"[^>]*>([\s\S]*?)<\/pre>/;

export interface ChromeMeasurementOptions {
  html: string;
  tempPrefix: string;
  fileName?: string;
  extraFiles?: Readonly<Record<string, string>>;
  windowSize?: string;
  extraArgs?: readonly string[];
  timeoutMs?: number;
  label?: string;
  maxCodeSignRetries?: number;
  maxTimeoutRetries?: number;
  spawn?: typeof spawnSync;
  resolveBinary?: () => string;
}

/**
 * 识别 macOS Chrome 更新或并发拉起时的瞬态 `code_sign_clone` 动态库克隆竞态错误。
 */
export function isTransientChromeCodeSignCloneError(stderr: string): boolean {
  return TRANSIENT_CHROME_CODE_SIGN_RE.test(stderr);
}

/**
 * 识别 macOS 无头 Chrome 退出清理阶段偶发的 `Teardown watchdog expired` 瞬态异常。
 */
export function isTransientChromeTeardownWatchdogError(
  stderr: string,
): boolean {
  return TRANSIENT_CHROME_TEARDOWN_WATCHDOG_RE.test(stderr);
}

/**
 * 识别无头 Chrome 瞬态空测量输出：进程退出 0 但未刷出任何 DOM、macOS 触发 CVDisplayLink 失败，或渲染脚本未出错却输出了空的 `#out` 占位节点。
 */
export function isTransientChromeEmptyMeasurement(
  stdout: string,
  stderr: string,
): boolean {
  if (stdout.trim() === "" || TRANSIENT_CHROME_DISPLAY_LINK_RE.test(stderr)) {
    return true;
  }
  return EMPTY_OUT_PRE_RE.test(stdout) && !FATAL_JS_ERROR_RE.test(stderr);
}

/**
 * 识别 Chrome 启动或渲染时的瞬态 `ETIMEDOUT` 子进程超时错误。
 */
export function isTransientChromeTimeoutError(
  error: NodeJS.ErrnoException,
): boolean {
  return error.code === "ETIMEDOUT" || /\bETIMEDOUT\b/i.test(error.message);
}

/**
 * 读取 `CHROME_MEASUREMENT_TIMEOUT_SCALE`（夹逼在 `[1, 4]`）计算高负载下的有效超时毫秒数。
 */
export function resolveEffectiveChromeTimeoutMs(
  baseTimeoutMs: number,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.CHROME_MEASUREMENT_TIMEOUT_SCALE?.trim();
  if (raw === undefined || raw === "") {
    return baseTimeoutMs;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 1) {
    return baseTimeoutMs;
  }
  return Math.round(baseTimeoutMs * Math.min(parsed, 4));
}

/**
 * 解析本机 Chrome/Chromium 可执行路径，优先读取 `CHROME_PATH`。
 */
export function chromeBinary(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.CHROME_PATH;
  if (fromEnv !== undefined && fromEnv !== "" && existsSync(fromEnv)) {
    return fromEnv;
  }
  const found = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
  if (found === undefined) {
    throw new Error(
      "Chrome not found. Set CHROME_PATH to run browser measurements.",
    );
  }
  return found;
}

function formatChromeError(message: string, stderr: string): Error {
  const detail = stderr.trim();
  return new Error(detail === "" ? message : `${message}\n${detail}`);
}

/**
 * 在临时 HTML 文件中运行无头 Chrome DOM 测量，使用隔离 profile 目录并对瞬态 `code_sign_clone`、`Teardown watchdog expired`、空测量输出/`CVDisplayLink` 与 `ETIMEDOUT` 做有界重试。
 */
export function runChromeMeasurement<T>(options: ChromeMeasurementOptions): T {
  const {
    html,
    tempPrefix,
    fileName = "measure.html",
    extraFiles,
    windowSize,
    extraArgs = [],
    timeoutMs = DEFAULT_CHROME_MEASUREMENT_TIMEOUT_MS,
    label,
    maxCodeSignRetries = 1,
    maxTimeoutRetries = 1,
    spawn = spawnSync,
    resolveBinary = chromeBinary,
  } = options;

  const binary = resolveBinary();
  const directory = mkdtempSync(join(tmpdir(), tempPrefix));
  const filePath = join(directory, fileName);
  const subject = label === undefined ? "Chrome" : `Chrome ${label}`;

  try {
    writeFileSync(filePath, html);
    if (extraFiles !== undefined) {
      for (const [name, content] of Object.entries(extraFiles)) {
        writeFileSync(join(directory, name), content);
      }
    }
    let codeSignRetries = 0;
    let emptyRetries = 0;
    let timeoutRetries = 0;
    for (let attempt = 0; ; attempt += 1) {
      const profileDir = join(directory, `chrome-profile-${String(attempt)}`);
      const args = [
        "--headless",
        "--disable-gpu",
        `--user-data-dir=${profileDir}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-background-networking",
        ...extraArgs,
        ...(windowSize !== undefined ? [`--window-size=${windowSize}`] : []),
        "--virtual-time-budget=3000",
        "--dump-dom",
        filePath,
      ];
      const result = spawn(binary, args, {
        encoding: "utf8",
        timeout: resolveEffectiveChromeTimeoutMs(timeoutMs),
        maxBuffer: DEFAULT_CHROME_MEASUREMENT_MAX_BUFFER_BYTES,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const stderr = result.stderr ?? "";

      if (result.error) {
        if (
          isTransientChromeTimeoutError(result.error) &&
          timeoutRetries < maxTimeoutRetries
        ) {
          timeoutRetries += 1;
          continue;
        }
        throw formatChromeError(
          `${subject} measurement failed: ${result.error.message}`,
          stderr,
        );
      }

      if (result.status !== 0) {
        if (
          (isTransientChromeCodeSignCloneError(stderr) ||
            isTransientChromeTeardownWatchdogError(stderr)) &&
          codeSignRetries < maxCodeSignRetries
        ) {
          codeSignRetries += 1;
          continue;
        }
        throw formatChromeError(
          `${subject} exited ${String(result.status)}`,
          stderr,
        );
      }

      const stdout = result.stdout ?? "";
      const match = stdout.match(OUTPUT_PRE_RE);
      if (match?.[1] === undefined || match[1] === "") {
        if (
          isTransientChromeEmptyMeasurement(stdout, stderr) &&
          emptyRetries < maxCodeSignRetries
        ) {
          emptyRetries += 1;
          continue;
        }
        throw formatChromeError(
          `${subject} did not return measurements`,
          stderr,
        );
      }
      return JSON.parse(match[1]) as T;
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
