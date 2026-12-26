import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { isTauriDragRegionTarget } from "../../../test/tauri-drag-region";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import type {
  WorkspaceCommitRecord,
  WorkspaceFileTreeNode,
} from "../session-workspace/session-workspace-commands";
import {
  resolveEffectiveSidePanelTab,
  type SessionSidePanelTab,
} from "../session-workspace/session-workspace-types";
import { SessionSidePanel } from "./session-side-panel";

vi.mock("../../../shared/issues/issue-query-commands", () => ({
  ISSUE_SYNC_CHANGED_EVENT: "issue-sync-changed",
  ISSUE_DETAIL_CHANGED_EVENT: "issue-detail-changed",
  fetchIssueByIdCached: vi.fn(async () => ({
    id: 12,
    number: 12,
    projectId: 1,
    title: "Test Issue",
    description: "desc",
    attachments: [],
    labels: [],
    status: "running",
    linkedSessionId: 7,
    linkedSessionStatus: "running",
    linkedSessionAttention: "none",
    linkedSessionLogPath: "/tmp/session.log",
    linkedSessionLatestOutput: null,
    linkedSessionAgentProfileId: null,
    linkedSessionDisplayMode: null,
    linkedSessionProviderSessionId: null,
    linkedSessionAgentType: null,
    createdAt: 1,
    updatedAt: 1,
    statusChangedAt: 1,
  })),
  invalidateIssueQueryCacheForProject: vi.fn(),
  invalidateIssueQueryCacheEntry: vi.fn(),
}));

vi.mock("../../../shared/commands/clipboard-commands", () => ({
  writeClipboardText: vi.fn(),
}));

function makeSubagentItem(
  overrides: Partial<SubagentDisplayItem> & { subagentId: string },
): SubagentDisplayItem {
  return {
    title: overrides.subagentId,
    status: "running",
    isRunning: overrides.status ? overrides.status === "running" : true,
    latestSummary: null,
    lastActivityOrder: 1,
    endedOrder: null,
    startedAtMs: 1_000,
    endedAtMs: null,
    ordinal: 1,
    ...overrides,
  };
}

function renderSidePanel(
  overrides: Partial<Parameters<typeof SessionSidePanel>[0]> = {},
  locale: "zh" | "en" = "zh",
) {
  const session = makeAgentSession({
    sessionId: 7,
    issueId: 12,
    issueNumber: 12,
    issueTitle: "Test Issue",
    issueStatus: "running",
    status: "running",
  });

  return render(
    <I18nProvider initialLocale={locale}>
      <SessionSidePanel
        activeTab="issue"
        baseBranch={null}
        changes={[]}
        changesErrorMessage={null}
        commitHistory={[]}
        commitHistoryErrorMessage={null}
        fileTree={[]}
        fileTreeErrorMessage={null}
        isChangesLoading={false}
        isCommitFromWorktree={false}
        isCommitHistoryLoading={false}
        isCommittedChangesExpanded={false}
        isFileTreeLoading={false}
        isUncommittedChangesExpanded={true}
        linkedIssue={{
          issueId: 12,
          issueNumber: 12,
          issueStatus: "running",
          issueTitle: "Test Issue",
        }}
        projectId={1}
        session={session}
        onActiveTabChange={vi.fn()}
        onOpenChangedFile={vi.fn()}
        onOpenCommittedChangedFile={vi.fn()}
        onOpenFile={vi.fn()}
        onOpenIssue={vi.fn()}
        onToggleCommittedChangesExpanded={vi.fn()}
        onToggleUncommittedChangesExpanded={vi.fn()}
        {...overrides}
      />
    </I18nProvider>,
  );
}

