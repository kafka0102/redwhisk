import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import globals from "globals";
import tseslint from "typescript-eslint";

import noBareAllDialogRole from "./eslint-rules/no-bare-all-dialog-role.js";
import noDirectTauriEventListen from "./eslint-rules/no-direct-tauri-event-listen.js";
import noDirectWindowFocusListener from "./eslint-rules/no-direct-window-focus-listener.js";
import noRawFormPrimitives from "./eslint-rules/no-raw-form-primitives.js";
import noRawIssueStatusJsx from "./eslint-rules/no-raw-issue-status-jsx.js";
import noRawSetInterval from "./eslint-rules/no-raw-set-interval.js";
import noRawTerminalIssueStatus from "./eslint-rules/no-raw-terminal-issue-status.js";
import noRefWriteInStateUpdater from "./eslint-rules/no-ref-write-in-state-updater.js";
import noUnboundedGridFr from "./eslint-rules/no-unbounded-grid-fr.js";
import noUnknownNegativeI18nText from "./eslint-rules/no-unknown-negative-i18n-text.js";
import noUnguardedDecodeUriComponent from "./eslint-rules/no-unguarded-decode-uri-component.js";
import noWaitforMockCallOnly from "./eslint-rules/no-waitfor-mock-call-only.js";
import openHtmlInBrowserResult from "./eslint-rules/open-html-in-browser-result.js";
import requireDialogPortal from "./eslint-rules/require-dialog-portal.js";
import requireTruncateShrinkChain from "./eslint-rules/require-truncate-shrink-chain.js";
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
          "no-bare-all-dialog-role": noBareAllDialogRole,
          "no-direct-tauri-event-listen": noDirectTauriEventListen,
          "no-direct-window-focus-listener": noDirectWindowFocusListener,
          "no-raw-form-primitives": noRawFormPrimitives,
          "no-raw-issue-status-jsx": noRawIssueStatusJsx,
          "no-raw-set-interval": noRawSetInterval,
          "no-raw-terminal-issue-status": noRawTerminalIssueStatus,
          "no-ref-write-in-state-updater": noRefWriteInStateUpdater,
          "no-unbounded-grid-fr": noUnboundedGridFr,
          "no-unknown-negative-i18n-text": noUnknownNegativeI18nText,
          "no-unguarded-decode-uri-component": noUnguardedDecodeUriComponent,
          "no-waitfor-mock-call-only": noWaitforMockCallOnly,
          "open-html-in-browser-result": openHtmlInBrowserResult,
          "require-dialog-portal": requireDialogPortal,
          "require-truncate-shrink-chain": requireTruncateShrinkChain,
          "require-use-sync-external-store-server-snapshot":
            requireUseSyncExternalStoreServerSnapshot,
        },
      },
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": "error",
      "local/no-direct-tauri-event-listen": "error",
      "local/no-direct-window-focus-listener": "error",
      "local/no-raw-form-primitives": "error",
      "local/no-raw-issue-status-jsx": "error",
      "local/no-raw-set-interval": "error",
      "local/no-raw-terminal-issue-status": "error",
      "local/no-ref-write-in-state-updater": "error",
      "local/no-unbounded-grid-fr": "error",
      "local/no-unguarded-decode-uri-component": "error",
      "local/open-html-in-browser-result": "error",
      "local/require-dialog-portal": "error",
      "local/require-truncate-shrink-chain": "error",
      "local/require-use-sync-external-store-server-snapshot": "error",
      "@typescript-eslint/no-non-null-assertion": "error",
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
      "local/no-direct-tauri-event-listen": "off",
      "local/no-direct-window-focus-listener": "off",
      "local/no-raw-form-primitives": "off",
      "local/no-raw-issue-status-jsx": "off",
      "local/no-raw-set-interval": "off",
      "local/no-raw-terminal-issue-status": "off",
      "local/no-ref-write-in-state-updater": "off",
      "local/no-unbounded-grid-fr": "off",
      "local/no-unguarded-decode-uri-component": "off",
      "local/open-html-in-browser-result": "off",
      "local/require-dialog-portal": "off",
      "local/require-truncate-shrink-chain": "off",
      "local/require-use-sync-external-store-server-snapshot": "off",
      "@typescript-eslint/no-non-null-assertion": "off",
      "local/no-bare-all-dialog-role": "error",
      "local/no-unknown-negative-i18n-text": "error",
      "local/no-waitfor-mock-call-only": "error",
    },
  },
  {
    name: "ratchet/local/no-bare-all-dialog-role",
    // 3 处既有测试文件存量裸 *AllByRole("dialog") 棘轮豁免；新增测试文件严格拦截。
    files: [
      "src/features/changes/checkout-branch-dialog.test.tsx",
      "src/features/changes/merge-branch-dialog.test.tsx",
      "src/features/code/code-activity.test.tsx",
    ],
    rules: {
      "local/no-bare-all-dialog-role": "off",
    },
  },
  {
    name: "ratchet/local/no-waitfor-mock-call-only",
    // 21 处既有测试文件存量 mock-call-only waitFor 紧邻负向断言棘轮豁免；新增测试文件严格拦截。
    files: [
      "src/app/single-window/single-window-issues-view.test.tsx",
      "src/features/agents/composer/agent-composer.test.tsx",
      "src/features/agents/composer/use-agent-composer.test.tsx",
      "src/features/agents/message-stream/agent-markdown.test.tsx",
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
      "src/features/issues/issue-run/issue-run-dialog.test.tsx",
      "src/features/issues/issues-activity.test.tsx",
      "src/features/settings/settings-issues-panel.test.tsx",
      "src/features/terminals/project-terminals-activity.test.tsx",
      "src/features/issues/issue-mirror-board.test.tsx",
    ],
    rules: {
      "local/no-waitfor-mock-call-only": "off",
    },
  },
  {
    name: "ratchet/local/no-unknown-negative-i18n-text",
    // 19 处既有测试文件存量负向中文断言棘轮豁免（旧 UI 文案改版/移除后未清理）；新增测试文件严格拦截。
    files: [
      "src/app/app.test.tsx",
      "src/app/single-window/single-window-issues-view.test.tsx",
      "src/app/single-window/single-window-sidebar.test.tsx",
      "src/app/single-window/single-window-terminals-batch-actions.test.tsx",
      "src/app/single-window/single-window-terminals-host.test.tsx",
      "src/app/single-window/single-window-workbench-app.test.tsx",
      "src/features/agents/composer/agent-model-picker.test.tsx",
      "src/features/agents/session-side-panel/session-issue-panel.test.tsx",
      "src/features/agents/session-side-panel/session-subagent-panel.test.tsx",
      "src/features/agents/single-window/single-window-draft-view.test.tsx",
      "src/features/issues/change-request-detail.test.tsx",
      "src/features/issues/issue-detail/issue-create-source.test.tsx",
      "src/features/issues/issues-activity.test.tsx",
      "src/features/issues/issues-backlog-detail-routing.test.tsx",
      "src/features/settings/unified-settings-general-panel.test.tsx",
      "src/features/studio/studio-activity.test.tsx",
      "src/features/studio/studio-labels-panel.test.tsx",
      "src/features/terminals/project-terminals-batch-actions.test.tsx",
      "src/features/terminals/project-terminals-workspace-layout.test.tsx",
    ],
    rules: {
      "local/no-unknown-negative-i18n-text": "off",
    },
  },
  {
    // UI primitive 实现层永久允许使用原生表单元素。
    files: ["src/components/ui/**/*.{ts,tsx}"],
    rules: {
      "local/no-raw-form-primitives": "off",
    },
  },
  {
    name: "ratchet/local/no-raw-form-primitives",
    // 1 处既有存量自由文本 <input> 棘轮豁免；新增业务文件禁止绕过 @/components/ui。
    files: ["src/features/code/code-search-filter-tags.tsx"],
    rules: {
      "local/no-raw-form-primitives": "off",
    },
  },
  {
    // Base UI 封装组件永久允许自主管理弹窗挂载。
    files: ["src/components/ui/**/*.{ts,tsx}"],
    rules: {
      "local/require-dialog-portal": "off",
    },
  },
  {
    name: "ratchet/local/require-dialog-portal",
    // 6 处存量未迁移 Portal 的自定义弹窗棘轮豁免；新增或已迁入 createPortal 的业务弹窗须严格受检。
    files: [
      "src/features/agents/message-stream/html-prototype-card.tsx",
      "src/features/agents/message-stream/message-image-lightbox.tsx",
      "src/features/issues/issue-detail/issue-summary-dialog.tsx",
      "src/features/issues/issue-form/issue-attachment-preview-dialog.tsx",
      "src/features/project/create-project-dialog.tsx",
      "src/features/terminals/terminal-shortcut-commands-dialog.tsx",
    ],
    rules: {
      "local/require-dialog-portal": "off",
    },
  },
  {
    // 终态 helper 定义源与确属 completed 独占（独立归档/TUI 归档正文/PR 合并提醒）的 4 处文件显式豁免；其余业务代码须覆盖 cancelled 或改用 isTerminalIssueStatus。
    files: [
      "src/shared/issues/issue-stages.ts",
      "src/features/agents/agent-session-completed.ts",
      "src/features/agents/session-pane/session-workspace-pane.tsx",
      "src/features/issues/issue-detail/issue-detail-side-cards.tsx",
    ],
    rules: {
      "local/no-raw-terminal-issue-status": "off",
    },
  },
  {
    name: "ratchet/local/no-unbounded-grid-fr",
    // 2 处既有存量 grid-cols-[auto_1fr] 棘轮豁免；新增业务文件禁止在 grid-cols-[...] 裸写 *fr。
    files: [
      "src/features/agents/session-pane/standalone-worktree-complete-dialog.tsx",
      "src/features/issues/issue-completion/issue-completion-closeout-dialog.tsx",
    ],
    rules: {
      "local/no-unbounded-grid-fr": "off",
    },
  },
  {
    name: "ratchet/@typescript-eslint/no-non-null-assertion",
    // 19 处既有存量非空断言棘轮豁免；新增与未豁免生产文件禁止使用 `!` 非空断言。
    files: [
      "src/app/single-window/single-window-terminals-host-model.ts",
      "src/features/agents/message-stream/use-agent-message-stream.ts",
      "src/features/issues/issue-run/issue-run-dialog.tsx",
      "src/features/issues/issue-run/issue-run-submit.ts",
      "src/features/issues/issue-run/launch-workflow-panel.tsx",
      "src/features/issues/issue-run/smart-launch-model.ts",
      "src/features/issues/issue-run/use-issue-run-dialog-state.ts",
      "src/features/settings/about-panel.tsx",
      "src/features/studio/agents/studio-agent-delete-dialog.tsx",
      "src/features/studio/teams/studio-team-delete-dialog.tsx",
      "src/features/studio/teams/studio-team-member-editor.tsx",
      "src/features/studio/teams/studio-teams-panel.tsx",
      "src/features/studio/teams/use-studio-teams.ts",
      "src/features/studio/teams/use-team-member-draft.ts",
      "src/features/studio/workflows/studio-workflow-node-primitive-fields.tsx",
      "src/features/studio/workflows/studio-workflows-panel.tsx",
      "src/features/studio/workflows/use-studio-workflows.ts",
      "src/features/studio/workflows/use-workflow-node-draft.ts",
      "src/shared/agent-skills/saved-agent-skill-display.ts",
    ],
    rules: {
      "@typescript-eslint/no-non-null-assertion": "off",
    },
  },
  {
    // 底层共享事件总线实现豁免；其余业务模块须走 subscribeTauriEvent / useTauriEvent。
    files: ["src/shared/tauri-event/shared-tauri-event-bus.ts"],
    rules: {
      "local/no-direct-tauri-event-listen": "off",
    },
  },
  {
    // 共享窗口焦点底座实现豁免；其余业务模块 UI/注意力/返回滚动须走 useAppWindowFocus()，后台轮询/计时门控须走 useWindowFocus()。
    files: [
      "src/shared/window/use-window-focus.ts",
      "src/shared/window/use-app-window-focus.ts",
    ],
    rules: {
      "local/no-direct-window-focus-listener": "off",
    },
  },
  {
    // 条件轮询底层封装永久允许使用 setInterval。
    files: ["src/shared/workspace/use-conditional-polling.ts"],
    rules: {
      "local/no-raw-set-interval": "off",
    },
  },
  {
    name: "ratchet/local/no-raw-set-interval",
    // 4 处存量 setInterval 棘轮豁免；新增或已迁移至 useConditionalPolling 的文件须从本表移除。
    files: [
      "src/features/changes/use-changes-auto-refresh.ts",
      "src/features/code/use-code-workspace-file-tree.ts",
      "src/features/issues/use-change-request-detail.ts",
      "src/features/terminals/terminal-status-poll.ts",
    ],
    rules: {
      "local/no-raw-set-interval": "off",
    },
  },
  {
    name: "ratchet/local/no-ref-write-in-state-updater",
    // 3 处存量 setState updater 内写 *.current 棘轮豁免；新增文件严格拦截，迁移后须从本表移除。
    files: [
      "src/app/single-window/use-single-window-workbench.ts",
      "src/features/code/use-code-file-tree-path-actions.ts",
      "src/features/issues/issue-run/use-run-agent-model.ts",
    ],
    rules: {
      "local/no-ref-write-in-state-updater": "off",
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
