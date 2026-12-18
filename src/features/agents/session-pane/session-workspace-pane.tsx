import {
  Suspense,
  lazy,
  memo,
  useCallback,
  useEffect,
  useMemo,
  type ReactNode,
} from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import { isTerminalIssueStatus } from "../../../shared/issues/issue-stages";
import { useHomePath } from "../../../shared/paths/use-home-path";
import type { AgentSessionListItem } from "../agent-session-commands";
import { isCompletedStandaloneSession } from "../agent-session-completed";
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
import type { ExecutionKind } from "../single-window/execution-card-model";
import {
  getSubagentIdFromWorkspaceTab,
  toSubagentWorkspaceTab,
  type SessionWorkspaceChangeTab,
  type SessionWorkspaceFileTab,
  type SessionWorkspaceTabKind,
} from "../session-workspace/session-workspace-types";
import { AgentSessionView } from "./agent-session-view";
import { AgentTuiArchiveMarkdownView } from "./agent-tui-archive-markdown-view";

const EMPTY_SUBAGENT_TABS: SessionWorkspaceSubagentTab[] = [];

const LazyAgentTuiSessionView = lazy(async () => {
  const module = await import("./agent-tui-session-view");
  return { default: module.AgentTuiSessionView };
});

export interface SessionWorkspaceEntry {
  sessionId: number;
  /** 可选：跨项目实例池中覆盖顶层 projectId，未传时回退 AgentsSessionPane.projectId。 */
  projectId?: number;
  issueId?: number | null;
  agentType: AgentSessionListItem["agentType"];
  agentProfileId?: AgentSessionListItem["agentProfileId"];
  agentProfileName?: AgentSessionListItem["agentProfileName"];
  sessionStatus: AgentSessionListItem["status"];
  issueStatus: NonNullable<AgentSessionListItem["issueStatus"]> | null;
  isTurnRunning: boolean;
  displayMode: AgentSessionListItem["displayMode"];
  /** 会话日志路径；完成后指向归档。 */
  logPath: string;
  /** 完成后保留的运行日志。只读回放用它。 */
  runtimeLogPath: string | null;
  activeWorkspaceTab: SessionWorkspaceTabKind;
  changeTab: SessionWorkspaceChangeTab | null;
  fileTab: SessionWorkspaceFileTab | null;
  openSubagentIds?: string[];
  memberTabs?: SessionWorkspaceMemberTab[];
  executionKind?: ExecutionKind;
  teamCollabContent?: ReactNode;
  toolTabs: SessionWorkspaceToolTab[];
  /** 本 session 工作区根绝对路径；消息流把绝对路径 / `~/` 收成相对路径时用。 */
  workspacePath: string | null;
}

interface SessionWorkspacePaneProps {
  isCurrent: boolean;
  singleRowTopbar?: boolean;
  topbarRightActions?: ReactNode;
  executionKind?: ExecutionKind;
  teamCollabContent?: ReactNode;
  memberTabs?: SessionWorkspaceMemberTab[];
  onCloseWorkspaceTab: (
    sessionId: number,
    tab: Exclude<SessionWorkspaceTabKind, "session">,
  ) => void;
  onCreateBrowserTab: (sessionId: number) => void;
  onCreateTerminalTab: (sessionId: number) => void;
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
  onAcknowledgeSessionAttention: (sessionId: number) => void;
  projectId: number;
  workspace: SessionWorkspaceEntry;
}

/**
 * 单个 session 的 workspace 面板。TUI 完成态渲染归档 Markdown 视图，
 * JSON 会话（含运行中与完成态）均复用 `JsonSessionWorkspaceHost`。
 */
