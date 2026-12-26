import {
  useCallback,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";

import type { AgentSessionListItem } from "../../features/agents/agent-session-commands";
import type { UnifiedSettingsSection } from "../../features/settings/unified-settings-types";
import type { StudioSection } from "../../features/studio/studio-types";
import type { ProjectTerminalsActivityState } from "../../features/terminals/project-terminals-activity-state";
import { clearProjectCaches } from "./clear-project-caches";
import type {
  SingleWindowDraftSession,
  SingleWindowPrimaryView,
} from "./single-window-types";
import { updateProjectTerminalsStateMap } from "./single-window-workbench-helpers";
import { clearRequestedSessionAttention } from "./use-execution-attention";

export interface UseSingleWindowWorkbenchActionsOptions {
  setAllSessions: Dispatch<SetStateAction<AgentSessionListItem[]>>;
  setActiveView: Dispatch<SetStateAction<SingleWindowPrimaryView>>;
  setActiveSettingsSection: Dispatch<SetStateAction<UnifiedSettingsSection>>;
  setActiveStudioSection: Dispatch<SetStateAction<StudioSection>>;
  setWorkspaceProjectId: Dispatch<SetStateAction<number | null>>;
  setDraftSession: Dispatch<SetStateAction<SingleWindowDraftSession | null>>;
  setNoticeError: Dispatch<SetStateAction<string | null>>;
  setProjectTerminalsStateByProjectId: Dispatch<
    SetStateAction<Record<number, ProjectTerminalsActivityState>>
  >;
  projectTerminalsStateByProjectIdRef: MutableRefObject<
    Record<number, ProjectTerminalsActivityState>
  >;
  touchProjectMru: (projectId: number) => void;
  removeProjectFromMruAndTerminals: (projectId: number) => void;
}

/** 集中维护单窗口工作台的稳定轻量回调（错误关闭、项目清理、草稿与终端状态更新）。 */
export function useSingleWindowWorkbenchActions({
  setAllSessions,
  setActiveView,
  setActiveSettingsSection,
  setActiveStudioSection,
  setWorkspaceProjectId,
  setDraftSession,
  setNoticeError,
  setProjectTerminalsStateByProjectId,
  projectTerminalsStateByProjectIdRef,
  touchProjectMru,
  removeProjectFromMruAndTerminals,
}: UseSingleWindowWorkbenchActionsOptions) {
  const onProjectRemovedCleanup = useCallback(
    (projectId: number) => {
      removeProjectFromMruAndTerminals(projectId);
      clearProjectCaches(projectId);
    },
    [removeProjectFromMruAndTerminals],
  );

  const handleClearRequestedAttention = useCallback(
    (session: AgentSessionListItem) =>
      clearRequestedSessionAttention(session, setAllSessions),
    [setAllSessions],
  );

  const dismissNoticeError = useCallback(() => {
    setNoticeError(null);
  }, [setNoticeError]);

  const handleSelectWorkspaceProject = useCallback(
    (projectId: number) => {
      setWorkspaceProjectId(projectId);
      touchProjectMru(projectId);
    },
    [setWorkspaceProjectId, touchProjectMru],
  );

  const handleBackToWorkspaceProjectList = useCallback(() => {
    setWorkspaceProjectId(null);
  }, [setWorkspaceProjectId]);

  const handleStartDraft = useCallback(
    (projectId: number) => {
      setDraftSession({ projectId });
      setActiveView("sessions");
      touchProjectMru(projectId);
      setNoticeError(null);
    },
    [setActiveView, setDraftSession, setNoticeError, touchProjectMru],
  );

  const handleDraftSubmitError = useCallback(
    (message: string) => {
      setNoticeError(message);
    },
    [setNoticeError],
  );

  const openSettingsSection = useCallback(
    (section: UnifiedSettingsSection) => {
      setActiveSettingsSection(section);
      setActiveView("settings");
    },
    [setActiveSettingsSection, setActiveView],
  );

  const openStudioSection = useCallback(
    (section: StudioSection) => {
      setActiveStudioSection(section);
      setActiveView("studio");
    },
    [setActiveStudioSection, setActiveView],
  );

  const handleProjectTerminalsStateChange = useCallback(
    (
      projectId: number,
      nextState: SetStateAction<ProjectTerminalsActivityState>,
    ) => {
      const nextByProjectId = updateProjectTerminalsStateMap(
        projectTerminalsStateByProjectIdRef.current,
        projectId,
        nextState,
      );
      projectTerminalsStateByProjectIdRef.current = nextByProjectId;
      setProjectTerminalsStateByProjectId(nextByProjectId);
    },
    [projectTerminalsStateByProjectIdRef, setProjectTerminalsStateByProjectId],
  );

  return {
    onProjectRemovedCleanup,
    handleClearRequestedAttention,
    dismissNoticeError,
    handleSelectWorkspaceProject,
    handleBackToWorkspaceProjectList,
    handleStartDraft,
    handleDraftSubmitError,
    openSettingsSection,
    openStudioSection,
    handleProjectTerminalsStateChange,
  };
}
