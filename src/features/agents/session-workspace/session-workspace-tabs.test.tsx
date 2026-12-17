const { openPath, statProjectWorktreeFile } = vi.hoisted(() => ({
  openPath: vi.fn(),
  statProjectWorktreeFile: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openPath: (...args: unknown[]) => openPath(...args),
}));

vi.mock(
  "../../../shared/workspace/workspace-commands",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../shared/workspace/workspace-commands")
      >();
    return {
      ...actual,
      statProjectWorktreeFile: (...args: unknown[]) =>
        statProjectWorktreeFile(...args),
    };
  },
);

vi.mock("../../../shared/use-monaco-editor-ready", () => ({
  useMonacoEditorReady: () => true,
}));

vi.mock("@monaco-editor/react", () => ({
  Editor: ({ value }: { value?: string }) => (
    <div data-testid="monaco-editor">{value}</div>
  ),
  DiffEditor: ({
    original,
    modified,
  }: {
    original?: string;
    modified?: string;
  }) => (
    <div data-testid="monaco-diff-editor">
      <span>{original}</span>
      <span>{modified}</span>
    </div>
  ),
}));

const mermaidMock = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(async () => ({
    svg: '<svg data-testid="mermaid-svg"><text>diagram</text></svg>',
  })),
}));

vi.mock("mermaid", () => ({
  default: mermaidMock,
}));

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { isTauriDragRegionTarget } from "../../../test/tauri-drag-region";
import { DiffViewer } from "../../../shared/workspace/diff-viewer";
import {
  readMarkdownPreviewMode,
  readMarkdownPreviewScrollOffset,
  resetMarkdownPreviewStateForTests,
} from "../../../shared/workspace/markdown-preview-state";
import type {
  WorkspaceChangeKind,
  WorkspaceDiffContent,
  WorkspacePreviewKind,
} from "../../../shared/workspace/workspace-commands";
import {
  sessionChangeDiffReadingPositionKey,
  sessionFileReadingPositionKey,
} from "./session-file-reading-position";
import {
  SessionWorkspaceTabs,
  type SessionWorkspaceToolTab,
} from "./session-workspace-tabs";
import type {
  SessionWorkspaceChangeTab,
  SessionWorkspaceFileTab,
} from "./session-workspace-types";

vi.mock("../agent-visuals", () => ({
  getAgentLogoSrc: vi.fn((agentType: string) => `/logos/${agentType}.svg`),
}));

function renderTabsWithTopbar(options: {
  agentType:
    | "codex"
    | "claude"
    | "claude_code"
    | "opencode"
    | "grok"
    | "deepseek"
    | "antigravity";
  singleRowTopbar?: boolean;
  rightActions?: React.ReactNode;
}) {
  return render(
    <SessionWorkspaceTabs
      activeTab="session"
      changeTab={null}
      fileTab={null}
      projectId={1}
      rightActions={options.rightActions}
      sessionAgentType={options.agentType}
      sessionContent={<div>Session content</div>}
      sessionId={7}
      singleRowTopbar={options.singleRowTopbar}
      toolTabs={[]}
      onCloseTab={vi.fn()}
      onCreateBrowserTab={vi.fn()}
      onCreateTerminalTab={vi.fn()}
      onSelectTab={vi.fn()}
    />,
  );
}

describe("SessionWorkspaceTabs", () => {
  it("renders the add button after the last workspace tab", () => {
    const fileTab: SessionWorkspaceFileTab = {
      fileName: "app.tsx",
      filePath: "src/app.tsx",
      content: null,
      isLoading: false,
      errorMessage: null,
    };
    const changeTab: SessionWorkspaceChangeTab = {
      mode: "file",
      fileName: "changes.ts",
      filePath: "src/changes.ts",
      change: {
        fileName: "changes.ts",
        filePath: "src/changes.ts",
        oldPath: null,
        kind: "modified",
        status: "M",
        additions: 3,
        deletions: 1,
        isBinary: false,
        contentHash: "hash",
        metadataSignature: "signature",
      },
      diff: null,
      isLoading: false,
      errorMessage: null,
    };
    const toolTabs: SessionWorkspaceToolTab[] = [
      {
        id: "terminal:1",
        kind: "terminal",
        label: "Terminal 1",
        content: <div>Terminal content</div>,
      },
      {
        id: "browser:1",
        kind: "browser",
        label: "Browser 1",
        content: <div>Browser content</div>,
      },
    ];

    render(
      <SessionWorkspaceTabs
        activeTab="browser:1"
        changeTab={changeTab}
        fileTab={fileTab}
        projectId={1}
        sessionId={7}
        sessionAgentType="claude_code"
        sessionContent={<div>Session content</div>}
        toolTabs={toolTabs}
        onCloseTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onSelectTab={vi.fn()}
      />,
    );

    const tablist = screen.getByRole("tablist");
    expect(
      within(tablist)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["Session", "Terminal 1", "Browser 1", "app.tsx", "changes.ts"]);
    const tabs = within(tablist).getAllByRole("tab");
    const addButton = within(tablist).getByRole("button", {
      name: "Add session tool",
    });
    const lastTab = tabs[tabs.length - 1];

    expect(lastTab).toBeDefined();
    expect(
      lastTab?.compareDocumentPosition(addButton) ??
        Node.DOCUMENT_POSITION_PRECEDING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(
      tablist
        .querySelector(".session-workspace-tabs__agent-icon")
        ?.getAttribute("src"),
    ).toBe("/logos/claude_code.svg");
  });

  it("renders multi-diff change tab label as short hash plus subject", async () => {
    const changeTab: SessionWorkspaceChangeTab = {
      mode: "multi",
      label: "abcdef1 feat: open all changes",
      commitHash: "abcdef123456",
      multiDiff: {
        commitHash: "abcdef123456",
        mode: "details",
        files: [
          {
            fileName: "a.ts",
            filePath: "src/a.ts",
            status: "M",
            kind: "modified",
            diff: null,
            isLoading: true,
            errorMessage: null,
          },
        ],
      },
    };

    render(
      <SessionWorkspaceTabs
        activeTab="changes"
        changeTab={changeTab}
        fileTab={null}
        projectId={1}
        sessionId={7}
        sessionAgentType="claude_code"
        sessionContent={<div>Session content</div>}
        toolTabs={[]}
        onCloseTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onSelectTab={vi.fn()}
      />,
    );

    const tablist = screen.getByRole("tablist");
    expect(
      within(tablist)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["Session", "abcdef1 feat: open all changes"]);
    expect(
      screen.getByRole("button", {
        name: "Close abcdef1 feat: open all changes",
      }),
    ).toBeInTheDocument();
    const allChanges = await screen.findByLabelText("Commit all changes");
    expect(allChanges).toBeInTheDocument();
  });

  it("renders the summary-mode change tab with hunk panels", async () => {
    const changeTab: SessionWorkspaceChangeTab = {
      mode: "multi",
      label: "abcdef1 Change Summary feat: open summary",
      commitHash: "abcdef123456",
      multiDiff: {
        commitHash: "abcdef123456",
        mode: "summary",
        files: [
          {
            fileName: "a.ts",
            filePath: "src/a.ts",
            status: "M",
            kind: "modified",
            diff: {
              filePath: "src/a.ts",
              oldPath: null,
              kind: "modified",
              language: "typescript",
              originalContent: "line1\nline2\nline3",
              modifiedContent: "line1\nchanged\nline3",
              isBinary: false,
              isTooLarge: false,
              previewKind: null,
              originalPreviewBytesBase64: "",
              modifiedPreviewBytesBase64: "",
            },
            isLoading: false,
            errorMessage: null,
          },
        ],
      },
    };

    render(
      <SessionWorkspaceTabs
        activeTab="changes"
        changeTab={changeTab}
        fileTab={null}
        projectId={1}
        sessionId={7}
        sessionAgentType="claude_code"
        sessionContent={<div>Session content</div>}
        toolTabs={[]}
        onCloseTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onSelectTab={vi.fn()}
      />,
    );

    expect(
      within(screen.getByRole("tablist"))
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["Session", "abcdef1 Change Summary feat: open summary"]);
    // 摘要视图（按 hunk 的折叠面板）而非整文件对比。
    const summary = await screen.findByLabelText("Commit change summary");
    expect(summary).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Collapse Lines 1-3" }),
    ).toBeInTheDocument();
    expect(screen.getByText("changed")).toBeInTheDocument();
  });

  it("shows only one change tab for multi-diff (slot exclusive with single file)", async () => {
    const changeTab: SessionWorkspaceChangeTab = {
      mode: "multi",
      label: "deadbee chore: exclusivity",
      commitHash: "deadbeef",
      multiDiff: { commitHash: "deadbeef", mode: "details", files: [] },
    };

    render(
      <SessionWorkspaceTabs
        activeTab="changes"
        changeTab={changeTab}
        fileTab={null}
        projectId={1}
        sessionId={7}
        sessionAgentType="claude_code"
        sessionContent={<div>Session content</div>}
        toolTabs={[]}
        onCloseTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onSelectTab={vi.fn()}
      />,
    );

    const changeTabs = within(screen.getByRole("tablist"))
      .getAllByRole("tab")
      .filter((tab) => tab.textContent !== "Session");
    expect(changeTabs).toHaveLength(1);
    expect(changeTabs[0]?.textContent).toBe("deadbee chore: exclusivity");
    // multi empty state, not single-file DiffViewer empty prompt
    expect(
      await screen.findByText("This commit has no file changes."),
    ).toBeInTheDocument();
  });
});