export const SessionWorkspacePane = memo(function SessionWorkspacePane({
  isCurrent,
  singleRowTopbar = false,
  topbarRightActions,
  executionKind,
  teamCollabContent,
  memberTabs,
  onCloseWorkspaceTab,
  onCreateBrowserTab,
  onCreateTerminalTab,
  onOpenFilePath,
  onOpenSubagentTab,
  onSelectWorkspaceTab,
  onSessionSubagentsChange,
  onAcknowledgeSessionAttention,
  projectId,
  workspace,
}: SessionWorkspacePaneProps) {
  const { t } = useI18n();
  const completed =
    workspace.issueStatus === "completed" ||
    isCompletedStandaloneSession({
      issueId: workspace.issueId,
      status: workspace.sessionStatus,
      logPath: workspace.logPath,
    });
  const isTuiSession = workspace.displayMode === "tui";
  const isSyntheticHost = workspace.sessionId <= 0;

  useEffect(() => {
    if (isTuiSession || isSyntheticHost) {
      onSessionSubagentsChange?.(workspace.sessionId, []);
    }
  }, [
    isSyntheticHost,
    isTuiSession,
    onSessionSubagentsChange,
    workspace.sessionId,
  ]);

  if (isSyntheticHost) {
    return (
      <div
        className="agents-terminal-host session-workspace-host"
        hidden={!isCurrent}
      >
        <SessionWorkspaceTabs
          activeTab={workspace.activeWorkspaceTab}
          changeTab={workspace.changeTab}
          executionKind="team"
          fileTab={workspace.fileTab}
          memberTabs={memberTabs}
          projectId={projectId}
          rightActions={topbarRightActions}
          sessionAgentType={workspace.agentType}
          sessionContent={null}
          sessionId={workspace.sessionId}
          singleRowTopbar={singleRowTopbar}
          subagentTabs={EMPTY_SUBAGENT_TABS}
          teamCollabContent={teamCollabContent}
          toolTabs={workspace.toolTabs}
          workspacePath={workspace.workspacePath}
          onCloseTab={(tab) => onCloseWorkspaceTab(workspace.sessionId, tab)}
          onCreateBrowserTab={() => onCreateBrowserTab(workspace.sessionId)}
          onCreateTerminalTab={() => onCreateTerminalTab(workspace.sessionId)}
          onSelectTab={(tab) => onSelectWorkspaceTab(workspace.sessionId, tab)}
        />
      </div>
    );
  }

  if (!isTuiSession) {
    return (
      <JsonSessionWorkspaceHost
        completed={completed}
        executionKind={executionKind}
        isCurrent={isCurrent}
        memberTabs={memberTabs}
        singleRowTopbar={singleRowTopbar}
        teamCollabContent={teamCollabContent}
        topbarRightActions={topbarRightActions}
        onAcknowledgeSessionAttention={onAcknowledgeSessionAttention}
        onCloseWorkspaceTab={onCloseWorkspaceTab}
        onCreateBrowserTab={onCreateBrowserTab}
        onCreateTerminalTab={onCreateTerminalTab}
        onOpenFilePath={onOpenFilePath}
        onOpenSubagentTab={onOpenSubagentTab}
        onSelectWorkspaceTab={onSelectWorkspaceTab}
        onSessionSubagentsChange={onSessionSubagentsChange}
        projectId={projectId}
        workspace={workspace}
      />
    );
  }

  const sessionContent: ReactNode = completed ? (
    <div
      aria-label={t("agentsFeature.completedArchiveView")}
      className="completed-session-review__surface"
    >
      <AgentTuiArchiveMarkdownView
        isActive={isCurrent}
        projectId={projectId}
        sessionId={workspace.sessionId}
      />
    </div>
  ) : (
    <Suspense fallback={null}>
      <LazyAgentTuiSessionView
        agentType={workspace.agentType}
        isActive={isCurrent}
        issueStatus={workspace.issueStatus}
        isTurnRunning={workspace.isTurnRunning}
        logPath={workspace.logPath}
        projectId={projectId}
        sessionId={workspace.sessionId}
        sessionStatus={workspace.sessionStatus}
      />
    </Suspense>
  );

  return (
    <div
      className="agents-terminal-host session-workspace-host"
      hidden={!isCurrent}
      onMouseDown={() => onAcknowledgeSessionAttention(workspace.sessionId)}
    >
      <SessionWorkspaceTabs
        activeTab={workspace.activeWorkspaceTab}
        changeTab={workspace.changeTab}
        executionKind={executionKind ?? workspace.executionKind}
        fileTab={workspace.fileTab}
        memberTabs={memberTabs ?? workspace.memberTabs}
        projectId={projectId}
        rightActions={topbarRightActions}
        sessionAgentType={workspace.agentType}
        sessionContent={sessionContent}
        sessionId={workspace.sessionId}
        singleRowTopbar={singleRowTopbar}
        subagentTabs={EMPTY_SUBAGENT_TABS}
        teamCollabContent={teamCollabContent ?? workspace.teamCollabContent}
        toolTabs={workspace.toolTabs}
        workspacePath={workspace.workspacePath}
        onCloseTab={(tab) => onCloseWorkspaceTab(workspace.sessionId, tab)}
        onCreateBrowserTab={() => onCreateBrowserTab(workspace.sessionId)}
        onCreateTerminalTab={() => onCreateTerminalTab(workspace.sessionId)}
        onSelectTab={(tab) => onSelectWorkspaceTab(workspace.sessionId, tab)}
      />
    </div>
  );
});

