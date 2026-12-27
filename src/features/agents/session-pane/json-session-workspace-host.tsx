import { useCallback, useEffect, useMemo, type ReactNode } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import { isTerminalIssueStatus } from "../../../shared/issues/issue-stages";
import { useHomePath } from "../../../shared/paths/use-home-path";
import { formatAgentTypeLabel } from "../agent-visuals";
import { computeEffectiveTurnStatus } from "../message-stream/output-source";
import type { SessionFileLinks } from "../message-stream/session-file-links";
import {
  buildSortedSubagentItems,
  type SubagentDisplayItem,
} from "../message-stream/subagent-roster";
import { useAgentMessageStream } from "../message-stream/use-agent-message-stream";
import { useExpandTimelineEntry } from "../message-stream/use-expand-timeline-entry";
import { SessionSubagentTabView } from "../session-workspace/session-subagent-tab-view";
import {
  SessionWorkspaceTabs,
  type SessionWorkspaceMemberTab,
  type SessionWorkspaceSubagentTab,
  type SessionWorkspaceToolTab,
} from "../session-workspace/session-workspace-tabs";
import {
  getSubagentIdFromWorkspaceTab,
  isSubagentWorkspaceTab,
  parseSubagentTabTarget,
  toSubagentWorkspaceTab,
  type SessionWorkspaceTabKind,
} from "../session-workspace/session-workspace-types";
import type { ExecutionKind } from "../single-window/execution-card-model";
import { AgentSessionView } from "./agent-session-view";
import {
  useSessionAttentionInteractionHandlers,
  type SessionAttentionInteractionSource,
} from "./session-attention-interaction";
import type { SessionWorkspaceEntry } from "./session-workspace-pane";

const EMPTY_SUBAGENT_TABS: SessionWorkspaceSubagentTab[] = [];

export interface JsonSessionWorkspaceHostProps {
  completed: boolean;
  isCurrent: boolean;
  singleRowTopbar?: boolean;
  topbarRightActions?: ReactNode;
  executionKind?: ExecutionKind;
  teamCollabContent?: ReactNode;
  memberTabs?: SessionWorkspaceMemberTab[];
  extraSubagentTabs?: SessionWorkspaceSubagentTab[];
  onCloseWorkspaceTab: (
    sessionId: number,
    tab: Exclude<SessionWorkspaceTabKind, "session">,
  ) => void;
  onCreateBrowserTab: (sessionId: number) => void;
  onCreateTerminalTab: (sessionId: number) => void;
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
  onAcknowledgeSessionAttention: (sessionId: number) => void;
  onSessionPaneInteraction?: (
    sessionId: number,
    source: SessionAttentionInteractionSource,
  ) => void;
  projectId: number;
  workspace: SessionWorkspaceEntry;
}

/**
 * JSON 结构化会话的工作区宿主：仅在主会话或子代理 Tab 处于前台可见时保持实时流激活。
 */
