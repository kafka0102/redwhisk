import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import {
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  isTransientChromeTimeoutError,
  resolveEffectiveChromeTimeoutMs,
  runChromeMeasurement,
  type ChromeMeasurementOptions,
} from "./chrome-measurement";

export { CHROME_MEASUREMENT_TEST_TIMEOUT_MS };
export const DEFAULT_CHROME_REACT_BUILD_TIMEOUT_MS = 150_000;
export const CHROME_REACT_BUILD_TIMEOUT_MS = resolveEffectiveChromeTimeoutMs(
  DEFAULT_CHROME_REACT_BUILD_TIMEOUT_MS,
);

/**
 * 识别 Vite 虚拟入口构建子进程的瞬态超时错误（`ETIMEDOUT`、`killed + SIGTERM` 或消息含 `timed out`）。
 */
export function isTransientChromeBuildTimeoutError(error: unknown): boolean {
  if (
    !(error instanceof Error) &&
    (typeof error !== "object" || error === null)
  ) {
    return false;
  }
  const err = error as NodeJS.ErrnoException & {
    killed?: boolean;
    signal?: string | null;
  };
  if (isTransientChromeTimeoutError(err)) {
    return true;
  }
  if (err.killed === true && err.signal === "SIGTERM") {
    return true;
  }
  return typeof err.message === "string" && /\btimed out\b/i.test(err.message);
}

const execFileAsync = promisify(execFile);

/**
 * esbuild 在 jsdom 测试环境中会因 `TextEncoder` 实例检查失败而无法运行，
 * 因此在独立 Node 子进程中调用 Vite + `@vitejs/plugin-react` + `@tailwindcss/vite` 打包成单文件 IIFE。
 */
const VITE_BUILD_SCRIPT = `
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { build } from "vite";

const files = new Map(JSON.parse(process.env.HARNESS_FILES));
const exactStubs = new Map(JSON.parse(process.env.HARNESS_EXACT_STUBS));
const suffixStubs = JSON.parse(process.env.HARNESS_SUFFIX_STUBS);
const harnessEntry = process.env.HARNESS_ENTRY;
const outDir = process.env.HARNESS_OUT_DIR;
const root = process.cwd();

const plugin = {
  name: "chrome-react-harness",
  enforce: "pre",
  resolveId(source) {
    if (files.has(source)) return source;
    if (exactStubs.has(source)) return exactStubs.get(source);
    for (const [suffix, target] of suffixStubs) {
      if (source.endsWith(suffix)) return target;
    }
    return null;
  },
  load(id) {
    return files.get(id) ?? null;
  },
};

const result = await build({
  configFile: false,
  root,
  mode: "production",
  logLevel: "silent",
  plugins: [react(), tailwindcss(), plugin],
  resolve: { alias: { "@": join(root, "src") } },
  build: {
    write: false,
    minify: false,
    cssCodeSplit: false,
    reportCompressedSize: false,
    rollupOptions: {
      input: harnessEntry,
      output: { format: "iife", inlineDynamicImports: true },
    },
  },
});

const outputs = (Array.isArray(result) ? result : [result]).flatMap((item) =>
  "output" in item ? item.output : [],
);
let js = "";
let css = "";
for (const item of outputs) {
  if (item.type === "chunk") js += item.code;
  else if (item.fileName.endsWith(".css")) css += String(item.source);
}
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "harness.js"), js);
writeFileSync(join(outDir, "harness.css"), css);
`;

export interface ChromeReactAssets {
  js: string;
  css: string;
}

export interface BuildChromeReactAssetsOptions {
  /** 虚拟入口模块源码。 */
  entrySource: string;
  /** 虚拟入口路径（相对仓库根或绝对路径），默认 `src/__chrome-react-harness__.jsx`。 */
  entryPath?: string;
  /** 模块桩：精确模块名或以 `/` 开头的路径后缀 -> 桩模块源码。 */
  moduleStubs?: Record<string, string>;
  /** 仓库根目录，默认 `process.cwd()`。 */
  rootDir?: string;
  /** 临时构建输出目录前缀。 */
  tempPrefix?: string;
  /** 子进程 Vite 构建超时（毫秒）。 */
  buildTimeoutMs?: number;
  /** 构建遇到瞬态超时时的最大重试次数，默认 `1`。 */
  maxBuildTimeoutRetries?: number;
  /** 可选注入命令执行器（单测替身用）。 */
  execBuild?: (
    command: string,
    args: readonly string[],
    options: {
      cwd: string;
      encoding: "utf8";
      timeout: number;
      env: NodeJS.ProcessEnv;
    },
  ) => Promise<unknown>;
}

export interface RunChromeReactMeasurementOptions extends Omit<
  ChromeMeasurementOptions,
  "html"
> {
  /** 预构建产物（适合多场景共享同份 bundle）。 */
  assets?: ChromeReactAssets;
  /** 未传 `assets` 时现场构建 React + Tailwind 虚拟入口。 */
  build?: BuildChromeReactAssetsOptions;
  /** 挂载入口前执行的初始化脚本（如注入 `window.__SCENARIO__`）。 */
  beforeScript?: string;
  /** 追加在打包 CSS 之后的样式。 */
  extraCss?: string;
  /** 可选注入 Chrome 测量函数（单测替身用）。 */
  runMeasurement?: typeof runChromeMeasurement;
}