describe("SessionSidePanel Subagent Tab", () => {
  it("omits Subagent tab completely when subagents is omitted or empty and falls back activeTab='subagent' to issue panel", async () => {
    const { rerender } = renderSidePanel();

    expect(screen.queryByRole("tab", { name: /子代理/ })).toBeNull();
    expect(screen.getByRole("tab", { name: "Issue" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSidePanel
          activeTab="subagent"
          baseBranch={null}
          changes={[]}
          changesErrorMessage={null}
          commitHistory={[]}
          commitHistoryErrorMessage={null}
          fileTree={[]}
          fileTreeErrorMessage={null}
          isChangesLoading={false}
          isCommitFromWorktree={false}
          isCommitHistoryLoading={false}
          isCommittedChangesExpanded={false}
          isFileTreeLoading={false}
          isUncommittedChangesExpanded={true}
          linkedIssue={{
            issueId: 12,
            issueNumber: 12,
            issueStatus: "running",
            issueTitle: "Test Issue",
          }}
          projectId={1}
          session={makeAgentSession({ sessionId: 7, issueId: 12 })}
          subagents={[]}
          onActiveTabChange={vi.fn()}
          onOpenChangedFile={vi.fn()}
          onOpenCommittedChangedFile={vi.fn()}
          onOpenFile={vi.fn()}
          onOpenIssue={vi.fn()}
          onToggleCommittedChangesExpanded={vi.fn()}
          onToggleUncommittedChangesExpanded={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.queryByRole("tab", { name: /子代理/ })).toBeNull();
    expect(screen.getByRole("tab", { name: "Issue" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(await screen.findByText("Test Issue")).toBeInTheDocument();
  });

  it("renders '子代理' tab with running count badge in zh locale when running items exist and hides badge when all ended", () => {
    const onActiveTabChange = vi.fn();
    const { rerender } = renderSidePanel({
      subagents: [
        makeSubagentItem({
          subagentId: "s-1",
          title: "Explorer",
          status: "running",
          isRunning: true,
        }),
        makeSubagentItem({
          subagentId: "s-2",
          title: "Reviewer",
          status: "running",
          isRunning: true,
        }),
        makeSubagentItem({
          subagentId: "s-3",
          title: "Runner",
          status: "ended",
          isRunning: false,
        }),
      ],
      onActiveTabChange,
    });

    const subagentTab = screen.getByRole("tab", { name: /^子代理/ });
    expect(subagentTab).toHaveTextContent("子代理2");
    expect(within(subagentTab).getByText("子代理")).toBeInTheDocument();
    expect(within(subagentTab).getByText("2")).toBeInTheDocument();

    fireEvent.click(subagentTab);
    expect(onActiveTabChange).toHaveBeenCalledWith("subagent");

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSidePanel
          activeTab="subagent"
          baseBranch={null}
          changes={[]}
          changesErrorMessage={null}
          commitHistory={[]}
          commitHistoryErrorMessage={null}
          fileTree={[]}
          fileTreeErrorMessage={null}
          isChangesLoading={false}
          isCommitFromWorktree={false}
          isCommitHistoryLoading={false}
          isCommittedChangesExpanded={false}
          isFileTreeLoading={false}
          isUncommittedChangesExpanded={true}
          linkedIssue={null}
          projectId={1}
          session={makeAgentSession({ sessionId: 7 })}
          subagents={[
            makeSubagentItem({
              subagentId: "s-3",
              title: "Runner",
              status: "completed",
              isRunning: false,
            }),
          ]}
          onActiveTabChange={onActiveTabChange}
          onOpenChangedFile={vi.fn()}
          onOpenCommittedChangedFile={vi.fn()}
          onOpenFile={vi.fn()}
          onOpenIssue={vi.fn()}
          onToggleCommittedChangesExpanded={vi.fn()}
          onToggleUncommittedChangesExpanded={vi.fn()}
        />
      </I18nProvider>,
    );

    const updatedTab = screen.getByRole("tab", { name: "子代理" });
    expect(updatedTab).toHaveAttribute("aria-selected", "true");
    expect(updatedTab.textContent).toBe("子代理");
  });

  it("renders 'Subagent' tab in en locale", () => {
    const { rerender } = renderSidePanel(
      {
        subagents: [
          makeSubagentItem({
            subagentId: "s-1",
            title: "Explorer",
            status: "running",
            isRunning: true,
          }),
        ],
      },
      "en",
    );

    const runningTab = screen.getByRole("tab", { name: /^Subagent/ });
    expect(within(runningTab).getByText("Subagent")).toBeInTheDocument();
    expect(within(runningTab).getByText("1")).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="en">
        <SessionSidePanel
          activeTab="subagent"
          baseBranch={null}
          changes={[]}
          changesErrorMessage={null}
          commitHistory={[]}
          commitHistoryErrorMessage={null}
          fileTree={[]}
          fileTreeErrorMessage={null}
          isChangesLoading={false}
          isCommitFromWorktree={false}
          isCommitHistoryLoading={false}
          isCommittedChangesExpanded={false}
          isFileTreeLoading={false}
          isUncommittedChangesExpanded={true}
          linkedIssue={null}
          projectId={1}
          session={makeAgentSession({ sessionId: 7 })}
          subagents={[
            makeSubagentItem({
              subagentId: "s-2",
              title: "Runner",
              status: "completed",
              isRunning: false,
            }),
          ]}
          onActiveTabChange={vi.fn()}
          onOpenChangedFile={vi.fn()}
          onOpenCommittedChangedFile={vi.fn()}
          onOpenFile={vi.fn()}
          onOpenIssue={vi.fn()}
          onToggleCommittedChangesExpanded={vi.fn()}
          onToggleUncommittedChangesExpanded={vi.fn()}
        />
      </I18nProvider>,
    );

    const endedTab = screen.getByRole("tab", { name: "Subagent" });
    expect(endedTab.textContent).toBe("Subagent");
  });

  it("renders SessionSubagentPanel when activeTab='subagent' and forwards onOpenSubagentTab and activeSubagentId", () => {
    const onOpenSubagentTab = vi.fn();
    renderSidePanel({
      activeTab: "subagent",
      activeSubagentId: "s-2",
      onOpenSubagentTab,
      subagents: [
        makeSubagentItem({
          subagentId: "s-1",
          title: "First",
          status: "running",
          isRunning: true,
        }),
        makeSubagentItem({
          subagentId: "s-2",
          title: "Second",
          status: "ended",
          isRunning: false,
        }),
      ],
    });

    const secondBtn = screen.getByRole("button", { name: /Second/ });
    expect(secondBtn).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: /First/ }));
    expect(onOpenSubagentTab).toHaveBeenCalledWith("s-1");
  });

  it("preserves issue/changes/files tabs and completed open-original-session button", async () => {
    const onActiveTabChange = vi.fn();
    const onOpenOriginalSession = vi.fn();
    const completedSession = makeAgentSession({
      sessionId: 99,
      issueId: 12,
      issueNumber: 12,
      issueTitle: "Done Issue",
      issueStatus: "completed",
      status: "closed",
    });

    renderSidePanel({
      activeTab: "issue",
      session: completedSession,
      linkedIssue: {
        issueId: 12,
        issueNumber: 12,
        issueStatus: "completed",
        issueTitle: "Done Issue",
      },
      subagents: [],
      onActiveTabChange,
      onOpenOriginalSession,
    });

    fireEvent.click(screen.getByRole("tab", { name: "变更" }));
    expect(onActiveTabChange).toHaveBeenCalledWith("changes");
    fireEvent.click(screen.getByRole("tab", { name: "文件" }));
    expect(onActiveTabChange).toHaveBeenCalledWith("files");

    const openOriginalBtn = await screen.findByRole("button", {
      name: "打开原始会话",
    });
    fireEvent.click(openOriginalBtn);
    expect(onOpenOriginalSession).toHaveBeenCalledWith(completedSession);
  });
});

const SAMPLE_COMMIT: WorkspaceCommitRecord = {
  hash: "abcdef1234567890",
  shortHash: "abcdef1",
  message: "feat: expand commit timeline",
  authorName: "Alice",
  committedAt: 1,
  isPushed: false,
  isCreatedInWorktree: false,
  files: [
    {
      fileName: "app.ts",
      filePath: "src/app.ts",
      oldPath: null,
      kind: "modified",
      status: "M",
    },
  ],
};

const SAMPLE_FILE_TREE: WorkspaceFileTreeNode[] = [
  {
    id: "src",
    name: "src",
    path: "src",
    kind: "directory",
    isIgnored: false,
    children: [
      {
        id: "src/main.ts",
        name: "main.ts",
        path: "src/main.ts",
        kind: "file",
        isIgnored: false,
      },
    ],
  },
];

describe("SessionSidePanel controlled expansion state", () => {
  it("works safely in uncontrolled mode when expansion props are omitted", async () => {
    const { rerender } = renderSidePanel({
      activeTab: "changes",
      isCommittedChangesExpanded: true,
      commitHistory: [SAMPLE_COMMIT],
      fileTree: SAMPLE_FILE_TREE,
    });

    const commitButton = screen.getByRole("button", {
      name: /feat: expand commit timeline/,
    });
    expect(commitButton).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("app.ts")).not.toBeInTheDocument();

    fireEvent.click(commitButton);
    expect(commitButton).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("app.ts")).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSidePanel
          activeTab="files"
          baseBranch={null}
          changes={[]}
          changesErrorMessage={null}
          commitHistory={[SAMPLE_COMMIT]}
          commitHistoryErrorMessage={null}
          fileTree={SAMPLE_FILE_TREE}
          fileTreeErrorMessage={null}
          isChangesLoading={false}
          isCommitFromWorktree={false}
          isCommitHistoryLoading={false}
          isCommittedChangesExpanded={true}
          isFileTreeLoading={false}
          isUncommittedChangesExpanded={true}
          linkedIssue={null}
          projectId={1}
          session={makeAgentSession({ sessionId: 7 })}
          onActiveTabChange={vi.fn()}
          onOpenChangedFile={vi.fn()}
          onOpenCommittedChangedFile={vi.fn()}
          onOpenFile={vi.fn()}
          onOpenIssue={vi.fn()}
          onToggleCommittedChangesExpanded={vi.fn()}
          onToggleUncommittedChangesExpanded={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(await screen.findByText("src")).toBeInTheDocument();
    expect(screen.queryByText("main.ts")).not.toBeInTheDocument();

    // session 为 null 且省略可选 props 时使用 key="none" 安全渲染
    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSidePanel
          activeTab="files"
          baseBranch={null}
          changes={[]}
          changesErrorMessage={null}
          commitHistory={[]}
          commitHistoryErrorMessage={null}
          fileTree={SAMPLE_FILE_TREE}
          fileTreeErrorMessage={null}
          isChangesLoading={false}
          isCommitFromWorktree={false}
          isCommitHistoryLoading={false}
          isCommittedChangesExpanded={true}
          isFileTreeLoading={false}
          isUncommittedChangesExpanded={true}
          linkedIssue={null}
          projectId={1}
          session={null}
          onActiveTabChange={vi.fn()}
          onOpenChangedFile={vi.fn()}
          onOpenCommittedChangedFile={vi.fn()}
          onOpenFile={vi.fn()}
          onOpenIssue={vi.fn()}
          onToggleCommittedChangesExpanded={vi.fn()}
          onToggleUncommittedChangesExpanded={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(await screen.findByText("src")).toBeInTheDocument();
  });

  it("preserves controlled commit and file-tree expansion across tab switches and isolates by sessionId", async () => {
    const onToggleCommitSpy = vi.fn();
    const onOpenFoldersSpy = vi.fn();

    function ControlledSidePanelHarness() {
      const [activeTab, setActiveTab] =
        useState<SessionSidePanelTab>("changes");
      const [sessionId, setSessionId] = useState(7);
      const [expandedBySession, setExpandedBySession] = useState<
        Record<number, ReadonlySet<string>>
      >({
        7: new Set(["abcdef1234567890"]),
        8: new Set(),
      });
      const [foldersBySession, setFoldersBySession] = useState<
        Record<number, Record<string, boolean>>
      >({
        7: { src: true },
        8: {},
      });

      return (
        <I18nProvider initialLocale="zh">
          <div>
            <button type="button" onClick={() => setSessionId(8)}>
              switch-session-8
            </button>
            <button type="button" onClick={() => setSessionId(7)}>
              switch-session-7
            </button>
            <SessionSidePanel
              activeTab={activeTab}
              baseBranch={null}
              changes={[]}
              changesErrorMessage={null}
              commitHistory={[SAMPLE_COMMIT]}
              commitHistoryErrorMessage={null}
              expandedCommitHashes={expandedBySession[sessionId]}
              fileTree={SAMPLE_FILE_TREE}
              fileTreeErrorMessage={null}
              fileTreeOpenFolders={foldersBySession[sessionId]}
              isChangesLoading={false}
              isCommitFromWorktree={false}
              isCommitHistoryLoading={false}
              isCommittedChangesExpanded={true}
              isFileTreeLoading={false}
              isUncommittedChangesExpanded={true}
              linkedIssue={null}
              projectId={1}
              session={makeAgentSession({ sessionId })}
              onActiveTabChange={setActiveTab}
              onFileTreeOpenFoldersChange={(next) => {
                onOpenFoldersSpy(sessionId, next);
                setFoldersBySession((prev) => ({
                  ...prev,
                  [sessionId]: next,
                }));
              }}
              onOpenChangedFile={vi.fn()}
              onOpenCommittedChangedFile={vi.fn()}
              onOpenFile={vi.fn()}
              onOpenIssue={vi.fn()}
              onToggleCommit={(hash) => {
                onToggleCommitSpy(sessionId, hash);
                setExpandedBySession((prev) => {
                  const next = new Set(prev[sessionId]);
                  if (!next.delete(hash)) next.add(hash);
                  return { ...prev, [sessionId]: next };
                });
              }}
              onToggleCommittedChangesExpanded={vi.fn()}
              onToggleUncommittedChangesExpanded={vi.fn()}
            />
          </div>
        </I18nProvider>
      );
    }

    render(<ControlledSidePanelHarness />);

    // 初始 session 7 的 commit 展开状态生效
    expect(screen.getByText("app.ts")).toBeInTheDocument();

    // 切到 session 再切到 files，session 7 的文件树目录 src 保持展开
    fireEvent.click(screen.getByRole("tab", { name: "会话" }));
    fireEvent.click(screen.getByRole("tab", { name: "文件" }));
    expect(await screen.findByText("main.ts")).toBeInTheDocument();

    // 切到 session 8 后，SessionFileTreePanel 按 sessionId 重建，应用 session 8 的闭合态
    fireEvent.click(screen.getByRole("button", { name: "switch-session-8" }));
    expect(await screen.findByText("src")).toBeInTheDocument();
    expect(screen.queryByText("main.ts")).not.toBeInTheDocument();

    // 在 session 8 内点击目录展开触发 onFileTreeOpenFoldersChange
    fireEvent.click(screen.getByText("src"));
    expect(onOpenFoldersSpy).toHaveBeenCalledWith(8, { src: true });
    expect(screen.getByText("main.ts")).toBeInTheDocument();

    // 切到 changes，session 8 默认未展开，点击提交触发 onToggleCommit
    fireEvent.click(screen.getByRole("tab", { name: "变更" }));
    expect(screen.queryByText("app.ts")).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: /feat: expand commit timeline/ }),
    );
    expect(onToggleCommitSpy).toHaveBeenCalledWith(8, "abcdef1234567890");
    expect(screen.getByText("app.ts")).toBeInTheDocument();

    // 切回 session 7，仍保持各自独立状态
    fireEvent.click(screen.getByRole("button", { name: "switch-session-7" }));
    expect(screen.getByText("app.ts")).toBeInTheDocument();
  });

  it("dragRegion 省略或为 false 时顶栏不标拖拽属性，为 true 时标为 deep 且仅非交互空白可拖", () => {
    const baseProps = {
      activeTab: "issue" as const,
      changes: [],
      changesErrorMessage: null,
      commitHistory: [],
      commitHistoryErrorMessage: null,
      fileTree: [],
      fileTreeErrorMessage: null,
      isChangesLoading: false,
      isCommitFromWorktree: false,
      isCommitHistoryLoading: false,
      isCommittedChangesExpanded: false,
      isFileTreeLoading: false,
      isUncommittedChangesExpanded: false,
      linkedIssue: null,
      projectId: 1,
      session: null,
      onActiveTabChange: vi.fn(),
      onOpenChangedFile: vi.fn(),
      onOpenCommittedChangedFile: vi.fn(),
      onOpenFile: vi.fn(),
      onOpenIssue: vi.fn(),
      onToggleCommittedChangesExpanded: vi.fn(),
      onToggleUncommittedChangesExpanded: vi.fn(),
    };

    const { container, rerender } = render(
      <I18nProvider initialLocale="zh">
        <SessionSidePanel {...baseProps} />
      </I18nProvider>,
    );

    const tabs = container.querySelector(".session-side-panel__tabs")!;
    expect(tabs).not.toHaveAttribute("data-tauri-drag-region");
    expect(isTauriDragRegionTarget(tabs)).toBe(false);

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSidePanel {...baseProps} dragRegion={false} />
      </I18nProvider>,
    );
    expect(tabs).not.toHaveAttribute("data-tauri-drag-region");
    expect(isTauriDragRegionTarget(tabs)).toBe(false);

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSidePanel {...baseProps} dragRegion />
      </I18nProvider>,
    );
    expect(tabs).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(isTauriDragRegionTarget(tabs)).toBe(true);
    expect(
      isTauriDragRegionTarget(screen.getByRole("tab", { name: "变更" })),
    ).toBe(false);
  });
});

