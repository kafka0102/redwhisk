import {
  lazy,
  Suspense,
  useCallback,
  useMemo,
  useState,
  type ReactElement,
  type SetStateAction,
} from "react";

import type { AgentSessionListItem } from "../../features/agents/agent-session-commands";
import {
  pruneInactiveSessionTerminals,
  useSessionTerminalPanelsSnapshot,
  type SessionTerminalPanelsState,
} from "../../features/agents/session-workspace/session-terminal-panels-store";
import {
  getDefaultProjectTerminalsActivityState,
  type ProjectTerminalsActivityState,
} from "../../features/terminals/project-terminals-activity-state";
import { useI18n } from "../../shared/i18n/i18n";
import type { ProjectSummary } from "../app";
import { SingleWindowProjectGuide } from "./single-window-project-guide";
import { buildProjectSessionTerminalEntries } from "./single-window-session-terminals";
import type { SingleWindowPrimaryView } from "./single-window-types";

const ProjectTerminalsActivity = lazy(async () => {
  const module =
    await import("../../features/terminals/project-terminals-activity");
  return { default: module.ProjectTerminalsActivity };
});

export interface SingleWindowTerminalsHostProps {
  activeView: SingleWindowPrimaryView;
  effectiveTerminalProject: ProjectSummary | null;
  projects: ProjectSummary[];
  allSessions: AgentSessionListItem[];
  projectTerminalsStateByProjectId: Record<
    number,
    ProjectTerminalsActivityState
  >;
  onSelectTerminalProject: (projectId: number) => void;
  onRequestAddProject: () => void;
  onProjectTerminalsStateChange: (
    projectId: number,
    nextState: SetStateAction<ProjectTerminalsActivityState>,
  ) => void;
}

interface ProjectTerminalHostPaneProps {
  isVisible: boolean;
  project: ProjectSummary;
  allSessions: AgentSessionListItem[];
  terminalPanelsBySessionId: SessionTerminalPanelsState;
  terminalsState: ProjectTerminalsActivityState;
  onProjectTerminalsStateChange: (
    projectId: number,
    nextState: SetStateAction<ProjectTerminalsActivityState>,
  ) => void;
}

function ProjectTerminalHostPane({
  isVisible,
  project,
  allSessions,
  terminalPanelsBySessionId,
  terminalsState,
  onProjectTerminalsStateChange,
}: ProjectTerminalHostPaneProps): ReactElement {
  const { t } = useI18n();

  const handleStateChange = useCallback(
    (nextState: SetStateAction<ProjectTerminalsActivityState>) => {
      onProjectTerminalsStateChange(project.id, nextState);
    },
    [onProjectTerminalsStateChange, project.id],
  );

  const sessionTerminals = useMemo(
    () =>
      buildProjectSessionTerminalEntries({
        projectId: project.id,
        allSessions,
        terminalPanelsBySessionId,
        t,
      }),
    [allSessions, project.id, t, terminalPanelsBySessionId],
  );

  const handleSyncActiveSessionTerminalIds = useCallback(
    ({
      activeTemporarySessionIds,
      candidateSessionTerminalIds,
    }: {
      activeTemporarySessionIds: number[];
      candidateSessionTerminalIds: number[];
    }) => {
      pruneInactiveSessionTerminals({
        activeTerminalSessionIds: new Set(activeTemporarySessionIds),
        candidateTerminalSessionIds: new Set(candidateSessionTerminalIds),
      });
    },
    [],
  );

  return (
    <ProjectTerminalsActivity
      isVisible={isVisible}
      projectId={project.id}
      projectName={project.name}
      projectPath={project.path}
      state={terminalsState}
      sessionTerminals={sessionTerminals}
      onStateChange={handleStateChange}
      onSyncActiveSessionTerminalIds={handleSyncActiveSessionTerminalIds}
    />
  );
}

/**
 * 单窗口项目终端保活宿主：
 * 仅在进入工作区「终端」且已锚定项目后才挂载对应项目的 ProjectTerminalsActivity，
 * 并在切换 tab 或主视图时保持已访问项目的终端实例常驻不卸载。
 */
export function SingleWindowTerminalsHost({
  activeView,
  effectiveTerminalProject,
  projects,
  allSessions,
  projectTerminalsStateByProjectId,
  onSelectTerminalProject,
  onRequestAddProject,
  onProjectTerminalsStateChange,
}: SingleWindowTerminalsHostProps): ReactElement | null {
  const { messages, t } = useI18n();
  const terminalPanelsBySessionId = useSessionTerminalPanelsSnapshot();

  const projectById = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects],
  );

  const isTerminalsView = activeView === "terminals";
  const activeTerminalProjectId =
    isTerminalsView && effectiveTerminalProject !== null
      ? effectiveTerminalProject.id
      : null;

  const [visitedProjectIds, setVisitedProjectIds] = useState<number[]>(() =>
    activeTerminalProjectId !== null ? [activeTerminalProjectId] : [],
  );

  const renderedProjects = useMemo(() => {
    const result: ProjectSummary[] = [];
    for (const id of visitedProjectIds) {
      const project = projectById.get(id);
      if (project) {
        result.push(project);
      }
    }
    if (
      activeTerminalProjectId !== null &&
      effectiveTerminalProject !== null &&
      projectById.has(activeTerminalProjectId) &&
      !result.some((project) => project.id === activeTerminalProjectId)
    ) {
      result.push(effectiveTerminalProject);
    }
    return result;
  }, [
    activeTerminalProjectId,
    effectiveTerminalProject,
    projectById,
    visitedProjectIds,
  ]);

  if (
    renderedProjects.length !== visitedProjectIds.length ||
    renderedProjects.some(
      (project, index) => project.id !== visitedProjectIds[index],
    )
  ) {
    setVisitedProjectIds(renderedProjects.map((project) => project.id));
  }

  const showProjectGuide = isTerminalsView && effectiveTerminalProject === null;

  if (renderedProjects.length === 0 && !showProjectGuide) {
    return null;
  }

  const loadingFallback = (
    <p className="activity-surface__loading" role="status">
      {messages.settings.loading}
    </p>
  );

  return (
    <>
      {showProjectGuide ? (
        <SingleWindowProjectGuide
          projects={projects}
          title={t("singleWindow.selectProjectForTerminalsTitle")}
          onAnchorProject={onSelectTerminalProject}
          onRequestAddProject={onRequestAddProject}
        />
      ) : null}
      {renderedProjects.map((project) => {
        const isVisible = activeTerminalProjectId === project.id;
        const terminalsState =
          projectTerminalsStateByProjectId[project.id] ??
          getDefaultProjectTerminalsActivityState();

        return (
          <div
            key={project.id}
            className="activity-keep-alive-host"
            hidden={!isVisible}
          >
            <Suspense fallback={isVisible ? loadingFallback : null}>
              <ProjectTerminalHostPane
                isVisible={isVisible}
                project={project}
                allSessions={allSessions}
                terminalPanelsBySessionId={terminalPanelsBySessionId}
                terminalsState={terminalsState}
                onProjectTerminalsStateChange={onProjectTerminalsStateChange}
              />
            </Suspense>
          </div>
        );
      })}
    </>
  );
}
