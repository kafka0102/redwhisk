import fs from "node:fs";
import path from "node:path";

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import * as managedSkillCommands from "../../../shared/agent-skills/managed-skill-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import type { SessionSidePanelTab } from "../session-workspace/session-workspace-types";
import type { useSessionWorkspaceCache } from "../session-workspace/use-session-workspace-cache";
import { ExecutionRightDock } from "./execution-right-dock";
import { ExecutionRightRail } from "./execution-right-rail";
import { SessionIssuePanel } from "./session-issue-panel";
import { SessionSidePanel } from "./session-side-panel";
import { clearSessionSkillReceiptsCacheForTest } from "./session-skill-receipts-cache";
import type { TeamMemberCardItem } from "./session-subagent-panel";

vi.mock("../../../shared/issues/issue-query-commands", () => ({
  ISSUE_SYNC_CHANGED_EVENT: "issue-sync-changed",
  ISSUE_DETAIL_CHANGED_EVENT: "issue-detail-changed",
  fetchIssueByIdCached: vi.fn().mockResolvedValue({
    id: 8,
    number: 8,
    projectId: 1,
    title: "Existing",
    description: "desc",
    attachments: [],
    labels: [],
    status: "running",
    linkedSessionId: 44,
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
  }),
  invalidateIssueQueryCacheForProject: vi.fn(),
  invalidateIssueQueryCacheEntry: vi.fn(),
}));

type WorkspaceCacheResult = ReturnType<typeof useSessionWorkspaceCache>;

function makeWorkspaceCacheMock(
  overrides: Partial<WorkspaceCacheResult> = {},
): WorkspaceCacheResult {
  return {
    activeWorkspaceTab: "session",
    sidePanelTab: "issue",
    setSidePanelTab: vi.fn(),
    cacheVersion: 0,
    getWorkspaceTabState: () => ({
      activeWorkspaceTab: "session",
      fileTab: null,
      changeTab: null,
      openSubagentIds: [],
    }),
    selectWorkspaceTabForSession: vi.fn(),
    openFilePathForSession: vi.fn(),
    openSubagentTabForSession: vi.fn(),
    changes: [],
    changedFileKinds: new Map(),
    directoryKinds: new Map(),
    changesErrorMessage: null,
    commitHistory: [],
    isCommitFromWorktree: false,
    baseBranch: null,
    commitHistoryErrorMessage: null,
    fileTree: [],
    fileTreeErrorMessage: null,
    isCommitHistoryLoading: false,
    isChangesLoading: false,
    isFileTreeLoading: false,
    openChange: vi.fn(),
    openCommittedChange: vi.fn(),
    openCommitChanges: vi.fn(),
    openFile: vi.fn(),
    loadDirectory: vi.fn(),
    toggleCommittedChangesExpanded: vi.fn(),
    toggleUncommittedChangesExpanded: vi.fn(),
    committedChangesExpanded: false,
    uncommittedChangesExpanded: false,
    expandedCommitHashes: new Set(),
    toggleCommitExpanded: vi.fn(),
    fileTreeOpenFolders: {},
    setFileTreeOpenFolders: vi.fn(),
    hasMoreCommitHistory: false,
    isLoadingMoreCommitHistory: false,
    loadMoreCommitHistoryErrorMessage: null,
    loadMoreCommitHistory: vi.fn(),
    ...overrides,
  } as unknown as WorkspaceCacheResult;
}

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

function makeTeamMember(
  overrides: Partial<TeamMemberCardItem> & { nodeId: string; name: string },
): TeamMemberCardItem {
  return {
    status: "running",
    sessionId: 501,
    ...overrides,
  };
}

