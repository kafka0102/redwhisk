import { mergeConfig } from "vite";
import { defineConfig } from "vitest/config";

import baseConfig from "./vitest.config";

export default mergeConfig(
  baseConfig,
  defineConfig({
    test: {
      pool: "forks",
      fileParallelism: false,
      testTimeout: 70_000,
      include: ["src/**/*.browser.test.tsx"],
    },
  }),
);
