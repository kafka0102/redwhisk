import { availableParallelism } from "node:os";
import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

function resolveDefaultMaxWorkers(): number {
  const rawOverride =
    process.env.VITEST_MAX_WORKERS ?? process.env.REDWHISK_VITEST_MAX_WORKERS;
  if (rawOverride !== undefined && rawOverride.trim() !== "") {
    const parsed = Number.parseInt(rawOverride, 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      return parsed;
    }
  }
  const hostParallelism = availableParallelism();
  // 本地门禁脚本会注入 CI=true，因此仅在真实 GitHub Actions runner 下放开满核并发。
  if (process.env.GITHUB_ACTIONS === "true") {
    return hostParallelism;
  }
  return Math.max(1, Math.min(2, Math.floor(hostParallelism / 2)));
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
    maxWorkers: resolveDefaultMaxWorkers(),
    // 禁止切回 vmThreads：Vitest 4.1.8 vmThreads 在全量 jsdom 套件下存在跨文件 DOM/定时器上下文泄漏与高负载静默早退退出 0 缺陷。
    pool: "forks",
    reporters: [!process.stdout.isTTY || process.env.CI ? "dot" : "default"],
    setupFiles: "./src/test/setup.ts",
    // 全量 280+ jsdom 测试文件满核并发时，多步 userEvent 回归用例易触及默认 5000ms 超时阈值。
    testTimeout: 15_000,
  },
});
