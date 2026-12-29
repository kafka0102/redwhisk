import { memo, useCallback, useState, type ReactNode } from "react";
import { Check, Pencil, X } from "lucide-react";

import { Input } from "../../../components/ui/input";
import { useI18n } from "../../../shared/i18n/i18n";
import type { AgentSessionListItem } from "../agent-session-commands";
import { isCompletedStandaloneSession } from "../agent-session-completed";
import { formatSessionTitle } from "../agent-session-formatters";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import type {
  SessionWorkspaceMemberTab,
  SessionWorkspaceSubagentTab,
} from "../session-workspace/session-workspace-tabs";
import type { SessionWorkspaceTabKind } from "../session-workspace/session-workspace-types";
import {
  resolveExecutionKind,
  type ExecutionKind,
} from "../single-window/execution-card-model";
import { ExecutionTitlebar } from "./execution-titlebar";
import {
  SessionTopbarActions,
  StandaloneSessionRenameDialog,
  type SessionIssueTransitionAction,
  type SessionTransitionMenuOption,
} from "./session-topbar-actions";
import type { SessionAttentionInteractionSource } from "./session-attention-interaction";
import {
  SessionWorkspacePane,
  type SessionWorkspaceEntry,
} from "./session-workspace-pane";

export interface LinkedSessionIssue {
  issueId: number;
  /** 关联 Issue 的项目内编号（展示用）。 */
  issueNumber: number;
  issueStatus: string | null;
  issueTitle: string;
}

export type SessionIssueTransition = SessionIssueTransitionAction;

export type { SessionWorkspaceEntry };

interface AgentsSessionPaneProps {
  layoutMode?: "legacy" | "single-row";
  executionKind?: ExecutionKind;
  teamName?: string | null;
  hasWaitingApprovalGate?: boolean;
  hasFailedGate?: boolean;
  canRerunReviewWorkflow?: boolean;
  canPromoteToWorkflow?: boolean;
  activeMemberTabSwitchLabel?: string | null;
  teamCollabContent?: ReactNode;
  memberTabs?: SessionWorkspaceMemberTab[];
  extraSubagentTabs?: SessionWorkspaceSubagentTab[];
  canRenderSidePanelToggle?: boolean;
  canRenderTransitionButton: boolean;
  canRenderTransitionMenu: boolean;
  isTransitionMenuOpen?: boolean;
  isTransitionPending: boolean;
  isCompletingStandalone?: boolean;
  isActivityVisible?: boolean;
  linkedIssue: LinkedSessionIssue | null;
  isDeletingSession: boolean;
  isRenamingSessionTitle: boolean;
  isSidePanelOpen: boolean;
  onAcknowledgeSessionAttention: (sessionId: number) => void;
  onSessionPaneInteraction?: (
    sessionId: number,
    source: SessionAttentionInteractionSource,
  ) => void;
  onCloseWorkspaceTab: (
    sessionId: number,
    tab: Exclude<SessionWorkspaceTabKind, "session">,
  ) => void;
  onCreateBrowserTab: (sessionId: number) => void;
  onCreateTerminalTab: (sessionId: number) => void;
  onDeleteSession: () => void;
  onDeleteLinkedIssue?: () => void;
  onCompleteStandaloneSession?: () => void;
  onDisplayModeSwitchError?: (error: unknown) => void;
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
  onOpenIssue?: (issueId: number) => void;
  onPromoteToWorkflow?: () => void;
  onApproveTeamGate?: () => void;
  onRetryTeamGate?: () => void;
  onRerunTeamNote?: () => void;
  onSkipFailedTeamGate?: () => void;
  onCancelWorkflow?: () => void;
  onRerunTeamUpstream?: () => void;
  onRerunReviewWorkflow?: () => void;
  onToggleActiveMemberTabDisplayMode?: () => void;
  onToggleTransitionMenu?: () => void;
  onCloseTransitionMenu?: () => void;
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
  transitionMenuOptions: SessionTransitionMenuOption[];
  transitionPhase: "running" | "review" | "completed" | null;
}