/**
 * 异步子进程调用 Vite 打包虚拟 React 入口与 Tailwind CSS，结束后清理临时目录。
 */
export async function buildChromeReactAssets(
  options: BuildChromeReactAssetsOptions,
): Promise<ChromeReactAssets> {
  const {
    entrySource,
    entryPath = "src/__chrome-react-harness__.jsx",
    moduleStubs = {},
    rootDir = process.cwd(),
    tempPrefix = "redwhisk-chrome-react-build-",
    buildTimeoutMs,
    maxBuildTimeoutRetries = 1,
    execBuild = execFileAsync,
  } = options;

  const effectiveTimeoutMs =
    buildTimeoutMs !== undefined
      ? resolveEffectiveChromeTimeoutMs(buildTimeoutMs)
      : CHROME_REACT_BUILD_TIMEOUT_MS;

  const entryFile = resolve(rootDir, entryPath);
  const files: Array<[string, string]> = [[entryFile, entrySource]];
  const exactStubs: Array<[string, string]> = [];
  const suffixStubs: Array<[string, string]> = [];

  Object.entries(moduleStubs).forEach(([matcher, code], index) => {
    const stubId = resolve(
      rootDir,
      `src/__chrome-react-stub-${String(index)}__.js`,
    );
    files.push([stubId, code]);
    if (matcher.startsWith("/")) {
      suffixStubs.push([matcher, stubId]);
    } else {
      exactStubs.push([matcher, stubId]);
    }
  });

  let timeoutRetries = 0;
  for (;;) {
    const outDir = mkdtempSync(join(tmpdir(), tempPrefix));
    try {
      await execBuild(
        process.execPath,
        ["--input-type=module", "-e", VITE_BUILD_SCRIPT],
        {
          cwd: rootDir,
          encoding: "utf8",
          timeout: effectiveTimeoutMs,
          env: {
            ...process.env,
            HARNESS_FILES: JSON.stringify(files),
            HARNESS_EXACT_STUBS: JSON.stringify(exactStubs),
            HARNESS_SUFFIX_STUBS: JSON.stringify(suffixStubs),
            HARNESS_ENTRY: entryFile,
            HARNESS_OUT_DIR: outDir,
          },
        },
      );
      const js = readFileSync(join(outDir, "harness.js"), "utf8");
      const css = readFileSync(join(outDir, "harness.css"), "utf8");
      if (js === "" || css === "") {
        throw new Error("Chrome React harness build produced empty assets");
      }
      return { js, css };
    } catch (error) {
      if (
        isTransientChromeBuildTimeoutError(error) &&
        timeoutRetries < maxBuildTimeoutRetries
      ) {
        timeoutRetries += 1;
        continue;
      }
      throw error;
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }
}

/**
 * 在无头 Chrome 中挂载真实 React + Portal + Tailwind 产物并读取 `#out` 测量 JSON。
 */
export async function runChromeReactMeasurement<T>(
  options: RunChromeReactMeasurementOptions,
): Promise<T> {
  const {
    assets: providedAssets,
    build,
    beforeScript,
    extraCss = "",
    runMeasurement = runChromeMeasurement,
    ...chromeOptions
  } = options;

  const assets =
    providedAssets ??
    (build !== undefined ? await buildChromeReactAssets(build) : undefined);
  if (assets === undefined) {
    throw new Error(
      "runChromeReactMeasurement requires either `assets` or `build`",
    );
  }

  const safeExtraCss = extraCss.replace(/<\/style/gi, "<\\/style");
  const preScriptTag =
    beforeScript !== undefined && beforeScript !== ""
      ? `<script>${beforeScript.replace(/<\/script/gi, "<\\/script")}</script>\n`
      : "";

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<link rel="stylesheet" href="./harness.css" />
<style>
*, *::before, *::after { animation: none !important; transition: none !important; }
${safeExtraCss}
</style>
</head>
<body>
<div id="root"></div>
<pre id="out"></pre>
${preScriptTag}<script src="./harness.js"></script>
</body>
</html>`;

  return runMeasurement<T>({
    ...chromeOptions,
    html,
    extraFiles: {
      "harness.css": assets.css,
      "harness.js": assets.js,
    },
  });
}

/**
 * 供交互式浏览器 harness 嵌入使用的标准诊断等待片段：
 * 优先捕捉 `[data-testid="react-crash"]`，超时时转储可见按钮摘要与运行时错误。
 */
export const CHROME_REACT_DIAGNOSTIC_HELPERS = `
async function waitForWithDiagnostics(read, label, options) {
  const maxAttempts = (options && options.maxAttempts) || 60;
  const intervalMs = (options && options.intervalMs) || 25;
  const runtimeErrors = (options && options.runtimeErrors) || [];
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const crash = document.querySelector('[data-testid="react-crash"]');
    if (crash) {
      throw new Error("React crashed before " + label + ": " + crash.textContent);
    }
    const value = read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  const visibleButtons = Array.from(document.querySelectorAll("button"))
    .filter((btn) => btn.offsetParent !== null)
    .slice(0, 12)
    .map((btn) => btn.getAttribute("aria-label") || btn.textContent?.trim() || "(unnamed)");
  throw new Error(
    "timeout waiting for " +
      label +
      " | errors=" +
      runtimeErrors.join("; ") +
      " | visibleButtons=" +
      JSON.stringify(visibleButtons),
  );
}
`.trim();
