import { Plus } from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type SetStateAction,
} from "react";

import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ChangedSourceFileOpenRequest } from "../../features/changes/changes-activity";
import type { SourceFileOpenRequest } from "../../features/code/use-consume-source-file-open-request";
import { ChangeRequestPanel } from "../../features/issues/change-request-panel";
import type { IssueOpenRequest } from "../../features/issues/issue-open-request";
import { IssuesActivity } from "../../features/issues/issues-activity";
import {
  getProjectIssueSourceSettings,
  type ProjectIssueSourceSettings,
} from "../../features/settings/issue-source-commands";
import {
  getDefaultProjectTerminalsActivityState,
  type ProjectTerminalsActivityState,
} from "../../features/terminals/project-terminals-activity-state";
import { useI18n } from "../../shared/i18n/i18n";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import type { CodeWorkspaceRoot } from "../../shared/workspace/workspace-commands";
import type { ProjectSummary } from "../app";
import type { SingleWindowWorkspaceTab } from "./single-window-types";

const CodeActivity = lazy(async () => {
  const module = await import("../../features/code/code-activity");
  return { default: module.CodeActivity };
});

const ChangesActivity = lazy(async () => {
  const module = await import("../../features/changes/changes-activity");
  return { default: module.ChangesActivity };
});

const ProjectTerminalsActivity = lazy(async () => {
  const module =
    await import("../../features/terminals/project-terminals-activity");
  return { default: module.ProjectTerminalsActivity };
});

