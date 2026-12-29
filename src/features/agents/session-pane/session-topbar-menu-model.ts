import type { ExecutionKind } from "../single-window/execution-card-model";

export type SessionIssueTransitionAction = "backlog" | "review" | "done";

export interface SessionTransitionMenuOption {
  action: SessionIssueTransitionAction;
  label: string;
}

export type SessionTopbarMenuItem =
  | {
      kind: "toggle-active-tab-display-mode";
      label: string;
    }
  | {
      kind: "rerun-upstream";
      label: string;
    }
  | {
      kind: "rerun-team-note";
      label: string;
    }
  | {
      kind: "skip-failed-gate";
      label: string;
    }
  | {
      kind: "cancel-workflow";
      label: string;
    }
  | {
      kind: "rerun-review-workflow";
      label: string;
    }
  | {
      kind: "transition";
      action: SessionIssueTransitionAction;
      label: string;
    }
  | {
      kind: "promote-to-workflow";
      label: string;
    }
  | {
      kind: "complete-standalone";
      label: string;
    }
  | {
      kind: "rename-standalone";
      label: string;
    }
  | {
      kind: "switch-display-mode";
      label: string;
    }
  | {
      kind: "view-issue";
      label: string;
    }
  | {
      kind: "delete";
      label: string;
    }
  | {
      kind: "separator";
      id: string;
    };

export interface BuildSessionTopbarMenuItemsInput {
  isStandaloneSession: boolean;
  isCompletedStandalone: boolean;
  transitionPhase: "running" | "review" | "completed" | null;
  transitionMenuOptions: SessionTransitionMenuOption[];
  switchModeLabel: string | null;
  executionKind?: ExecutionKind;
  hasWaitingApprovalGate?: boolean;
  hasFailedGate?: boolean;
  canRerunUpstream?: boolean;
  canRerunTeamNote?: boolean;
  canSkipFailedGate?: boolean;
  canCancelWorkflow?: boolean;
  canRerunReviewWorkflow?: boolean;
  hasViewIssue?: boolean;
  canPromoteToWorkflow?: boolean;
  activeMemberTabSwitchLabel?: string | null;
  labels: {
    completeStandalone: string;
    renameSession: string;
    deleteSession: string;
    promoteToWorkflow?: string;
    viewIssue?: string;
    rerunUpstream?: string;
    rerunTeamNote?: string;
    skipFailedGate?: string;
    cancelWorkflow?: string;
    rerunReviewWorkflow?: string;
  };
}

function prependActiveMemberTabToggle(
  items: SessionTopbarMenuItem[],
  activeMemberTabSwitchLabel?: string | null,
): SessionTopbarMenuItem[] {
  const trimmed = activeMemberTabSwitchLabel?.trim();
  if (!trimmed) {
    return items;
  }
  const toggleItem: SessionTopbarMenuItem = {
    kind: "toggle-active-tab-display-mode",
    label: trimmed,
  };
  if (items.length === 0) {
    return [toggleItem];
  }
  return [toggleItem, { kind: "separator", id: "sep-active-tab" }, ...items];
}

/**
 * 构建 Session 顶栏统一下拉 / 溢出菜单项顺序，覆盖关联 Issue（running / review / completed）
 * 与独立 Session（进行中 / 已完成归档）共 5 种状态，并支持小队门禁与条件工作流扩展项。
 */