export function JsonSessionWorkspaceHost({
  completed,
  executionKind,
  extraSubagentTabs,
  isCurrent,
  memberTabs,
  singleRowTopbar = false,
  teamCollabContent,
  topbarRightActions,
  onAcknowledgeSessionAttention,
  onSessionPaneInteraction,
  onCloseWorkspaceTab,
  onCreateBrowserTab,
  onCreateTerminalTab,
  onOpenFilePath,
  onOpenSubagentTab,
  onSelectWorkspaceTab,
  onSessionSubagentsChange,
  projectId,
  workspace,
}: JsonSessionWorkspaceHostProps) {
  const { t } = useI18n();
  const homePath = useHomePath();
  const isReadOnlySession =
    completed || isTerminalIssueStatus(workspace.issueStatus);
  const isPrimarySessionTabVisible =
    isCurrent && workspace.activeWorkspaceTab === "session";
  const isStreamVisible =
    isCurrent &&
    (workspace.activeWorkspaceTab === "session" ||
      isSubagentWorkspaceTab(workspace.activeWorkspaceTab));
  const stream = useAgentMessageStream({
    projectId,
    sessionId: workspace.sessionId,
    readOnly: isReadOnlySession,
    isActive: isStreamVisible,
  });
  const onEntryExpandedChange = useExpandTimelineEntry(
    projectId,
    workspace.sessionId,
    stream.state,
    stream.dispatch,
  );
  const canUseExternalTurnRunning =
    !isReadOnlySession && workspace.sessionStatus === "running";
  const effectiveTurnStatus = useMemo(
    () =>
      computeEffectiveTurnStatus(
        stream.state.turnStatus,
        workspace.isTurnRunning,
        canUseExternalTurnRunning,
      ),
    [
      canUseExternalTurnRunning,
      stream.state.turnStatus,
      workspace.isTurnRunning,
    ],
  );
  const sortedSubagents = useMemo(
    () =>
      buildSortedSubagentItems(
        stream.state.subagents ?? [],
        effectiveTurnStatus === "running",
        (ordinal) => t("agentsFeature.subagentDefaultName", { ordinal }),
      ),
    [effectiveTurnStatus, stream.state.subagents, t],
  );

  useEffect(() => {
    onSessionSubagentsChange?.(workspace.sessionId, sortedSubagents);
  }, [onSessionSubagentsChange, sortedSubagents, workspace.sessionId]);

  const openFilePath = useCallback(
    (filePath: string) => {
      onOpenFilePath(workspace.sessionId, filePath);
    },
    [onOpenFilePath, workspace.sessionId],
  );
  const sessionFileLinks = useMemo<SessionFileLinks>(
    () => ({
      projectId,
      sessionId: workspace.sessionId,
      workspacePath: workspace.workspacePath,
      homePath,
      issueNumber: workspace.issueNumber ?? null,
      verifyFileLinks: isReadOnlySession,
      openFilePath,
    }),
    [
      homePath,
      isReadOnlySession,
      openFilePath,
      projectId,
      workspace.issueNumber,
      workspace.sessionId,
      workspace.workspacePath,
    ],
  );
  const agentLabel =
    workspace.agentProfileName?.trim() ||
    formatAgentTypeLabel(workspace.agentType);
  const activeSubagentId = getSubagentIdFromWorkspaceTab(
    workspace.activeWorkspaceTab,
  );
  const handleOpenSubagentTab = useMemo(
    () =>
      onOpenSubagentTab
        ? (subagentId: string) =>
            onOpenSubagentTab(workspace.sessionId, subagentId)
        : undefined,
    [onOpenSubagentTab, workspace.sessionId],
  );

  const handleCloseTab = useCallback(
    (tab: Exclude<SessionWorkspaceTabKind, "session">) =>
      onCloseWorkspaceTab(workspace.sessionId, tab),
    [onCloseWorkspaceTab, workspace.sessionId],
  );
  const handleCreateBrowserTab = useCallback(
    () => onCreateBrowserTab(workspace.sessionId),
    [onCreateBrowserTab, workspace.sessionId],
  );
  const handleCreateTerminalTab = useCallback(
    () => onCreateTerminalTab(workspace.sessionId),
    [onCreateTerminalTab, workspace.sessionId],
  );
  const handleSelectTab = useCallback(
    (tab: SessionWorkspaceTabKind) =>
      onSelectWorkspaceTab(workspace.sessionId, tab),
    [onSelectWorkspaceTab, workspace.sessionId],
  );
  const handleBackToMain = useCallback(
    () => onSelectWorkspaceTab(workspace.sessionId, "session"),
    [onSelectWorkspaceTab, workspace.sessionId],
  );

  const subagentsById = useMemo(
    () => new Map(sortedSubagents.map((item) => [item.subagentId, item])),
    [sortedSubagents],
  );
  const openSubagentIds = workspace.openSubagentIds;
  const ownSubagentTabs = useMemo<SessionWorkspaceSubagentTab[]>(() => {
    if (!openSubagentIds || openSubagentIds.length === 0) {
      return EMPTY_SUBAGENT_TABS;
    }
    const ownIds = openSubagentIds.filter(
      (rawKey) => parseSubagentTabTarget(rawKey).sourceSessionId === null,
    );
    if (ownIds.length === 0) {
      return EMPTY_SUBAGENT_TABS;
    }
    return ownIds.map((subagentId) => {
      const subagent = subagentsById.get(subagentId) ?? null;
      const tabId = toSubagentWorkspaceTab(subagentId);
      return {
        id: tabId,
        subagentId,
        label: subagent?.title ?? subagentId,
        status: subagent?.status ?? "ended",
        isRunning: subagent?.isRunning ?? false,
        content: (
          <SessionSubagentTabView
            agentLabel={agentLabel}
            agentType={workspace.agentType}
            isActive={isCurrent && workspace.activeWorkspaceTab === tabId}
            onBackToMain={handleBackToMain}
            onEntryExpandedChange={onEntryExpandedChange}
            onLoadEarlier={stream.loadEarlier}
            sessionFileLinks={sessionFileLinks}
            streamState={stream.state}
            subagent={subagent}
            subagentId={subagentId}
          />
        ),
      };
    });
  }, [
    agentLabel,
    handleBackToMain,
    isCurrent,
    onEntryExpandedChange,
    openSubagentIds,
    sessionFileLinks,
    stream.loadEarlier,
    stream.state,
    subagentsById,
    workspace.activeWorkspaceTab,
    workspace.agentType,
  ]);
  const subagentTabs = useMemo<SessionWorkspaceSubagentTab[]>(() => {
    if (!extraSubagentTabs || extraSubagentTabs.length === 0) {
      return ownSubagentTabs;
    }
    return ownSubagentTabs.length === 0
      ? extraSubagentTabs
      : [...ownSubagentTabs, ...extraSubagentTabs];
  }, [extraSubagentTabs, ownSubagentTabs]);

  const interactionHandlers = useSessionAttentionInteractionHandlers({
    sessionId: workspace.sessionId,
    isCurrent,
    onSessionPaneInteraction,
    onFallbackMouseDown: onAcknowledgeSessionAttention,
  });

  const sessionContent = (
    <AgentSessionView
      activeSubagentId={activeSubagentId}
      agentProfileId={workspace.agentProfileId}
      agentProfileName={workspace.agentProfileName}
      agentType={workspace.agentType}
      attention={workspace.attention}
      isActive={isPrimarySessionTabVisible}
      isCompletedSession={completed}
      issueNumber={workspace.issueNumber}
      issueStatus={workspace.issueStatus}
      isTurnRunning={workspace.isTurnRunning}
      onOpenFilePath={onOpenFilePath}
      onOpenSubagentTab={handleOpenSubagentTab}
      projectId={projectId}
      readOnly={isReadOnlySession}
      sessionId={workspace.sessionId}
      sessionStatus={workspace.sessionStatus}
      stream={stream}
      workspacePath={workspace.workspacePath}
    />
  );

  return (
    <div
      className="agents-terminal-host session-workspace-host"
      hidden={!isCurrent}
      {...interactionHandlers}
    >
      <SessionWorkspaceTabs
        activeTab={workspace.activeWorkspaceTab}
        changeTab={workspace.changeTab}
        executionKind={executionKind ?? workspace.executionKind}
        fileTab={workspace.fileTab}
        isHostVisible={isCurrent}
        memberTabs={memberTabs ?? workspace.memberTabs}
        projectId={projectId}
        rightActions={topbarRightActions}
        sessionAgentType={workspace.agentType}
        sessionContent={sessionContent}
        sessionId={workspace.sessionId}
        singleRowTopbar={singleRowTopbar}
        subagentTabs={subagentTabs}
        teamCollabContent={teamCollabContent ?? workspace.teamCollabContent}
        toolTabs={workspace.toolTabs as SessionWorkspaceToolTab[]}
        workspacePath={workspace.workspacePath}
        onCloseTab={handleCloseTab}
        onCreateBrowserTab={handleCreateBrowserTab}
        onCreateTerminalTab={handleCreateTerminalTab}
        onSelectTab={handleSelectTab}
      />
    </div>
  );
}
