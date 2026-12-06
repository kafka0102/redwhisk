import type { ReactElement, SetStateAction } from "react";

import type { IssueOpenRequest } from "../../features/issues/issue-open-request";
import type { ChangeRequestRef } from "../../features/issues/use-change-request-navigation";
import type { ProjectTerminalsActivityState } from "../../features/terminals/project-terminals-activity-state";
import type { ProjectSummary } from "../app";
import { SingleWindowIssuesView } from "./single-window-issues-view";
import { SingleWindowPrsView } from "./single-window-prs-view";
import type {
  SingleWindowProjectScope,
  SingleWindowWorkspaceTab,
} from "./single-window-types";
import { SingleWindowWorkspaceView } from "./single-window-workspace-view";
import type {
  SingleWindowIssueCreateRequest,
  SingleWindowIssuesDrillState,
  SingleWindowPrOpenRequest,
} from "./use-single-window-issue-navigation";

export interface SingleWindowTransitionalViewsProps {
  activeView: "issues" | "prs" | "workspace";
  projects: ProjectSummary[];
  projectScope: SingleWindowProjectScope;
  anchoredProject: ProjectSummary | null;
  issuesDrill: SingleWindowIssuesDrillState | null;
  requestedIssue: IssueOpenRequest | null;
  issueCreateRequest: SingleWindowIssueCreateRequest | null;
  prsOpenDetail: SingleWindowPrOpenRequest | null;
  workspaceTab: SingleWindowWorkspaceTab;
  projectTerminalsStateByProjectId: Record<
    number,
    ProjectTerminalsActivityState
  >;
  onAnchorProject: (projectId: number) => void;
  onRequestAddProject: () => void;
  onOpenAgentSession: (sessionId: number, projectId: number) => void;
  onOpenChangeRequest: (projectId: number, ref: ChangeRequestRef) => void;
  onPrOpenDetailConsumed: () => void;
  onOpenIssueInProject: (projectId: number, request: IssueOpenRequest) => void;
  onCreateIssueInProject: (projectId: number) => void;
  onExitIssuesDrill: () => void;
  onOpenProjectSettingsLabels: () => void;
  onOpenProjectSettings: () => void;
  onWorkspaceTabChange: (tab: SingleWindowWorkspaceTab) => void;
  onProjectTerminalsStateChange: (
    projectId: number,
    nextState: SetStateAction<ProjectTerminalsActivityState>,
  ) => void;
}

export function SingleWindowTransitionalViews({
  activeView,
  projects,
  projectScope,
  anchoredProject,
  issuesDrill,
  requestedIssue,
  issueCreateRequest,
  prsOpenDetail,
  workspaceTab,
  projectTerminalsStateByProjectId,
  onAnchorProject,
  onRequestAddProject,
  onOpenAgentSession,
  onOpenChangeRequest,
  onPrOpenDetailConsumed,
  onOpenIssueInProject,
  onCreateIssueInProject,
  onExitIssuesDrill,
  onOpenProjectSettingsLabels,
  onOpenProjectSettings,
  onWorkspaceTabChange,
  onProjectTerminalsStateChange,
}: SingleWindowTransitionalViewsProps): ReactElement {
  if (activeView === "issues") {
    return (
      <SingleWindowIssuesView
        projects={projects}
        projectScope={projectScope}
        issuesDrill={issuesDrill}
        requestedIssue={requestedIssue}
        issueCreateRequest={issueCreateRequest}
        onAnchorProject={onAnchorProject}
        onRequestAddProject={onRequestAddProject}
        onOpenAgentSession={onOpenAgentSession}
        onOpenChangeRequest={onOpenChangeRequest}
        onOpenIssueInProject={onOpenIssueInProject}
        onCreateIssueInProject={onCreateIssueInProject}
        onExitIssuesDrill={onExitIssuesDrill}
        onOpenProjectSettingsLabels={onOpenProjectSettingsLabels}
        onOpenProjectSettings={onOpenProjectSettings}
      />
    );
  }

  if (activeView === "prs") {
    return (
      <SingleWindowPrsView
        projects={projects}
        projectScope={projectScope}
        openDetail={prsOpenDetail}
        onOpenDetailConsumed={onPrOpenDetailConsumed}
        onAnchorProject={onAnchorProject}
        onRequestAddProject={onRequestAddProject}
        onOpenIssueInProject={onOpenIssueInProject}
        onOpenProjectSettings={onOpenProjectSettings}
      />
    );
  }

  return (
    <SingleWindowWorkspaceView
      projects={projects}
      anchoredProject={anchoredProject}
      workspaceTab={workspaceTab}
      projectTerminalsStateByProjectId={projectTerminalsStateByProjectId}
      onAnchorProject={onAnchorProject}
      onRequestAddProject={onRequestAddProject}
      onWorkspaceTabChange={onWorkspaceTabChange}
      onProjectTerminalsStateChange={onProjectTerminalsStateChange}
    />
  );
}
