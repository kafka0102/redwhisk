import { memo, useCallback, useEffect, useMemo, type ReactNode } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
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
  type SessionWorkspaceSubagentTab,
  type SessionWorkspaceToolTab,
} from "../session-workspace/session-workspace-tabs";
import {
  getSubagentIdFromWorkspaceTab,
  toSubagentWorkspaceTab,
  type SessionWorkspaceChangeTab,
  type SessionWorkspaceFileTab,
  type SessionWorkspaceTabKind,
} from "../session-workspace/session-workspace-types";
import { AgentSessionView } from "./agent-session-view";
import { AgentTuiArchiveMarkdownView } from "./agent-tui-archive-markdown-view";
import { AgentTuiSessionView } from "./agent-tui-session-view";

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
  toolTabs: SessionWorkspaceToolTab[];
  /** 本 session 工作区根绝对路径；消息流把绝对路径 / `~/` 收成相对路径时用。 */
  workspacePath: string | null;
}

interface SessionWorkspacePaneProps {
  isCurrent: boolean;
  singleRowTopbar?: boolean;
  topbarRightActions?: ReactNode;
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
 * 单个 session 的 workspace 面板。Issue 完成后主区直接渲染归档视图。
 */
export const SessionWorkspacePane = memo(function SessionWorkspacePane({
  isCurrent,
  singleRowTopbar = false,
  topbarRightActions,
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
  const isJsonActiveSession = !completed && workspace.displayMode !== "tui";

  useEffect(() => {
    if (!isJsonActiveSession) {
      onSessionSubagentsChange?.(workspace.sessionId, []);
    }
  }, [isJsonActiveSession, onSessionSubagentsChange, workspace.sessionId]);

  if (isJsonActiveSession) {
    return (
      <JsonSessionWorkspaceHost
        isCurrent={isCurrent}
        singleRowTopbar={singleRowTopbar}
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
    <AgentTuiSessionView
      agentType={workspace.agentType}
      isActive={isCurrent}
      issueStatus={workspace.issueStatus}
      isTurnRunning={workspace.isTurnRunning}
      logPath={workspace.logPath}
      projectId={projectId}
      sessionId={workspace.sessionId}
      sessionStatus={workspace.sessionStatus}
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
        fileTab={workspace.fileTab}
        projectId={projectId}
        rightActions={topbarRightActions}
        sessionAgentType={workspace.agentType}
        sessionContent={sessionContent}
        sessionDisplayMode={workspace.displayMode}
        sessionId={workspace.sessionId}
        sessionIssueStatus={workspace.issueStatus}
        sessionStatus={workspace.sessionStatus}
        singleRowTopbar={singleRowTopbar}
        subagentTabs={[]}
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

function JsonSessionWorkspaceHost({
  isCurrent,
  singleRowTopbar = false,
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
}: SessionWorkspacePaneProps) {
  const { t } = useI18n();
  const homePath = useHomePath();
  const stream = useAgentMessageStream({
    projectId,
    sessionId: workspace.sessionId,
  });
  const onEntryExpandedChange = useExpandTimelineEntry(
    projectId,
    workspace.sessionId,
    stream.state,
    stream.dispatch,
  );
  // 仅在 !completed 时挂载 JsonSessionWorkspaceHost。
  const canUseExternalTurnRunning = workspace.sessionStatus === "running";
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
      openFilePath,
    }),
    [
      homePath,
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

  const subagentsById = useMemo(
    () => new Map(sortedSubagents.map((item) => [item.subagentId, item])),
    [sortedSubagents],
  );
  const subagentTabs = useMemo<SessionWorkspaceSubagentTab[]>(
    () =>
      (workspace.openSubagentIds ?? []).map((subagentId) => {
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
              onBackToMain={() =>
                onSelectWorkspaceTab(workspace.sessionId, "session")
              }
              onEntryExpandedChange={onEntryExpandedChange}
              sessionFileLinks={sessionFileLinks}
              streamState={stream.state}
              subagent={subagent}
              subagentId={subagentId}
            />
          ),
        };
      }),
    [
      agentLabel,
      isCurrent,
      onEntryExpandedChange,
      onSelectWorkspaceTab,
      sessionFileLinks,
      stream.state,
      subagentsById,
      workspace.activeWorkspaceTab,
      workspace.agentType,
      workspace.openSubagentIds,
      workspace.sessionId,
    ],
  );

  const sessionContent = (
    <AgentSessionView
      activeSubagentId={activeSubagentId}
      agentProfileId={workspace.agentProfileId}
      agentProfileName={workspace.agentProfileName}
      agentType={workspace.agentType}
      isActive={isCurrent}
      isCompletedSession={false}
      issueStatus={workspace.issueStatus}
      isTurnRunning={workspace.isTurnRunning}
      onOpenFilePath={onOpenFilePath}
      onOpenSubagentTab={handleOpenSubagentTab}
      projectId={projectId}
      readOnly={false}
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
        fileTab={workspace.fileTab}
        projectId={projectId}
        rightActions={topbarRightActions}
        sessionAgentType={workspace.agentType}
        sessionContent={sessionContent}
        sessionDisplayMode={workspace.displayMode}
        sessionId={workspace.sessionId}
        sessionIssueStatus={workspace.issueStatus}
        sessionStatus={workspace.sessionStatus}
        singleRowTopbar={singleRowTopbar}
        subagentTabs={subagentTabs}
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
