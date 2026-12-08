export type SessionIssueTransitionAction = "review" | "done";

export interface SessionTransitionMenuOption {
  action: SessionIssueTransitionAction;
  label: string;
}

export type SessionTopbarMenuItem =
  | {
      kind: "transition";
      action: SessionIssueTransitionAction;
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
  labels: {
    completeStandalone: string;
    renameSession: string;
    deleteSession: string;
  };
}

/**
 * 构建 Session 顶栏统一下拉 / 溢出菜单项顺序，覆盖关联 Issue（running / review / completed）
 * 与独立 Session（进行中 / 已完成归档）共 5 种状态。
 */
export function buildSessionTopbarMenuItems({
  isStandaloneSession,
  isCompletedStandalone,
  transitionPhase,
  transitionMenuOptions,
  switchModeLabel,
  labels,
}: BuildSessionTopbarMenuItemsInput): SessionTopbarMenuItem[] {
  if (!isStandaloneSession) {
    if (transitionPhase === "running") {
      const items: SessionTopbarMenuItem[] = transitionMenuOptions.map(
        (option) => ({
          kind: "transition",
          action: option.action,
          label: option.label,
        }),
      );
      if (switchModeLabel) {
        if (items.length > 0) {
          items.push({ kind: "separator", id: "sep-switch" });
        }
        items.push({ kind: "switch-display-mode", label: switchModeLabel });
      }
      if (items.length > 0) {
        items.push({ kind: "separator", id: "sep-delete" });
      }
      items.push({ kind: "delete", label: labels.deleteSession });
      return items;
    }

    if (transitionPhase === "review") {
      const items: SessionTopbarMenuItem[] = [];
      if (switchModeLabel) {
        items.push({ kind: "switch-display-mode", label: switchModeLabel });
        items.push({ kind: "separator", id: "sep-delete" });
      }
      items.push({ kind: "delete", label: labels.deleteSession });
      return items;
    }

    if (transitionPhase === "completed") {
      return [{ kind: "delete", label: labels.deleteSession }];
    }

    return [];
  }

  if (isCompletedStandalone) {
    return [
      { kind: "rename-standalone", label: labels.renameSession },
      { kind: "separator", id: "sep-delete" },
      { kind: "delete", label: labels.deleteSession },
    ];
  }

  const items: SessionTopbarMenuItem[] = [
    { kind: "complete-standalone", label: labels.completeStandalone },
    { kind: "rename-standalone", label: labels.renameSession },
  ];
  if (switchModeLabel) {
    items.push({ kind: "separator", id: "sep-switch" });
    items.push({ kind: "switch-display-mode", label: switchModeLabel });
  }
  items.push({ kind: "separator", id: "sep-delete" });
  items.push({ kind: "delete", label: labels.deleteSession });
  return items;
}