interface JsonSessionWorkspaceHostProps extends SessionWorkspacePaneProps {
  completed: boolean;
}

function JsonSessionWorkspaceHost({
  completed,
  executionKind,
  isCurrent,
  memberTabs,
  singleRowTopbar = false,
  teamCollabContent,
  topbarRightActions,
  onAcknowledgeSessionAttention,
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
  const stream = useAgentMessageStream({
    projectId,
    sessionId: workspace.sessionId,
    readOnly: isReadOnlySession,
    isActive: isCurrent,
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
      verifyFileLinks: isReadOnlySession,
      openFilePath,
    }),
    [
      homePath,
      isReadOnlySession,
      openFilePath,
      projectId,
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
  const subagentTabs = useMemo<SessionWorkspaceSubagentTab[]>(() => {
    if (!openSubagentIds || openSubagentIds.length === 0) {
      return EMPTY_SUBAGENT_TABS;
    }
    return openSubagentIds.map((subagentId) => {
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
    stream.state,
    subagentsById,
    workspace.activeWorkspaceTab,
    workspace.agentType,
  ]);

  const sessionContent = (
    <AgentSessionView
      activeSubagentId={activeSubagentId}
      agentProfileId={workspace.agentProfileId}
      agentProfileName={workspace.agentProfileName}
      agentType={workspace.agentType}
      isActive={isCurrent}
      isCompletedSession={completed}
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
      onMouseDown={() => onAcknowledgeSessionAttention(workspace.sessionId)}
    >
      <SessionWorkspaceTabs
        activeTab={workspace.activeWorkspaceTab}
        changeTab={workspace.changeTab}
        executionKind={executionKind ?? workspace.executionKind}
        fileTab={workspace.fileTab}
        memberTabs={memberTabs ?? workspace.memberTabs}
        projectId={projectId}
        rightActions={topbarRightActions}
        sessionAgentType={workspace.agentType}
        sessionContent={sessionContent}
        sessionId={workspace.sessionId}
        singleRowTopbar={singleRowTopbar}
        subagentTabs={subagentTabs}
        teamCollabContent={teamCollabContent ?? workspace.teamCollabContent}
        toolTabs={workspace.toolTabs}
        workspacePath={workspace.workspacePath}
        onCloseTab={handleCloseTab}
        onCreateBrowserTab={handleCreateBrowserTab}
        onCreateTerminalTab={handleCreateTerminalTab}
        onSelectTab={handleSelectTab}
      />
    </div>
  );
}