export interface SingleWindowTransitionalViewsProps {
  activeView: "issues" | "prs" | "workspace";
  projects: ProjectSummary[];
  anchoredProject: ProjectSummary | null;
  requestedIssue: IssueOpenRequest | null;
  workspaceTab: SingleWindowWorkspaceTab;
  projectTerminalsStateByProjectId: Record<
    number,
    ProjectTerminalsActivityState
  >;
  onAnchorProject: (projectId: number) => void;
  onRequestAddProject: () => void;
  onOpenAgentSession: (sessionId: number, projectId: number) => void;
  onOpenIssue: (request: IssueOpenRequest) => void;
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
  anchoredProject,
  requestedIssue,
  workspaceTab,
  projectTerminalsStateByProjectId,
  onAnchorProject,
  onRequestAddProject,
  onOpenAgentSession,
  onOpenIssue,
  onOpenProjectSettingsLabels,
  onOpenProjectSettings,
  onWorkspaceTabChange,
  onProjectTerminalsStateChange,
}: SingleWindowTransitionalViewsProps): ReactElement {
  const { messages, t } = useI18n();
  const [issueSourceState, setIssueSourceState] = useState<{
    projectId: number;
    settings: ProjectIssueSourceSettings | null;
    failed: boolean;
  } | null>(null);
  const sourceFileRequestIdRef = useRef(0);
  const [sourceFileOpenRequest, setSourceFileOpenRequest] =
    useState<SourceFileOpenRequest | null>(null);

  const anchoredProjectId = anchoredProject?.id ?? null;

  useEffect(() => {
    if (activeView !== "prs" || anchoredProjectId === null) {
      return;
    }

    let isMounted = true;
    void getProjectIssueSourceSettings(anchoredProjectId)
      .then((settings) => {
        if (isMounted) {
          setIssueSourceState({
            projectId: anchoredProjectId,
            settings,
            failed: false,
          });
        }
      })
      .catch(() => {
        if (isMounted) {
          setIssueSourceState({
            projectId: anchoredProjectId,
            settings: null,
            failed: true,
          });
        }
      });

    return () => {
      isMounted = false;
    };
  }, [activeView, anchoredProjectId]);

  const handleOpenChangedSourceFile = useCallback(
    (request: ChangedSourceFileOpenRequest) => {
      sourceFileRequestIdRef.current += 1;
      setSourceFileOpenRequest({
        filePath: request.filePath,
        requestId: sourceFileRequestIdRef.current,
        workspacePath: request.workspacePath,
      });
      onWorkspaceTabChange("code");
    },
    [onWorkspaceTabChange],
  );

  const handleTerminalsStateChange = useCallback(
    (nextState: SetStateAction<ProjectTerminalsActivityState>) => {
      if (anchoredProjectId === null) {
        return;
      }
      onProjectTerminalsStateChange(anchoredProjectId, nextState);
    },
    [anchoredProjectId, onProjectTerminalsStateChange],
  );

  const workspaceRoots = useMemo<CodeWorkspaceRoot[]>(() => {
    if (!anchoredProject) {
      return [];
    }
    if (
      anchoredProject.codeWorkspaces &&
      anchoredProject.codeWorkspaces.length > 0
    ) {
      return anchoredProject.codeWorkspaces;
    }
    return [
      {
        branch: "",
        path: anchoredProject.path,
        isProjectRoot: true,
      },
    ];
  }, [anchoredProject]);

  if (anchoredProject === null) {
    return (
      <section
        className="sw-anchor-guide"
        aria-label={t("singleWindow.selectProjectGuideTitle")}
      >
        <div className="sw-anchor-guide__card">
          <h2 className="sw-anchor-guide__title">
            {t("singleWindow.selectProjectGuideTitle")}
          </h2>
          <p className="sw-anchor-guide__hint">
            {projects.length > 0
              ? t("singleWindow.selectProjectGuideHint")
              : t("singleWindow.noProjectsGuideHint")}
          </p>
          {projects.length > 0 ? (
            <div className="sw-anchor-guide__list">
              {projects.map((project) => (
                <button
                  key={project.id}
                  type="button"
                  className="sw-anchor-guide__item"
                  onClick={() => onAnchorProject(project.id)}
                >
                  <span
                    aria-hidden="true"
                    className="sw-project-dot"
                    style={{ backgroundColor: getProjectIconColor(project) }}
                  />
                  <span className="sw-anchor-guide__item-text">
                    <span className="sw-anchor-guide__item-name">
                      {project.name}
                    </span>
                    <span className="sw-anchor-guide__item-path">
                      {project.path}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          ) : null}
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onRequestAddProject}
            >
              <Plus aria-hidden="true" size={14} strokeWidth={2} />
              {t("singleWindow.addProject")}
            </Button>
          </div>
        </div>
      </section>
    );
  }

  const loadingFallback = (
    <p className="activity-surface__loading" role="status">
      {messages.settings.loading}
    </p>
  );

  if (activeView === "issues") {
    return (
      <IssuesActivity
        key={anchoredProject.id}
        projectId={anchoredProject.id}
        requestedIssue={requestedIssue}
        worktreeSetupCommand={anchoredProject.worktreeSetupCommand}
        onOpenAgentsActivity={(sessionId) =>
          onOpenAgentSession(sessionId, anchoredProject.id)
        }
        onOpenProjectSettingsLabels={onOpenProjectSettingsLabels}
        onOpenProjectSettings={onOpenProjectSettings}
      />
    );
  }

  if (activeView === "prs") {
    const matchedSettings =
      issueSourceState?.projectId === anchoredProject.id
        ? issueSourceState
        : null;
    const sourceMode = matchedSettings?.settings
      ? matchedSettings.settings.issueSourceMode
      : matchedSettings?.failed
        ? "local"
        : null;
    const provider = matchedSettings?.settings?.connection.provider ?? null;

    return (
      <section className="sw-prs-shell" aria-label={t("singleWindow.navPrs")}>
        <ChangeRequestPanel
          key={anchoredProject.id}
          projectId={anchoredProject.id}
          sourceMode={sourceMode}
          provider={provider}
          onOpenProjectSettings={onOpenProjectSettings}
          onOpenLinkedIssue={(issueId) => onOpenIssue({ issueId })}
        />
      </section>
    );
  }

  const terminalsState =
    projectTerminalsStateByProjectId[anchoredProject.id] ??
    getDefaultProjectTerminalsActivityState();

  const workspaceTabs: ReadonlyArray<{
    key: SingleWindowWorkspaceTab;
    label: string;
  }> = [
    { key: "code", label: messages.agentsFeature.codeTab },
    { key: "changes", label: messages.app.changes },
    { key: "terminals", label: messages.app.terminals },
  ];

  return (
    <section
      className="sw-workspace-shell"
      aria-label={t("singleWindow.navWorkspace")}
    >
      <header className="sw-workspace-bar">
        <Select
          items={projects.map((project) => ({
            value: String(project.id),
            label: project.name,
          }))}
          value={String(anchoredProject.id)}
          onValueChange={(value) => {
            if (typeof value === "string") {
              const nextId = Number(value);
              if (Number.isFinite(nextId)) {
                onAnchorProject(nextId);
              }
            }
          }}
        >
          <SelectTrigger
            aria-label={t("singleWindow.workspaceProjectSwitcherAriaLabel")}
            className="sw-workspace-project-select"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {projects.map((project) => (
              <SelectItem key={project.id} value={String(project.id)}>
                {project.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div
          role="group"
          aria-label={t("singleWindow.workspaceTabsAriaLabel")}
          className="sw-workspace-segmented"
        >
          {workspaceTabs.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              aria-pressed={workspaceTab === key}
              className={`sw-workspace-seg-btn${
                workspaceTab === key ? " is-active" : ""
              }`}
              onClick={() => onWorkspaceTabChange(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </header>

      <div className="sw-workspace-body">
        {workspaceTab === "code" ? (
          <Suspense fallback={loadingFallback}>
            <CodeActivity
              key={anchoredProject.id}
              projectId={anchoredProject.id}
              roots={workspaceRoots}
              sourceFileOpenRequest={sourceFileOpenRequest}
            />
          </Suspense>
        ) : null}
        {workspaceTab === "changes" ? (
          <Suspense fallback={loadingFallback}>
            <ChangesActivity
              key={anchoredProject.id}
              projectId={anchoredProject.id}
              roots={workspaceRoots}
              onOpenChangedSourceFile={handleOpenChangedSourceFile}
            />
          </Suspense>
        ) : null}
        {workspaceTab === "terminals" ? (
          <Suspense fallback={loadingFallback}>
            <ProjectTerminalsActivity
              key={anchoredProject.id}
              projectId={anchoredProject.id}
              projectName={anchoredProject.name}
              projectPath={anchoredProject.path}
              state={terminalsState}
              onStateChange={handleTerminalsStateChange}
            />
          </Suspense>
        ) : null}
      </div>
    </section>
  );
}
