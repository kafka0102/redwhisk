import {
  lazy,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type ReactElement,
  type SetStateAction,
} from "react";

import type { AgentSessionListItem } from "../../features/agents/agent-session-commands";
import {
  pruneInactiveSessionTerminals,
  type SessionTerminalPanelsState,
} from "../../features/agents/session-workspace/session-terminal-panels-store";
import type { ProjectTerminalExternalAction } from "../../features/terminals/project-terminals-activity";
import type { ProjectTerminalsActivityState } from "../../features/terminals/project-terminals-activity-state";
import { useI18n } from "../../shared/i18n/i18n";
import type { ProjectSummary } from "../app";
import { buildProjectSessionTerminalEntries } from "./single-window-session-terminals";

const ProjectTerminalsActivity = lazy(async () => {
  const module =
    await import("../../features/terminals/project-terminals-activity");
  return { default: module.ProjectTerminalsActivity };
});

export interface ProjectTerminalHostPaneProps {
  externalTerminalAction?: ProjectTerminalExternalAction | null;
  hasPendingCreate: boolean;
  hideSidebar: boolean;
  isVisible: boolean;
  project: ProjectSummary;
  allSessions: AgentSessionListItem[];
  terminalPanelsBySessionId: SessionTerminalPanelsState;
  terminalsState: ProjectTerminalsActivityState;
  onPendingCreateSettled: (
    projectId: number,
    succeeded: boolean,
    token?: number,
  ) => void;
  onProjectTerminalsRemoved: (projectId: number) => void;
  onProjectTerminalsStateChange: (
    projectId: number,
    nextState: SetStateAction<ProjectTerminalsActivityState>,
  ) => void;
  onSyncTerminalProjectActiveState: (
    projectId: number,
    hasActiveProjectTerminals: boolean,
  ) => void;
}

/** 单个项目的终端活动面板包装：负责 Session 终端拼装、活跃 PTY 状态同步与外部动作透传。 */
export const ProjectTerminalHostPane = memo(function ProjectTerminalHostPane({
  externalTerminalAction = null,
  hasPendingCreate,
  hideSidebar,
  isVisible,
  project,
  allSessions,
  terminalPanelsBySessionId,
  terminalsState,
  onPendingCreateSettled,
  onProjectTerminalsRemoved,
  onProjectTerminalsStateChange,
  onSyncTerminalProjectActiveState,
}: ProjectTerminalHostPaneProps): ReactElement {
  const { t } = useI18n();

  const syncCallbacksRef = useRef({
    onPendingCreateSettled,
    onProjectTerminalsRemoved,
    onProjectTerminalsStateChange,
    onSyncTerminalProjectActiveState,
  });

  useEffect(() => {
    syncCallbacksRef.current = {
      onPendingCreateSettled,
      onProjectTerminalsRemoved,
      onProjectTerminalsStateChange,
      onSyncTerminalProjectActiveState,
    };
  }, [
    onPendingCreateSettled,
    onProjectTerminalsRemoved,
    onProjectTerminalsStateChange,
    onSyncTerminalProjectActiveState,
  ]);

  const handleStateChange = useCallback(
    (nextState: SetStateAction<ProjectTerminalsActivityState>) => {
      syncCallbacksRef.current.onProjectTerminalsStateChange(
        project.id,
        nextState,
      );
    },
    [project.id],
  );

  const sessionTerminals = useMemo(
    () =>
      hideSidebar
        ? undefined
        : buildProjectSessionTerminalEntries({
            projectId: project.id,
            allSessions,
            terminalPanelsBySessionId,
            t,
          }),
    [allSessions, hideSidebar, project.id, t, terminalPanelsBySessionId],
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

  const hasActiveProjectTerminals = terminalsState.terminalCards.some(
    (card) => card.sessionId !== 0,
  );

  const handleExternalCreateSettled = useCallback(
    (token: number, succeeded: boolean) => {
      if (!succeeded) {
        syncCallbacksRef.current.onPendingCreateSettled(
          project.id,
          false,
          token,
        );
      }
    },
    [project.id],
  );

  const handleRemoveTerminalsCompleted = useCallback(() => {
    syncCallbacksRef.current.onProjectTerminalsRemoved(project.id);
  }, [project.id]);

  useEffect(() => {
    if (!terminalsState.hasHydrated) {
      return;
    }
    if (hasActiveProjectTerminals) {
      if (hasPendingCreate) {
        syncCallbacksRef.current.onPendingCreateSettled(project.id, true);
      }
      syncCallbacksRef.current.onSyncTerminalProjectActiveState(
        project.id,
        true,
      );
      return;
    }
    if (!hasPendingCreate) {
      syncCallbacksRef.current.onSyncTerminalProjectActiveState(
        project.id,
        false,
      );
    }
  }, [
    hasActiveProjectTerminals,
    hasPendingCreate,
    project.id,
    terminalsState.hasHydrated,
  ]);

  return (
    <ProjectTerminalsActivity
      externalTerminalAction={externalTerminalAction}
      hideSidebar={hideSidebar}
      isVisible={isVisible}
      projectId={project.id}
      projectName={project.name}
      projectPath={project.path}
      state={terminalsState}
      sessionTerminals={sessionTerminals}
      onExternalCreateSettled={handleExternalCreateSettled}
      onRemoveTerminalsCompleted={handleRemoveTerminalsCompleted}
      onStateChange={handleStateChange}
      onSyncActiveSessionTerminalIds={handleSyncActiveSessionTerminalIds}
    />
  );
});
