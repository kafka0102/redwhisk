import type { ReactElement } from "react";

import { Button } from "@/components/ui/button";
import type { IssueOpenRequest } from "../../features/issues/issue-open-request";
import { IssuesActivity } from "../../features/issues/issues-activity";
import type { ChangeRequestRef } from "../../features/issues/use-change-request-navigation";
import { useI18n } from "../../shared/i18n/i18n";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import type { ProjectSummary } from "../app";
import { SingleWindowGlobalIssuesBoard } from "./single-window-global-issues-board";
import { SingleWindowProjectGuide } from "./single-window-project-guide";
import type { SingleWindowProjectScope } from "./single-window-types";
import type {
  SingleWindowIssueCreateRequest,
  SingleWindowIssuesDrillState,
} from "./use-single-window-issue-navigation";

export interface SingleWindowIssuesViewProps {
  projects: ProjectSummary[];
  projectScope: SingleWindowProjectScope;
  issuesDrill: SingleWindowIssuesDrillState | null;
  requestedIssue: IssueOpenRequest | null;
  issueCreateRequest: SingleWindowIssueCreateRequest | null;
  issuesReturnSignal?: number;
  onAnchorProject: (projectId: number) => void;
  onRequestAddProject: () => void;
  onOpenAgentSession: (sessionId: number, projectId: number) => void;
  onOpenChangeRequest?: (projectId: number, ref: ChangeRequestRef) => void;
  onOpenIssueInProject: (projectId: number, request: IssueOpenRequest) => void;
  onCreateIssueInProject: (projectId: number) => void;
  onExitIssuesDrill: () => void;
  onOpenProjectSettingsLabels: () => void;
  onOpenProjectSettings: () => void;
}

/** 单窗口 Issues 视图：按 projectScope 与下钻状态路由到全局看板或单项目 IssuesActivity。 */
export function SingleWindowIssuesView({
  projects,
  projectScope,
  issuesDrill,
  requestedIssue,
  issueCreateRequest,
  issuesReturnSignal = 0,
  onAnchorProject,
  onRequestAddProject,
  onOpenAgentSession,
  onOpenChangeRequest,
  onOpenIssueInProject,
  onCreateIssueInProject,
  onExitIssuesDrill,
  onOpenProjectSettingsLabels,
  onOpenProjectSettings,
}: SingleWindowIssuesViewProps): ReactElement {
  const { t } = useI18n();

  if (projects.length === 0) {
    return (
      <SingleWindowProjectGuide
        projects={projects}
        onAnchorProject={onAnchorProject}
        onRequestAddProject={onRequestAddProject}
      />
    );
  }

  if (projectScope !== "all") {
    const scopedProject =
      projects.find((project) => project.id === projectScope) ?? null;

    return (
      <IssuesActivity
        key={projectScope}
        projectId={projectScope}
        dragRegion
        requestedIssue={requestedIssue}
        createRequestToken={
          issueCreateRequest?.projectId === projectScope
            ? issueCreateRequest.token
            : null
        }
        issuesReturnSignal={issuesReturnSignal}
        worktreeSetupCommand={scopedProject?.worktreeSetupCommand ?? ""}
        onOpenAgentsActivity={(sessionId) =>
          onOpenAgentSession(sessionId, projectScope)
        }
        onOpenChangeRequest={
          onOpenChangeRequest
            ? (ref) => onOpenChangeRequest(projectScope, ref)
            : undefined
        }
        onOpenProjectSettingsLabels={onOpenProjectSettingsLabels}
        onOpenProjectSettings={onOpenProjectSettings}
      />
    );
  }

  const drillProject = issuesDrill
    ? (projects.find((project) => project.id === issuesDrill.projectId) ?? null)
    : null;

  if (!drillProject) {
    return (
      <SingleWindowGlobalIssuesBoard
        projects={projects}
        onOpenIssue={onOpenIssueInProject}
        onCreateIssueInProject={onCreateIssueInProject}
        onRequestAddProject={onRequestAddProject}
      />
    );
  }

  return (
    <section className="sw-issues-drill-shell" aria-label={drillProject.name}>
      <div className="sw-issues-drill-bar" data-tauri-drag-region="deep">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onExitIssuesDrill}
        >
          {t("singleWindow.backToAllIssues")}
        </Button>
        <span className="sw-issues-drill-project">
          <span
            aria-hidden="true"
            className="sw-project-dot"
            style={{ backgroundColor: getProjectIconColor(drillProject) }}
          />
          <span className="sw-issues-drill-project__name">
            {drillProject.name}
          </span>
        </span>
      </div>
      <div className="sw-issues-drill-body">
        <IssuesActivity
          key={drillProject.id}
          projectId={drillProject.id}
          requestedIssue={requestedIssue}
          createRequestToken={
            issueCreateRequest?.projectId === drillProject.id
              ? issueCreateRequest.token
              : null
          }
          issuesReturnSignal={issuesReturnSignal}
          onReturnSignalExit={onExitIssuesDrill}
          worktreeSetupCommand={drillProject.worktreeSetupCommand}
          onOpenAgentsActivity={(sessionId) =>
            onOpenAgentSession(sessionId, drillProject.id)
          }
          onOpenChangeRequest={
            onOpenChangeRequest
              ? (ref) => onOpenChangeRequest(drillProject.id, ref)
              : undefined
          }
          onOpenProjectSettingsLabels={onOpenProjectSettingsLabels}
          onOpenProjectSettings={onOpenProjectSettings}
        />
      </div>
    </section>
  );
}
