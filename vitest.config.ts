import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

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
    reporters: [!process.stdout.isTTY || process.env.CI ? "dot" : "default"],
    setupFiles: "./src/test/setup.ts",
    // 全量 280+ jsdom 测试文件满核并发时，多步 userEvent 回归用例易触及默认 5000ms 超时阈值。
    testTimeout: 15_000,
  },
});