describe("SessionWorkspaceTabs no standalone display mode switch", () => {
  it("does not render a standalone display-mode switch icon in legacy or single-row mode across agent types", () => {
    for (const agentType of [
      "codex",
      "claude",
      "claude_code",
      "opencode",
      "grok",
      "deepseek",
      "antigravity",
    ] as const) {
      for (const singleRowTopbar of [false, true]) {
        const view = renderTabsWithTopbar({
          agentType,
          singleRowTopbar,
        });
        expect(
          view.container.querySelector(".session-workspace-tabs__switch"),
        ).toBeNull();
        expect(
          screen.queryByRole("button", { name: "Switch to terminal" }),
        ).not.toBeInTheDocument();
        expect(
          screen.queryByRole("button", { name: "Switch to TUI" }),
        ).not.toBeInTheDocument();
        expect(
          screen.queryByRole("button", { name: "Switch to messages" }),
        ).not.toBeInTheDocument();
        view.unmount();
      }
    }
  });
});

describe("Session single-file diff preview and browser actions", () => {
  beforeEach(() => {
    resetMarkdownPreviewStateForTests();
    openPath.mockReset();
    statProjectWorktreeFile.mockReset();
    statProjectWorktreeFile.mockResolvedValue({});
    mermaidMock.initialize.mockClear();
    mermaidMock.render.mockReset();
    mermaidMock.render.mockImplementation(async () => ({
      svg: '<svg data-testid="mermaid-svg"><text>diagram</text></svg>',
    }));
  });

  it.each([
    ["uncommitted", undefined],
    ["committed", "abcdef123456"],
  ] as const)(
    "defaults to side-by-side diff and toggles markdown preview for a %s single-file diff",
    async (_label, commitHash) => {
      const user = userEvent.setup();
      render(
        fileDiffTabs({
          commitHash,
          fileName: "readme.md",
          filePath: "docs/readme.md",
          language: "markdown",
        }),
      );

      const toggle = await screen.findByRole("button", {
        name: "Markdown preview",
      });
      expect(toggle).toHaveAttribute("aria-label", "Markdown preview");
      expect(toggle).toHaveAttribute("aria-pressed", "false");
      expect(rightmostPathControl("Modified docs/readme.md")).toBe(toggle);
      expect(screen.getByTestId("monaco-diff-editor")).toBeInTheDocument();
      expect(screen.getByText("before-marker")).toBeInTheDocument();
      expect(
        screen.queryByRole("heading", { name: "after-marker" }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Open in browser" }),
      ).not.toBeInTheDocument();

      await user.click(toggle);

      expect(toggle).toHaveAttribute("aria-pressed", "true");
      expect(
        screen.getByRole("heading", { name: "after-marker" }),
      ).toBeInTheDocument();
      expect(
        screen.queryByTestId("monaco-diff-editor"),
      ).not.toBeInTheDocument();
      expect(screen.queryByText("before-marker")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Open in browser" }),
      ).not.toBeInTheDocument();

      await user.click(toggle);

      expect(toggle).toHaveAttribute("aria-pressed", "false");
      expect(screen.getByTestId("monaco-diff-editor")).toBeInTheDocument();
      expect(screen.getByText("before-marker")).toBeInTheDocument();
      expect(
        screen.queryByRole("heading", { name: "after-marker" }),
      ).not.toBeInTheDocument();
    },
  );

  it("names the markdown preview toggle in Chinese", async () => {
    render(
      fileDiffTabs({
        fileName: "readme.md",
        filePath: "docs/readme.md",
        language: "markdown",
        locale: "zh",
      }),
    );

    expect(
      await screen.findByRole("button", { name: "Markdown 预览" }),
    ).toHaveAttribute("aria-label", "Markdown 预览");
  });

  it("hides the markdown preview toggle when the diff cannot be previewed", async () => {
    const { rerender } = render(
      fileDiffTabs({
        fileName: "readme.md",
        filePath: "docs/readme.md",
        kind: "deleted",
        language: "markdown",
      }),
    );
    expect(await screen.findByText("before-marker")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Markdown preview" }),
    ).not.toBeInTheDocument();

    rerender(
      fileDiffTabs({
        fileName: "readme.md",
        filePath: "docs/readme.md",
        isBinary: true,
        language: "markdown",
      }),
    );
    expect(
      screen.queryByRole("button", { name: "Markdown preview" }),
    ).not.toBeInTheDocument();

    rerender(
      fileDiffTabs({
        fileName: "readme.md",
        filePath: "docs/readme.md",
        isTooLarge: true,
        language: "markdown",
      }),
    );
    expect(
      screen.queryByRole("button", { name: "Markdown preview" }),
    ).not.toBeInTheDocument();

    rerender(
      fileDiffTabs({
        fileName: "readme.md",
        filePath: "docs/readme.md",
        isLoading: true,
        language: "markdown",
      }),
    );
    expect(
      screen.queryByRole("button", { name: "Markdown preview" }),
    ).not.toBeInTheDocument();

    rerender(
      fileDiffTabs({
        fileName: "notes.mdx",
        filePath: "docs/notes.mdx",
        language: "mdx",
      }),
    );
    expect(
      screen.queryByRole("button", { name: "Markdown preview" }),
    ).not.toBeInTheDocument();
  });

  it("previews an empty modified markdown document", async () => {
    const user = userEvent.setup();
    render(
      fileDiffTabs({
        fileName: "readme.md",
        filePath: "docs/readme.md",
        language: "markdown",
        modifiedContent: "",
      }),
    );

    await screen.findByTestId("monaco-diff-editor");
    await user.click(screen.getByRole("button", { name: "Markdown preview" }));
    const preview = document.querySelector(".agents-message__markdown");
    expect(preview).not.toBeNull();
    expect(preview).toHaveTextContent("");
    expect(screen.queryByText("before-marker")).not.toBeInTheDocument();
    expect(screen.queryByTestId("monaco-diff-editor")).not.toBeInTheDocument();
  });

  it("renders mermaid in the modified markdown preview", async () => {
    const user = userEvent.setup();
    render(
      fileDiffTabs({
        fileName: "readme.md",
        filePath: "docs/readme.md",
        language: "markdown",
        modifiedContent: "```mermaid\nflowchart TD\n  A --> B\n```\n",
      }),
    );

    await user.click(
      await screen.findByRole("button", { name: "Markdown preview" }),
    );
    expect(
      await screen.findByTestId("code-mermaid-diagram"),
    ).toBeInTheDocument();
    expect(screen.queryByText("before-marker")).not.toBeInTheDocument();
  });

  it("returns to diff source when the change changes or the tab is closed and reopened", async () => {
    const user = userEvent.setup();
    const toggle = () =>
      screen.getByRole("button", { name: "Markdown preview" });
    const { rerender } = render(
      fileDiffTabs({
        fileName: "readme.md",
        filePath: "docs/readme.md",
        language: "markdown",
      }),
    );
    await screen.findByTestId("monaco-diff-editor");
    await user.click(toggle());
    expect(
      screen.getByRole("heading", { name: "after-marker" }),
    ).toBeInTheDocument();

    rerender(
      fileDiffTabs({
        fileName: "other.md",
        filePath: "docs/other.md",
        language: "markdown",
        modifiedContent: "# other-marker\n",
      }),
    );
    expect(toggle()).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.queryByRole("heading", { name: "after-marker" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "other-marker" }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("monaco-diff-editor")).toBeInTheDocument();

    await user.click(toggle());
    expect(
      screen.getByRole("heading", { name: "other-marker" }),
    ).toBeInTheDocument();
    rerender(closedChangeTabs());
    rerender(
      fileDiffTabs({
        fileName: "other.md",
        filePath: "docs/other.md",
        language: "markdown",
        modifiedContent: "# other-marker\n",
      }),
    );
    expect(toggle()).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.queryByRole("heading", { name: "other-marker" }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("monaco-diff-editor")).toBeInTheDocument();
  });

  it.each([
    ["uncommitted html", "docs/index.html", "index.html", undefined],
    ["committed html", "docs/index.html", "index.html", "abcdef123456"],
    ["uppercase html", "docs/Index.HTML", "Index.HTML", undefined],
    ["htm", "page.HTM", "page.HTM", "abc123"],
  ] as const)(
    "opens the worktree html file from a %s diff",
    async (_label, filePath, fileName, commitHash) => {
      const user = userEvent.setup();
      render(
        fileDiffTabs({
          commitHash,
          fileName,
          filePath,
          language: "html",
          modifiedContent: "<html>after-html</html>",
          originalContent: "<html>before-html</html>",
        }),
      );

      expect(
        screen.queryByRole("button", { name: "Open in browser" }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Markdown preview" }),
      ).not.toBeInTheDocument();

      const openButton = await screen.findByRole("button", {
        name: "Open in browser",
      });
      expect(openButton).toHaveAttribute("aria-label", "Open in browser");
      expect(statProjectWorktreeFile).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 7,
        filePath,
      });
      expect(rightmostPathControl(`Modified ${filePath}`)).toBe(openButton);

      await user.click(openButton);

      expect(openPath).toHaveBeenCalledTimes(1);
      expect(openPath).toHaveBeenCalledWith(`/repo/${filePath}`);
      expect(openPath.mock.calls.flat()).not.toContain(
        "<html>after-html</html>",
      );
      expect(screen.getByTestId("monaco-diff-editor")).toBeInTheDocument();
    },
  );

  it("shows the existing browser failure message when openPath fails", async () => {
    const user = userEvent.setup();
    openPath.mockRejectedValue(new Error("open failed"));
    render(
      fileDiffTabs({
        fileName: "index.html",
        filePath: "docs/index.html",
        language: "html",
        modifiedContent: "<html>after-html</html>",
      }),
    );

    await user.click(
      await screen.findByRole("button", { name: "Open in browser" }),
    );

    expect(openPath).toHaveBeenCalledWith("/repo/docs/index.html");
    expect(
      await screen.findByText("Could not open this file in the browser."),
    ).toBeInTheDocument();
  });

  it("keeps the browser action hidden until the worktree stat succeeds", async () => {
    let resolveStat: (value: unknown) => void = () => {};
    statProjectWorktreeFile.mockReturnValue(
      new Promise((resolve) => {
        resolveStat = resolve;
      }),
    );
    render(
      fileDiffTabs({
        fileName: "index.html",
        filePath: "docs/index.html",
        language: "html",
        modifiedContent: "<html>after-html</html>",
      }),
    );

    await waitFor(() => {
      expect(statProjectWorktreeFile).toHaveBeenCalled();
    });
    expect(
      screen.queryByRole("button", { name: "Open in browser" }),
    ).not.toBeInTheDocument();

    await act(async () => {
      resolveStat({});
    });

    expect(
      await screen.findByRole("button", { name: "Open in browser" }),
    ).toBeInTheDocument();
  });

  it("hides the browser action when the worktree stat fails or the root is missing", async () => {
    statProjectWorktreeFile.mockRejectedValue(new Error("missing"));
    const { rerender } = render(
      fileDiffTabs({
        fileName: "index.html",
        filePath: "docs/index.html",
        language: "html",
      }),
    );

    await waitFor(() => {
      expect(statProjectWorktreeFile).toHaveBeenCalled();
    });
    await act(async () => {
      await statProjectWorktreeFile.mock.results[0]?.value.catch(
        () => undefined,
      );
    });
    expect(
      screen.queryByRole("button", { name: "Open in browser" }),
    ).not.toBeInTheDocument();

    statProjectWorktreeFile.mockClear();
    rerender(
      fileDiffTabs({
        fileName: "index.html",
        filePath: "docs/index.html",
        language: "html",
        workspacePath: null,
      }),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      screen.queryByRole("button", { name: "Open in browser" }),
    ).not.toBeInTheDocument();
  });

  it("does not show preview or browser actions on shared, summary, or commit-all diffs", async () => {
    const { rerender } = render(
      <DiffViewer
        tab={{
          fileName: "readme.md",
          filePath: "docs/readme.md",
          diff: diffContent({
            filePath: "docs/readme.md",
            language: "markdown",
          }),
          isLoading: false,
          errorMessage: null,
        }}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "Markdown preview" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Open in browser" }),
    ).not.toBeInTheDocument();

    rerender(
      <DiffViewer
        tab={{
          fileName: "index.html",
          filePath: "docs/index.html",
          diff: diffContent({
            filePath: "docs/index.html",
            language: "html",
            modifiedContent: "<html>after-html</html>",
            originalContent: "<html>before-html</html>",
          }),
          isLoading: false,
          errorMessage: null,
        }}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      screen.queryByRole("button", { name: "Markdown preview" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Open in browser" }),
    ).not.toBeInTheDocument();

    rerender(
      <SessionWorkspaceTabs
        activeTab="changes"
        changeTab={{
          mode: "multi",
          label: "abcdef1 feat: all",
          commitHash: "abcdef123456",
          multiDiff: {
            commitHash: "abcdef123456",
            mode: "details",
            files: [
              {
                fileName: "readme.md",
                filePath: "docs/readme.md",
                status: "M",
                kind: "modified",
                diff: diffContent({
                  filePath: "docs/readme.md",
                  language: "markdown",
                }),
                isLoading: false,
                errorMessage: null,
              },
              {
                fileName: "index.html",
                filePath: "docs/index.html",
                status: "M",
                kind: "modified",
                diff: diffContent({
                  filePath: "docs/index.html",
                  language: "html",
                }),
                isLoading: false,
                errorMessage: null,
              },
            ],
          },
        }}
        fileTab={null}
        projectId={1}
        sessionId={7}
        workspacePath="/repo"
        sessionAgentType="claude_code"
        sessionContent={<div>Session content</div>}
        toolTabs={[]}
        onCloseTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onSelectTab={vi.fn()}
      />,
    );
    expect(screen.getAllByText("before-marker").length).toBeGreaterThan(0);
    expect(
      screen.queryByRole("button", { name: "Markdown preview" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Open in browser" }),
    ).not.toBeInTheDocument();

    rerender(
      <SessionWorkspaceTabs
        activeTab="changes"
        changeTab={{
          mode: "multi",
          label: "abcdef1 Change Summary feat: summary",
          commitHash: "abcdef123456",
          multiDiff: {
            commitHash: "abcdef123456",
            mode: "summary",
            files: [
              {
                fileName: "readme.md",
                filePath: "docs/readme.md",
                status: "M",
                kind: "modified",
                diff: diffContent({
                  filePath: "docs/readme.md",
                  language: "markdown",
                  originalContent: "line1\nline2\nline3",
                  modifiedContent: "line1\nchanged\nline3",
                }),
                isLoading: false,
                errorMessage: null,
              },
            ],
          },
        }}
        fileTab={null}
        projectId={1}
        sessionId={7}
        workspacePath="/repo"
        sessionAgentType="claude_code"
        sessionContent={<div>Session content</div>}
        toolTabs={[]}
        onCloseTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onSelectTab={vi.fn()}
      />,
    );
    expect(screen.getByText("changed")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Markdown preview" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Open in browser" }),
    ).not.toBeInTheDocument();
  });

  it("keeps markdown preview active and renders updated markdown content when diff refreshes silently", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      fileDiffTabs({
        fileName: "readme.md",
        filePath: "docs/readme.md",
        language: "markdown",
        modifiedContent: "# Initial Heading\n\nInitial body.\n",
      }),
    );

    const toggle = screen.getByRole("button", { name: "Markdown preview" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("heading", { name: "Initial Heading" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("monaco-diff-editor")).not.toBeInTheDocument();

    rerender(
      fileDiffTabs({
        fileName: "readme.md",
        filePath: "docs/readme.md",
        language: "markdown",
        modifiedContent: "# Updated Heading\n\nSilently refreshed body.\n",
      }),
    );

    expect(
      screen.getByRole("button", { name: "Markdown preview" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("heading", { name: "Updated Heading" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Silently refreshed body.")).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Initial Heading" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId("monaco-diff-editor")).not.toBeInTheDocument();
  });

  it("exits markdown preview, hides the toggle, and shows the diff when refreshed to deleted", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      fileDiffTabs({
        fileName: "readme.md",
        filePath: "docs/readme.md",
        language: "markdown",
        originalContent: "before-deleted-marker",
        modifiedContent: "# Preview Before Delete\n",
      }),
    );

    await user.click(screen.getByRole("button", { name: "Markdown preview" }));
    expect(
      screen.getByRole("heading", { name: "Preview Before Delete" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("monaco-diff-editor")).not.toBeInTheDocument();

    rerender(
      fileDiffTabs({
        fileName: "readme.md",
        filePath: "docs/readme.md",
        kind: "deleted",
        language: "markdown",
        originalContent: "before-deleted-marker",
        modifiedContent: "",
      }),
    );

    expect(
      screen.queryByRole("button", { name: "Markdown preview" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Preview Before Delete" }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("monaco-diff-editor")).toBeInTheDocument();
    expect(screen.getByText("before-deleted-marker")).toBeInTheDocument();
  });

  it("swaps the modified image Blob URL and revokes the previous URL when an image diff refreshes silently", () => {
    const revokeSpy = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => undefined);
    const pngBefore =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const pngAfterV1 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const pngAfterV2 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==";

    try {
      const { rerender } = render(
        fileDiffTabs({
          fileName: "pixel.png",
          filePath: "assets/pixel.png",
          language: null,
          isBinary: true,
          originalContent: "",
          modifiedContent: "",
          previewKind: "image",
          originalPreviewBytesBase64: pngBefore,
          modifiedPreviewBytesBase64: pngAfterV1,
        }),
      );

      const firstAfterSrc = screen
        .getByRole("img", { name: "After" })
        .getAttribute("src");
      expect(firstAfterSrc).toMatch(/^blob:/);
      expect(revokeSpy).not.toHaveBeenCalled();

      rerender(
        fileDiffTabs({
          fileName: "pixel.png",
          filePath: "assets/pixel.png",
          language: null,
          isBinary: true,
          originalContent: "",
          modifiedContent: "",
          previewKind: "image",
          originalPreviewBytesBase64: pngBefore,
          modifiedPreviewBytesBase64: pngAfterV2,
        }),
      );

      const secondAfterSrc = screen
        .getByRole("img", { name: "After" })
        .getAttribute("src");
      expect(secondAfterSrc).toMatch(/^blob:/);
      expect(secondAfterSrc).not.toBe(firstAfterSrc);
      expect(revokeSpy).toHaveBeenCalledWith(firstAfterSrc);
    } finally {
      revokeSpy.mockRestore();
    }
  });
});

function rightmostPathControl(pathText: string): Element | undefined {
  const path = screen.getByText(pathText);
  const pathRow = path.parentElement;
  expect(pathRow).not.toBeNull();
  const controls = [...pathRow!.querySelectorAll("button, a")];
  return controls[controls.length - 1];
}

function diffContent(
  overrides: Partial<WorkspaceDiffContent> &
    Pick<WorkspaceDiffContent, "filePath" | "language">,
): WorkspaceDiffContent {
  return {
    oldPath: null,
    kind: "modified",
    originalContent: "before-marker",
    modifiedContent: "# after-marker\n",
    isBinary: false,
    isTooLarge: false,
    previewKind: null,
    originalPreviewBytesBase64: "",
    modifiedPreviewBytesBase64: "",
    ...overrides,
  };
}

function fileDiffTabs(options: {
  fileName: string;
  filePath: string;
  language: string | null;
  kind?: WorkspaceChangeKind;
  originalContent?: string;
  modifiedContent?: string;
  isBinary?: boolean;
  isTooLarge?: boolean;
  previewKind?: WorkspacePreviewKind | null;
  originalPreviewBytesBase64?: string;
  modifiedPreviewBytesBase64?: string;
  isLoading?: boolean;
  errorMessage?: string | null;
  commitHash?: string | null;
  workspacePath?: string | null;
  locale?: "en" | "zh";
}) {
  const kind = options.kind ?? "modified";
  const changeTab: SessionWorkspaceChangeTab = {
    mode: "file",
    fileName: options.fileName,
    filePath: options.filePath,
    commitHash: options.commitHash,
    change: {
      fileName: options.fileName,
      filePath: options.filePath,
      oldPath: null,
      kind,
      status: "M",
      additions: 1,
      deletions: 1,
      isBinary: options.isBinary ?? false,
      contentHash: "hash",
      metadataSignature: "signature",
    },
    diff: options.isLoading
      ? null
      : diffContent({
          filePath: options.filePath,
          kind,
          language: options.language,
          ...(options.originalContent === undefined
            ? {}
            : { originalContent: options.originalContent }),
          ...(options.modifiedContent === undefined
            ? {}
            : { modifiedContent: options.modifiedContent }),
          ...(options.isBinary === undefined
            ? {}
            : { isBinary: options.isBinary }),
          ...(options.isTooLarge === undefined
            ? {}
            : { isTooLarge: options.isTooLarge }),
          ...(options.previewKind === undefined
            ? {}
            : { previewKind: options.previewKind }),
          ...(options.originalPreviewBytesBase64 === undefined
            ? {}
            : {
                originalPreviewBytesBase64: options.originalPreviewBytesBase64,
              }),
          ...(options.modifiedPreviewBytesBase64 === undefined
            ? {}
            : {
                modifiedPreviewBytesBase64: options.modifiedPreviewBytesBase64,
              }),
        }),
    isLoading: options.isLoading ?? false,
    errorMessage: options.errorMessage ?? null,
  };
  const tabs = (
    <SessionWorkspaceTabs
      activeTab="changes"
      changeTab={changeTab}
      fileTab={null}
      projectId={1}
      sessionId={7}
      workspacePath={
        options.workspacePath === undefined ? "/repo" : options.workspacePath
      }
      sessionAgentType="claude_code"
      sessionContent={<div>Session content</div>}
      toolTabs={[]}
      onCloseTab={vi.fn()}
      onCreateBrowserTab={vi.fn()}
      onCreateTerminalTab={vi.fn()}
      onSelectTab={vi.fn()}
    />
  );
  if (!options.locale) {
    return tabs;
  }
  return <I18nProvider initialLocale={options.locale}>{tabs}</I18nProvider>;
}

function closedChangeTabs() {
  return (
    <SessionWorkspaceTabs
      activeTab="session"
      changeTab={null}
      fileTab={null}
      projectId={1}
      sessionId={7}
      workspacePath="/repo"
      sessionAgentType="claude_code"
      sessionContent={<div>Session content</div>}
      toolTabs={[]}
      onCloseTab={vi.fn()}
      onCreateBrowserTab={vi.fn()}
      onCreateTerminalTab={vi.fn()}
      onSelectTab={vi.fn()}
    />
  );
}

describe("SessionWorkspaceTabs subagentTabs", () => {
  it("omits subagent tabs when subagentTabs is omitted", () => {
    render(
      <I18nProvider initialLocale="zh">{closedChangeTabs()}</I18nProvider>,
    );

    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(screen.getByRole("tab", { name: "会话" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(document.querySelectorAll(".agents-subagent-dot")).toHaveLength(0);
  });

  it("falls back safely to the main session tab when subagentTabs is omitted even if activeTab targets a subagent", () => {
    render(
      <I18nProvider initialLocale="zh">
        <SessionWorkspaceTabs
          activeTab="subagent:sub-1"
          changeTab={null}
          fileTab={null}
          projectId={1}
          sessionAgentType="codex"
          sessionContent={<div data-testid="main-session-dom">Main DOM</div>}
          sessionId={7}
          toolTabs={[]}
          workspacePath="/repo"
          onCloseTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(screen.getByRole("tab", { name: "会话" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(document.querySelectorAll(".agents-subagent-dot")).toHaveLength(0);
    expect(
      screen
        .getByTestId("main-session-dom")
        .closest(".session-workspace-tabs__pane"),
    ).not.toHaveAttribute("hidden");
  });

  it("renders status dot classes from omitted status fallback and explicit status", () => {
    render(
      <I18nProvider initialLocale="zh">
        <SessionWorkspaceTabs
          activeTab="session"
          changeTab={null}
          fileTab={null}
          projectId={1}
          sessionAgentType="codex"
          sessionContent={<div>Main DOM</div>}
          sessionId={7}
          subagentTabs={[
            {
              id: "subagent:sub-running",
              subagentId: "sub-running",
              label: "Running Fallback",
              isRunning: true,
              content: <div>Running</div>,
            },
            {
              id: "subagent:sub-ended",
              subagentId: "sub-ended",
              label: "Ended Fallback",
              isRunning: false,
              content: <div>Ended</div>,
            },
            {
              id: "subagent:sub-failed",
              subagentId: "sub-failed",
              label: "Explicit Failed",
              isRunning: true,
              status: "failed",
              content: <div>Failed</div>,
            },
          ]}
          toolTabs={[]}
          onCloseTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );

    const runningDot = screen
      .getByRole("tab", { name: "Running Fallback" })
      .querySelector(".agents-subagent-dot");
    expect(runningDot).toHaveClass("agents-subagent-dot--running");

    const endedDot = screen
      .getByRole("tab", { name: "Ended Fallback" })
      .querySelector(".agents-subagent-dot");
    expect(endedDot).toHaveClass("agents-subagent-dot--completed");

    const failedDot = screen
      .getByRole("tab", { name: "Explicit Failed" })
      .querySelector(".agents-subagent-dot");
    expect(failedDot).toHaveClass("agents-subagent-dot--failed");
    expect(failedDot).not.toHaveClass("agents-subagent-dot--running");
  });

  it("renders multiple closable subagent tabs, keeps main session mounted with hidden when switching, and closes target tab", () => {
    const onSelectTab = vi.fn();
    const onCloseTab = vi.fn();

    const subagentTabs = [
      {
        id: "subagent:sub-1" as const,
        subagentId: "sub-1",
        label: "Explorer",
        isRunning: true,
        content: <div data-testid="sub-pane-1">Sub 1 Content</div>,
      },
      {
        id: "subagent:sub-2" as const,
        subagentId: "sub-2",
        label: "Verifier",
        isRunning: false,
        content: <div data-testid="sub-pane-2">Sub 2 Content</div>,
      },
    ];

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <SessionWorkspaceTabs
          activeTab="subagent:sub-1"
          changeTab={null}
          fileTab={null}
          projectId={1}
          sessionAgentType="codex"
          sessionContent={<div data-testid="main-session-dom">Main DOM</div>}
          sessionId={7}
          subagentTabs={subagentTabs}
          toolTabs={[
            {
              id: "terminal:1",
              kind: "terminal",
              label: "终端",
              content: <div data-testid="term-pane">Terminal</div>,
            },
          ]}
          onCloseTab={onCloseTab}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onSelectTab={onSelectTab}
        />
      </I18nProvider>,
    );

    const sessionTab = screen.getByRole("tab", { name: "会话" });
    const explorerTab = screen.getByRole("tab", { name: "Explorer" });
    const verifierTab = screen.getByRole("tab", { name: "Verifier" });
    expect(sessionTab).toHaveAttribute("aria-selected", "false");
    expect(explorerTab).toHaveAttribute("aria-selected", "true");
    expect(verifierTab).toHaveAttribute("aria-selected", "false");

    // 主会话 DOM 仍常驻挂载，仅通过 hidden 隐藏
    const mainDom = screen.getByTestId("main-session-dom");
    expect(mainDom.closest(".session-workspace-tabs__pane")).toHaveAttribute(
      "hidden",
    );
    expect(
      screen.getByTestId("sub-pane-1").closest(".session-workspace-tabs__pane"),
    ).not.toHaveAttribute("hidden");

    fireEvent.click(verifierTab);
    expect(onSelectTab).toHaveBeenCalledWith("subagent:sub-2");

    fireEvent.click(screen.getByRole("button", { name: "关闭 Explorer" }));
    expect(onCloseTab).toHaveBeenCalledWith("subagent:sub-1");

    // 若 activeTab 指向不存在的 subagent:<id>，自动回退选中主会话
    rerender(
      <I18nProvider initialLocale="zh">
        <SessionWorkspaceTabs
          activeTab="subagent:missing"
          changeTab={null}
          fileTab={null}
          projectId={1}
          sessionAgentType="codex"
          sessionContent={<div data-testid="main-session-dom">Main DOM</div>}
          sessionId={7}
          subagentTabs={subagentTabs}
          toolTabs={[]}
          onCloseTab={onCloseTab}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onSelectTab={onSelectTab}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("tab", { name: "会话" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      screen
        .getByTestId("main-session-dom")
        .closest(".session-workspace-tabs__pane"),
    ).not.toHaveAttribute("hidden");
  });

  it("省略 singleRowTopbar 默认保持两栏模式且不渲染 rightActions；传入 singleRowTopbar=true 时渲染 40px 单行融合顶栏与右侧动作区", () => {
    const rightActions = (
      <button type="button" data-testid="custom-right-action">
        Custom Right Action
      </button>
    );
    const fileTab = {
      fileName: "app.tsx",
      filePath: "/tmp/app.tsx",
      content: null,
      isLoading: false,
      errorMessage: null,
    };
    const { container, rerender } = render(
      <I18nProvider initialLocale="zh">
        <SessionWorkspaceTabs
          activeTab="session"
          changeTab={null}
          fileTab={fileTab}
          projectId={1}
          rightActions={rightActions}
          sessionAgentType="codex"
          sessionContent={<div>Main Content</div>}
          sessionId={7}
          toolTabs={[]}
          onCloseTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      container.querySelector(".session-workspace-tabs--single-row"),
    ).toBeNull();
    expect(
      container.querySelector(".session-workspace-tabs__right-actions"),
    ).toBeNull();
    expect(screen.queryByTestId("custom-right-action")).toBeNull();
    expect(
      container.querySelector(".session-workspace-tabs__topbar"),
    ).toBeNull();
    expect(container.querySelector("[data-tauri-drag-region]")).toBeNull();
    expect(
      within(screen.getByRole("tablist")).queryByRole("button", {
        name: "切换到 TUI",
      }),
    ).not.toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionWorkspaceTabs
          activeTab="session"
          changeTab={null}
          fileTab={fileTab}
          projectId={1}
          rightActions={rightActions}
          sessionAgentType="codex"
          sessionContent={<div>Main Content</div>}
          sessionId={7}
          singleRowTopbar={false}
          toolTabs={[]}
          onCloseTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(container.querySelector("[data-tauri-drag-region]")).toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionWorkspaceTabs
          activeTab="session"
          changeTab={null}
          fileTab={fileTab}
          projectId={1}
          rightActions={rightActions}
          sessionAgentType="codex"
          sessionContent={<div>Main Content</div>}
          sessionId={7}
          singleRowTopbar
          toolTabs={[]}
          onCloseTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      container.querySelector(".session-workspace-tabs--single-row"),
    ).not.toBeNull();
    const topbar = container.querySelector(".session-workspace-tabs__topbar");
    expect(topbar).not.toBeNull();
    expect(topbar).toHaveAttribute("data-tauri-drag-region", "deep");
    const tabList = container.querySelector(".session-workspace-tabs__list")!;
    expect(isTauriDragRegionTarget(tabList)).toBe(true);
    const primaryTab = screen.getByRole("tab", { name: /会话|Session/ });
    expect(isTauriDragRegionTarget(primaryTab)).toBe(false);
    const closableWrapper = container.querySelector(
      ".session-workspace-tabs__closable-tab",
    )!;
    expect(closableWrapper).toHaveAttribute("data-tauri-drag-region", "false");
    expect(isTauriDragRegionTarget(closableWrapper)).toBe(false);
    expect(
      isTauriDragRegionTarget(
        closableWrapper.querySelector(".session-workspace-tabs__label")!,
      ),
    ).toBe(false);
    expect(
      isTauriDragRegionTarget(
        closableWrapper.querySelector(".session-workspace-tabs__close")!,
      ),
    ).toBe(false);
    expect(
      isTauriDragRegionTarget(
        container.querySelector(".session-workspace-tabs__add")!,
      ),
    ).toBe(false);
    const rightActionSlot = container.querySelector(
      ".session-workspace-tabs__right-actions",
    ) as HTMLElement;
    expect(rightActionSlot).not.toBeNull();
    expect(rightActionSlot).toHaveAttribute("data-tauri-drag-region", "false");
    expect(isTauriDragRegionTarget(rightActionSlot)).toBe(false);
    expect(
      within(rightActionSlot).queryByRole("button", { name: "切换到 TUI" }),
    ).not.toBeInTheDocument();
    expect(
      within(rightActionSlot).getByTestId("custom-right-action"),
    ).toBeInTheDocument();
  });
});

describe("SessionChangeDiff shared markdown preview persistence and cleanup", () => {
  beforeEach(() => {
    resetMarkdownPreviewStateForTests();
    openPath.mockReset();
    statProjectWorktreeFile.mockReset();
    statProjectWorktreeFile.mockResolvedValue({});
  });

  it("keeps source mode on remount by default and restores markdown preview and scroll position after toggling", async () => {
    const user = userEvent.setup();
    const mdTab = fileDiffTabs({
      fileName: "readme.md",
      filePath: "docs/readme.md",
      language: "markdown",
    });
    const defaultRender = render(mdTab);
    expect(
      screen.getByRole("button", { name: "Markdown preview" }),
    ).toHaveAttribute("aria-pressed", "false");
    defaultRender.unmount();

    const firstRender = render(mdTab);
    const toggle = screen.getByRole("button", { name: "Markdown preview" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("monaco-diff-editor")).toBeInTheDocument();
    await user.click(toggle);

    const preview = document.querySelector<HTMLElement>(
      ".code-workspace__markdown-preview",
    );
    expect(preview).not.toBeNull();
    preview!.scrollTop = 210;
    fireEvent.scroll(preview!);

    firstRender.unmount();

    render(mdTab);

    expect(
      screen.getByRole("button", { name: "Markdown preview" }),
    ).toHaveAttribute("aria-pressed", "true");
    const restoredPreview = document.querySelector<HTMLElement>(
      ".code-workspace__markdown-preview",
    );
    expect(restoredPreview).not.toBeNull();
    expect(restoredPreview!.scrollTop).toBe(210);
  });

  it("clears old preview state when switching files, commitHash, multi-diff, or closing changes tab", async () => {
    const user = userEvent.setup();
    const toggle = () =>
      screen.getByRole("button", { name: "Markdown preview" });
    const { rerender } = render(
      fileDiffTabs({
        fileName: "readme.md",
        filePath: "docs/readme.md",
        language: "markdown",
      }),
    );

    // 1. worktree 预览 + 滚动
    await user.click(toggle());
    const worktreePreview = document.querySelector<HTMLElement>(
      ".code-workspace__markdown-preview",
    );
    worktreePreview!.scrollTop = 140;
    fireEvent.scroll(worktreePreview!);
    const worktreeKey = sessionChangeDiffReadingPositionKey(
      1,
      7,
      "docs/readme.md",
      null,
    );
    expect(readMarkdownPreviewMode(worktreeKey)).toBe("preview");
    expect(readMarkdownPreviewScrollOffset(worktreeKey)).toBe(140);

    // 2. 切到同文件 commitA -> 清除 worktree 状态
    rerender(
      fileDiffTabs({
        commitHash: "commit-a",
        fileName: "readme.md",
        filePath: "docs/readme.md",
        language: "markdown",
      }),
    );
    expect(readMarkdownPreviewMode(worktreeKey)).toBe("source");
    expect(readMarkdownPreviewScrollOffset(worktreeKey)).toBeNull();
    expect(toggle()).toHaveAttribute("aria-pressed", "false");

    // 3. 在 commitA 打开预览，再切换到另一文件 other.md -> 清除 commitA 状态
    await user.click(toggle());
    const commitAKey = sessionChangeDiffReadingPositionKey(
      1,
      7,
      "docs/readme.md",
      "commit-a",
    );
    expect(readMarkdownPreviewMode(commitAKey)).toBe("preview");

    rerender(
      fileDiffTabs({
        commitHash: "commit-a",
        fileName: "other.md",
        filePath: "docs/other.md",
        language: "markdown",
        modifiedContent: "# Other\n",
      }),
    );
    expect(readMarkdownPreviewMode(commitAKey)).toBe("source");
    expect(readMarkdownPreviewScrollOffset(commitAKey)).toBeNull();

    // 4. 在 other.md 打开预览，再切换到 multi-diff -> 清除 other.md 状态
    await user.click(toggle());
    const otherKey = sessionChangeDiffReadingPositionKey(
      1,
      7,
      "docs/other.md",
      "commit-a",
    );
    expect(readMarkdownPreviewMode(otherKey)).toBe("preview");

    rerender(
      <SessionWorkspaceTabs
        activeTab="changes"
        changeTab={{
          mode: "multi",
          label: "commit-a feat: multi",
          commitHash: "commit-a",
          multiDiff: {
            commitHash: "commit-a",
            mode: "details",
            files: [],
          },
        }}
        fileTab={null}
        projectId={1}
        sessionId={7}
        workspacePath="/repo"
        sessionAgentType="claude_code"
        sessionContent={<div>Session content</div>}
        toolTabs={[]}
        onCloseTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onSelectTab={vi.fn()}
      />,
    );
    expect(readMarkdownPreviewMode(otherKey)).toBe("source");
    expect(readMarkdownPreviewScrollOffset(otherKey)).toBeNull();

    // 5. 切回单文件后打开预览，然后关闭 changes Tab -> 清除预览态
    rerender(
      fileDiffTabs({
        fileName: "readme.md",
        filePath: "docs/readme.md",
        language: "markdown",
      }),
    );
    await user.click(toggle());
    expect(readMarkdownPreviewMode(worktreeKey)).toBe("preview");

    rerender(closedChangeTabs());
    expect(readMarkdownPreviewMode(worktreeKey)).toBe("source");
    expect(readMarkdownPreviewScrollOffset(worktreeKey)).toBeNull();
  });

  it("isolates markdown preview state between fileTab and changeTab for the same file path", async () => {
    const user = userEvent.setup();
    const fileTab: SessionWorkspaceFileTab = {
      fileName: "readme.md",
      filePath: "docs/readme.md",
      isLoading: false,
      errorMessage: null,
      content: {
        filePath: "docs/readme.md",
        language: "markdown",
        content: "# File Viewer Content\n",
        isBinary: false,
        isTooLarge: false,
        sizeBytes: 22,
        modifiedAt: 1,
        previewKind: null,
        previewBytesBase64: "",
      },
    };
    const changeTab: SessionWorkspaceChangeTab = {
      mode: "file",
      fileName: "readme.md",
      filePath: "docs/readme.md",
      commitHash: null,
      change: {
        fileName: "readme.md",
        filePath: "docs/readme.md",
        oldPath: null,
        kind: "modified",
        status: "M",
        additions: 1,
        deletions: 1,
        isBinary: false,
        contentHash: "hash",
        metadataSignature: "signature",
      },
      diff: diffContent({
        filePath: "docs/readme.md",
        language: "markdown",
        modifiedContent: "# Change Diff Content\n",
      }),
      isLoading: false,
      errorMessage: null,
    };

    const { rerender } = render(
      <SessionWorkspaceTabs
        activeTab="changes"
        changeTab={changeTab}
        fileTab={fileTab}
        projectId={1}
        sessionId={7}
        workspacePath="/repo"
        sessionAgentType="claude_code"
        sessionContent={<div>Session content</div>}
        toolTabs={[]}
        onCloseTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onSelectTab={vi.fn()}
      />,
    );

    const changesPane = screen
      .getByTestId("monaco-diff-editor")
      .closest(".session-workspace-tabs__pane") as HTMLElement;
    const filePane = screen
      .getByRole("heading", {
        name: "File Viewer Content",
        hidden: true,
      })
      .closest(".session-workspace-tabs__pane") as HTMLElement;
    const paneBtn = (pane: HTMLElement, hidden = false) =>
      within(pane).getByRole("button", { name: "Markdown preview", hidden });

    // changeTab 默认源码 diff，fileTab 默认 Markdown 预览，两者互不影响。
    expect(paneBtn(changesPane)).toHaveAttribute("aria-pressed", "false");
    expect(paneBtn(filePane, true)).toHaveAttribute("aria-pressed", "true");

    await user.click(paneBtn(changesPane));
    expect(paneBtn(changesPane)).toHaveAttribute("aria-pressed", "true");
    expect(paneBtn(filePane, true)).toHaveAttribute("aria-pressed", "true");

    const diffPreview = changesPane.querySelector<HTMLElement>(
      ".code-workspace__markdown-preview",
    );
    diffPreview!.scrollTop = 175;
    fireEvent.scroll(diffPreview!);

    // 在 fileTab 切到源码再回到预览，并滚动到不同位置
    rerender(
      <SessionWorkspaceTabs
        activeTab="file"
        changeTab={changeTab}
        fileTab={fileTab}
        projectId={1}
        sessionId={7}
        workspacePath="/repo"
        sessionAgentType="claude_code"
        sessionContent={<div>Session content</div>}
        toolTabs={[]}
        onCloseTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onSelectTab={vi.fn()}
      />,
    );
    await user.click(paneBtn(filePane));
    expect(paneBtn(filePane)).toHaveAttribute("aria-pressed", "false");
    expect(paneBtn(changesPane, true)).toHaveAttribute("aria-pressed", "true");
    await user.click(paneBtn(filePane));
    const filePreview = filePane.querySelector<HTMLElement>(
      ".code-workspace__markdown-preview",
    );
    filePreview!.scrollTop = 90;
    fireEvent.scroll(filePreview!);

    const changeKey = sessionChangeDiffReadingPositionKey(
      1,
      7,
      "docs/readme.md",
      null,
    );
    const fileKey = sessionFileReadingPositionKey(1, 7, "docs/readme.md");
    expect(readMarkdownPreviewScrollOffset(changeKey)).toBe(175);
    expect(readMarkdownPreviewScrollOffset(fileKey)).toBe(90);

    // 关闭 changeTab 不影响同路径 fileTab 的预览状态与滚动位置
    rerender(
      <SessionWorkspaceTabs
        activeTab="file"
        changeTab={null}
        fileTab={fileTab}
        projectId={1}
        sessionId={7}
        workspacePath="/repo"
        sessionAgentType="claude_code"
        sessionContent={<div>Session content</div>}
        toolTabs={[]}
        onCloseTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onSelectTab={vi.fn()}
      />,
    );
    expect(readMarkdownPreviewMode(changeKey)).toBe("source");
    expect(readMarkdownPreviewScrollOffset(changeKey)).toBeNull();
    expect(readMarkdownPreviewMode(fileKey)).toBe("preview");
    expect(readMarkdownPreviewScrollOffset(fileKey)).toBe(90);
  });

  it("renders DiffViewer instead of stale markdown preview when an open worktree markdown diff becomes deleted while preview mode is cached", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      fileDiffTabs({
        fileName: "readme.md",
        filePath: "docs/readme.md",
        language: "markdown",
        originalContent: "before-deleted-marker",
        modifiedContent: "# Worktree Preview\n",
      }),
    );

    await user.click(screen.getByRole("button", { name: "Markdown preview" }));
    expect(
      document.querySelector(".code-workspace__markdown-preview"),
    ).not.toBeNull();
    expect(
      screen.getByRole("heading", { name: "Worktree Preview" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("monaco-diff-editor")).not.toBeInTheDocument();

    const worktreeKey = sessionChangeDiffReadingPositionKey(
      1,
      7,
      "docs/readme.md",
      null,
    );
    expect(readMarkdownPreviewMode(worktreeKey)).toBe("preview");

    rerender(
      fileDiffTabs({
        fileName: "readme.md",
        filePath: "docs/readme.md",
        kind: "deleted",
        language: "markdown",
        originalContent: "before-deleted-marker",
        modifiedContent: "",
      }),
    );

    expect(readMarkdownPreviewMode(worktreeKey)).toBe("preview");
    expect(
      document.querySelector(".code-workspace__markdown-preview"),
    ).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "Worktree Preview" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Deleted docs/readme.md")).toBeInTheDocument();
    expect(screen.getByTestId("monaco-diff-editor")).toBeInTheDocument();
    expect(screen.getByText("before-deleted-marker")).toBeInTheDocument();
  });
});
