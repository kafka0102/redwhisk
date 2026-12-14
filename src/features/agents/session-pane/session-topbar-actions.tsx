import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { ChevronDown, Ellipsis, PanelRight } from "lucide-react";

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
  type SessionIssueTransitionAction,
  type SessionTopbarMenuItem,
  type SessionTransitionMenuOption,
} from "./session-topbar-menu-model";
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
    canRerunUpstream: Boolean(onRerunTeamUpstream),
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
      rerunUpstream: t("agentsFeature.rerunTeamUpstream"),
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
        const isDanger = item.kind === "delete";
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

  const isLinkedActive =
    !isStandaloneSession && transitionPhase !== "completed";
  const isTeamGateApprovalMain =
    isLinkedActive && executionKind === "team" && hasWaitingApprovalGate;
  const linkedMainLabel = isTeamGateApprovalMain
    ? t("agentsFeature.approveTeamGate")
    : transitionButtonLabel;
  const showLinkedSplitButton =
    isLinkedActive &&
    linkedMainLabel !== null &&
    (isTeamGateApprovalMain || canRenderTransitionButton);
  const showStandaloneSplitButton =
    isStandaloneSession && !isCompletedStandalone;
  const splitMainConfig =
    showLinkedSplitButton && linkedMainLabel !== null
      ? {
          label: linkedMainLabel,
          showToggle: canRenderTransitionMenu,
          onMainClick: () => {
            closeMenu();
            if (isTeamGateApprovalMain) {
              onApproveTeamGate?.();
              return;
            }
            onTransitionMainAction(
              transitionPhase === "running" ? "review" : "done",
            );
          },
        }
      : showStandaloneSplitButton
        ? {
            label: messages.agentsFeature.markDone,
            showToggle: true,
            onMainClick: () => {
              closeMenu();
              onCompleteStandaloneSession?.();
            },
          }
        : null;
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
      {splitMainConfig ? (
        <div className="agents-session-toolbar__split-action">
          <button
            className="agents-session-toolbar__action agents-session-toolbar__action--split-main"
            disabled={isActionBusy}
            type="button"
            onClick={splitMainConfig.onMainClick}
          >
            {splitMainConfig.label}
          </button>
          {splitMainConfig.showToggle ? (
            <div
              ref={menuContainerRef}
              className="agents-session-toolbar__split-menu"
            >
              <button
                aria-expanded={isMenuOpen}
                aria-haspopup="menu"
                aria-label={messages.agentsFeature.openStatusOptions}
                className="agents-session-toolbar__action agents-session-toolbar__action--split-toggle"
                disabled={isActionBusy}
                type="button"
                onClick={toggleMenu}
              >
                <ChevronDown aria-hidden="true" size={14} strokeWidth={1.9} />
              </button>
              {menuDropdownNode}
            </div>
          ) : null}
        </div>
      ) : null}

      {showOverflowMenuButton ? (
        <div
          ref={menuContainerRef}
          className="agents-session-toolbar__split-menu"
        >
          <button
            aria-expanded={isMenuOpen}
            aria-haspopup="menu"
            aria-label={messages.agentsFeature.openSessionActions}
            className="agents-session-toolbar__icon-action"
            disabled={
              isActionBusy || (isStandaloneSession && isRenamingSessionTitle)
            }
            type="button"
            onClick={toggleMenu}
          >
            <Ellipsis aria-hidden="true" size={16} strokeWidth={1.9} />
          </button>
          {menuDropdownNode}
        </div>
      ) : null}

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
