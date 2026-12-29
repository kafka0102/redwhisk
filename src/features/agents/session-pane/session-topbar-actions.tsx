import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { PanelRight } from "lucide-react";

import { ConfirmContent } from "@/components/ui/confirm-dialog";
import { Dialog } from "@/components/ui/dialog";
import { useAlertDialog } from "@/components/ui/use-alert-dialog";
import type { AgentDisplayMode } from "../../../shared/agents/agent-display-mode";
import type { AgentType } from "../../../shared/agents/agent-type";
import { useI18n } from "../../../shared/i18n/i18n";
import type { AgentSessionStatus } from "../agent-session-commands";
import type { ExecutionKind } from "../single-window/execution-card-model";
import {
  buildSessionTopbarMenuItems,
  resolveSessionTopbarSplitConfig,
  type SessionIssueTransitionAction,
  type SessionTopbarMenuItem,
  type SessionTransitionMenuOption,
} from "./session-topbar-menu-model";
import { SessionTopbarTeamGateButton } from "./session-topbar-team-gate-button";
import { useSessionDisplayModeSwitch } from "./use-session-display-mode-switch";

export {
  StandaloneSessionRenameDialog,
  type StandaloneSessionRenameDialogProps,
} from "./standalone-session-rename-dialog";
export type {
  SessionIssueTransitionAction,
  SessionTransitionMenuOption,
} from "./session-topbar-menu-model";

export interface SessionTopbarActionsProps {
  projectId?: number | null;
  sessionId?: number | null;
  agentType?: AgentType | null;
  displayMode?: AgentDisplayMode;
  sessionStatus?: AgentSessionStatus;
  canRenderTransitionButton: boolean;
  canRenderTransitionMenu?: boolean;
  isTransitionMenuOpen?: boolean;
  isTransitionPending: boolean;
  transitionButtonLabel: string | null;
  transitionMenuOptions: SessionTransitionMenuOption[];
  transitionPhase: "running" | "review" | "completed" | null;
  isStandaloneSession: boolean;
  isCompletedStandalone?: boolean;
  isCompletingStandalone?: boolean;
  isDeletingSession: boolean;
  isRenamingSessionTitle: boolean;
  isSidePanelOpen: boolean;
  canRenderSidePanelToggle?: boolean;
  variant?: "toolbar" | "single-row";
  executionKind?: ExecutionKind;
  hasWaitingApprovalGate?: boolean;
  hasFailedGate?: boolean;
  canRerunReviewWorkflow?: boolean;
  hasViewIssue?: boolean;
  canPromoteToWorkflow?: boolean;
  activeMemberTabSwitchLabel?: string | null;
  onToggleTransitionMenu?: () => void;
  onCloseTransitionMenu?: () => void;
  onTransitionAction: (action: SessionIssueTransitionAction) => void;
  onTransitionMainAction: (action: SessionIssueTransitionAction) => void;
  onCompleteStandaloneSession?: () => void;
  onRequestRenameSession: () => void;
  onDeleteSession: () => void;
  onDeleteLinkedIssue?: () => void;
  onDisplayModeSwitchError?: (error: unknown) => void;
  onToggleSidePanel: () => void;
  onOpenIssue?: () => void;
  onPromoteToWorkflow?: () => void;
  onApproveTeamGate?: () => void;
  onRetryTeamGate?: () => void;
  onRerunTeamNote?: () => void;
  onSkipFailedTeamGate?: () => void;
  onCancelWorkflow?: () => void;
  onRerunTeamUpstream?: () => void;
  onRerunReviewWorkflow?: () => void;
  onToggleActiveMemberTabDisplayMode?: () => void;
}