export function buildSessionTopbarMenuItems({
  isStandaloneSession,
  isCompletedStandalone,
  transitionPhase,
  transitionMenuOptions,
  switchModeLabel,
  executionKind,
  hasWaitingApprovalGate = false,
  hasFailedGate = false,
  canRerunUpstream = true,
  canRerunTeamNote = false,
  canSkipFailedGate = false,
  canCancelWorkflow = false,
  canRerunReviewWorkflow = false,
  hasViewIssue = false,
  canPromoteToWorkflow = false,
  activeMemberTabSwitchLabel = null,
  labels,
}: BuildSessionTopbarMenuItemsInput): SessionTopbarMenuItem[] {
  const shouldPromote =
    canPromoteToWorkflow === true && executionKind !== "team";
  const promoteLabel =
    labels.promoteToWorkflow ??
    (isStandaloneSession || executionKind === "chat"
      ? "转为工作流"
      : "升级为小队工作流");
  const viewIssueLabel = labels.viewIssue ?? "查看 Issue 详情";
  const rerunUpstreamLabel = labels.rerunUpstream ?? "退回上游…";
  const rerunTeamNoteLabel = labels.rerunTeamNote ?? "带补充说明重跑…";
  const skipFailedGateLabel = labels.skipFailedGate ?? "跳过失败并继续…";
  const cancelWorkflowLabel = labels.cancelWorkflow ?? "取消工作流…";
  const rerunReviewWorkflowLabel =
    labels.rerunReviewWorkflow ?? "退回节点重跑…";

  const pushTeamGateItems = (target: SessionTopbarMenuItem[]) => {
    if (executionKind !== "team") {
      return;
    }
    if (hasFailedGate) {
      if (canRerunTeamNote) {
        target.push({ kind: "rerun-team-note", label: rerunTeamNoteLabel });
      }
      if (canRerunUpstream) {
        target.push({ kind: "rerun-upstream", label: rerunUpstreamLabel });
      }
      if (canSkipFailedGate) {
        target.push({ kind: "skip-failed-gate", label: skipFailedGateLabel });
      }
      if (canCancelWorkflow) {
        target.push({ kind: "cancel-workflow", label: cancelWorkflowLabel });
      }
      return;
    }
    if (hasWaitingApprovalGate) {
      if (canRerunUpstream) {
        target.push({ kind: "rerun-upstream", label: rerunUpstreamLabel });
      }
      if (canRerunTeamNote) {
        target.push({ kind: "rerun-team-note", label: rerunTeamNoteLabel });
      }
      if (canCancelWorkflow) {
        target.push({ kind: "cancel-workflow", label: cancelWorkflowLabel });
      }
    }
  };

  if (!isStandaloneSession) {
    if (transitionPhase === "running" || transitionPhase === "review") {
      const items: SessionTopbarMenuItem[] = [];
      pushTeamGateItems(items);
      if (transitionPhase === "review" && canRerunReviewWorkflow) {
        items.push({
          kind: "rerun-review-workflow",
          label: rerunReviewWorkflowLabel,
        });
      }
      for (const option of transitionMenuOptions) {
        items.push({
          kind: "transition",
          action: option.action,
          label: option.label,
        });
      }
      if (shouldPromote) {
        items.push({ kind: "promote-to-workflow", label: promoteLabel });
      }
      if (switchModeLabel) {
        if (items.length > 0) {
          items.push({ kind: "separator", id: "sep-switch" });
        }
        items.push({ kind: "switch-display-mode", label: switchModeLabel });
      }
      if (hasViewIssue) {
        if (items.length > 0 && !switchModeLabel) {
          items.push({ kind: "separator", id: "sep-view-issue" });
        }
        items.push({ kind: "view-issue", label: viewIssueLabel });
      }
      if (items.length > 0) {
        items.push({ kind: "separator", id: "sep-delete" });
      }
      items.push({ kind: "delete", label: labels.deleteSession });
      return prependActiveMemberTabToggle(items, activeMemberTabSwitchLabel);
    }

    if (transitionPhase === "completed") {
      const items: SessionTopbarMenuItem[] = [];
      if (hasViewIssue) {
        items.push({ kind: "view-issue", label: viewIssueLabel });
        items.push({ kind: "separator", id: "sep-delete" });
      }
      items.push({ kind: "delete", label: labels.deleteSession });
      return prependActiveMemberTabToggle(items, activeMemberTabSwitchLabel);
    }

    const items: SessionTopbarMenuItem[] = [];
    pushTeamGateItems(items);
    if (shouldPromote) {
      items.push({ kind: "promote-to-workflow", label: promoteLabel });
    }
    if (hasViewIssue) {
      items.push({ kind: "view-issue", label: viewIssueLabel });
    }
    return prependActiveMemberTabToggle(items, activeMemberTabSwitchLabel);
  }

  if (isCompletedStandalone) {
    const items: SessionTopbarMenuItem[] = [];
    if (shouldPromote) {
      items.push({ kind: "promote-to-workflow", label: promoteLabel });
    }
    items.push({ kind: "rename-standalone", label: labels.renameSession });
    items.push({ kind: "separator", id: "sep-delete" });
    items.push({ kind: "delete", label: labels.deleteSession });
    return prependActiveMemberTabToggle(items, activeMemberTabSwitchLabel);
  }

  const items: SessionTopbarMenuItem[] = [
    { kind: "complete-standalone", label: labels.completeStandalone },
    { kind: "rename-standalone", label: labels.renameSession },
  ];
  if (shouldPromote) {
    items.push({ kind: "promote-to-workflow", label: promoteLabel });
  }
  if (switchModeLabel) {
    items.push({ kind: "separator", id: "sep-switch" });
    items.push({ kind: "switch-display-mode", label: switchModeLabel });
  }
  items.push({ kind: "separator", id: "sep-delete" });
  items.push({ kind: "delete", label: labels.deleteSession });
  return prependActiveMemberTabToggle(items, activeMemberTabSwitchLabel);
}

