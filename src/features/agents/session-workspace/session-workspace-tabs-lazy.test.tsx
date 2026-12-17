import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { SessionWorkspaceTabs } from "./session-workspace-tabs";
import type {
  SessionWorkspaceChangeTab,
  SessionWorkspaceFileTab,
  SessionWorkspaceTabKind,
} from "./session-workspace-types";

const viewerSpies = vi.hoisted(() => ({
  fileViewerEvaluations: 0,
  multiDiffEvaluations: 0,
  changeDiffEvaluations: 0,
}));

vi.mock("./session-file-viewer", () => {
  viewerSpies.fileViewerEvaluations += 1;
  return {
    SessionFileViewer: (props: {
      projectId: number;
      sessionId: number;
      tab: SessionWorkspaceFileTab;
      workspacePath?: string | null;
    }) => (
      <div
        data-file-path={props.tab.filePath}
        data-project-id={String(props.projectId)}
        data-session-id={String(props.sessionId)}
        data-testid="mock-session-file-viewer"
        data-workspace-path={String(props.workspacePath ?? "")}
      />
    ),
  };
});

vi.mock("../../../shared/workspace/multi-diff-viewer", () => {
  viewerSpies.multiDiffEvaluations += 1;
  return {
    MultiDiffViewer: (props: { state: { commitHash: string } | null }) => (
      <div
        data-commit-hash={String(props.state?.commitHash ?? "")}
        data-testid="mock-multi-diff-viewer"
      />
    ),
  };
});

vi.mock("./session-change-diff", () => {
  viewerSpies.changeDiffEvaluations += 1;
  return {
    SessionChangeDiff: (props: {
      projectId: number;
      sessionId: number;
      tab: SessionWorkspaceChangeTab;
      workspacePath?: string | null;
    }) => (
      <div
        data-file-path={props.tab.mode === "file" ? props.tab.filePath : ""}
        data-project-id={String(props.projectId)}
        data-session-id={String(props.sessionId)}
        data-testid="mock-session-change-diff"
        data-workspace-path={String(props.workspacePath ?? "")}
      />
    ),
  };
});

function makeFileTab(filePath: string): SessionWorkspaceFileTab {
  return {
    fileName: filePath.split("/").pop() ?? filePath,
    filePath,
    content: {
      filePath,
      language: "typescript",
      content: "export const ok = true;\n",
      modifiedAt: 1,
      sizeBytes: 24,
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      previewBytesBase64: "",
    },
    isLoading: false,
    errorMessage: null,
  };
}

function makeMultiDiffChangeTab(commitHash: string): SessionWorkspaceChangeTab {
  return {
    mode: "multi",
    label: `${commitHash.slice(0, 7)} commit`,
    commitHash,
    multiDiff: {
      commitHash,
      mode: "details",
      files: [],
    },
  };
}

function makeSingleFileChangeTab(filePath: string): SessionWorkspaceChangeTab {
  const fileName = filePath.split("/").pop() ?? filePath;
  return {
    mode: "file",
    fileName,
    filePath,
    diff: null,
    isLoading: false,
    errorMessage: null,
    commitHash: null,
    change: {
      filePath,
      oldPath: null,
      fileName,
      kind: "modified",
      status: "M",
      additions: 1,
      deletions: 0,
      isBinary: false,
      contentHash: "hash",
      metadataSignature: "sig",
    },
  };
}

function renderWorkspaceTabs({
  activeTab,
  fileTab = null,
  changeTab = null,
}: {
  activeTab: SessionWorkspaceTabKind;
  fileTab?: SessionWorkspaceFileTab | null;
  changeTab?: SessionWorkspaceChangeTab | null;
}) {
  return (
    <I18nProvider fixedLocale="zh">
      <SessionWorkspaceTabs
        activeTab={activeTab}
        changeTab={changeTab}
        fileTab={fileTab}
        projectId={3}
        sessionAgentType="codex"
        sessionContent={<div data-testid="primary-session-content" />}
        sessionId={15}
        toolTabs={[]}
        workspacePath="/tmp/wt"
        onCloseTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onSelectTab={vi.fn()}
      />
    </I18nProvider>
  );
}

