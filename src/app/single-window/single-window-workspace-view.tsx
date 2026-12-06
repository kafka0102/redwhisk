import {
  lazy,
  Suspense,
  useCallback,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type SetStateAction,
} from "react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ChangedSourceFileOpenRequest } from "../../features/changes/changes-activity";
import type { SourceFileOpenRequest } from "../../features/code/use-consume-source-file-open-request";
import {
  getDefaultProjectTerminalsActivityState,
  type ProjectTerminalsActivityState,
} from "../../features/terminals/project-terminals-activity-state";
import { useI18n } from "../../shared/i18n/i18n";
import type { CodeWorkspaceRoot } from "../../shared/workspace/workspace-commands";
import type { ProjectSummary } from "../app";
import { SingleWindowProjectGuide } from "./single-window-project-guide";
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

export interface SingleWindowWorkspaceViewProps {
  projects: ProjectSummary[];
  anchoredProject: ProjectSummary | null;
  workspaceTab: SingleWindowWorkspaceTab;
  projectTerminalsStateByProjectId: Record<
    number,
    ProjectTerminalsActivityState
  >;
  onAnchorProject: (projectId: number) => void;
  onRequestAddProject: () => void;
  onWorkspaceTabChange: (tab: SingleWindowWorkspaceTab) => void;
  onProjectTerminalsStateChange: (
    projectId: number,
    nextState: SetStateAction<ProjectTerminalsActivityState>,
  ) => void;
}

/** 单窗口工作区视图：Code / Changes / Terminals 切换。 */
export function SingleWindowWorkspaceView({
  projects,
  anchoredProject,
  workspaceTab,
  projectTerminalsStateByProjectId,
  onAnchorProject,
  onRequestAddProject,
  onWorkspaceTabChange,
  onProjectTerminalsStateChange,
}: SingleWindowWorkspaceViewProps): ReactElement {
  const { messages, t } = useI18n();
  const sourceFileRequestIdRef = useRef(0);
  const [sourceFileOpenRequest, setSourceFileOpenRequest] =
    useState<SourceFileOpenRequest | null>(null);

  const anchoredProjectId = anchoredProject?.id ?? null;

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
      <SingleWindowProjectGuide
        projects={projects}
        onAnchorProject={onAnchorProject}
        onRequestAddProject={onRequestAddProject}
      />
    );
  }

  const loadingFallback = (
    <p className="activity-surface__loading" role="status">
      {messages.settings.loading}
    </p>
  );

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
