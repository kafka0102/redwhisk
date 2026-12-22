import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import type { AgentSessionListItem } from "../agent-session-commands";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import type { WorkspaceFileTreeNode } from "../session-workspace/session-workspace-commands";
import type { SessionSidePanelTab } from "../session-workspace/session-workspace-types";
import { SessionSidePanel } from "./session-side-panel";

const fileTreeSpy = vi.hoisted(() => ({
  moduleEvaluations: 0,
  mountCount: 0,
  lastProps: null as Record<string, unknown> | null,
}));

vi.mock("./session-issue-panel", () => ({
  SessionIssuePanel: () => <div data-testid="mock-session-issue-panel" />,
}));

vi.mock("../session-workspace/session-changes-panel", () => ({
  SessionChangesPanel: () => <div data-testid="mock-session-changes-panel" />,
}));

vi.mock("./session-subagent-panel", () => ({
  SessionSubagentPanel: () => <div data-testid="mock-session-subagent-panel" />,
}));

vi.mock("../session-workspace/session-file-tree-panel", async () => {
  fileTreeSpy.moduleEvaluations += 1;
  const React = await import("react");
  return {
    SessionFileTreePanel: (props: Record<string, unknown>) => {
      fileTreeSpy.lastProps = props;
      const [mountId] = React.useState(() => {
        fileTreeSpy.mountCount += 1;
        return fileTreeSpy.mountCount;
      });
      const fileTree = props.fileTree as WorkspaceFileTreeNode[];
      return (
        <div
          data-file-count={String(fileTree.length)}
          data-mount-id={String(mountId)}
          data-testid="mock-session-file-tree-panel"
          data-workspace-path={String(props.workspacePath ?? "")}
        />
      );
    },
  };
});

function makeSampleFileTree(): WorkspaceFileTreeNode[] {
  return [
    {
      id: "src/app.tsx",
      name: "app.tsx",
      path: "src/app.tsx",
      kind: "file",
      isIgnored: false,
    },
  ];
}

const SAMPLE_SUBAGENTS: readonly SubagentDisplayItem[] = [
  {
    subagentId: "sub-1",
    title: "Explorer",
    status: "completed",
    isRunning: false,
    latestSummary: null,
    lastActivityOrder: 1,
    endedOrder: 1,
    startedAtMs: 1_000,
    endedAtMs: 2_000,
    ordinal: 1,
  },
];

function SidePanelHarness({
  initialTab = "issue",
  fileTree,
  session,
}: {
  initialTab?: SessionSidePanelTab;
  fileTree: WorkspaceFileTreeNode[];
  session: AgentSessionListItem | null;
}) {
  const [activeTab, setActiveTab] = useState<SessionSidePanelTab>(initialTab);
  return (
    <I18nProvider fixedLocale="zh">
      <SessionSidePanel
        activeTab={activeTab}
        changes={[]}
        changesErrorMessage={null}
        commitHistory={[]}
        commitHistoryErrorMessage={null}
        executionKind="team"
        fileTree={fileTree}
        fileTreeErrorMessage={null}
        isChangesLoading={false}
        isCommitHistoryLoading={false}
        isCommitFromWorktree={false}
        isCommittedChangesExpanded={false}
        isFileTreeLoading={false}
        isUncommittedChangesExpanded={true}
        linkedIssue={null}
        projectId={1}
        session={session}
        subagents={SAMPLE_SUBAGENTS}
        workspacePath="/repo/wt"
        onActiveTabChange={setActiveTab}
        onOpenChangedFile={vi.fn()}
        onOpenCommittedChangedFile={vi.fn()}
        onOpenFile={vi.fn()}
        onOpenIssue={vi.fn()}
        onToggleCommittedChangesExpanded={vi.fn()}
        onToggleUncommittedChangesExpanded={vi.fn()}
      />
    </I18nProvider>
  );
}

describe("SessionSidePanel SessionFileTreePanel 懒加载隔离", () => {
  it("停在 issue / changes / subagent Tab 时不解析也不渲染 SessionFileTreePanel", async () => {
    const user = userEvent.setup();
    const fileTree = makeSampleFileTree();

    render(
      <SidePanelHarness
        fileTree={fileTree}
        initialTab="issue"
        session={makeAgentSession({ sessionId: 12 })}
      />,
    );

    expect(screen.getByTestId("mock-session-issue-panel")).toBeInTheDocument();
    expect(fileTreeSpy.moduleEvaluations).toBe(0);
    expect(screen.queryByTestId("mock-session-file-tree-panel")).toBeNull();

    await user.click(screen.getByRole("tab", { name: "变更" }));
    expect(
      screen.getByTestId("mock-session-changes-panel"),
    ).toBeInTheDocument();
    expect(fileTreeSpy.moduleEvaluations).toBe(0);

    await user.click(screen.getByRole("tab", { name: "子代理" }));
    expect(
      screen.getByTestId("mock-session-subagent-panel"),
    ).toBeInTheDocument();
    expect(fileTreeSpy.moduleEvaluations).toBe(0);
    expect(screen.queryByTestId("mock-session-file-tree-panel")).toBeNull();
  });

  it("切换至 files Tab 时才经 Suspense 加载 SessionFileTreePanel 且透传 fileTree 与 session key", async () => {
    expect(fileTreeSpy.moduleEvaluations).toBe(0);
    const user = userEvent.setup();
    const fileTree = makeSampleFileTree();

    const { rerender } = render(
      <SidePanelHarness
        fileTree={fileTree}
        initialTab="issue"
        session={makeAgentSession({ sessionId: 12 })}
      />,
    );
    expect(fileTreeSpy.moduleEvaluations).toBe(0);

    await user.click(screen.getByRole("tab", { name: "文件" }));

    const fileTreePanel = await screen.findByTestId(
      "mock-session-file-tree-panel",
    );
    expect(fileTreeSpy.moduleEvaluations).toBe(1);
    expect(fileTreePanel).toHaveAttribute("data-file-count", "1");
    expect(fileTreePanel).toHaveAttribute("data-workspace-path", "/repo/wt");
    expect(fileTreePanel).toHaveAttribute("data-mount-id", "1");
    expect(fileTreeSpy.lastProps?.fileTree).toBe(fileTree);
    expect(fileTreeSpy.lastProps?.isLoading).toBe(false);

    rerender(
      <SidePanelHarness
        fileTree={fileTree}
        initialTab="issue"
        session={makeAgentSession({ sessionId: 13 })}
      />,
    );

    expect(screen.getByTestId("mock-session-file-tree-panel")).toHaveAttribute(
      "data-mount-id",
      "2",
    );
  });
});
