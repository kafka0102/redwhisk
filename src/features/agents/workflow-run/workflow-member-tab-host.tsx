import { Suspense, lazy, type ReactElement } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import { isTerminalIssueStatus } from "../../../shared/issues/issue-stages";
import type { AgentSessionListItem } from "../agent-session-commands";
import { AgentSessionView } from "../session-pane/agent-session-view";
import { isTuiArchiveLogPath } from "../session-pane/agent-tui-archive-path";
import { AgentTuiArchiveMarkdownView } from "../session-pane/agent-tui-archive-markdown-view";
import "./workflow-run.css";

const LazyAgentTuiSessionView = lazy(async () => {
  const module = await import("../session-pane/agent-tui-session-view");
  return { default: module.AgentTuiSessionView };
});

export interface WorkflowMemberTabHostProps {
  session: AgentSessionListItem | null;
  isActive?: boolean;
  onOpenFilePath?: (sessionId: number, filePath: string) => void;
}

/**
 * 成员独立保活 Tab 宿主：依据 AgentSessionListItem 分流结构化、实时 TUI 或只读归档回看。
 */
export function WorkflowMemberTabHost({
  session,
  isActive = true,
  onOpenFilePath,
}: WorkflowMemberTabHostProps): ReactElement {
  const { t } = useI18n();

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
