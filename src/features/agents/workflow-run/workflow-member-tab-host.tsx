import { Suspense, lazy, useEffect, useMemo, type ReactElement } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import { isTerminalIssueStatus } from "../../../shared/issues/issue-stages";
import type { AgentSessionListItem } from "../agent-session-commands";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import { AgentSessionView } from "../session-pane/agent-session-view";
import { isTuiArchiveLogPath } from "../session-pane/agent-tui-archive-path";
import { AgentTuiArchiveMarkdownView } from "../session-pane/agent-tui-archive-markdown-view";
import "./workflow-run.css";

const EMPTY_SUBAGENTS: SubagentDisplayItem[] = [];

const LazyAgentTuiSessionView = lazy(async () => {
  const module = await import("../session-pane/agent-tui-session-view");
  return { default: module.AgentTuiSessionView };
});

export interface WorkflowMemberTabHostProps {
  session: AgentSessionListItem | null;
  isActive?: boolean;
  activeSubagentId?: string | null;
  onOpenFilePath?: (sessionId: number, filePath: string) => void;
  onOpenSubagentTab?: (sourceSessionId: number, subagentId: string) => void;
  onSessionSubagentsChange?: (
    sessionId: number,
    subagents: SubagentDisplayItem[],
  ) => void;
}

/**
 * 成员独立保活 Tab 宿主：依据 AgentSessionListItem 分流结构化、实时 TUI 或只读归档回看。
 */
export function WorkflowMemberTabHost({
  session,
  isActive = true,
  activeSubagentId = null,
  onOpenFilePath,
  onOpenSubagentTab,
  onSessionSubagentsChange,
}: WorkflowMemberTabHostProps): ReactElement {
  const { t } = useI18n();
  const sessionId = session?.sessionId ?? null;
  const nonJsonSessionId =
    session && session.displayMode !== "json" && session.sessionId > 0
      ? session.sessionId
      : null;

  useEffect(() => {
    if (nonJsonSessionId !== null) {
      onSessionSubagentsChange?.(nonJsonSessionId, EMPTY_SUBAGENTS);
    }
  }, [nonJsonSessionId, onSessionSubagentsChange]);

  const handleOpenSubagentTab = useMemo(
    () =>
      onOpenSubagentTab && sessionId !== null
        ? (subagentId: string) => onOpenSubagentTab(sessionId, subagentId)
        : undefined,
    [onOpenSubagentTab, sessionId],
  );

  if (!session) {
    return (
      <div className="wf-member-empty" role="status">
        {t("agentsFeature.workflowRun.memberSessionUnavailable")}
      </div>
    );
  }

  const isClosedOrTerminal =
    session.status === "closed" ||
    isTerminalIssueStatus(session.issueStatus) ||
    isTuiArchiveLogPath(session.logPath);

  if (session.displayMode === "json") {
    return (
      <AgentSessionView
        activeSubagentId={activeSubagentId}
        agentProfileId={session.agentProfileId}
        agentProfileName={session.agentProfileName}
        agentType={session.agentType}
        attention={session.attention}
        isActive={isActive}
        isCompletedSession={isClosedOrTerminal}
        issueStatus={session.issueStatus}
        isTurnRunning={session.isTurnRunning}
        projectId={session.projectId}
        readOnly={isClosedOrTerminal}
        sessionId={session.sessionId}
        sessionStatus={session.status}
        workspacePath={session.workspacePath}
        onOpenFilePath={onOpenFilePath}
        onOpenSubagentTab={handleOpenSubagentTab}
        onSessionSubagentsChange={onSessionSubagentsChange}
      />
    );
  }

  if (isClosedOrTerminal) {
    return (
      <div
        aria-label={t("agentsFeature.completedArchiveView")}
        className="completed-session-review__surface"
      >
        <AgentTuiArchiveMarkdownView
          isActive={isActive}
          projectId={session.projectId}
          sessionId={session.sessionId}
        />
      </div>
    );
  }

  return (
    <Suspense fallback={null}>
      <LazyAgentTuiSessionView
        agentType={session.agentType}
        attention={session.attention}
        isActive={isActive}
        issueStatus={session.issueStatus}
        isTurnRunning={session.isTurnRunning}
        logPath={session.logPath}
        projectId={session.projectId}
        readOnly={false}
        sessionId={session.sessionId}
        sessionStatus={session.status}
      />
    </Suspense>
  );
}