describe("ExecutionRightRail & ExecutionRightDock", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(
      managedSkillCommands,
      "listSessionSkillReceipts",
    ).mockResolvedValue({ receipts: [] });
  });

  it("keeps 38px fixed width rules in stylesheets", () => {
    const sidePanelCss = fs.readFileSync(
      path.resolve(process.cwd(), "src/shared/styles/session-side-panel.css"),
      "utf8",
    );
    const shellCss = fs.readFileSync(
      path.resolve(process.cwd(), "src/shared/styles/session-shell.css"),
      "utf8",
    );

    expect(sidePanelCss).toMatch(/\.exec-right-rail\s*\{[\s\S]*?width:\s*38px/);
    expect(shellCss).toMatch(
      /\.agents-workspace--with-right-rail\s*\{[\s\S]*?38px/,
    );
  });

  it("collapses by default when isOpen is omitted, expands on rail click, switches panels, and collapses on same icon or drawer close", async () => {
    const user = userEvent.setup();
    const session = makeAgentSession({
      sessionId: 10,
      issueId: null,
      issueTitle: null,
      title: "自由对话",
    });
    const setSidePanelTab = vi.fn();
    const workspaceCache = makeWorkspaceCacheMock({
      setSidePanelTab,
    });

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <ExecutionRightDock
          activeSubagentId={null}
          activeSubagents={[
            makeSubagentItem({ subagentId: "sub-1", title: "Explorer" }),
          ]}
          effectiveSidePanelTab="issue"
          isOpeningOriginalSession={false}
          linkedIssue={null}
          resizeAriaLabel="调整侧栏宽度"
          selectedSession={session}
          sidePanelWidth={360}
          workspaceCache={workspaceCache}
          onOpenOriginalSession={vi.fn()}
          onOpenSubagentTab={vi.fn()}
          onSplitterKeyDown={vi.fn()}
          onSplitterMouseDown={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.queryByRole("separator")).toBeNull();
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(
      screen.getByRole("navigation", { name: "右侧辅助栏" }),
    ).toBeInTheDocument();

    // 点击执行信息图标展开抽屉，且省略 onPromoteToWorkflow 时不渲染「转为工作流并建 Issue」
    await user.click(screen.getByRole("button", { name: "执行信息" }));
    expect(screen.getByRole("separator")).toBeInTheDocument();
    expect(screen.getByRole("complementary")).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "转为工作流并建 Issue" }),
    ).toBeNull();
    expect(setSidePanelTab).toHaveBeenCalledWith("issue");

    // 直接切换到代码目录、变更与 Subagent 抽屉
    await user.click(screen.getByRole("button", { name: "代码目录" }));
    expect(
      screen.getByRole("button", { name: "收起面板" }),
    ).toBeInTheDocument();
    expect(setSidePanelTab).toHaveBeenCalledWith("files");
    expect(
      document.querySelector(".exec-right-drawer__title")?.textContent,
    ).toBe("代码目录");

    await user.click(screen.getByRole("button", { name: "变更" }));
    expect(setSidePanelTab).toHaveBeenCalledWith("changes");
    expect(
      document.querySelector(".exec-right-drawer__title")?.textContent,
    ).toBe("变更");

    await user.click(screen.getByRole("button", { name: "Subagent" }));
    expect(setSidePanelTab).toHaveBeenCalledWith("subagent");
    expect(
      document.querySelector(".exec-right-drawer__title")?.textContent,
    ).toBe("Subagent");

    // 先切到 Subagent 抽屉并验证 4 按钮；当 subagents 清空且未传 teamMembers/team 时自动回落到执行信息抽屉
    rerender(
      <I18nProvider initialLocale="zh">
        <ExecutionRightDock
          activeSubagentId={null}
          activeSubagents={[]}
          effectiveSidePanelTab="issue"
          isOpeningOriginalSession={false}
          linkedIssue={null}
          resizeAriaLabel="调整侧栏宽度"
          selectedSession={session}
          sidePanelWidth={360}
          workspaceCache={workspaceCache}
          onOpenOriginalSession={vi.fn()}
          onOpenSubagentTab={vi.fn()}
          onSplitterKeyDown={vi.fn()}
          onSplitterMouseDown={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      document.querySelector(".exec-right-drawer__title")?.textContent,
    ).toBe("执行信息");

    // 再次点击当前激活图标收起抽屉
    await user.click(screen.getByRole("button", { name: "执行信息" }));
    expect(screen.queryByRole("complementary")).toBeNull();

    // 重新展开后点击抽屉头关闭 × 收起
    await user.click(screen.getByRole("button", { name: "执行信息" }));
    expect(screen.getByRole("complementary")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "收起面板" }));
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("renders changes badge only when changesCount > 0 and isolates all three branches of the 4th rail button", () => {
    const { container, rerender } = render(
      <I18nProvider initialLocale="zh">
        <ExecutionRightRail
          activeTab={null}
          changesCount={0}
          executionKind="agent"
          isOpen={false}
          subagents={[]}
          teamMembers={[]}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(container.querySelectorAll(".right-rail__btn")).toHaveLength(3);
    expect(container.querySelector(".right-rail__badge")).toBeNull();
    expect(screen.queryByRole("button", { name: "小队成员" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Subagent" })).toBeNull();

    // 仅 executionKind === "team" 为真，其余两项为空
    rerender(
      <I18nProvider initialLocale="zh">
        <ExecutionRightRail
          activeTab={null}
          changesCount={4}
          executionKind="team"
          isOpen={false}
          subagents={[]}
          teamMembers={[]}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(container.querySelectorAll(".right-rail__btn")).toHaveLength(4);
    expect(
      screen.getByRole("button", { name: "小队成员" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "小队成员" })).toHaveAttribute(
      "data-rail-tab",
      "members",
    );
    expect(
      screen
        .getByRole("button", { name: "变更" })
        .querySelector(".right-rail__badge")?.textContent,
    ).toBe("4");
    expect(
      screen
        .getByRole("button", { name: "小队成员" })
        .querySelector(".right-rail__badge"),
    ).toBeNull();

    // 仅 subagents.length > 0 为真，executionKind 非 team 且 teamMembers 为空
    rerender(
      <I18nProvider initialLocale="zh">
        <ExecutionRightRail
          activeTab={null}
          changesCount={0}
          executionKind="agent"
          isOpen={false}
          subagents={[
            makeSubagentItem({ subagentId: "s1", status: "running" }),
            makeSubagentItem({ subagentId: "s2", status: "completed" }),
          ]}
          teamMembers={[]}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(container.querySelectorAll(".right-rail__btn")).toHaveLength(4);
    expect(screen.getByRole("button", { name: "Subagent" })).toHaveAttribute(
      "data-rail-tab",
      "subagent",
    );
    expect(
      screen
        .getByRole("button", { name: "Subagent" })
        .querySelector(".right-rail__badge")?.textContent,
    ).toBe("1");

    // 仅 teamMembers.length > 0 为真，executionKind 非 team 且 subagents 为空
    rerender(
      <I18nProvider initialLocale="zh">
        <ExecutionRightRail
          activeTab={null}
          changesCount={0}
          executionKind="agent"
          isOpen={false}
          subagents={[]}
          teamMembers={[
            makeTeamMember({
              nodeId: "n1",
              name: "审校者",
              status: "waiting_approval",
              sessionId: 801,
            }),
            makeTeamMember({
              nodeId: "n2",
              name: "完成者",
              status: "succeeded",
              sessionId: 802,
            }),
          ]}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(container.querySelectorAll(".right-rail__btn")).toHaveLength(4);
    expect(screen.getByRole("button", { name: "小队成员" })).toHaveAttribute(
      "data-rail-tab",
      "members",
    );
    expect(
      screen
        .getByRole("button", { name: "小队成员" })
        .querySelector(".right-rail__badge")?.textContent,
    ).toBe("1");

    // 小队且存在 Subagent 时，5 个按钮共存且各自独立统计角标
    rerender(
      <I18nProvider initialLocale="zh">
        <ExecutionRightRail
          activeTab={null}
          changesCount={0}
          executionKind="team"
          isOpen={false}
          subagents={[
            makeSubagentItem({ subagentId: "s1", status: "running" }),
            makeSubagentItem({ subagentId: "s2", status: "running" }),
            makeSubagentItem({ subagentId: "s3", status: "completed" }),
          ]}
          teamMembers={[
            makeTeamMember({
              nodeId: "n1",
              name: "审校者",
              status: "waiting_approval",
              sessionId: 801,
            }),
            makeTeamMember({
              nodeId: "n2",
              name: "完成者",
              status: "succeeded",
              sessionId: 802,
            }),
          ]}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(container.querySelectorAll(".right-rail__btn")).toHaveLength(5);
    expect(screen.getByRole("button", { name: "小队成员" })).toHaveAttribute(
      "data-rail-tab",
      "members",
    );
    expect(
      screen
        .getByRole("button", { name: "小队成员" })
        .querySelector(".right-rail__badge")?.textContent,
    ).toBe("1");
    expect(screen.getByRole("button", { name: "Subagent" })).toHaveAttribute(
      "data-rail-tab",
      "subagent",
    );
    expect(
      screen
        .getByRole("button", { name: "Subagent" })
        .querySelector(".right-rail__badge")?.textContent,
    ).toBe("2");
  });

  it("forwards all optional ExecutionRightDock props when provided and handles controlled close & callbacks", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onOpenChange = vi.fn();
    const onOpenMemberTab = vi.fn();
    const onPromoteToWorkflow = vi.fn();
    const session = makeAgentSession({
      sessionId: 77,
      issueId: null,
      issueTitle: null,
      title: "Team Free Chat",
    });

    function ControlledDockHarness() {
      const [isOpen, setIsOpen] = useState(true);
      const [tab, setTab] = useState<SessionSidePanelTab>("issue");
      const workspaceCache = makeWorkspaceCacheMock({
        sidePanelTab: tab,
        setSidePanelTab: setTab,
      });
      return (
        <ExecutionRightDock
          activeMemberSessionId={501}
          activeSubagentId={null}
          activeSubagents={[]}
          effectiveSidePanelTab={tab}
          executionKind="team"
          isOpen={isOpen}
          isOpeningOriginalSession={false}
          linkedIssue={null}
          resizeAriaLabel="调整侧栏宽度"
          selectedSession={session}
          sidePanelWidth={360}
          teamMembers={[
            makeTeamMember({
              nodeId: "n1",
              name: "主实现",
              status: "running",
              sessionId: 501,
            }),
          ]}
          workspaceCache={workspaceCache}
          onClose={() => {
            onClose();
            setIsOpen(false);
          }}
          onOpenChange={(nextOpen) => {
            onOpenChange(nextOpen);
            setIsOpen(nextOpen);
          }}
          onOpenMemberTab={onOpenMemberTab}
          onOpenOriginalSession={vi.fn()}
          onOpenSubagentTab={vi.fn()}
          onPromoteToWorkflow={onPromoteToWorkflow}
          onSplitterKeyDown={vi.fn()}
          onSplitterMouseDown={vi.fn()}
        />
      );
    }

    render(
      <I18nProvider initialLocale="zh">
        <ControlledDockHarness />
      </I18nProvider>,
    );

    await user.click(
      screen.getByRole("button", { name: "转为工作流并建 Issue" }),
    );
    expect(onPromoteToWorkflow).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "小队成员" }));
    expect(
      document.querySelector(".exec-right-drawer__title")?.textContent,
    ).toBe("小队成员");

    const memberBtn = screen.getByRole("button", { name: /主实现/ });
    expect(memberBtn).toHaveAttribute("aria-pressed", "true");
    await user.click(memberBtn);
    expect(onOpenMemberTab).toHaveBeenCalledWith(
      expect.objectContaining({ nodeId: "n1", sessionId: 501 }),
    );

    await user.click(screen.getByRole("button", { name: "收起面板" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("distinguishes SessionSidePanel variant='tabs' vs 'drawer' and drawer team/subagent titles", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const session = makeAgentSession({
      sessionId: 33,
      issueId: 12,
      issueNumber: 12,
      issueTitle: "Linked Issue",
    });

    const { container, rerender } = render(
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
          linkedIssue={{
            issueId: 12,
            issueNumber: 12,
            issueStatus: "running",
            issueTitle: "Linked Issue",
          }}
          projectId={1}
          session={session}
          subagents={[makeSubagentItem({ subagentId: "s1" })]}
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
      container.querySelector('.session-side-panel__tabs[role="tablist"]'),
    ).toBeInTheDocument();
    expect(
      container.querySelector(".exec-right-drawer__agent-chip"),
    ).toBeNull();
    expect(container.querySelector(".exec-right-drawer__head")).toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSidePanel
          activeTab="subagent"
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
          linkedIssue={{
            issueId: 12,
            issueNumber: 12,
            issueStatus: "running",
            issueTitle: "Linked Issue",
          }}
          projectId={1}
          session={session}
          subagents={[makeSubagentItem({ subagentId: "s1" })]}
          variant="drawer"
          onActiveTabChange={vi.fn()}
          onClose={onClose}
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
      container.querySelector('.session-side-panel__tabs[role="tablist"]'),
    ).toBeNull();
    expect(container.querySelector(".exec-right-drawer__head")).not.toBeNull();
    expect(
      document.querySelector(".exec-right-drawer__title")?.textContent,
    ).toBe("Subagent");
    await user.click(screen.getByRole("button", { name: "收起面板" }));
    expect(onClose).toHaveBeenCalledTimes(1);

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
          linkedIssue={{
            issueId: 12,
            issueNumber: 12,
            issueStatus: "running",
            issueTitle: "Linked Issue",
          }}
          projectId={1}
          session={session}
          subagents={[makeSubagentItem({ subagentId: "s1" })]}
          variant="drawer"
          onActiveTabChange={vi.fn()}
          onClose={onClose}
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
      document.querySelector(".exec-right-drawer__title")?.textContent,
    ).toBe("小队成员");

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSidePanel
          activeTab="issue"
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
          linkedIssue={{
            issueId: 12,
            issueNumber: 12,
            issueStatus: "running",
            issueTitle: "Linked Issue",
          }}
          projectId={1}
          session={session}
          subagents={[]}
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
      document.querySelector(".exec-right-drawer__title")?.textContent,
    ).toBe("当前执行任务");
  });

  it("renders SessionSkillReceiptsSection in SessionIssuePanel and guards promote button on issueId === null && onPromoteToWorkflow", async () => {
    clearSessionSkillReceiptsCacheForTest();
    const user = userEvent.setup();
    const receiptSpy = vi
      .spyOn(managedSkillCommands, "listSessionSkillReceipts")
      .mockResolvedValue({
        receipts: [
          {
            id: 9,
            sessionId: 44,
            skillId: 2,
            sourceKind: "managed",
            skillName: "code-review",
            deliveryMode: "codex_home",
            materializedPath: "/tmp/skills/code-review",
            byteSize: 512,
            contentSha256: "hash",
            verified: true,
            createdAt: 1_700_000_000,
          },
        ],
      });
    const onPromoteToWorkflow = vi.fn();
    const session = makeAgentSession({ sessionId: 44, issueId: null });

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <SessionIssuePanel
          issueId={null}
          issueTitle={null}
          projectId={1}
          session={session}
          onOpenIssue={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(receiptSpy).toHaveBeenCalledWith({ sessionId: 44 });
    expect(await screen.findByText("code-review")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "转为工作流并建 Issue" }),
    ).toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionIssuePanel
          issueId={null}
          issueTitle={null}
          projectId={1}
          session={session}
          onOpenIssue={vi.fn()}
          onPromoteToWorkflow={onPromoteToWorkflow}
        />
      </I18nProvider>,
    );

    await user.click(
      screen.getByRole("button", { name: "转为工作流并建 Issue" }),
    );
    expect(onPromoteToWorkflow).toHaveBeenCalledTimes(1);

    // 即使传入 onPromoteToWorkflow，只要存在关联 Issue 就不渲染「转为工作流并建 Issue」
    rerender(
      <I18nProvider initialLocale="zh">
        <SessionIssuePanel
          issueId={8}
          issueTitle="Existing"
          projectId={1}
          session={makeAgentSession({ sessionId: 44, issueId: 8 })}
          onOpenIssue={vi.fn()}
          onPromoteToWorkflow={onPromoteToWorkflow}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("code-review")).toBeInTheDocument();
    });
    expect(
      screen.queryByRole("button", { name: "转为工作流并建 Issue" }),
    ).toBeNull();
  });

  it("keeps ExecutionRightDock on team drawer when only executionKind='team' is provided", async () => {
    const user = userEvent.setup();
    const session = makeAgentSession({
      sessionId: 101,
      issueId: null,
      issueTitle: null,
      title: "Team Only",
    });

    render(
      <I18nProvider initialLocale="zh">
        <ExecutionRightDock
          activeSubagentId={null}
          activeSubagents={[]}
          effectiveSidePanelTab="issue"
          executionKind="team"
          isOpeningOriginalSession={false}
          linkedIssue={null}
          resizeAriaLabel="调整侧栏宽度"
          selectedSession={session}
          sidePanelWidth={360}
          workspaceCache={makeWorkspaceCacheMock()}
          onOpenOriginalSession={vi.fn()}
          onOpenSubagentTab={vi.fn()}
          onSplitterKeyDown={vi.fn()}
          onSplitterMouseDown={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "小队成员" }));
    expect(screen.getByRole("complementary")).toBeInTheDocument();
    expect(
      document.querySelector(".exec-right-drawer__title")?.textContent,
    ).toBe("小队成员");
  });

  it("keeps ExecutionRightDock on members drawer when only non-empty teamMembers is provided", async () => {
    const user = userEvent.setup();
    const session = makeAgentSession({
      sessionId: 102,
      issueId: null,
      issueTitle: null,
      title: "Members Only",
    });

    render(
      <I18nProvider initialLocale="zh">
        <ExecutionRightDock
          activeSubagentId={null}
          activeSubagents={[]}
          effectiveSidePanelTab="issue"
          executionKind="agent"
          isOpeningOriginalSession={false}
          linkedIssue={null}
          resizeAriaLabel="调整侧栏宽度"
          selectedSession={session}
          sidePanelWidth={360}
          teamMembers={[
            makeTeamMember({
              nodeId: "n-only",
              name: "唯一成员",
              status: "running",
              sessionId: 601,
            }),
          ]}
          workspaceCache={makeWorkspaceCacheMock()}
          onOpenOriginalSession={vi.fn()}
          onOpenSubagentTab={vi.fn()}
          onSplitterKeyDown={vi.fn()}
          onSplitterMouseDown={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "小队成员" }));
    expect(screen.getByRole("complementary")).toBeInTheDocument();
    expect(
      document.querySelector(".exec-right-drawer__title")?.textContent,
    ).toBe("小队成员");
    expect(
      screen.getByRole("button", { name: /唯一成员/ }),
    ).toBeInTheDocument();
  });

  it("keeps SessionSidePanel on members drawer when only executionKind='team' or only non-empty teamMembers is provided", () => {
    const session = makeAgentSession({
      sessionId: 103,
      issueId: null,
      issueTitle: null,
      title: "SidePanel Isolation",
    });

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <SessionSidePanel
          activeTab="subagent"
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
          session={session}
          subagents={[]}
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
      document.querySelector(".exec-right-drawer__title")?.textContent,
    ).toBe("小队成员");
    expect(document.querySelectorAll(".drawer-sec-title")).toHaveLength(0);
    expect(
      document.querySelector(".session-subagent-panel__empty")?.textContent,
    ).toBe("暂无小队成员");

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
          session={session}
          subagents={[]}
          teamMembers={[
            makeTeamMember({
              nodeId: "n-sp",
              name: "侧栏成员",
              status: "succeeded",
              sessionId: 701,
            }),
          ]}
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
      document.querySelector(".exec-right-drawer__title")?.textContent,
    ).toBe("小队成员");
    expect(
      screen.getByRole("button", { name: /侧栏成员/ }),
    ).toBeInTheDocument();
  });

  it("forwards subagentOwnerLabel, subagentOwnerTitle, subagentOwnerStatus, and subagentContextKey through ExecutionRightDock and falls back to members when subagents clear", async () => {
    const user = userEvent.setup();
    const session = makeAgentSession({
      sessionId: 109,
      issueId: null,
      issueTitle: null,
      title: "Team Subagent Forwarding",
    });
    const subagents = [
      makeSubagentItem({
        subagentId: "s-run",
        title: "Running Sub",
        status: "running",
      }),
      makeSubagentItem({
        subagentId: "s-done",
        title: "Done Sub",
        status: "completed",
      }),
    ];

    const renderDock = (
      contextKey: string,
      nextSubagents: SubagentDisplayItem[] = subagents,
    ) => (
      <I18nProvider initialLocale="zh">
        <ExecutionRightDock
          activeSubagentId={null}
          activeSubagents={nextSubagents}
          effectiveSidePanelTab="subagent"
          executionKind="team"
          isOpen
          isOpeningOriginalSession={false}
          linkedIssue={null}
          resizeAriaLabel="调整侧栏宽度"
          selectedSession={session}
          sidePanelWidth={360}
          subagentContextKey={contextKey}
          subagentOwnerLabel="架构专家"
          subagentOwnerStatus="running"
          subagentOwnerTitle="设计阶段 · 架构专家"
          teamMembers={[
            makeTeamMember({
              nodeId: "n-1",
              name: "设计阶段",
              status: "running",
              sessionId: 501,
            }),
          ]}
          workspaceCache={makeWorkspaceCacheMock({ sidePanelTab: "subagent" })}
          onOpenOriginalSession={vi.fn()}
          onOpenSubagentTab={vi.fn()}
          onSplitterKeyDown={vi.fn()}
          onSplitterMouseDown={vi.fn()}
        />
      </I18nProvider>
    );

    const { container, rerender } = render(renderDock("member:501"));

    expect(
      document.querySelector(".exec-right-drawer__title")?.textContent,
    ).toBe("Subagent");
    const chip = container.querySelector(".exec-right-drawer__agent-chip")!;
    expect(chip).toHaveAttribute("title", "设计阶段 · 架构专家");
    expect(chip.textContent).toBe("架构专家");
    expect(chip.querySelector(".exec-dot")).toHaveAttribute(
      "class",
      "exec-dot exec-dot--running",
    );

    await user.click(screen.getByRole("tab", { name: "运行中 (1)" }));
    expect(screen.getByRole("tab", { name: "运行中 (1)" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // 切换 subagentContextKey 复位筛选 Tab 回「全部」
    rerender(renderDock("member:502"));
    expect(screen.getByRole("tab", { name: "全部 (2)" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // 小队有成员面板且 subagents 清空时，subagent 抽屉回落至「小队成员」并隐藏芯片
    rerender(renderDock("member:502", []));
    expect(
      document.querySelector(".exec-right-drawer__title")?.textContent,
    ).toBe("小队成员");
    expect(
      container.querySelector(".exec-right-drawer__agent-chip"),
    ).toBeNull();
  });

  it("counts running teamMembers in ExecutionRightRail badge and defaults subagents to empty when omitted", () => {
    const { container, rerender } = render(
      <I18nProvider initialLocale="zh">
        <ExecutionRightRail
          activeTab={null}
          changesCount={0}
          isOpen={false}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(container.querySelectorAll(".right-rail__btn")).toHaveLength(3);
    expect(
      screen.getByRole("button", { name: "执行信息" }),
    ).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <ExecutionRightRail
          activeTab={null}
          changesCount={0}
          executionKind="team"
          isOpen={false}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(container.querySelectorAll(".right-rail__btn")).toHaveLength(4);
    expect(
      screen
        .getByRole("button", { name: "小队成员" })
        .querySelector(".right-rail__badge"),
    ).toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <ExecutionRightRail
          activeTab={null}
          changesCount={0}
          executionKind="team"
          isOpen={false}
          subagents={[]}
          teamMembers={[
            makeTeamMember({
              nodeId: "n-r1",
              name: "运行者一",
              status: "running",
              sessionId: 901,
            }),
            makeTeamMember({
              nodeId: "n-r2",
              name: "运行者二",
              status: "running",
              sessionId: 902,
            }),
            makeTeamMember({
              nodeId: "n-s3",
              name: "已完成者",
              status: "succeeded",
              sessionId: 903,
            }),
          ]}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen
        .getByRole("button", { name: "小队成员" })
        .querySelector(".right-rail__badge")?.textContent,
    ).toBe("2");

    // 隔离锁定 members 按钮 aria-pressed 的 isOpen && activeTab === "members" 双子条件
    rerender(
      <I18nProvider initialLocale="zh">
        <ExecutionRightRail
          activeTab="members"
          changesCount={0}
          executionKind="team"
          isOpen={false}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "小队成员" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    rerender(
      <I18nProvider initialLocale="zh">
        <ExecutionRightRail
          activeTab="issue"
          changesCount={0}
          executionKind="team"
          isOpen
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "小队成员" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    rerender(
      <I18nProvider initialLocale="zh">
        <ExecutionRightRail
          activeTab="members"
          changesCount={0}
          executionKind="team"
          isOpen
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "小队成员" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });
});
