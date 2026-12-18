import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { DiffViewer, type WorkspaceDiffTab } from "./diff-viewer";
import { FileTreePanel } from "./file-tree-panel";
import { CommittedChangesTimeline } from "./workspace-changes-view";

const monacoReadyState = vi.hoisted(() => ({ current: true }));

vi.mock("../use-monaco-editor-ready", () => ({
  useMonacoEditorReady: () => monacoReadyState.current,
}));

vi.mock("@monaco-editor/react", () => ({
  DiffEditor: () => <div data-testid="mock-diff-editor" />,
}));

vi.mock("react-arborist", () => ({
  Tree: () => <div data-testid="mock-file-tree" />,
}));

const sampleDiffTab: WorkspaceDiffTab = {
  fileName: "app.ts",
  filePath: "src/app.ts",
  isLoading: false,
  errorMessage: null,
  diff: {
    filePath: "src/app.ts",
    oldPath: null,
    kind: "modified",
    language: "typescript",
    originalContent: "const a = 1;\n",
    modifiedContent: "const a = 2;\n",
    isBinary: false,
    isTooLarge: false,
    previewKind: null,
    originalPreviewBytesBase64: "",
    modifiedPreviewBytesBase64: "",
  },
};

describe("Workspace 加载态（无左上角加载文案）", () => {
  beforeEach(() => {
    monacoReadyState.current = true;
  });

  it("FileTreePanel 在空树加载中时渲染居中 spinner 且不显示 Loading file tree 文案", () => {
    const { rerender } = render(
      <I18nProvider initialLocale="en">
        <FileTreePanel
          errorMessage={null}
          fileTree={[]}
          isLoading
          onOpenFile={vi.fn()}
        />
      </I18nProvider>,
    );

    const status = screen.getByRole("status", { name: "Loading file tree..." });
    expect(status).toHaveClass("centered-loading");
    expect(status).not.toHaveClass("centered-loading--overlay");
    expect(status).not.toHaveClass("centered-loading--compact");
    expect(screen.queryByText("Loading file tree...")).toBeNull();

    rerender(
      <I18nProvider initialLocale="en">
        <FileTreePanel
          errorMessage={null}
          fileTree={[]}
          isLoading={false}
          onOpenFile={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.queryByRole("status", { name: "Loading file tree..." }),
    ).toBeNull();
    expect(screen.getByText("No files.")).toBeInTheDocument();
  });

  it("CommittedChangesTimeline 在空列表加载中时渲染 compact spinner 且无可见文案", () => {
    const { rerender } = render(
      <I18nProvider initialLocale="en">
        <CommittedChangesTimeline
          commits={[]}
          errorMessage={null}
          expandedCommitHashes={new Set()}
          isLoading
          isWorktree={false}
          onOpenCommittedChangedFile={vi.fn()}
          onToggleCommit={vi.fn()}
        />
      </I18nProvider>,
    );

    const status = screen.getByRole("status", { name: "Loading changes..." });
    expect(status).toHaveClass("centered-loading", "centered-loading--compact");
    expect(screen.queryByText("Loading changes...")).toBeNull();

    rerender(
      <I18nProvider initialLocale="en">
        <CommittedChangesTimeline
          commits={[]}
          errorMessage={null}
          expandedCommitHashes={new Set()}
          isLoading={false}
          isWorktree={false}
          onOpenCommittedChangedFile={vi.fn()}
          onToggleCommit={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.queryByRole("status", { name: "Loading changes..." }),
    ).toBeNull();
    expect(
      screen.getByText("This branch has no new commits."),
    ).toBeInTheDocument();
  });

  it("DiffViewer 在 Monaco 未就绪时渲染居中 spinner 且不显示 Loading diff 文案", () => {
    monacoReadyState.current = false;
    const { rerender } = render(
      <I18nProvider initialLocale="en">
        <DiffViewer tab={sampleDiffTab} />
      </I18nProvider>,
    );

    const status = screen.getByRole("status", { name: "Loading diff..." });
    expect(status).toHaveClass("session-viewer-state", "centered-loading");
    expect(status.querySelector(".centered-loading__spinner")).not.toBeNull();
    expect(screen.queryByText("Loading diff...")).toBeNull();

    monacoReadyState.current = true;
    rerender(
      <I18nProvider initialLocale="en">
        <DiffViewer tab={{ ...sampleDiffTab }} />
      </I18nProvider>,
    );

    expect(screen.getByTestId("mock-diff-editor")).toBeInTheDocument();
    expect(
      screen.queryByRole("status", { name: "Loading diff..." }),
    ).toBeNull();
  });
});