export const AgentsSessionPane = memo(function AgentsSessionPane({
  layoutMode = "legacy",
  executionKind,
  teamName = null,
  hasWaitingApprovalGate = false,
  hasFailedGate = false,
  canRerunReviewWorkflow = false,
  canPromoteToWorkflow,
  activeMemberTabSwitchLabel = null,
  teamCollabContent,
  memberTabs,
  extraSubagentTabs,
  canRenderSidePanelToggle = true,
  canRenderTransitionButton,
  canRenderTransitionMenu,
  isTransitionMenuOpen,
  isTransitionPending,
  isCompletingStandalone = false,
  isActivityVisible = true,
  linkedIssue,
  isDeletingSession,
  isRenamingSessionTitle,
  isSidePanelOpen,
  onAcknowledgeSessionAttention,
  onSessionPaneInteraction,
  onCloseWorkspaceTab,
  onCreateBrowserTab,
  onCreateTerminalTab,
  onDeleteSession,
  onDeleteLinkedIssue,
  onCompleteStandaloneSession,
  onDisplayModeSwitchError,
  onRenameSessionTitle,
  onOpenFilePath,
  onOpenSubagentTab,
  onSelectWorkspaceTab,
  onSessionSubagentsChange,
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
  onToggleTransitionMenu,
  onCloseTransitionMenu,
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
  const isSingleRow = layoutMode === "single-row";
  const isStandaloneSession =
    selectedSession !== null && selectedSession.issueId === null;
  const [editingTitleSessionId, setEditingTitleSessionId] = useState<
    number | null
  >(null);
  const [renameDialogSessionId, setRenameDialogSessionId] = useState<
    number | null
  >(null);
  const [draftTitle, setDraftTitle] = useState("");
  const isEditingTitle =
    selectedSession !== null &&
    editingTitleSessionId === selectedSession.sessionId;
  const isRenameDialogOpen =
    isSingleRow &&
    isStandaloneSession &&
    selectedSession !== null &&
    renameDialogSessionId === selectedSession.sessionId;

  // 当前选中 session 的 id。实例池（cachedSessionIds / sessionWorkspaces）由
  // AgentsActivity 的 useSessionPaneCache 产出并下发，此处仅用于判断哪个 cached
  // session 是当前可见的（hidden 切换）。
  const currentSessionId = selectedSession?.sessionId ?? null;
  const handleAcknowledgeSessionAttention = useCallback(
    (id: number) => {
      if (id > 0) {
        onAcknowledgeSessionAttention(id);
      }
    },
    [onAcknowledgeSessionAttention],
  );
  const resolvedExecutionKind: ExecutionKind = selectedSession
    ? (executionKind ?? resolveExecutionKind(selectedSession))
    : "chat";

  function beginTitleEdit() {
    if (!selectedSession) {
      return;
    }
    if (isSingleRow) {
      setRenameDialogSessionId(selectedSession.sessionId);
      return;
    }
    setDraftTitle(formatSessionTitle(selectedSession));
    setEditingTitleSessionId(selectedSession.sessionId);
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

  const topbarActionsNode = selectedSession ? (
    <SessionTopbarActions
      activeMemberTabSwitchLabel={activeMemberTabSwitchLabel}
      agentType={selectedSession.agentType}
      canPromoteToWorkflow={canPromoteToWorkflow}
      canRerunReviewWorkflow={canRerunReviewWorkflow}
      canRenderSidePanelToggle={canRenderSidePanelToggle}
      canRenderTransitionButton={canRenderTransitionButton}
      canRenderTransitionMenu={canRenderTransitionMenu}
      displayMode={selectedSession.displayMode}
      executionKind={resolvedExecutionKind}
      hasViewIssue={linkedIssue !== null}
      hasWaitingApprovalGate={hasWaitingApprovalGate}
      hasFailedGate={hasFailedGate}
      isCompletedStandalone={isCompletedStandaloneSession(selectedSession)}
      isCompletingStandalone={isCompletingStandalone}
      isDeletingSession={isDeletingSession}
      isRenamingSessionTitle={isRenamingSessionTitle}
      isSidePanelOpen={isSidePanelOpen}
      isStandaloneSession={isStandaloneSession}
      isTransitionMenuOpen={isTransitionMenuOpen}
      isTransitionPending={isTransitionPending}
      projectId={selectedSession.projectId}
      sessionId={
        selectedSession.sessionId > 0 ? selectedSession.sessionId : null
      }
      sessionStatus={selectedSession.status}
      transitionButtonLabel={transitionButtonLabel}
      transitionMenuOptions={transitionMenuOptions}
      transitionPhase={transitionPhase}
      variant={isSingleRow ? "single-row" : "toolbar"}
      onApproveTeamGate={onApproveTeamGate}
      onRetryTeamGate={onRetryTeamGate}
      onRerunTeamNote={onRerunTeamNote}
      onSkipFailedTeamGate={onSkipFailedTeamGate}
      onCancelWorkflow={onCancelWorkflow}
      onCloseTransitionMenu={onCloseTransitionMenu}
      onCompleteStandaloneSession={onCompleteStandaloneSession}
      onDeleteLinkedIssue={onDeleteLinkedIssue}
      onDeleteSession={onDeleteSession}
      onDisplayModeSwitchError={onDisplayModeSwitchError}
      onOpenIssue={
        linkedIssue && onOpenIssue
          ? () => onOpenIssue(linkedIssue.issueId)
          : undefined
      }
      onPromoteToWorkflow={onPromoteToWorkflow}
      onRequestRenameSession={beginTitleEdit}
      onRerunReviewWorkflow={onRerunReviewWorkflow}
      onRerunTeamUpstream={onRerunTeamUpstream}
      onToggleActiveMemberTabDisplayMode={onToggleActiveMemberTabDisplayMode}
      onToggleSidePanel={onToggleSidePanel}
      onToggleTransitionMenu={onToggleTransitionMenu}
      onTransitionAction={onTransitionAction}
      onTransitionMainAction={onTransitionMainAction}
    />
  ) : null;

  return (
    <div
      className={
        isSingleRow
          ? "agents-terminal-pane agents-terminal-pane--single-row"
          : "agents-terminal-pane"
      }
    >
      {selectedSession && isSingleRow ? (
        <ExecutionTitlebar
          actions={topbarActionsNode}
          canRename={isStandaloneSession}
          dragRegion
          executionKind={resolvedExecutionKind}
          isRenaming={isRenamingSessionTitle}
          linkedIssue={
            linkedIssue
              ? {
                  issueId: linkedIssue.issueId,
                  issueNumber: linkedIssue.issueNumber,
                }
              : null
          }
          teamName={teamName}
          title={formatSessionTitle(selectedSession)}
          onOpenIssue={onOpenIssue}
          onRequestRename={beginTitleEdit}
        />
      ) : null}

      {selectedSession && !isSingleRow ? (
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
          {topbarActionsNode}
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
                executionKind={
                  workspace.sessionId === currentSessionId
                    ? resolvedExecutionKind
                    : undefined
                }
                extraSubagentTabs={
                  workspace.sessionId === currentSessionId
                    ? extraSubagentTabs
                    : undefined
                }
                isCurrent={isCurrent}
                memberTabs={
                  workspace.sessionId === currentSessionId
                    ? memberTabs
                    : undefined
                }
                singleRowTopbar={isSingleRow}
                teamCollabContent={
                  workspace.sessionId === currentSessionId
                    ? teamCollabContent
                    : undefined
                }
                topbarRightActions={undefined}
                onCloseWorkspaceTab={onCloseWorkspaceTab}
                onCreateBrowserTab={onCreateBrowserTab}
                onCreateTerminalTab={onCreateTerminalTab}
                onOpenFilePath={onOpenFilePath}
                onOpenSubagentTab={onOpenSubagentTab}
                onSelectWorkspaceTab={onSelectWorkspaceTab}
                onSessionSubagentsChange={onSessionSubagentsChange}
                onAcknowledgeSessionAttention={
                  handleAcknowledgeSessionAttention
                }
                onSessionPaneInteraction={onSessionPaneInteraction}
                projectId={workspace.projectId ?? projectId}
                workspace={workspace}
              />
            );
          })}
        </div>
      ) : null}

      {isSingleRow && isStandaloneSession && selectedSession ? (
        <StandaloneSessionRenameDialog
          initialTitle={formatSessionTitle(selectedSession)}
          isSubmitting={isRenamingSessionTitle}
          open={isRenameDialogOpen}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) {
              setRenameDialogSessionId(null);
            }
          }}
          onSubmit={async (nextTitle) => {
            await onRenameSessionTitle(selectedSession.sessionId, nextTitle);
          }}
        />
      ) : null}
    </div>
  );
});
