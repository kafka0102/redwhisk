import { mergeConfig } from "vite";
import { configDefaults, defineConfig } from "vitest/config";

import baseConfig from "./vitest.config";

const baseTestWithoutExclude = { ...baseConfig.test };
delete baseTestWithoutExclude.exclude;

export default mergeConfig(
  {
    ...baseConfig,
    test: baseTestWithoutExclude,
  },
  defineConfig({
    test: {
      pool: "forks",
      fileParallelism: false,
      testTimeout: 70_000,
      include: ["src/**/*.browser.test.tsx"],
      exclude: [...configDefaults.exclude],
    },
  }),
);