describe("resolveEffectiveSidePanelTab", () => {
  it("resolves every fallback branch for members, subagent, and other tabs", () => {
    expect(
      resolveEffectiveSidePanelTab("members", {
        hasMembersPanel: false,
        hasSubagentsPanel: false,
      }),
    ).toBe("issue");
    expect(
      resolveEffectiveSidePanelTab("members", {
        hasMembersPanel: false,
        hasSubagentsPanel: true,
      }),
    ).toBe("issue");
    expect(
      resolveEffectiveSidePanelTab("members", {
        hasMembersPanel: true,
        hasSubagentsPanel: false,
      }),
    ).toBe("members");
    expect(
      resolveEffectiveSidePanelTab("members", {
        hasMembersPanel: true,
        hasSubagentsPanel: true,
      }),
    ).toBe("members");

    expect(
      resolveEffectiveSidePanelTab("subagent", {
        hasMembersPanel: false,
        hasSubagentsPanel: false,
      }),
    ).toBe("issue");
    expect(
      resolveEffectiveSidePanelTab("subagent", {
        hasMembersPanel: true,
        hasSubagentsPanel: false,
      }),
    ).toBe("members");
    expect(
      resolveEffectiveSidePanelTab("subagent", {
        hasMembersPanel: false,
        hasSubagentsPanel: true,
      }),
    ).toBe("subagent");
    expect(
      resolveEffectiveSidePanelTab("subagent", {
        hasMembersPanel: true,
        hasSubagentsPanel: true,
      }),
    ).toBe("subagent");

    for (const tab of ["issue", "changes", "files"] as const) {
      expect(
        resolveEffectiveSidePanelTab(tab, {
          hasMembersPanel: false,
          hasSubagentsPanel: false,
        }),
      ).toBe(tab);
      expect(
        resolveEffectiveSidePanelTab(tab, {
          hasMembersPanel: true,
          hasSubagentsPanel: true,
        }),
      ).toBe(tab);
    }
  });
});

