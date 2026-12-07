import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DEFAULT_MEASUREMENT_TIMEOUT_MS = 20_000;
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
const TRANSIENT_CHROME_DISPLAY_LINK_RE =
  /CVDisplayLinkCreateWithCGDisplay failed/i;
const OUTPUT_PRE_RE = /<pre id="out"[^>]*>([\s\S]*?)<\/pre>/;

export interface ChromeMeasurementOptions {
  html: string;
  tempPrefix: string;
  fileName?: string;
  windowSize?: string;
  extraArgs?: readonly string[];
  timeoutMs?: number;
  label?: string;
  maxCodeSignRetries?: number;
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
 * 识别无头 Chrome 瞬态空测量输出：进程退出 0 但未刷出任何 DOM，或 macOS 触发 CVDisplayLink 失败。
 */
export function isTransientChromeEmptyMeasurement(
  stdout: string,
  stderr: string,
): boolean {
  return stdout.trim() === "" || TRANSIENT_CHROME_DISPLAY_LINK_RE.test(stderr);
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
 * 在临时 HTML 文件中运行无头 Chrome DOM 测量，仅对瞬态 `code_sign_clone` 启动失败做有界重试。
 */
export function runChromeMeasurement<T>(options: ChromeMeasurementOptions): T {
  const {
    html,
    tempPrefix,
    fileName = "measure.html",
    windowSize,
    extraArgs = [],
    timeoutMs = DEFAULT_MEASUREMENT_TIMEOUT_MS,
    label,
    maxCodeSignRetries = 1,
    spawn = spawnSync,
    resolveBinary = chromeBinary,
  } = options;

  const binary = resolveBinary();
  const directory = mkdtempSync(join(tmpdir(), tempPrefix));
  const filePath = join(directory, fileName);
  const args = [
    "--headless",
    "--disable-gpu",
    ...extraArgs,
    ...(windowSize !== undefined ? [`--window-size=${windowSize}`] : []),
    "--virtual-time-budget=3000",
    "--dump-dom",
    filePath,
  ];
  const subject = label === undefined ? "Chrome" : `Chrome ${label}`;

  try {
    writeFileSync(filePath, html);
    for (let attempt = 0; attempt <= maxCodeSignRetries; attempt += 1) {
      const result = spawn(binary, args, {
        encoding: "utf8",
        timeout: timeoutMs,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const stderr = result.stderr ?? "";

      if (result.error) {
        throw formatChromeError(
          `${subject} measurement failed: ${result.error.message}`,
          stderr,
        );
      }

      if (result.status !== 0) {
        if (
          isTransientChromeCodeSignCloneError(stderr) &&
          attempt < maxCodeSignRetries
        ) {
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
          attempt < maxCodeSignRetries
        ) {
          continue;
        }
        throw formatChromeError(
          `${subject} did not return measurements`,
          stderr,
        );
      }
      return JSON.parse(match[1]) as T;
    }
    throw new Error(`${subject} exhausted retries`);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
