import { Plus } from "lucide-react";
import {
  memo,
  Suspense,
  useCallback,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type SetStateAction,
} from "react";

import { Button } from "@/components/ui/button";
import { CenteredLoading } from "@/components/ui/centered-loading";
import type { AgentSessionListItem } from "../../features/agents/agent-session-commands";
import { useSessionTerminalPanelsSnapshot } from "../../features/agents/session-workspace/session-terminal-panels-store";
import { AllProjectsTerminalsSidebar } from "../../features/terminals/all-projects-terminals-sidebar";
import type { ProjectTerminalExternalAction } from "../../features/terminals/project-terminals-activity";
import {
  getDefaultProjectTerminalsActivityState,
  type ProjectTerminalsActivityState,
} from "../../features/terminals/project-terminals-activity-state";
import { useI18n } from "../../shared/i18n/i18n";
import type { ProjectSummary } from "../app";
import { SingleWindowProjectPickerPopover } from "./single-window-project-picker-content";
import { ProjectTerminalHostPane } from "./single-window-terminal-host-pane";
import {
  buildAllProjectsTerminalsGroups,
  buildRenderedTerminalProjects,
  resolveActiveAllConfigId,
  resolveActiveAllTerminalProjectId,
} from "./single-window-terminals-host-model";
import type {
  SingleWindowPrimaryView,
  SingleWindowProjectScope,
} from "./single-window-types";

export interface SingleWindowTerminalsHostProps {
  activeView: SingleWindowPrimaryView;
  projectScope: SingleWindowProjectScope;
  projects: ProjectSummary[];
  allSessions: AgentSessionListItem[];
  mruProjectIds: number[];
  openedTerminalProjectIds: number[];
  projectTerminalsStateByProjectId: Record<
    number,
    ProjectTerminalsActivityState
  >;
  onTouchProjectMru: (projectId: number) => void;
  onMarkTerminalProjectOpened: (projectId: number) => void;
  onSyncTerminalProjectActiveState: (
    projectId: number,
    hasActiveProjectTerminals: boolean,
  ) => void;
  onRequestAddProject: () => void;
  onProjectTerminalsStateChange: (
    projectId: number,
    nextState: SetStateAction<ProjectTerminalsActivityState>,
  ) => void;
}

const DEFAULT_PROJECT_TERMINALS_ACTIVITY_STATE =
  getDefaultProjectTerminalsActivityState();

/**
 * 单窗口项目终端保活宿主：
 * - 单项目态渲染该项目的双折叠侧栏与右侧工作区，并在有活跃项目终端时登记至 `openedTerminalProjectIds`；
 * - 「所有项目」态左侧渲染 MRU 活跃项目终端树（隐藏 worktree/Session 终端），右侧展示选中项目终端或空态。
 */