describe("SessionSidePanel members/subagent split & owner chip", () => {
  it("renders separate members and subagent tabs in variant='tabs' with independent badges and switches cleanly", () => {
    const onActiveTabChange = vi.fn();
    const onOpenMemberTab = vi.fn();
    const { rerender } = renderSidePanel({
      activeTab: "members",
      executionKind: "team",
      teamMembers: [
        {
          nodeId: "n1",
          name: "实现者",
          status: "running",
          sessionId: 501,
        },
        {
          nodeId: "n2",
          name: "审校者",
          status: "waiting_approval",
          sessionId: 502,
        },
        {
          nodeId: "n3",
          name: "归档者",
          status: "succeeded",
          sessionId: 503,
        },
      ],
      subagents: [
        makeSubagentItem({
          subagentId: "s-1",
          title: "Scanner",
          status: "running",
        }),
        makeSubagentItem({
          subagentId: "s-2",
          title: "Checker",
          status: "completed",
        }),
      ],
      onActiveTabChange,
      onOpenMemberTab,
    });

    const membersTab = screen.getByRole("tab", { name: /^小队成员/ });
    const subagentTab = screen.getByRole("tab", { name: /^子代理/ });
    expect(membersTab).toHaveAttribute("aria-selected", "true");
    expect(within(membersTab).getByText("2")).toBeInTheDocument();
    expect(within(subagentTab).getByText("1")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /实现者/ }));
    expect(onOpenMemberTab).toHaveBeenCalledWith(
      expect.objectContaining({ nodeId: "n1", sessionId: 501 }),
    );
    fireEvent.click(subagentTab);
    expect(onActiveTabChange).toHaveBeenCalledWith("subagent");
    fireEvent.click(membersTab);
    expect(onActiveTabChange).toHaveBeenCalledWith("members");

    // 活跃成员归零时隐藏角标；无成员面板时 activeTab='members' 回落至 Issue
    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSidePanel
          activeTab="members"
          changes={[]}
          changesErrorMessage={null}
          commitHistory={[]}
          commitHistoryErrorMessage={null}
          fileTree={[]}
          fileTreeErrorMessage={null}
          isChangesLoading={false}
          isCommitFromWorktree={false}
          isCommitHistoryLoading={false}
          isCommittedChangesExpanded={false}
          isFileTreeLoading={false}
          isUncommittedChangesExpanded={false}
          linkedIssue={null}
          projectId={1}
          session={makeAgentSession({ sessionId: 7 })}
          subagents={[]}
          teamMembers={[
            {
              nodeId: "n3",
              name: "归档者",
              status: "succeeded",
              sessionId: 503,
            },
          ]}
          onActiveTabChange={onActiveTabChange}
          onOpenChangedFile={vi.fn()}
          onOpenCommittedChangedFile={vi.fn()}
          onOpenFile={vi.fn()}
          onOpenIssue={vi.fn()}
          onToggleCommittedChangesExpanded={vi.fn()}
          onToggleUncommittedChangesExpanded={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("tab", { name: "小队成员" }).textContent).toBe(
      "小队成员",
    );
    expect(screen.queryByRole("tab", { name: /子代理/ })).toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSidePanel
          activeTab="members"
          changes={[]}
          changesErrorMessage={null}
          commitHistory={[]}
          commitHistoryErrorMessage={null}
          fileTree={[]}
          fileTreeErrorMessage={null}
          isChangesLoading={false}
          isCommitFromWorktree={false}
          isCommitHistoryLoading={false}
          isCommittedChangesExpanded={false}
          isFileTreeLoading={false}
          isUncommittedChangesExpanded={false}
          linkedIssue={null}
          projectId={1}
          session={makeAgentSession({ sessionId: 7 })}
          subagents={[]}
          onActiveTabChange={onActiveTabChange}
          onOpenChangedFile={vi.fn()}
          onOpenCommittedChangedFile={vi.fn()}
          onOpenFile={vi.fn()}
          onOpenIssue={vi.fn()}
          onToggleCommittedChangesExpanded={vi.fn()}
          onToggleUncommittedChangesExpanded={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("tab", { name: /小队成员/ })).toBeNull();
    expect(screen.getByRole("tab", { name: "会话" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("renders drawer owner chip only on subagent drawer with non-empty label and maps optional title and status dot", () => {
    const subagents = [
      makeSubagentItem({
        subagentId: "s-1",
        title: "Scanner",
        status: "running",
      }),
    ];

    const { container, rerender } = renderSidePanel({
      variant: "drawer",
      activeTab: "subagent",
      subagents,
    });
    expect(
      container.querySelector(".exec-right-drawer__agent-chip"),
    ).toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSidePanel
          activeTab="subagent"
          changes={[]}
          changesErrorMessage={null}
          commitHistory={[]}
          commitHistoryErrorMessage={null}
          fileTree={[]}
          fileTreeErrorMessage={null}
          isChangesLoading={false}
          isCommitFromWorktree={false}
          isCommitHistoryLoading={false}
          isCommittedChangesExpanded={false}
          isFileTreeLoading={false}
          isUncommittedChangesExpanded={false}
          linkedIssue={null}
          projectId={1}
          session={makeAgentSession({ sessionId: 7 })}
          subagentOwnerLabel="   "
          subagents={subagents}
          variant="drawer"
          onActiveTabChange={vi.fn()}
          onOpenChangedFile={vi.fn()}
          onOpenCommittedChangedFile={vi.fn()}
          onOpenFile={vi.fn()}
          onOpenIssue={vi.fn()}
          onToggleCommittedChangesExpanded={vi.fn()}
          onToggleUncommittedChangesExpanded={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      container.querySelector(".exec-right-drawer__agent-chip"),
    ).toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSidePanel
          activeTab="members"
          changes={[]}
          changesErrorMessage={null}
          commitHistory={[]}
          commitHistoryErrorMessage={null}
          executionKind="team"
          fileTree={[]}
          fileTreeErrorMessage={null}
          isChangesLoading={false}
          isCommitFromWorktree={false}
          isCommitHistoryLoading={false}
          isCommittedChangesExpanded={false}
          isFileTreeLoading={false}
          isUncommittedChangesExpanded={false}
          linkedIssue={null}
          projectId={1}
          session={makeAgentSession({ sessionId: 7 })}
          subagentOwnerLabel="编码专家"
          subagents={subagents}
          variant="drawer"
          onActiveTabChange={vi.fn()}
          onOpenChangedFile={vi.fn()}
          onOpenCommittedChangedFile={vi.fn()}
          onOpenFile={vi.fn()}
          onOpenIssue={vi.fn()}
          onToggleCommittedChangesExpanded={vi.fn()}
          onToggleUncommittedChangesExpanded={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      container.querySelector(".exec-right-drawer__agent-chip"),
    ).toBeNull();

    // 非空 label，省略 status 与 title 时默认无状态点且 title 回退为 trimmed label
    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSidePanel
          activeTab="subagent"
          changes={[]}
          changesErrorMessage={null}
          commitHistory={[]}
          commitHistoryErrorMessage={null}
          fileTree={[]}
          fileTreeErrorMessage={null}
          isChangesLoading={false}
          isCommitFromWorktree={false}
          isCommitHistoryLoading={false}
          isCommittedChangesExpanded={false}
          isFileTreeLoading={false}
          isUncommittedChangesExpanded={false}
          linkedIssue={null}
          projectId={1}
          session={makeAgentSession({ sessionId: 7 })}
          subagentOwnerLabel="  编码专家  "
          subagents={subagents}
          variant="drawer"
          onActiveTabChange={vi.fn()}
          onOpenChangedFile={vi.fn()}
          onOpenCommittedChangedFile={vi.fn()}
          onOpenFile={vi.fn()}
          onOpenIssue={vi.fn()}
          onToggleCommittedChangesExpanded={vi.fn()}
          onToggleUncommittedChangesExpanded={vi.fn()}
        />
      </I18nProvider>,
    );
    const chipOmittedMeta = container.querySelector(
      ".exec-right-drawer__agent-chip",
    )!;
    expect(chipOmittedMeta).toHaveAttribute("title", "编码专家");
    expect(chipOmittedMeta.textContent).toBe("编码专家");
    expect(chipOmittedMeta.querySelector(".exec-dot")).toBeNull();

    // 显式 null status 与空白 title 同样回退
    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSidePanel
          activeTab="subagent"
          changes={[]}
          changesErrorMessage={null}
          commitHistory={[]}
          commitHistoryErrorMessage={null}
          fileTree={[]}
          fileTreeErrorMessage={null}
          isChangesLoading={false}
          isCommitFromWorktree={false}
          isCommitHistoryLoading={false}
          isCommittedChangesExpanded={false}
          isFileTreeLoading={false}
          isUncommittedChangesExpanded={false}
          linkedIssue={null}
          projectId={1}
          session={makeAgentSession({ sessionId: 7 })}
          subagentOwnerLabel="  编码专家  "
          subagentOwnerStatus={null}
          subagentOwnerTitle="   "
          subagents={subagents}
          variant="drawer"
          onActiveTabChange={vi.fn()}
          onOpenChangedFile={vi.fn()}
          onOpenCommittedChangedFile={vi.fn()}
          onOpenFile={vi.fn()}
          onOpenIssue={vi.fn()}
          onToggleCommittedChangesExpanded={vi.fn()}
          onToggleUncommittedChangesExpanded={vi.fn()}
        />
      </I18nProvider>,
    );
    const chipNoStatus = container.querySelector(
      ".exec-right-drawer__agent-chip",
    )!;
    expect(chipNoStatus).toHaveAttribute("title", "编码专家");
    expect(chipNoStatus.textContent).toBe("编码专家");
    expect(chipNoStatus.querySelector(".exec-dot")).toBeNull();

    const statusCases: Array<{
      status:
        | "running"
        | "waiting_approval"
        | "failed"
        | "succeeded"
        | "pending";
      expectedClass: string;
    }> = [
      { status: "running", expectedClass: "exec-dot exec-dot--running" },
      {
        status: "waiting_approval",
        expectedClass: "exec-dot exec-dot--confirm",
      },
      { status: "failed", expectedClass: "exec-dot exec-dot--confirm" },
      { status: "succeeded", expectedClass: "exec-dot exec-dot--done" },
      { status: "pending", expectedClass: "exec-dot exec-dot--stopped" },
    ];
    for (const { status, expectedClass } of statusCases) {
      rerender(
        <I18nProvider initialLocale="zh">
          <SessionSidePanel
            activeTab="subagent"
            changes={[]}
            changesErrorMessage={null}
            commitHistory={[]}
            commitHistoryErrorMessage={null}
            fileTree={[]}
            fileTreeErrorMessage={null}
            isChangesLoading={false}
            isCommitFromWorktree={false}
            isCommitHistoryLoading={false}
            isCommittedChangesExpanded={false}
            isFileTreeLoading={false}
            isUncommittedChangesExpanded={false}
            linkedIssue={null}
            projectId={1}
            session={makeAgentSession({ sessionId: 7 })}
            subagentOwnerLabel="编码专家"
            subagentOwnerStatus={status}
            subagentOwnerTitle="实现节点 · 编码专家"
            subagents={subagents}
            variant="drawer"
            onActiveTabChange={vi.fn()}
            onOpenChangedFile={vi.fn()}
            onOpenCommittedChangedFile={vi.fn()}
            onOpenFile={vi.fn()}
            onOpenIssue={vi.fn()}
            onToggleCommittedChangesExpanded={vi.fn()}
            onToggleUncommittedChangesExpanded={vi.fn()}
          />
        </I18nProvider>,
      );
      const chip = container.querySelector(".exec-right-drawer__agent-chip")!;
      expect(chip).toHaveAttribute("title", "实现节点 · 编码专家");
      expect(chip.querySelector(".exec-dot")).toHaveAttribute(
        "class",
        expectedClass,
      );
    }
  });

  it("resets subagent filter tab back to '全部' across subagentContextKey A -> B -> A switches", () => {
    const subagents = [
      makeSubagentItem({
        subagentId: "s-run",
        title: "Running One",
        status: "running",
      }),
      makeSubagentItem({
        subagentId: "s-done",
        title: "Done One",
        status: "completed",
      }),
    ];

    const renderWithContextKey = (contextKey: string | null) => (
      <I18nProvider initialLocale="zh">
        <SessionSidePanel
          activeTab="subagent"
          changes={[]}
          changesErrorMessage={null}
          commitHistory={[]}
          commitHistoryErrorMessage={null}
          fileTree={[]}
          fileTreeErrorMessage={null}
          isChangesLoading={false}
          isCommitFromWorktree={false}
          isCommitHistoryLoading={false}
          isCommittedChangesExpanded={false}
          isFileTreeLoading={false}
          isUncommittedChangesExpanded={false}
          linkedIssue={null}
          projectId={1}
          session={makeAgentSession({ sessionId: 7 })}
          subagentContextKey={contextKey}
          subagents={subagents}
          variant="drawer"
          onActiveTabChange={vi.fn()}
          onOpenChangedFile={vi.fn()}
          onOpenCommittedChangedFile={vi.fn()}
          onOpenFile={vi.fn()}
          onOpenIssue={vi.fn()}
          onToggleCommittedChangesExpanded={vi.fn()}
          onToggleUncommittedChangesExpanded={vi.fn()}
        />
      </I18nProvider>
    );

    const { rerender } = render(renderWithContextKey("member:10"));
    expect(screen.getByRole("tab", { name: "全部 (2)" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    fireEvent.click(screen.getByRole("tab", { name: "运行中 (1)" }));
    expect(screen.getByRole("tab", { name: "运行中 (1)" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // 切换到 B -> 复位回「全部」
    rerender(renderWithContextKey("member:20"));
    expect(screen.getByRole("tab", { name: "全部 (2)" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    fireEvent.click(screen.getByRole("tab", { name: "已完成 (1)" }));
    expect(screen.getByRole("tab", { name: "已完成 (1)" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // 切回 A -> 仍复位回「全部」
    rerender(renderWithContextKey("member:10"));
    expect(screen.getByRole("tab", { name: "全部 (2)" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // 省略 subagentContextKey 时默认回退到 session.sessionId（7 -> 8 复位）；session 为 null 时稳定回退到 "none"
    const renderWithSession = (sessionId: number | null) => (
      <I18nProvider initialLocale="zh">
        <SessionSidePanel
          activeTab="subagent"
          changes={[]}
          changesErrorMessage={null}
          commitHistory={[]}
          commitHistoryErrorMessage={null}
          fileTree={[]}
          fileTreeErrorMessage={null}
          isChangesLoading={false}
          isCommitFromWorktree={false}
          isCommitHistoryLoading={false}
          isCommittedChangesExpanded={false}
          isFileTreeLoading={false}
          isUncommittedChangesExpanded={false}
          linkedIssue={null}
          projectId={1}
          session={sessionId === null ? null : makeAgentSession({ sessionId })}
          subagents={subagents}
          variant="drawer"
          onActiveTabChange={vi.fn()}
          onOpenChangedFile={vi.fn()}
          onOpenCommittedChangedFile={vi.fn()}
          onOpenFile={vi.fn()}
          onOpenIssue={vi.fn()}
          onToggleCommittedChangesExpanded={vi.fn()}
          onToggleUncommittedChangesExpanded={vi.fn()}
        />
      </I18nProvider>
    );

    rerender(renderWithSession(7));
    fireEvent.click(screen.getByRole("tab", { name: "运行中 (1)" }));
    expect(screen.getByRole("tab", { name: "运行中 (1)" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    rerender(renderWithSession(8));
    expect(screen.getByRole("tab", { name: "全部 (2)" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    fireEvent.click(screen.getByRole("tab", { name: "已完成 (1)" }));
    expect(screen.getByRole("tab", { name: "已完成 (1)" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    rerender(renderWithSession(null));
    expect(screen.getByRole("tab", { name: "全部 (2)" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // 连续 null -> null 重渲染保持同一 "none" key，筛选 Tab 不被错误重置
    fireEvent.click(screen.getByRole("tab", { name: "运行中 (1)" }));
    rerender(renderWithSession(null));
    expect(screen.getByRole("tab", { name: "运行中 (1)" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });
});
