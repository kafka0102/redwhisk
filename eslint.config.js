import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import globals from "globals";
import tseslint from "typescript-eslint";

import noRawFormPrimitives from "./eslint-rules/no-raw-form-primitives.js";
import openHtmlInBrowserResult from "./eslint-rules/open-html-in-browser-result.js";
import requireUseSyncExternalStoreServerSnapshot from "./eslint-rules/require-use-sync-external-store-server-snapshot.js";

export default tseslint.config(
  {
    ignores: ["dist", "node_modules", "src-tauri/target"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2020,
      globals: {
        ...globals.browser,
      },
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
      local: {
        rules: {
          "no-raw-form-primitives": noRawFormPrimitives,
          "open-html-in-browser-result": openHtmlInBrowserResult,
          "require-use-sync-external-store-server-snapshot":
            requireUseSyncExternalStoreServerSnapshot,
        },
      },
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": "error",
      "local/no-raw-form-primitives": "error",
      "local/open-html-in-browser-result": "error",
      "local/require-use-sync-external-store-server-snapshot": "error",
      // 未使用变量交由 @typescript-eslint 版本统一处理，避免与基础规则重复报错
      "no-unused-vars": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
    },
  },
  {
    files: ["**/*.test.ts", "**/*.test.tsx"],
    rules: {
      "local/no-raw-form-primitives": "off",
      "local/open-html-in-browser-result": "off",
      "local/require-use-sync-external-store-server-snapshot": "off",
    },
  },
  {
    // UI primitive 实现层与 3 处既有存量自由文本 <input> 棘轮豁免；新增业务文件禁止绕过 @/components/ui。
    files: [
      "src/components/ui/**/*.{ts,tsx}",
      "src/features/code/code-search-filter-tags.tsx",
      "src/features/issues/issue-board-mode-bar.tsx",
      "src/features/settings/searchable-select.tsx",
    ],
    rules: {
      "local/no-raw-form-primitives": "off",
    },
  },
  {
    files: ["eslint-rules/**/*.test.js"],
    languageOptions: {
      globals: {
        describe: "readonly",
        expect: "readonly",
        it: "readonly",
      },
    },
  },
  {
    files: ["vite.config.ts", "vitest.config.ts"],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
  },
);