export const SingleWindowTerminalsHost = memo(
  function SingleWindowTerminalsHost({
    activeView,
    projectScope,
    projects,
    allSessions,
    mruProjectIds,
    openedTerminalProjectIds,
    projectTerminalsStateByProjectId,
    onTouchProjectMru,
    onMarkTerminalProjectOpened,
    onSyncTerminalProjectActiveState,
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
    const isAllScope = projectScope === "all";
    const isAllModeActive = isTerminalsView && isAllScope;
    const singleScopeProject = !isAllScope
      ? (projectById.get(projectScope) ?? null)
      : null;

    const [visitedProjectIds, setVisitedProjectIds] = useState<number[]>(() => {
      if (!isTerminalsView) {
        return [];
      }
      if (singleScopeProject !== null) {
        return [singleScopeProject.id];
      }
      return openedTerminalProjectIds.filter((id) => projectById.has(id));
    });
    const [selectedAllProjectId, setSelectedAllProjectId] = useState<
      number | null
    >(null);
    const [pendingCreate, setPendingCreate] = useState<{
      projectId: number;
      token: number;
    } | null>(null);
    const pendingCreateProjectId =
      pendingCreate && projectById.has(pendingCreate.projectId)
        ? pendingCreate.projectId
        : null;
    const [externalActionByProjectId, setExternalActionByProjectId] = useState<
      Record<number, ProjectTerminalExternalAction>
    >({});
    const [actionTargetProjectId, setActionTargetProjectId] = useState<
      number | null
    >(null);
    const actionTokenRef = useRef(0);

    const allGroups = useMemo(
      () =>
        buildAllProjectsTerminalsGroups({
          projects,
          mruProjectIds,
          openedTerminalProjectIds,
          projectTerminalsStateByProjectId,
        }),
      [
        mruProjectIds,
        openedTerminalProjectIds,
        projectTerminalsStateByProjectId,
        projects,
      ],
    );

    const activeAllProjectId = useMemo(
      () =>
        resolveActiveAllTerminalProjectId({
          isAllModeActive,
          pendingCreateProjectId,
          selectedAllProjectId,
          allGroups,
          openedTerminalProjectIds,
          mruProjectIds,
          projectById,
          projectTerminalsStateByProjectId,
        }),
      [
        allGroups,
        isAllModeActive,
        mruProjectIds,
        openedTerminalProjectIds,
        pendingCreateProjectId,
        projectById,
        projectTerminalsStateByProjectId,
        selectedAllProjectId,
      ],
    );

    const activeAllConfigId = resolveActiveAllConfigId({
      activeAllProjectId,
      allGroups,
      projectTerminalsStateByProjectId,
    });

    const activeVisibleProjectId = !isTerminalsView
      ? null
      : isAllScope
        ? activeAllProjectId
        : (singleScopeProject?.id ?? null);

    const renderedProjects = useMemo(
      () =>
        buildRenderedTerminalProjects({
          visitedProjectIds,
          isTerminalsView,
          isAllScope,
          singleScopeProject,
          openedTerminalProjectIds,
          pendingCreateProjectId,
          activeVisibleProjectId,
          actionTargetProjectId,
          projectTerminalsStateByProjectId,
          projectById,
        }),
      [
        actionTargetProjectId,
        activeVisibleProjectId,
        isAllScope,
        isTerminalsView,
        openedTerminalProjectIds,
        pendingCreateProjectId,
        projectById,
        projectTerminalsStateByProjectId,
        singleScopeProject,
        visitedProjectIds,
      ],
    );

    if (
      renderedProjects.length !== visitedProjectIds.length ||
      renderedProjects.some(
        (project, index) => project.id !== visitedProjectIds[index],
      )
    ) {
      setVisitedProjectIds(renderedProjects.map((project) => project.id));
    }

    const handlePendingCreateSettled = useCallback(
      (projectId: number, succeeded: boolean, token?: number) => {
        setPendingCreate((current) => {
          if (!current || current.projectId !== projectId) {
            return current;
          }
          if (token !== undefined && current.token !== token) {
            return current;
          }
          return null;
        });
        if (succeeded) {
          setSelectedAllProjectId(projectId);
        }
      },
      [],
    );

    const dispatchExternalAction = useCallback(
      (
        projectId: number,
        action:
          | { kind: "create" | "activate" | "reset" | "remove" | "clear" }
          | { kind: "edit" | "delete"; configId: number },
      ): number => {
        const token = ++actionTokenRef.current;
        setActionTargetProjectId(projectId);
        setExternalActionByProjectId((current) => ({
          ...current,
          [projectId]: { ...action, token },
        }));
        return token;
      },
      [],
    );

    const handleCreateTerminalInAllProject = useCallback(
      (projectId: number) => {
        if (pendingCreateProjectId === projectId) {
          return;
        }
        onMarkTerminalProjectOpened(projectId);

        const alreadyHasActive =
          projectTerminalsStateByProjectId[projectId]?.terminalCards.some(
            (card) => card.sessionId !== 0,
          ) ?? false;
        const token = dispatchExternalAction(projectId, {
          kind: alreadyHasActive ? "create" : "activate",
        });

        if (alreadyHasActive) {
          setPendingCreate(null);
          setSelectedAllProjectId(projectId);
        } else {
          onTouchProjectMru(projectId);
          setPendingCreate({ projectId, token });
        }
      },
      [
        dispatchExternalAction,
        onMarkTerminalProjectOpened,
        onTouchProjectMru,
        pendingCreateProjectId,
        projectTerminalsStateByProjectId,
      ],
    );

    const handleSelectTerminalInAll = useCallback(
      (projectId: number, configId: number) => {
        // 选中已有终端时不更新 MRU，避免当前项目分组跳到列表最上方。
        setPendingCreate(null);
        setSelectedAllProjectId(projectId);
        onProjectTerminalsStateChange(projectId, (currentState) => ({
          ...currentState,
          selectedConfigId: configId,
          selectedSessionTerminalId: null,
        }));
      },
      [onProjectTerminalsStateChange],
    );

    const handleProjectTerminalsRemoved = useCallback(
      (projectId: number) => {
        onSyncTerminalProjectActiveState(projectId, false);
        onProjectTerminalsStateChange(projectId, (currentState) => ({
          ...currentState,
          hasHydrated: false,
          selectedConfigId: null,
          selectedSessionTerminalId: null,
          terminalCards: [],
        }));
        setVisitedProjectIds((current) =>
          current.filter((id) => id !== projectId),
        );
        setSelectedAllProjectId((current) =>
          current === projectId ? null : current,
        );
        setActionTargetProjectId((current) =>
          current === projectId ? null : current,
        );
        setExternalActionByProjectId((current) => {
          const next = { ...current };
          delete next[projectId];
          return next;
        });
      },
      [onProjectTerminalsStateChange, onSyncTerminalProjectActiveState],
    );

    if (!isTerminalsView && renderedProjects.length === 0) {
      return null;
    }

    const loadingFallback = (
      <CenteredLoading
        className="activity-surface__loading"
        label={messages.settings.loading}
      />
    );

    const showAllEmptyMain = isAllModeActive && activeAllProjectId === null;

    return (
      <div
        className={
          isAllModeActive
            ? "project-terminals-all-shell"
            : "project-terminals-single-shell"
        }
        hidden={!isTerminalsView}
      >
        {isAllModeActive ? (
          <AllProjectsTerminalsSidebar
            activeConfigId={activeAllConfigId}
            activeProjectId={activeAllProjectId}
            creatingProjectId={pendingCreateProjectId}
            groups={allGroups}
            renderGlobalCreateButton={() => (
              <SingleWindowProjectPickerPopover
                align="end"
                listAriaLabel={t(
                  "terminalsWorkspace.newTerminalProjectListAriaLabel",
                )}
                projects={projects}
                renderTrigger={({ open }) => (
                  <button
                    aria-label={t(
                      "terminalsWorkspace.newTerminalSelectProject",
                    )}
                    className={`sw-icon-btn${open ? " is-active" : ""}`}
                    title={t("terminalsWorkspace.newTerminalSelectProject")}
                    type="button"
                  >
                    <Plus aria-hidden="true" size={15} strokeWidth={2} />
                  </button>
                )}
                onRequestAddProject={onRequestAddProject}
                onSelectProject={handleCreateTerminalInAllProject}
              />
            )}
            onClearTerminalsInProject={(id) =>
              dispatchExternalAction(id, { kind: "clear" })
            }
            onCreateTerminalInProject={handleCreateTerminalInAllProject}
            onDeleteTerminal={(id, configId) =>
              dispatchExternalAction(id, { kind: "delete", configId })
            }
            onEditTerminal={(id, terminal) =>
              dispatchExternalAction(id, {
                kind: "edit",
                configId: terminal.configId,
              })
            }
            onRemoveTerminalsInProject={(id) =>
              dispatchExternalAction(id, { kind: "remove" })
            }
            onResetTerminalsInProject={(id) =>
              dispatchExternalAction(id, { kind: "reset" })
            }
            onSelectTerminal={handleSelectTerminalInAll}
          />
        ) : null}

        <div className="project-terminals-all-main">
          {showAllEmptyMain ? (
            <div className="project-terminals-workspace__empty">
              <SingleWindowProjectPickerPopover
                align="center"
                listAriaLabel={t(
                  "terminalsWorkspace.newTerminalProjectListAriaLabel",
                )}
                projects={projects}
                renderTrigger={() => (
                  <Button
                    className="project-terminals-workspace__empty-create-button"
                    size="lg"
                    type="button"
                    variant="outline"
                  >
                    <Plus aria-hidden="true" size={16} strokeWidth={2} />
                    <span>{messages.settings.newTerminal}</span>
                  </Button>
                )}
                onRequestAddProject={onRequestAddProject}
                onSelectProject={handleCreateTerminalInAllProject}
              />
            </div>
          ) : null}

          {renderedProjects.map((project) => {
            const isVisible = activeVisibleProjectId === project.id;
            const terminalsState =
              projectTerminalsStateByProjectId[project.id] ??
              DEFAULT_PROJECT_TERMINALS_ACTIVITY_STATE;

            return (
              <div
                key={project.id}
                className="activity-keep-alive-host"
                hidden={!isVisible}
              >
                <Suspense fallback={isVisible ? loadingFallback : null}>
                  <ProjectTerminalHostPane
                    allSessions={allSessions}
                    externalTerminalAction={
                      externalActionByProjectId[project.id] ?? null
                    }
                    hasPendingCreate={pendingCreateProjectId === project.id}
                    hideSidebar={isAllScope}
                    isVisible={isVisible}
                    project={project}
                    terminalPanelsBySessionId={terminalPanelsBySessionId}
                    terminalsState={terminalsState}
                    onPendingCreateSettled={handlePendingCreateSettled}
                    onProjectTerminalsRemoved={handleProjectTerminalsRemoved}
                    onProjectTerminalsStateChange={
                      onProjectTerminalsStateChange
                    }
                    onSyncTerminalProjectActiveState={
                      onSyncTerminalProjectActiveState
                    }
                  />
                </Suspense>
              </div>
            );
          })}
        </div>
      </div>
    );
  },
);
