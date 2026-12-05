import { useEffect, useRef, useState, type ReactElement } from "react";
import { ChevronDown, Ellipsis, PanelRight } from "lucide-react";

import { useI18n } from "../../../shared/i18n/i18n";
export {
  StandaloneSessionRenameDialog,
  type StandaloneSessionRenameDialogProps,
} from "./standalone-session-rename-dialog";

export type SessionIssueTransitionAction = "review" | "done";

export interface SessionTransitionMenuOption {
  action: SessionIssueTransitionAction;
  label: string;
}

export interface SessionTopbarActionsProps {
  sessionId?: number | null;
  canRenderTransitionButton: boolean;
  canRenderTransitionMenu: boolean;
  isTransitionMenuOpen: boolean;
  isTransitionPending: boolean;
  transitionButtonLabel: string | null;
  transitionMenuOptions: SessionTransitionMenuOption[];
  transitionPhase: "running" | "review" | "completed" | null;
  isStandaloneSession: boolean;
  isDeletingSession: boolean;
  isRenamingSessionTitle: boolean;
  isSidePanelOpen: boolean;
  canRenderSidePanelToggle?: boolean;
  variant?: "toolbar" | "single-row";
  onToggleTransitionMenu: () => void;
  onTransitionAction: (action: SessionIssueTransitionAction) => void;
  onTransitionMainAction: (action: SessionIssueTransitionAction) => void;
  onRequestRenameSession: () => void;
  onDeleteSession: () => void;
  onToggleSidePanel: () => void;
}

export function SessionTopbarActions({
  sessionId = null,
  canRenderTransitionButton,
  canRenderTransitionMenu,
  isTransitionMenuOpen,
  isTransitionPending,
  transitionButtonLabel,
  transitionMenuOptions,
  transitionPhase,
  isStandaloneSession,
  isDeletingSession,
  isRenamingSessionTitle,
  isSidePanelOpen,
  canRenderSidePanelToggle = true,
  variant = "toolbar",
  onToggleTransitionMenu,
  onTransitionAction,
  onTransitionMainAction,
  onRequestRenameSession,
  onDeleteSession,
  onToggleSidePanel,
}: SessionTopbarActionsProps): ReactElement {
  const { messages } = useI18n();
  const [menuOpenKey, setMenuOpenKey] = useState<number | "default" | null>(
    null,
  );
  const actionsMenuRef = useRef<HTMLDivElement | null>(null);
  const currentMenuKey = sessionId ?? "default";
  const isActionsMenuOpen =
    isStandaloneSession && menuOpenKey === currentMenuKey;
  const shouldShowTransitionButton =
    canRenderTransitionButton &&
    transitionButtonLabel !== null &&
    transitionPhase !== "completed";

  useEffect(() => {
    if (!isActionsMenuOpen) {
      return;
    }

    function handlePointerDown(event: MouseEvent) {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      if (actionsMenuRef.current?.contains(target)) {
        return;
      }
      setMenuOpenKey(null);
    }

    window.addEventListener("mousedown", handlePointerDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
    };
  }, [isActionsMenuOpen]);

  return (
    <div
      className={
        variant === "single-row"
          ? "agents-session-toolbar__actions session-topbar-actions--single-row"
          : "agents-session-toolbar__actions"
      }
    >
      {shouldShowTransitionButton ? (
        <div className="agents-session-toolbar__split-action">
          <button
            className="agents-session-toolbar__action agents-session-toolbar__action--split-main"
            disabled={isTransitionPending}
            type="button"
            onClick={() =>
              onTransitionMainAction(
                transitionPhase === "running" ? "review" : "done",
              )
            }
          >
            {transitionButtonLabel}
          </button>
          {canRenderTransitionMenu ? (
            <div className="agents-session-toolbar__split-menu">
              <button
                aria-expanded={isTransitionMenuOpen}
                aria-haspopup="menu"
                aria-label={messages.agentsFeature.openStatusOptions}
                className="agents-session-toolbar__action agents-session-toolbar__action--split-toggle"
                disabled={isTransitionPending}
                type="button"
                onClick={onToggleTransitionMenu}
              >
                <ChevronDown aria-hidden="true" size={14} strokeWidth={1.9} />
              </button>
              {isTransitionMenuOpen ? (
                <div className="agents-session-toolbar__menu" role="menu">
                  {transitionMenuOptions.map((option) => (
                    <button
                      key={option.action}
                      className="agents-session-toolbar__menu-item"
                      role="menuitem"
                      type="button"
                      onClick={() => onTransitionAction(option.action)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {isStandaloneSession ? (
        <div
          ref={actionsMenuRef}
          className="agents-session-toolbar__split-menu"
        >
          <button
            aria-expanded={isActionsMenuOpen}
            aria-haspopup="menu"
            aria-label={messages.agentsFeature.openSessionActions}
            className="agents-session-toolbar__icon-action"
            disabled={isDeletingSession || isRenamingSessionTitle}
            type="button"
            onClick={() =>
              setMenuOpenKey((current) =>
                current === currentMenuKey ? null : currentMenuKey,
              )
            }
          >
            <Ellipsis aria-hidden="true" size={16} strokeWidth={1.9} />
          </button>
          {isActionsMenuOpen ? (
            <div className="agents-session-toolbar__menu" role="menu">
              <button
                className="agents-session-toolbar__menu-item"
                role="menuitem"
                type="button"
                onClick={() => {
                  setMenuOpenKey(null);
                  onRequestRenameSession();
                }}
              >
                {messages.agentsFeature.renameSessionTitle}
              </button>
              <button
                className="agents-session-toolbar__menu-item agents-session-toolbar__menu-item--danger"
                disabled={isDeletingSession}
                role="menuitem"
                type="button"
                onClick={() => {
                  setMenuOpenKey(null);
                  onDeleteSession();
                }}
              >
                {messages.agentsFeature.deleteSessionAction}
              </button>
            </div>
          ) : null}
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
    </div>
  );
}