describe("SessionWorkspaceTabs 重型查看器懒加载隔离", () => {
  it("仅渲染 session 主 Tab 时不加载 fileViewer / multiDiffViewer / changeDiff", () => {
    render(renderWorkspaceTabs({ activeTab: "session" }));

    const primaryContent = screen.getByTestId("primary-session-content");
    expect(
      primaryContent.closest(".session-workspace-tabs__pane"),
    ).not.toHaveAttribute("hidden");
    expect(viewerSpies.fileViewerEvaluations).toBe(0);
    expect(viewerSpies.multiDiffEvaluations).toBe(0);
    expect(viewerSpies.changeDiffEvaluations).toBe(0);
    expect(screen.queryByTestId("mock-session-file-viewer")).toBeNull();
    expect(screen.queryByTestId("mock-multi-diff-viewer")).toBeNull();
    expect(screen.queryByTestId("mock-session-change-diff")).toBeNull();
  });

  it("打开 fileTab 时才加载 SessionFileViewer，切回 session 后 pane 保持 hidden 常驻", async () => {
    const fileTab = makeFileTab("src/app.tsx");
    const { rerender } = render(renderWorkspaceTabs({ activeTab: "session" }));
    expect(viewerSpies.fileViewerEvaluations).toBe(0);

    rerender(renderWorkspaceTabs({ activeTab: "file", fileTab }));

    const viewer = await screen.findByTestId("mock-session-file-viewer");
    expect(viewerSpies.fileViewerEvaluations).toBe(1);
    expect(viewerSpies.multiDiffEvaluations).toBe(0);
    expect(viewerSpies.changeDiffEvaluations).toBe(0);
    expect(viewer).toHaveAttribute("data-file-path", "src/app.tsx");
    expect(viewer).toHaveAttribute("data-project-id", "3");
    expect(viewer).toHaveAttribute("data-session-id", "15");
    expect(viewer).toHaveAttribute("data-workspace-path", "/tmp/wt");

    rerender(renderWorkspaceTabs({ activeTab: "session", fileTab }));

    const filePane = viewer.closest(".session-workspace-tabs__pane");
    expect(filePane).not.toBeNull();
    expect(filePane).toHaveAttribute("hidden");
    expect(screen.getByTestId("mock-session-file-viewer")).toBeInTheDocument();
  });

  it("打开 multi changeTab 时才加载 MultiDiffViewer，切回 session 后 pane 保持 hidden 常驻", async () => {
    expect(viewerSpies.multiDiffEvaluations).toBe(0);
    expect(viewerSpies.changeDiffEvaluations).toBe(0);

    const changeTab = makeMultiDiffChangeTab("abc12345");
    const { rerender } = render(
      renderWorkspaceTabs({ activeTab: "changes", changeTab }),
    );

    const multiDiff = await screen.findByTestId("mock-multi-diff-viewer");
    expect(viewerSpies.multiDiffEvaluations).toBe(1);
    expect(viewerSpies.changeDiffEvaluations).toBe(0);
    expect(multiDiff).toHaveAttribute("data-commit-hash", "abc12345");

    rerender(renderWorkspaceTabs({ activeTab: "session", changeTab }));

    const changesPane = multiDiff.closest(".session-workspace-tabs__pane");
    expect(changesPane).not.toBeNull();
    expect(changesPane).toHaveAttribute("hidden");
    expect(screen.getByTestId("mock-multi-diff-viewer")).toBeInTheDocument();
  });

  it("打开单文件 changeTab 时才加载 SessionChangeDiff，切回 session 后 pane 保持 hidden 常驻", async () => {
    expect(viewerSpies.changeDiffEvaluations).toBe(0);

    const changeTab = makeSingleFileChangeTab("src/main.ts");
    const { rerender } = render(
      renderWorkspaceTabs({ activeTab: "changes", changeTab }),
    );

    const changeDiff = await screen.findByTestId("mock-session-change-diff");
    expect(viewerSpies.changeDiffEvaluations).toBe(1);
    expect(changeDiff).toHaveAttribute("data-file-path", "src/main.ts");
    expect(changeDiff).toHaveAttribute("data-project-id", "3");
    expect(changeDiff).toHaveAttribute("data-session-id", "15");
    expect(changeDiff).toHaveAttribute("data-workspace-path", "/tmp/wt");

    rerender(renderWorkspaceTabs({ activeTab: "session", changeTab }));

    const changesPane = changeDiff.closest(".session-workspace-tabs__pane");
    expect(changesPane).not.toBeNull();
    expect(changesPane).toHaveAttribute("hidden");
    expect(screen.getByTestId("mock-session-change-diff")).toBeInTheDocument();
  });
});
