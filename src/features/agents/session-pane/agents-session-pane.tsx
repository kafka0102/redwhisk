import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Ellipsis,
  PanelRightOpen,
  Pencil,
  X,
} from "lucide-react";

import type { AgentSessionListItem } from "../agent-session-commands";
import { formatSessionTitle } from "../agent-session-formatters";
import { Input } from "../../../components/ui/input";
import { useI18n } from "../../../shared/i18n/i18n";
import {
  SessionWorkspacePane,
  type SessionWorkspaceEntry,
} from "./session-workspace-pane";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import type { SessionWorkspaceTabKind } from "../session-workspace/session-workspace-types";

export interface LinkedSessionIssue {
  issueId: number;
  /** 关联 Issue 的项目内编号（展示用）。 */
  issueNumber: number;
  issueStatus: string | null;
  issueTitle: string;
}

export type SessionIssueTransition = "review" | "done";

interface TransitionMenuOption {
  action: SessionIssueTransition;
  label: string;
}

export type { SessionWorkspaceEntry };

interface AgentsSessionPaneProps {
  canRenderTransitionButton: boolean;
  canRenderTransitionMenu: boolean;
  isTransitionMenuOpen: boolean;
  isTransitionPending: boolean;
  isActivityVisible?: boolean;
  linkedIssue: LinkedSessionIssue | null;
  isDeletingSession: boolean;
  isRenamingSessionTitle: boolean;
  isSidePanelOpen: boolean;
  onAcknowledgeSessionAttention: (sessionId: number) => void;
  onCloseWorkspaceTab: (
    sessionId: number,
    tab: Exclude<SessionWorkspaceTabKind, "session">,
  ) => void;
  onCreateBrowserTab: (sessionId: number) => void;
  onCreateTerminalTab: (sessionId: number) => void;
  onDeleteSession: () => void;
  onRenameSessionTitle: (sessionId: number, title: string) => Promise<void>;
  /** 打开指定 session 工作区内的文件（`workspaceCache.openFilePathForSession`）。 */
  onOpenFilePath: (sessionId: number, filePath: string) => void;
  onOpenSubagentTab?: (sessionId: number, subagentId: string) => void;
  onSelectWorkspaceTab: (
    sessionId: number,
    tab: SessionWorkspaceTabKind,
  ) => void;
  onSessionSubagentsChange?: (
    sessionId: number,
    subagents: SubagentDisplayItem[],
  ) => void;
  onToggleSidePanel: () => void;
  onToggleTransitionMenu: () => void;
  onTransitionAction: (action: SessionIssueTransition) => void;
  onTransitionMainAction: (action: SessionIssueTransition) => void;
  projectId: number;
  selectedSession: AgentSessionListItem | null;
  // 实例池中所有已缓存 session 的 id 列表（LRU 顺序，末尾为最近访问）。
  // 由 AgentsActivity 的 useSessionPaneCache 产出并下发，保证两者共用同一份缓存
  // 状态（避免在 AgentsActivity 构造 workspace 数据与 AgentsSessionPane 渲染实例
  // 之间出现缓存不一致）。
  cachedSessionIds: number[];
  // 实例池中所有已缓存 session 的 workspace 渲染数据（含当前 session）。
  // 顺序与 cachedSessionIds 对齐；非当前 session 用 hidden 切换显隐。
  sessionWorkspaces: SessionWorkspaceEntry[];
  transitionButtonLabel: string | null;
  transitionMenuOptions: TransitionMenuOption[];
  transitionPhase: "running" | "review" | "completed" | null;
}

