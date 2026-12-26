import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeIssueBoardRecord } from "../../../test/issue-fixture";
import { SessionIssueDrawer } from "../session-side-panel/session-issue-drawer";
import { SessionIssuePanel } from "../session-side-panel/session-issue-panel";
import { SessionFileViewer } from "./session-file-viewer";
import type { SessionWorkspaceFileTab } from "./session-workspace-types";

const mocks = vi.hoisted(() => ({
  monacoReady: true,
  fetchIssueByIdCached: vi.fn(),
}));

vi.mock("../../../shared/use-monaco-editor-ready", () => ({
  useMonacoEditorReady: () => mocks.monacoReady,
}));

vi.mock("@monaco-editor/react", () => ({
  Editor: () => <div data-testid="mock-session-monaco-editor" />,
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openPath: vi.fn(),
}));

vi.mock("../../../shared/commands/clipboard-commands", () => ({
  writeClipboardText: vi.fn(),
}));

vi.mock("../../../shared/issues/issue-query-commands", () => ({
  ISSUE_SYNC_CHANGED_EVENT: "issue-sync-changed",
  ISSUE_DETAIL_CHANGED_EVENT: "issue-detail-changed",
  fetchIssueByIdCached: (...args: unknown[]) =>
    mocks.fetchIssueByIdCached(...args),
  invalidateIssueQueryCacheForProject: vi.fn(),
  invalidateIssueQueryCacheEntry: vi.fn(),
}));

const sampleTab: SessionWorkspaceFileTab = {
  fileName: "index.ts",
  filePath: "src/index.ts",
  isLoading: false,
  errorMessage: null,
  content: {
    filePath: "src/index.ts",
    language: "typescript",
    content: "export const ok = true;\n",
    modifiedAt: 1_700_000_000_000,
    sizeBytes: 24,
    isBinary: false,
    isTooLarge: false,
    previewKind: null,
    previewBytesBase64: "",
  },
};

describe("Session 工作区与侧栏加载态（无左上角加载文案）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.monacoReady = true;
  });

  it("SessionFileViewer 在 tab.isLoading 与 Monaco 未就绪时渲染居中 spinner 且无可见文案", () => {
    const { rerender } = render(
      <I18nProvider initialLocale="en">
        <SessionFileViewer
          projectId={1}
          sessionId={10}
          tab={{ ...sampleTab, isLoading: true, content: null }}
        />
      </I18nProvider>,
    );

    const loadingStatus = screen.getByRole("status", {
      name: "Loading file...",
    });
    expect(loadingStatus).toHaveClass(
      "session-viewer-state",
      "centered-loading",
    );
    expect(screen.queryByText("Loading file...")).toBeNull();

    mocks.monacoReady = false;
    rerender(
      <I18nProvider initialLocale="en">
        <SessionFileViewer projectId={1} sessionId={10} tab={sampleTab} />
      </I18nProvider>,
    );

    const monacoStatus = screen.getByRole("status", {
      name: "Loading file...",
    });
    expect(monacoStatus).toHaveClass(
      "session-viewer-state",
      "centered-loading",
    );
    expect(screen.queryByText("Loading file...")).toBeNull();

    mocks.monacoReady = true;
    rerender(
      <I18nProvider initialLocale="en">
        <SessionFileViewer
          projectId={1}
          sessionId={10}
          tab={{ ...sampleTab }}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByTestId("mock-session-monaco-editor"),
    ).toBeInTheDocument();
  });

  it("SessionIssuePanel 在加载关联 Issue 期间使用 session-issue-panel--loading 居中展示 spinner", async () => {
    let resolveIssue!: (value: ReturnType<typeof makeIssueBoardRecord>) => void;
    mocks.fetchIssueByIdCached.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveIssue = resolve;
        }),
    );

    render(
      <I18nProvider initialLocale="en">
        <SessionIssuePanel
          issueId={101}
          issueTitle="测试 Issue"
          projectId={1}
          session={null}
          onOpenIssue={vi.fn()}
        />
      </I18nProvider>,
    );

    const status = screen.getByRole("status", { name: "Loading issue..." });
    expect(status).toHaveClass("centered-loading");
    expect(status.parentElement).toHaveClass(
      "session-issue-panel",
      "session-issue-panel--loading",
    );
    expect(screen.queryByText("Loading issue...")).toBeNull();

    await act(async () => {
      resolveIssue(makeIssueBoardRecord({ id: 101, title: "测试 Issue" }));
      await Promise.resolve();
    });

    expect(
      screen.queryByRole("status", { name: "Loading issue..." }),
    ).toBeNull();
  });

  it("SessionIssueDrawer 在加载 Issue 期间显示 compact spinner 且无可见加载文本", async () => {
    let resolveIssue!: (value: ReturnType<typeof makeIssueBoardRecord>) => void;
    mocks.fetchIssueByIdCached.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveIssue = resolve;
        }),
    );

    render(
      <I18nProvider initialLocale="en">
        <SessionIssueDrawer
          issueId={101}
          issueTitle="抽屉标题"
          projectId={1}
          onClose={vi.fn()}
        />
      </I18nProvider>,
    );

    const status = screen.getByRole("status", { name: "Loading issue..." });
    expect(status).toHaveClass("centered-loading", "centered-loading--compact");
    expect(screen.queryByText("Loading issue...")).toBeNull();

    await act(async () => {
      resolveIssue(
        makeIssueBoardRecord({
          id: 101,
          title: "抽屉标题",
          description: "抽屉内容详情",
        }),
      );
      await Promise.resolve();
    });

    expect(screen.getByText("抽屉内容详情")).toBeInTheDocument();
    expect(
      screen.queryByRole("status", { name: "Loading issue..." }),
    ).toBeNull();
  });
});
