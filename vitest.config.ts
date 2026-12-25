import { availableParallelism, loadavg } from "node:os";
import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";

export interface ResolveVitestMaxWorkersOptions {
  env?: NodeJS.ProcessEnv;
  hostParallelism?: number;
  load1m?: number;
}

export function resolveDefaultMaxWorkers(
  options: ResolveVitestMaxWorkersOptions = {},
): number {
  const env = options.env ?? process.env;
  const rawOverride = env.VITEST_MAX_WORKERS ?? env.REDWHISK_VITEST_MAX_WORKERS;
  if (rawOverride !== undefined && rawOverride.trim() !== "") {
    const parsed = Number.parseInt(rawOverride, 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      return parsed;
    }
  }
  const hostParallelism = options.hostParallelism ?? availableParallelism();
  // 本地门禁脚本会注入 CI=true，因此仅在真实 GitHub Actions runner 下放开满核并发。
  if (env.GITHUB_ACTIONS === "true") {
    return hostParallelism;
  }
  let load1m: number;
  if (options.load1m !== undefined) {
    load1m = options.load1m;
  } else {
    const rawLoad = env.REDWHISK_GATE_LOAD_1M?.trim() ?? "";
    const parsedLoad = rawLoad !== "" ? Number.parseFloat(rawLoad) : Number.NaN;
    load1m =
      Number.isFinite(parsedLoad) && parsedLoad >= 0
        ? parsedLoad
        : loadavg()[0];
  }
  if (Number.isFinite(load1m) && load1m >= hostParallelism * 1.5) {
    return 1;
  }
  return Math.max(1, Math.min(2, Math.floor(hostParallelism / 2)));
}

export function resolveDefaultTestTimeout(
  options: ResolveVitestMaxWorkersOptions = {},
): number {
  const env = options.env ?? process.env;
  const rawOverride =
    env.VITEST_TEST_TIMEOUT_MS ?? env.REDWHISK_VITEST_TEST_TIMEOUT_MS;
  if (rawOverride !== undefined && rawOverride.trim() !== "") {
    const parsed = Number.parseInt(rawOverride, 10);
    if (Number.isFinite(parsed) && parsed >= 1000) {
      return parsed;
    }
  }
  if (env.GITHUB_ACTIONS === "true") {
    return 15_000;
  }
  const hostParallelism = options.hostParallelism ?? availableParallelism();
  let load1m: number;
  if (options.load1m !== undefined) {
    load1m = options.load1m;
  } else {
    const rawLoad = env.REDWHISK_GATE_LOAD_1M?.trim() ?? "";
    const parsedLoad = rawLoad !== "" ? Number.parseFloat(rawLoad) : Number.NaN;
    load1m =
      Number.isFinite(parsedLoad) && parsedLoad >= 0
        ? parsedLoad
        : loadavg()[0];
  }
  if (Number.isFinite(load1m) && load1m >= hostParallelism * 2) {
    return 30_000;
  }
  if (Number.isFinite(load1m) && load1m >= hostParallelism) {
    return 22_500;
  }
  return 15_000;
}

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    // 单测无需运行 @tailwindcss/vite 全仓扫描（由 vite.config.ts 与 chrome-react-harness 独立负责），
    // 仅对断言 getComputedStyle 的共享样式表与 Quill 编辑器样式启用 CSS 解析，避免 jsdom 解析 Tailwind 规则产生噪音与额外开销。
    css: {
      include: [
        /src[\\/]shared[\\/]styles[\\/].+\.css$/,
        /quill[\\/]dist[\\/]quill\.snow\.css$/,
      ],
    },
    environment: "jsdom",
    // 真实浏览器测量测试须经 vitest.browser.config.ts（forks + 串行）执行；
    // 默认 jsdom 套件排除 *.browser.test.tsx，避免 vitest related / 裸 vitest run 误入导致多渲染器竞态。
    exclude: [...configDefaults.exclude, "**/*.browser.test.tsx"],
    maxWorkers: resolveDefaultMaxWorkers(),
    // 禁止切回 vmThreads：Vitest 4.1.8 vmThreads 在全量 jsdom 套件下存在跨文件 DOM/定时器上下文泄漏与高负载静默早退退出 0 缺陷。
    pool: "forks",
    reporters: [!process.stdout.isTTY || process.env.CI ? "dot" : "default"],
    setupFiles: "./src/test/setup.ts",
    // 全量 280+ jsdom 测试文件满核并发时，多步 userEvent 回归用例易触及默认 5000ms 超时阈值；高负载下按 load1m/CPU 自动放宽。
    testTimeout: resolveDefaultTestTimeout(),
  },
});
