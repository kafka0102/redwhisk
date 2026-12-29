import { render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import type { AgentSessionListItem } from "../agent-session-commands";
import { buildAgentsSessionPaneProps } from "../single-window/single-window-sessions-pane-props";
import { useSingleWindowSessionsPaneCallbacks } from "../single-window/use-single-window-sessions-pane-callbacks";
import { SessionTopbarActions } from "./session-topbar-actions";
import {
  buildSessionTopbarMenuItems,
  resolveSessionTopbarSplitConfig,
} from "./session-topbar-menu-model";

function makeSession(
  overrides: Partial<AgentSessionListItem> = {},
): AgentSessionListItem {
  return {
    sessionId: 100,
    projectId: 1,
    projectName: "RedWhisk",
    number: 1,
    agentProfileId: 1,
    agentProfileName: "Claude",
    title: "修复失败恢复",
    agentType: "claude",
    workflowSkillName: null,
    canCompleteClean: false,
    canCompleteAgentCommit: false,
    displayMode: "json",
    status: "running",
    isTurnRunning: false,
    attention: "none",
    issueId: 40,
    issueNumber: 661,
    issueTitle: "工作流失败恢复",
    issueStatus: "running",
    issueSource: "local",
    issueExternalProvider: null,
    workspaceMode: "current_branch",
    workingDir: "/repo",
    workspacePath: "/repo",
    targetBranch: null,
    workspaceBranch: "feat/661",
    originBranch: null,
    worktreeOwner: "redwhisk",
    logPath: "",
    runtimeLogPath: null,
    latestOutput: null,
    processingMs: 0,
    lastOutputAt: null,
    lastActiveAt: 1_700_000_000_000,
    startedAt: 1_700_000_000_000,
    closedAt: null,
    startupModel: null,
    tokenInput: null,
    tokenOutput: null,
    tokenCache: null,
    providerSessionId: null,
    originalSessionUnavailableReason: null,
    sessionKind: "workflow_node",
    parentSessionId: null,
    workflowRunNodeId: "run:12:node:n1:attempt:1",
    ...overrides,
  };
}

describe("AC-16/17/18: Session 顶栏失败门禁、重试主按钮与取消工作流菜单", () => {
  it("buildAgentsSessionPaneProps 分离 hasWaitingApprovalGate 与 hasFailedGate", () => {
    const base = {
      selectedSession: makeSession(),
      linkedIssue: null,
      isActivityVisible: true,
      isSidePanelOpen: false,
      setIsSidePanelOpen: vi.fn(),
      isTransitionMenuOpen: false,
      setIsTransitionMenuOpen: vi.fn(),
      teamCollabContent: null,
      memberTabs: undefined,
      activeMemberTabSwitchLabel: null,
      transitionButtonLabel: null,
      subagents: {} as never,
      workspaceCache: {} as never,
      toolTabs: {
        handleCreateBrowserTabForSession: vi.fn(),
        handleOpenTerminalPanelForSession: vi.fn(),
      } as never,
      actions: {
        cachedSessionIds: [100],
        isRenamingSessionTitle: false,
        handleDeleteSession: vi.fn(),
        handleRenameSessionTitle: vi.fn(),
        sessionWorkspaces: [],
      } as never,
      lifecycle: {
        canRenderTransitionButton: false,
        canRenderTransitionMenu: true,
        isTransitionPending: false,
        isCompletingStandalone: false,
        isDeletingAnySession: false,
        acknowledgeSessionAttention: vi.fn(),
        handleCompleteStandaloneSession: vi.fn(),
        handleRequestDeleteLinkedIssue: vi.fn(),
        handleTransitionAction: vi.fn(),
        handleTransitionMainAction: vi.fn(),
        transitionMenuOptions: [],
        sessionTransitionPhase: "running",
      } as never,
      onCloseWorkspaceTab: vi.fn(),
      onDisplayModeSwitchError: vi.fn(),
    };

    const failedProps = buildAgentsSessionPaneProps({
      ...base,
      executionMeta: { kind: "team", activeNodeStatus: "failed" },
    });
    expect(failedProps.hasFailedGate).toBe(true);
    expect(failedProps.hasWaitingApprovalGate).toBe(false);

    const waitingProps = buildAgentsSessionPaneProps({
      ...base,
      executionMeta: { kind: "team", activeNodeStatus: "waiting_approval" },
    });
    expect(waitingProps.hasFailedGate).toBe(false);
    expect(waitingProps.hasWaitingApprovalGate).toBe(true);
  });

  it("buildSessionTopbarMenuItems 正确生成 failed / waiting_approval / review 菜单项", () => {
    const labels = {
      completeStandalone: "完成",
      renameSession: "重命名",
      deleteSession: "删除",
      rerunUpstream: "退回阶段重跑…",
      rerunTeamNote: "带补充说明重跑…",
      skipFailedGate: "跳过失败并继续…",
      cancelWorkflow: "取消工作流…",
      rerunReviewWorkflow: "退回节点重跑…",
    };

    const failedItems = buildSessionTopbarMenuItems({
      isStandaloneSession: false,
      isCompletedStandalone: false,
      transitionPhase: "running",
      transitionMenuOptions: [],
      switchModeLabel: null,
      executionKind: "team",
      hasFailedGate: true,
      hasWaitingApprovalGate: false,
      canRerunTeamNote: true,
      canRerunUpstream: true,
      canSkipFailedGate: true,
      canCancelWorkflow: true,
      labels,
    });
    expect(failedItems.map((i) => i.kind)).toEqual([
      "rerun-team-note",
      "rerun-upstream",
      "skip-failed-gate",
      "cancel-workflow",
      "separator",
      "delete",
    ]);

    const waitingItems = buildSessionTopbarMenuItems({
      isStandaloneSession: false,
      isCompletedStandalone: false,
      transitionPhase: "running",
      transitionMenuOptions: [],
      switchModeLabel: null,
      executionKind: "team",
      hasFailedGate: false,
      hasWaitingApprovalGate: true,
      canRerunTeamNote: true,
      canRerunUpstream: true,
      canSkipFailedGate: true,
      canCancelWorkflow: true,
      labels,
    });
    expect(waitingItems.map((i) => i.kind)).toEqual([
      "rerun-upstream",
      "rerun-team-note",
      "cancel-workflow",
      "separator",
      "delete",
    ]);

    const reviewItems = buildSessionTopbarMenuItems({
      isStandaloneSession: false,
      isCompletedStandalone: false,
      transitionPhase: "review",
      transitionMenuOptions: [],
      switchModeLabel: null,
      executionKind: "team",
      canRerunReviewWorkflow: true,
      labels,
    });
    expect(reviewItems).toContainEqual({
      kind: "rerun-review-workflow",
      label: "退回节点重跑…",
    });
  });

  it("SessionTopbarActions hasFailedGate 主按钮一键重试，下拉含重跑/退回/跳过失败/取消工作流危险样式", async () => {
    const user = userEvent.setup();
    const onRetryTeamGate = vi.fn();
    const onRerunTeamNote = vi.fn();
    const onRerunTeamUpstream = vi.fn();
    const onSkipFailedTeamGate = vi.fn();
    const onCancelWorkflow = vi.fn();
    const onApproveTeamGate = vi.fn();

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SessionTopbarActions
          canRenderTransitionButton
          canRenderTransitionMenu
          executionKind="team"
          hasFailedGate
          hasWaitingApprovalGate={false}
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen={false}
          isStandaloneSession={false}
          isTransitionPending={false}
          transitionButtonLabel="移至待验收"
          transitionMenuOptions={[]}
          transitionPhase="running"
          onApproveTeamGate={onApproveTeamGate}
          onCancelWorkflow={onCancelWorkflow}
          onDeleteSession={vi.fn()}
          onRequestRenameSession={vi.fn()}
          onRerunTeamNote={onRerunTeamNote}
          onRerunTeamUpstream={onRerunTeamUpstream}
          onRetryTeamGate={onRetryTeamGate}
          onSkipFailedTeamGate={onSkipFailedTeamGate}
          onToggleSidePanel={vi.fn()}
          onTransitionAction={vi.fn()}
          onTransitionMainAction={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "重试此节点" }));
    expect(onRetryTeamGate).toHaveBeenCalledTimes(1);
    expect(onApproveTeamGate).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    const noteItem = screen.getByRole("menuitem", { name: "带补充说明重跑…" });
    const stageItem = screen.getByRole("menuitem", { name: "退回阶段重跑…" });
    const skipItem = screen.getByRole("menuitem", { name: "跳过失败并继续…" });
    const cancelItem = screen.getByRole("menuitem", { name: "取消工作流…" });
    expect(skipItem).toHaveClass("agents-session-toolbar__menu-item--danger");
    expect(cancelItem).toHaveClass("agents-session-toolbar__menu-item--danger");

    await user.click(noteItem);
    expect(onRerunTeamNote).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(
      stageItem.isConnected
        ? stageItem
        : screen.getByRole("menuitem", { name: "退回阶段重跑…" }),
    );
    expect(onRerunTeamUpstream).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "跳过失败并继续…" }));
    expect(onSkipFailedTeamGate).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "取消工作流…" }));
    expect(onCancelWorkflow).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionTopbarActions
          canRenderTransitionButton
          canRenderTransitionMenu
          executionKind="team"
          hasFailedGate={false}
          hasWaitingApprovalGate
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen={false}
          isStandaloneSession={false}
          isTransitionPending={false}
          transitionButtonLabel="移至待验收"
          transitionMenuOptions={[]}
          transitionPhase="running"
          onApproveTeamGate={onApproveTeamGate}
          onCancelWorkflow={onCancelWorkflow}
          onDeleteSession={vi.fn()}
          onRequestRenameSession={vi.fn()}
          onRerunTeamNote={onRerunTeamNote}
          onRerunTeamUpstream={onRerunTeamUpstream}
          onToggleSidePanel={vi.fn()}
          onTransitionAction={vi.fn()}
          onTransitionMainAction={vi.fn()}
        />
      </I18nProvider>,
    );
    await user.click(screen.getByRole("button", { name: "批准继续" }));
    expect(onApproveTeamGate).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(
      screen.getByRole("menuitem", { name: "退回阶段重跑…" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "带补充说明重跑…" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "取消工作流…" })).toHaveClass(
      "agents-session-toolbar__menu-item--danger",
    );
  });

  it("覆盖 split button 无下拉、review/standalone 点击与 useSingleWindowSessionsPaneCallbacks 四个门禁回调透传", async () => {
    const user = userEvent.setup();
    const onTransitionMainAction = vi.fn();
    const onCompleteStandaloneSession = vi.fn();
    const closeMenu = vi.fn();

    const reviewConfig = resolveSessionTopbarSplitConfig({
      isStandaloneSession: false,
      isCompletedStandalone: false,
      transitionPhase: "review",
      executionKind: "agent",
      canRenderTransitionButton: true,
      canRenderTransitionMenu: false,
      transitionButtonLabel: "标记完成",
      retryFailedLabel: "重试此节点",
      approveGateLabel: "批准继续",
      markDoneLabel: "完成",
      closeMenu,
      onTransitionMainAction,
      onCompleteStandaloneSession,
    });
    expect(reviewConfig?.showToggle).toBe(false);
    reviewConfig?.onMainClick();
    expect(onTransitionMainAction).toHaveBeenCalledWith("done");

    const standaloneConfig = resolveSessionTopbarSplitConfig({
      isStandaloneSession: true,
      isCompletedStandalone: false,
      transitionPhase: null,
      canRenderTransitionButton: false,
      canRenderTransitionMenu: false,
      transitionButtonLabel: null,
      retryFailedLabel: "重试此节点",
      approveGateLabel: "批准继续",
      markDoneLabel: "完成",
      closeMenu,
      onTransitionMainAction,
      onCompleteStandaloneSession,
    });
    standaloneConfig?.onMainClick();
    expect(onCompleteStandaloneSession).toHaveBeenCalledTimes(1);

    render(
      <I18nProvider fixedLocale="zh">
        <SessionTopbarActions
          canRenderTransitionButton
          canRenderTransitionMenu={false}
          executionKind="team"
          hasFailedGate
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen={false}
          isStandaloneSession={false}
          isTransitionPending={false}
          transitionButtonLabel="移至待验收"
          transitionMenuOptions={[]}
          transitionPhase="running"
          onDeleteSession={vi.fn()}
          onRequestRenameSession={vi.fn()}
          onRetryTeamGate={vi.fn()}
          onToggleSidePanel={vi.fn()}
          onTransitionAction={vi.fn()}
          onTransitionMainAction={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("button", { name: "打开状态选项" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "重试此节点" }));

    const onRetryTeamGate = vi.fn();
    const onRerunTeamNote = vi.fn();
    const onSkipFailedTeamGate = vi.fn();
    const onCancelWorkflow = vi.fn();
    const { result } = renderHook(() =>
      useSingleWindowSessionsPaneCallbacks({
        hasSelectedSession: true,
        activeProjectId: 1,
        currentSessionId: 100,
        isActivityVisible: true,
        activeWorkspaceTab: "session",
        isSessionSidePanelOpen: false,
        effectiveSidePanelTab: "changes",
        setIsSidePanelOpen: vi.fn(),
        setIsTransitionMenuOpen: vi.fn(),
        openFilePathForSession: vi.fn(),
        openChangePathForSession: vi.fn(),
        setSidePanelTab: vi.fn(),
        handleTransitionAction: vi.fn().mockResolvedValue(undefined),
        handleTransitionMainAction: vi.fn().mockResolvedValue(undefined),
        rawTeamCollabContent: null,
        onRetryTeamGate,
        onRerunTeamNote,
        onSkipFailedTeamGate,
        onCancelWorkflow,
        activeMemberId: null,
        targetMember: null,
        closeTab: vi.fn(),
        refreshSessions: vi.fn().mockResolvedValue([]),
        showCommandErrorAlert: vi.fn(),
        deleteTargetSession: null,
        setDeleteTargetSession: vi.fn(),
        executeDeleteSession: vi.fn().mockResolvedValue(undefined),
      }),
    );
    result.current.paneCallbacks.onRetryTeamGate?.();
    result.current.paneCallbacks.onRerunTeamNote?.();
    result.current.paneCallbacks.onSkipFailedTeamGate?.();
    result.current.paneCallbacks.onCancelWorkflow?.();
    expect(onRetryTeamGate).toHaveBeenCalledWith(100);
    expect(onRerunTeamNote).toHaveBeenCalledWith(100);
    expect(onSkipFailedTeamGate).toHaveBeenCalledWith(100);
    expect(onCancelWorkflow).toHaveBeenCalledWith(100);

    const { result: omittedResult } = renderHook(() =>
      useSingleWindowSessionsPaneCallbacks({
        hasSelectedSession: true,
        activeProjectId: 1,
        currentSessionId: 100,
        isActivityVisible: true,
        activeWorkspaceTab: "session",
        isSessionSidePanelOpen: false,
        effectiveSidePanelTab: "changes",
        setIsSidePanelOpen: vi.fn(),
        setIsTransitionMenuOpen: vi.fn(),
        openFilePathForSession: vi.fn(),
        openChangePathForSession: vi.fn(),
        setSidePanelTab: vi.fn(),
        handleTransitionAction: vi.fn().mockResolvedValue(undefined),
        handleTransitionMainAction: vi.fn().mockResolvedValue(undefined),
        rawTeamCollabContent: null,
        activeMemberId: null,
        targetMember: null,
        closeTab: vi.fn(),
        refreshSessions: vi.fn().mockResolvedValue([]),
        showCommandErrorAlert: vi.fn(),
        deleteTargetSession: null,
        setDeleteTargetSession: vi.fn(),
        executeDeleteSession: vi.fn().mockResolvedValue(undefined),
      }),
    );
    expect(omittedResult.current.paneCallbacks.onRetryTeamGate).toBeUndefined();
    expect(omittedResult.current.paneCallbacks.onRerunTeamNote).toBeUndefined();
    expect(
      omittedResult.current.paneCallbacks.onSkipFailedTeamGate,
    ).toBeUndefined();
    expect(
      omittedResult.current.paneCallbacks.onCancelWorkflow,
    ).toBeUndefined();
  });
});
