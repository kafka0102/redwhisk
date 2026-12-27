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
import { useHomePath } from "../../../shared/paths/use-home-path";
import type { AgentSessionListItem } from "../agent-session-commands";
import { isCompletedStandaloneSession } from "../agent-session-completed";
import type { SessionFileLinks } from "../message-stream/session-file-links";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import {
  SessionWorkspaceTabs,
  type SessionWorkspaceMemberTab,
  type SessionWorkspaceSubagentTab,
  type SessionWorkspaceToolTab,
} from "../session-workspace/session-workspace-tabs";
import type { ExecutionKind } from "../single-window/execution-card-model";
import type {
  SessionWorkspaceChangeTab,
  SessionWorkspaceFileTab,
  SessionWorkspaceTabKind,
} from "../session-workspace/session-workspace-types";
import { AgentTuiArchiveMarkdownView } from "./agent-tui-archive-markdown-view";
import { JsonSessionWorkspaceHost } from "./json-session-workspace-host";
import {
  useSessionAttentionInteractionHandlers,
  type SessionAttentionInteractionSource,
} from "./session-attention-interaction";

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
  issueNumber?: number | null;
  agentType: AgentSessionListItem["agentType"];
  agentProfileId?: AgentSessionListItem["agentProfileId"];
  agentProfileName?: AgentSessionListItem["agentProfileName"];
  sessionStatus: AgentSessionListItem["status"];
  attention?: AgentSessionListItem["attention"];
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
  extraSubagentTabs?: SessionWorkspaceSubagentTab[];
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
  onSessionPaneInteraction?: (
    sessionId: number,
    source: SessionAttentionInteractionSource,
  ) => void;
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
  extraSubagentTabs,
  onCloseWorkspaceTab,
  onCreateBrowserTab,
  onCreateTerminalTab,
  onOpenFilePath,
  onOpenSubagentTab,
  onSelectWorkspaceTab,
  onSessionSubagentsChange,
  onAcknowledgeSessionAttention,
  onSessionPaneInteraction,
  projectId,
  workspace,
}: SessionWorkspacePaneProps) {
  const { t } = useI18n();
  const homePath = useHomePath();
  const completed =
    workspace.issueStatus === "completed" ||
    isCompletedStandaloneSession({
      issueId: workspace.issueId,
      status: workspace.sessionStatus,
      logPath: workspace.logPath,
    });
  const isTuiSession = workspace.displayMode === "tui";
  const isSyntheticHost = workspace.sessionId <= 0;
  const isPrimarySessionTabVisible =
    isCurrent && workspace.activeWorkspaceTab === "session";
  const interactionHandlers = useSessionAttentionInteractionHandlers({
    sessionId: workspace.sessionId,
    isCurrent,
    onSessionPaneInteraction,
    onFallbackMouseDown: isSyntheticHost
      ? undefined
      : onAcknowledgeSessionAttention,
  });
  const openFilePath = useCallback(
    (filePath: string) => {
      onOpenFilePath(workspace.sessionId, filePath);
    },
    [onOpenFilePath, workspace.sessionId],
  );
  const archiveSessionFileLinks = useMemo<SessionFileLinks>(
    () => ({
      projectId,
      sessionId: workspace.sessionId,
      workspacePath: workspace.workspacePath,
      homePath,
      issueNumber: workspace.issueNumber ?? null,
      verifyFileLinks: true,
      openFilePath,
    }),
    [
      homePath,
      openFilePath,
      projectId,
      workspace.issueNumber,
      workspace.sessionId,
      workspace.workspacePath,
    ],
  );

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
        {...interactionHandlers}
      >
        <SessionWorkspaceTabs
          activeTab={workspace.activeWorkspaceTab}
          changeTab={workspace.changeTab}
          executionKind="team"
          fileTab={workspace.fileTab}
          isHostVisible={isCurrent}
          memberTabs={memberTabs}
          projectId={projectId}
          rightActions={topbarRightActions}
          sessionAgentType={workspace.agentType}
          sessionContent={null}
          sessionId={workspace.sessionId}
          singleRowTopbar={singleRowTopbar}
          subagentTabs={extraSubagentTabs ?? EMPTY_SUBAGENT_TABS}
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
        extraSubagentTabs={extraSubagentTabs}
        isCurrent={isCurrent}
        memberTabs={memberTabs}
        singleRowTopbar={singleRowTopbar}
        teamCollabContent={teamCollabContent}
        topbarRightActions={topbarRightActions}
        onAcknowledgeSessionAttention={onAcknowledgeSessionAttention}
        onSessionPaneInteraction={onSessionPaneInteraction}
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
        isActive={isPrimarySessionTabVisible}
        projectId={projectId}
        sessionFileLinks={archiveSessionFileLinks}
        sessionId={workspace.sessionId}
      />
    </div>
  ) : (
    <Suspense fallback={null}>
      <LazyAgentTuiSessionView
        agentType={workspace.agentType}
        attention={workspace.attention}
        isActive={isPrimarySessionTabVisible}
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
        subagentTabs={extraSubagentTabs ?? EMPTY_SUBAGENT_TABS}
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