export function SessionTopbarActions({
  projectId = null,
  sessionId = null,
  agentType = null,
  displayMode = "json",
  sessionStatus = "stopped",
  canRenderTransitionButton,
  canRenderTransitionMenu = true,
  isTransitionMenuOpen,
  isTransitionPending,
  transitionButtonLabel,
  transitionMenuOptions,
  transitionPhase,
  isStandaloneSession,
  isCompletedStandalone = false,
  isCompletingStandalone = false,
  isDeletingSession,
  isRenamingSessionTitle,
  isSidePanelOpen,
  canRenderSidePanelToggle = true,
  variant = "toolbar",
  executionKind,
  hasWaitingApprovalGate = false,
  hasFailedGate,
  canRerunReviewWorkflow = false,
  hasViewIssue = false,
  canPromoteToWorkflow,
  activeMemberTabSwitchLabel = null,
  onToggleTransitionMenu,
  onCloseTransitionMenu,
  onTransitionAction,
  onTransitionMainAction,
  onCompleteStandaloneSession,
  onRequestRenameSession,
  onDeleteSession,
  onDeleteLinkedIssue,
  onDisplayModeSwitchError,
  onToggleSidePanel,
  onOpenIssue,
  onPromoteToWorkflow,
  onApproveTeamGate,
  onRetryTeamGate,
  onRerunTeamNote,
  onSkipFailedTeamGate,
  onCancelWorkflow,
  onRerunTeamUpstream,
  onRerunReviewWorkflow,
  onToggleActiveMemberTabDisplayMode,
}: SessionTopbarActionsProps): ReactElement {
  const { messages, t } = useI18n();
  const { alertDialog, showAlert } = useAlertDialog();
  const [internalMenuOpen, setInternalMenuOpen] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  const [prevSessionId, setPrevSessionId] = useState(sessionId);
  const isCompleted = isStandaloneSession
    ? isCompletedStandalone
    : transitionPhase === "completed";
  const [prevIsCompleted, setPrevIsCompleted] = useState(isCompleted);
  if (sessionId !== prevSessionId || isCompleted !== prevIsCompleted) {
    setPrevSessionId(sessionId);
    setPrevIsCompleted(isCompleted);
    setInternalMenuOpen(false);
  }
  const {
    switchModeLabel,
    isSwitchConfirmOpen,
    closeSwitchConfirm,
    isSwitchingDisplayMode,
    executeDisplayModeSwitch,
    handleRequestDisplayModeSwitch,
  } = useSessionDisplayModeSwitch({
    projectId,
    sessionId,
    agentType,
    displayMode,
    sessionStatus,
    isCompleted,
    t,
    showAlert,
    onDisplayModeSwitchError,
  });

  const isControlled = isTransitionMenuOpen !== undefined;
  const isMenuOpen = isControlled ? isTransitionMenuOpen : internalMenuOpen;

  const closeMenu = useCallback(() => {
    if (!isControlled) {
      setInternalMenuOpen(false);
      return;
    }
    onCloseTransitionMenu?.();
  }, [isControlled, onCloseTransitionMenu]);

  function toggleMenu() {
    if (isControlled) {
      onToggleTransitionMenu?.();
      return;
    }
    setInternalMenuOpen((open) => !open);
  }

  useEffect(() => {
    if (!isMenuOpen) {
      return;
    }

    function handlePointerDown(event: MouseEvent) {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      if (menuContainerRef.current?.contains(target)) {
        return;
      }
      closeMenu();
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeMenu();
      }
    }

    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [closeMenu, isMenuOpen]);

  const effectiveCanPromoteToWorkflow =
    (canPromoteToWorkflow ?? Boolean(onPromoteToWorkflow)) &&
    Boolean(onPromoteToWorkflow);
  const effectiveHasViewIssue = hasViewIssue && Boolean(onOpenIssue);
  const effectiveActiveMemberTabSwitchLabel =
    activeMemberTabSwitchLabel && onToggleActiveMemberTabDisplayMode
      ? activeMemberTabSwitchLabel
      : null;

  const menuItems = buildSessionTopbarMenuItems({
    isStandaloneSession,
    isCompletedStandalone,
    transitionPhase,
    transitionMenuOptions,
    switchModeLabel,
    executionKind,
    hasWaitingApprovalGate,
    hasFailedGate,
    canRerunUpstream: Boolean(onRerunTeamUpstream),
    canRerunTeamNote: Boolean(onRerunTeamNote),
    canSkipFailedGate: Boolean(onSkipFailedTeamGate),
    canCancelWorkflow: Boolean(onCancelWorkflow),
    canRerunReviewWorkflow: Boolean(
      canRerunReviewWorkflow && onRerunReviewWorkflow,
    ),
    hasViewIssue: effectiveHasViewIssue,
    canPromoteToWorkflow: effectiveCanPromoteToWorkflow,
    activeMemberTabSwitchLabel: effectiveActiveMemberTabSwitchLabel,
    labels: {
      completeStandalone: messages.agentsFeature.markDone,
      renameSession: messages.agentsFeature.renameSessionTitle,
      deleteSession: messages.agentsFeature.deleteSession,
      promoteToWorkflow:
        isStandaloneSession || executionKind === "chat"
          ? t("agentsFeature.promoteChatToWorkflow")
          : t("agentsFeature.promoteAgentToWorkflow"),
      viewIssue: t("agentsFeature.viewIssueDetail"),
      rerunUpstream: t("agentsFeature.workflowRun.rejectToStageGate"),
      rerunTeamNote: t("agentsFeature.rerunTeamNote"),
      skipFailedGate: t("agentsFeature.skipFailedTeamGate"),
      cancelWorkflow: t("agentsFeature.cancelWorkflowMenu"),
      rerunReviewWorkflow: t(
        "agentsFeature.workflowRun.rerunReviewWorkflowMenu",
      ),
    },
  });

  const isActionBusy =
    isTransitionPending ||
    isDeletingSession ||
    isCompletingStandalone ||
    isSwitchingDisplayMode;

  function handleMenuItemSelect(
    item: Exclude<SessionTopbarMenuItem, { kind: "separator" }>,
  ) {
    closeMenu();
    switch (item.kind) {
      case "toggle-active-tab-display-mode":
        onToggleActiveMemberTabDisplayMode?.();
        return;
      case "rerun-upstream":
        onRerunTeamUpstream?.();
        return;
      case "rerun-team-note":
        onRerunTeamNote?.();
        return;
      case "skip-failed-gate":
        onSkipFailedTeamGate?.();
        return;
      case "cancel-workflow":
        onCancelWorkflow?.();
        return;
      case "rerun-review-workflow":
        onRerunReviewWorkflow?.();
        return;
      case "transition":
        onTransitionAction(item.action);
        return;
      case "promote-to-workflow":
        onPromoteToWorkflow?.();
        return;
      case "complete-standalone":
        onCompleteStandaloneSession?.();
        return;
      case "rename-standalone":
        onRequestRenameSession();
        return;
      case "switch-display-mode":
        handleRequestDisplayModeSwitch();
        return;
      case "view-issue":
        onOpenIssue?.();
        return;
      case "delete":
        if (isStandaloneSession) {
          onDeleteSession();
        } else {
          (onDeleteLinkedIssue ?? onDeleteSession)();
        }
        return;
    }
  }

  const menuDropdownNode = isMenuOpen ? (
    <div className="agents-session-toolbar__menu" role="menu">
      {menuItems.map((item) => {
        if (item.kind === "separator") {
          return (
            <div
              key={item.id}
              className="agents-session-toolbar__menu-sep"
              role="separator"
            />
          );
        }
        const isRenameDisabled =
          item.kind === "rename-standalone" && isRenamingSessionTitle;
        const isDanger =
          item.kind === "delete" ||
          item.kind === "skip-failed-gate" ||
          item.kind === "cancel-workflow";
        const key =
          item.kind === "transition"
            ? `${item.kind}:${item.action}`
            : item.kind;
        return (
          <button
            key={key}
            className={
              isDanger
                ? "agents-session-toolbar__menu-item agents-session-toolbar__menu-item--danger"
                : "agents-session-toolbar__menu-item"
            }
            disabled={isActionBusy || isRenameDisabled}
            role="menuitem"
            type="button"
            onClick={() => handleMenuItemSelect(item)}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  ) : null;

  const splitMainConfig = resolveSessionTopbarSplitConfig({
    isStandaloneSession,
    isCompletedStandalone,
    transitionPhase,
    executionKind,
    hasFailedGate,
    hasWaitingApprovalGate,
    canRenderTransitionButton,
    canRenderTransitionMenu,
    transitionButtonLabel,
    retryFailedLabel: t("agentsFeature.retryTeamGate"),
    approveGateLabel: t("agentsFeature.approveTeamGate"),
    markDoneLabel: messages.agentsFeature.markDone,
    closeMenu,
    onRetryTeamGate,
    onApproveTeamGate,
    onTransitionMainAction,
    onCompleteStandaloneSession,
  });
  const showOverflowMenuButton =
    (isStandaloneSession && isCompletedStandalone) ||
    (!isStandaloneSession && transitionPhase === "completed");

  return (
    <div
      className={
        variant === "single-row"
          ? "agents-session-toolbar__actions session-topbar-actions--single-row"
          : "agents-session-toolbar__actions"
      }
    >
      <SessionTopbarTeamGateButton
        isActionBusy={isActionBusy}
        isMenuOpen={isMenuOpen}
        isOverflowDisabled={
          isActionBusy || (isStandaloneSession && isRenamingSessionTitle)
        }
        menuContainerRef={menuContainerRef}
        menuDropdownNode={menuDropdownNode}
        sessionActionsLabel={messages.agentsFeature.openSessionActions}
        showOverflowMenuButton={showOverflowMenuButton}
        splitMainConfig={splitMainConfig}
        statusOptionsLabel={messages.agentsFeature.openStatusOptions}
        onToggleMenu={toggleMenu}
      />

      {canRenderSidePanelToggle ? (
        <button
          aria-label={messages.agentsFeature.openSessionSidePanel}
          aria-pressed={isSidePanelOpen}
          className="agents-session-toolbar__icon-action"
          type="button"
          onClick={onToggleSidePanel}
        >
          <PanelRight aria-hidden="true" size={16} strokeWidth={1.8} />
        </button>
      ) : null}

      {isSwitchConfirmOpen ? (
        <Dialog
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) {
              closeSwitchConfirm();
            }
          }}
        >
          <ConfirmContent
            confirmLabel={t("agentsFeature.switchDisplayModeConfirm")}
            confirmVariant="destructive"
            message={t("agentsFeature.switchDisplayModeRunning")}
            title={t("agentsFeature.switchDisplayModeTitle")}
            onCancel={closeSwitchConfirm}
            onConfirm={() => {
              closeSwitchConfirm();
              void executeDisplayModeSwitch();
            }}
          />
        </Dialog>
      ) : null}
      {alertDialog}
    </div>
  );
}
