import { availableParallelism } from "node:os";
import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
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
  return Math.max(1, Math.min(4, Math.floor(hostParallelism / 2)));
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    css: true,
    environment: "jsdom",
    maxWorkers: resolveDefaultMaxWorkers(),
    reporters: [!process.stdout.isTTY || process.env.CI ? "dot" : "default"],
    setupFiles: "./src/test/setup.ts",
    // 全量 280+ jsdom 测试文件满核并发时，多步 userEvent 回归用例易触及默认 5000ms 超时阈值。
    testTimeout: 15_000,
  },
});
