import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import globals from "globals";
import tseslint from "typescript-eslint";

import noRawFormPrimitives from "./eslint-rules/no-raw-form-primitives.js";
import noWaitforMockCallOnly from "./eslint-rules/no-waitfor-mock-call-only.js";
import openHtmlInBrowserResult from "./eslint-rules/open-html-in-browser-result.js";
import requireDialogPortal from "./eslint-rules/require-dialog-portal.js";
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
          "no-waitfor-mock-call-only": noWaitforMockCallOnly,
          "open-html-in-browser-result": openHtmlInBrowserResult,
          "require-dialog-portal": requireDialogPortal,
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
      "local/require-dialog-portal": "error",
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
      "local/require-dialog-portal": "off",
      "local/require-use-sync-external-store-server-snapshot": "off",
      "local/no-waitfor-mock-call-only": "error",
    },
  },
  {
    // 29 处既有测试文件存量 mock-call-only waitFor 紧邻负向断言棘轮豁免；新增测试文件严格拦截。
    files: [
      "src/app/app.test.tsx",
      "src/app/single-window/single-window-issues-view.test.tsx",
      "src/app/single-window/single-window-prs-view.test.tsx",
      "src/features/agents/agents-activity.test.tsx",
      "src/features/agents/composer/agent-composer.test.tsx",
      "src/features/agents/composer/use-agent-composer.test.tsx",
      "src/features/agents/message-stream/agent-markdown.test.tsx",
      "src/features/agents/session-create/agents-activity-create-flow.test.tsx",
      "src/features/agents/session-create/session-create-dialog.test.tsx",
      "src/features/agents/session-pane/agent-session-view.test.tsx",
      "src/features/agents/session-side-panel/session-issue-panel.test.tsx",
      "src/features/agents/session-workspace/session-workspace-tabs.test.tsx",
      "src/features/agents/single-window/single-window-draft-view.test.tsx",
      "src/features/app-update/use-update-status.test.ts",
      "src/features/changes/changes-branch-more-menu.test.tsx",
      "src/features/changes/merge-branch-dialog.test.tsx",
      "src/features/changes/use-code-workspace-diff.test.tsx",
      "src/features/changes/use-sync-changes-action.test.tsx",
      "src/features/code/code-activity.test.tsx",
      "src/features/issues/issue-detail/issue-create-source.test.tsx",
      "src/features/issues/issue-detail/issue-detail-by-status-source.test.tsx",
      "src/features/issues/issue-detail/issue-detail-host-card-loading.test.tsx",
      "src/features/issues/issue-detail/issue-timeline.test.tsx",
      "src/features/issues/issue-mirror-board.test.tsx",
      "src/features/issues/issue-run/issue-run-dialog.test.tsx",
      "src/features/issues/issues-activity.test.tsx",
      "src/features/settings/settings-issues-panel.test.tsx",
      "src/features/settings/unified-settings-panels-regression.test.tsx",
      "src/features/terminals/project-terminals-activity.test.tsx",
    ],
    rules: {
      "local/no-waitfor-mock-call-only": "off",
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
    // Base UI 封装组件与 10 处存量未迁移 Portal 的自定义弹窗棘轮豁免；新增或已迁入 createPortal 的业务弹窗须严格受检。
    files: [
      "src/components/ui/**/*.{ts,tsx}",
      "src/features/agents/message-stream/html-prototype-card.tsx",
      "src/features/agents/message-stream/message-image-lightbox.tsx",
      "src/features/issues/issue-detail/issue-summary-dialog.tsx",
      "src/features/issues/issue-form/issue-attachment-preview-dialog.tsx",
      "src/features/issues/issue-run/issue-run-dialog.tsx",
      "src/features/project/create-project-dialog.tsx",
      "src/features/settings/agent-profile-form.tsx",
      "src/features/settings/project-label-form.tsx",
      "src/features/settings/settings-skills-panel.tsx",
      "src/features/terminals/terminal-shortcut-commands-dialog.tsx",
    ],
    rules: {
      "local/require-dialog-portal": "off",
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