export function AgentsSessionPane({
  canRenderTransitionButton,
  canRenderTransitionMenu,
  isTransitionMenuOpen,
  isTransitionPending,
  isActivityVisible = true,
  linkedIssue,
  isDeletingSession,
  isRenamingSessionTitle,
  isSidePanelOpen,
  onAcknowledgeSessionAttention,
  onCloseWorkspaceTab,
  onCreateBrowserTab,
  onCreateTerminalTab,
  onDeleteSession,
  onRenameSessionTitle,
  onOpenFilePath,
  onOpenSubagentTab,
  onSelectWorkspaceTab,
  onSessionSubagentsChange,
  onToggleSidePanel,
  onToggleTransitionMenu,
  onTransitionAction,
  onTransitionMainAction,
  projectId,
  selectedSession,
  cachedSessionIds,
  sessionWorkspaces,
  transitionButtonLabel,
  transitionMenuOptions,
  transitionPhase,
}: AgentsSessionPaneProps) {
  const { messages, t } = useI18n();
  const canRenderSessionActions = selectedSession !== null;
  const canRenderStandaloneActions =
    selectedSession !== null && selectedSession.issueId === null;
  const [sessionActionsMenuSessionId, setSessionActionsMenuSessionId] =
    useState<number | null>(null);
  const [editingTitleSessionId, setEditingTitleSessionId] = useState<
    number | null
  >(null);
  const [draftTitle, setDraftTitle] = useState("");
  const sessionActionsRef = useRef<HTMLDivElement | null>(null);
  const isSessionActionsMenuOpen =
    selectedSession !== null &&
    sessionActionsMenuSessionId === selectedSession.sessionId;
  const isEditingTitle =
    selectedSession !== null &&
    editingTitleSessionId === selectedSession.sessionId;

  // 当前选中 session 的 id。实例池（cachedSessionIds / sessionWorkspaces）由
  // AgentsActivity 的 useSessionPaneCache 产出并下发，此处仅用于判断哪个 cached
  // session 是当前可见的（hidden 切换）。
  const currentSessionId = selectedSession?.sessionId ?? null;

  useEffect(() => {
    if (!isSessionActionsMenuOpen) {
      return;
    }

    function handlePointerDown(event: MouseEvent) {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      if (sessionActionsRef.current?.contains(target)) {
        return;
      }
      setSessionActionsMenuSessionId(null);
    }

    window.addEventListener("mousedown", handlePointerDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
    };
  }, [isSessionActionsMenuOpen]);

  function beginTitleEdit() {
    if (!selectedSession) {
      return;
    }
    setDraftTitle(formatSessionTitle(selectedSession));
    setEditingTitleSessionId(selectedSession.sessionId);
    setSessionActionsMenuSessionId(null);
  }

  async function saveTitleEdit() {
    if (!selectedSession) {
      return;
    }

    try {
      await onRenameSessionTitle(selectedSession.sessionId, draftTitle);
      setEditingTitleSessionId(null);
    } catch {
      // The parent owns user-visible command errors.
    }
  }

  return (
    <div className="agents-terminal-pane">
      {selectedSession ? (
        <div className="agents-session-toolbar">
          <div className="agents-session-toolbar__copy">
            {isEditingTitle && selectedSession ? (
              <div className="agents-session-toolbar__title-edit">
                <Input
                  aria-label={messages.agentsFeature.sessionTitleField}
                  autoFocus
                  className="agents-session-toolbar__title-input"
                  disabled={isRenamingSessionTitle}
                  value={draftTitle}
                  onChange={(event) => setDraftTitle(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void saveTitleEdit();
                    }
                    if (event.key === "Escape") {
                      event.preventDefault();
                      setEditingTitleSessionId(null);
                    }
                  }}
                />
                <button
                  aria-label={messages.agentsFeature.saveSessionTitle}
                  className="agents-session-toolbar__icon-action"
                  disabled={isRenamingSessionTitle}
                  type="button"
                  onClick={() => {
                    void saveTitleEdit();
                  }}
                >
                  <Check aria-hidden="true" size={15} strokeWidth={1.9} />
                </button>
                <button
                  aria-label={messages.agentsFeature.cancelSessionTitleEdit}
                  className="agents-session-toolbar__icon-action"
                  disabled={isRenamingSessionTitle}
                  type="button"
                  onClick={() => setEditingTitleSessionId(null)}
                >
                  <X aria-hidden="true" size={15} strokeWidth={1.9} />
                </button>
              </div>
            ) : linkedIssue ? (
              <h3 className="agents-session-toolbar__issue-heading">{`#${linkedIssue.issueNumber} ${linkedIssue.issueTitle}`}</h3>
            ) : (
              <button
                aria-label={t("agentsFeature.editSessionTitle")}
                className="agents-session-toolbar__title-button"
                disabled={isRenamingSessionTitle}
                title={t("agentsFeature.editSessionTitle")}
                type="button"
                onClick={beginTitleEdit}
              >
                <h3>{formatSessionTitle(selectedSession)}</h3>
                <Pencil
                  aria-hidden="true"
                  className="agents-session-toolbar__title-edit-icon"
                  size={13}
                  strokeWidth={1.8}
                />
              </button>
            )}
          </div>
          <div className="agents-session-toolbar__actions">
            {canRenderTransitionButton ? (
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
                      <ChevronDown
                        aria-hidden="true"
                        size={14}
                        strokeWidth={1.9}
                      />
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
            {canRenderStandaloneActions ? (
              <div
                ref={sessionActionsRef}
                className="agents-session-toolbar__split-menu"
              >
                <button
                  aria-expanded={isSessionActionsMenuOpen}
                  aria-haspopup="menu"
                  aria-label={messages.agentsFeature.openSessionActions}
                  className="agents-session-toolbar__icon-action"
                  disabled={isDeletingSession || isRenamingSessionTitle}
                  type="button"
                  onClick={() => {
                    setSessionActionsMenuSessionId((currentSessionId) =>
                      currentSessionId === selectedSession.sessionId
                        ? null
                        : selectedSession.sessionId,
                    );
                  }}
                >
                  <Ellipsis aria-hidden="true" size={16} strokeWidth={1.9} />
                </button>
                {isSessionActionsMenuOpen ? (
                  <div className="agents-session-toolbar__menu" role="menu">
                    <button
                      className="agents-session-toolbar__menu-item"
                      role="menuitem"
                      type="button"
                      onClick={beginTitleEdit}
                    >
                      {messages.agentsFeature.renameSessionTitle}
                    </button>
                    <button
                      className="agents-session-toolbar__menu-item agents-session-toolbar__menu-item--danger"
                      disabled={isDeletingSession}
                      role="menuitem"
                      type="button"
                      onClick={() => {
                        setSessionActionsMenuSessionId(null);
                        onDeleteSession();
                      }}
                    >
                      {messages.agentsFeature.deleteSessionAction}
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
            {canRenderSessionActions ? (
              <button
                aria-label={messages.agentsFeature.openSessionSidePanel}
                aria-pressed={isSidePanelOpen}
                className="agents-session-toolbar__icon-action"
                type="button"
                onClick={onToggleSidePanel}
              >
                <PanelRightOpen
                  aria-hidden="true"
                  size={16}
                  strokeWidth={1.8}
                />
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {selectedSession ? (
        <div className="agents-session-main-stack">
          {/*
           * 实例池：常驻渲染所有已缓存 session 的整个 workspace（含
           * `SessionWorkspaceTabs` 的 tab 栏 + AgentSessionView + terminal/browser
           * tool tabs），非当前选中的用 hidden 切换。切 session 时复用已挂载实例，
           * 不重挂载、不重建消息流 DOM、不重建 terminal xterm，避免：
           * 1) 消息流刷新回到顶部（重挂载导致 useAgentMessageStream RESET + 重新
           *    readAgentTimeline）；
           * 2) terminal 内容刷新 / 部分丢失（重挂载导致 xterm 重建 + restoreTerminal
           *    重新拉 snapshot）。
           * 见 agent-development-rules.md L153/L225「不得卸载结构化消息流」。
           */}
          {cachedSessionIds.map((cachedSessionId) => {
            const workspace = sessionWorkspaces.find(
              (item) => item.sessionId === cachedSessionId,
            );
            // 列表里找不到时（刷新间隙），跳过该实例的渲染；useEffect 会清理。
            if (!workspace) {
              return null;
            }
            const isCurrent =
              isActivityVisible && workspace.sessionId === currentSessionId;
            return (
              <SessionWorkspacePane
                key={`${workspace.sessionId}:${workspace.displayMode}`}
                isCurrent={isCurrent}
                onCloseWorkspaceTab={onCloseWorkspaceTab}
                onCreateBrowserTab={onCreateBrowserTab}
                onCreateTerminalTab={onCreateTerminalTab}
                onOpenFilePath={onOpenFilePath}
                onOpenSubagentTab={onOpenSubagentTab}
                onSelectWorkspaceTab={onSelectWorkspaceTab}
                onSessionSubagentsChange={onSessionSubagentsChange}
                onAcknowledgeSessionAttention={onAcknowledgeSessionAttention}
                projectId={workspace.projectId ?? projectId}
                workspace={workspace}
              />
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
