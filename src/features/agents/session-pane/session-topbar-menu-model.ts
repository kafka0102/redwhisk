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
  canRerunUpstream?: boolean;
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
  canRerunUpstream = true,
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
      ? "转为工作流…"
      : "升级为小队工作流…");
  const viewIssueLabel = labels.viewIssue ?? "查看 Issue 详情";
  const rerunUpstreamLabel = labels.rerunUpstream ?? "退回上游…";
  const rerunReviewWorkflowLabel =
    labels.rerunReviewWorkflow ?? "退回节点重跑…";

  if (!isStandaloneSession) {
    if (transitionPhase === "running" || transitionPhase === "review") {
      const items: SessionTopbarMenuItem[] = [];
      if (
        executionKind === "team" &&
        hasWaitingApprovalGate &&
        canRerunUpstream
      ) {
        items.push({ kind: "rerun-upstream", label: rerunUpstreamLabel });
      }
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
    if (
      executionKind === "team" &&
      hasWaitingApprovalGate &&
      canRerunUpstream
    ) {
      items.push({ kind: "rerun-upstream", label: rerunUpstreamLabel });
    }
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