export interface SessionTopbarSplitControlConfig {
  label: string;
  showToggle: boolean;
  onMainClick: () => void;
}

export interface ResolveSessionTopbarSplitConfigInput {
  isStandaloneSession: boolean;
  isCompletedStandalone: boolean;
  transitionPhase: "running" | "review" | "completed" | null;
  executionKind?: ExecutionKind;
  hasFailedGate?: boolean;
  hasWaitingApprovalGate?: boolean;
  canRenderTransitionButton: boolean;
  canRenderTransitionMenu: boolean;
  transitionButtonLabel: string | null;
  retryFailedLabel: string;
  approveGateLabel: string;
  markDoneLabel: string;
  closeMenu: () => void;
  onRetryTeamGate?: () => void;
  onApproveTeamGate?: () => void;
  onTransitionMainAction: (action: SessionIssueTransitionAction) => void;
  onCompleteStandaloneSession?: () => void;
}

/** 解析顶栏主操作 split 按钮文案与点击动作（失败门禁重试 > 待确认批准 > 流转 > 独立会话完成）。 */
export function resolveSessionTopbarSplitConfig(
  input: ResolveSessionTopbarSplitConfigInput,
): SessionTopbarSplitControlConfig | null {
  const {
    isStandaloneSession,
    isCompletedStandalone,
    transitionPhase,
    executionKind,
    hasFailedGate = false,
    hasWaitingApprovalGate = false,
    canRenderTransitionButton,
    canRenderTransitionMenu,
    transitionButtonLabel,
    retryFailedLabel,
    approveGateLabel,
    markDoneLabel,
    closeMenu,
    onRetryTeamGate,
    onApproveTeamGate,
    onTransitionMainAction,
    onCompleteStandaloneSession,
  } = input;

  const isLinkedActive =
    !isStandaloneSession && transitionPhase !== "completed";
  const isTeamFailedMain =
    isLinkedActive && executionKind === "team" && hasFailedGate;
  const isTeamApprovalMain =
    isLinkedActive &&
    executionKind === "team" &&
    !hasFailedGate &&
    hasWaitingApprovalGate;
  const isTeamGateMain = isTeamFailedMain || isTeamApprovalMain;
  const linkedMainLabel = isTeamFailedMain
    ? retryFailedLabel
    : isTeamApprovalMain
      ? approveGateLabel
      : transitionButtonLabel;
  const showLinkedSplit =
    isLinkedActive &&
    linkedMainLabel !== null &&
    (isTeamGateMain || canRenderTransitionButton);

  if (showLinkedSplit && linkedMainLabel !== null) {
    return {
      label: linkedMainLabel,
      showToggle: canRenderTransitionMenu,
      onMainClick: () => {
        closeMenu();
        if (isTeamFailedMain) {
          onRetryTeamGate?.();
          return;
        }
        if (isTeamApprovalMain) {
          onApproveTeamGate?.();
          return;
        }
        onTransitionMainAction(
          transitionPhase === "running" ? "review" : "done",
        );
      },
    };
  }

  if (isStandaloneSession && !isCompletedStandalone) {
    return {
      label: markDoneLabel,
      showToggle: true,
      onMainClick: () => {
        closeMenu();
        onCompleteStandaloneSession?.();
      },
    };
  }

  return null;
}
