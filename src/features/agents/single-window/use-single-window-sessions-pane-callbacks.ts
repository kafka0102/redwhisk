import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";

import {
  switchAgentSessionDisplayMode,
  type AgentSessionListItem,
} from "../agent-session-commands";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import type { SessionIssueTransition } from "../session-pane/agents-session-pane";
import {
  parseMemberTabSessionId,
  type SessionSidePanelTab,
  type SessionWorkspaceTabKind,
} from "../session-workspace/session-workspace-types";
import {
  openSessionWorkspacePath,
  type SingleWindowOpenIssueRequest,
  type TeamCollabWorkspaceActions,
} from "./single-window-sessions-pane-props";

interface UseSingleWindowSessionsPaneCallbacksInput {
  hasSelectedSession: boolean;
  activeProjectId: number;
  currentSessionId: number | null;
  isActivityVisible: boolean;
  activeWorkspaceTab: SessionWorkspaceTabKind;
  isSessionSidePanelOpen: boolean;
  effectiveSidePanelTab: SessionSidePanelTab;
  setIsSidePanelOpen: Dispatch<SetStateAction<boolean>>;
  setIsTransitionMenuOpen: Dispatch<SetStateAction<boolean>>;
  openFilePathForSession: (
    targetSessionId: number,
    filePath: string,
    readSessionId?: number | null,
  ) => void;
  openChangePathForSession: (
    targetSessionId: number,
    filePath: string,
    readSessionId?: number | null,
  ) => void;
  setSidePanelTab: (tab: SessionSidePanelTab) => void;
  onSessionSubagentsChange?: (
    sessionId: number,
    subagents: SubagentDisplayItem[],
  ) => void;
  handleTransitionAction: (action: SessionIssueTransition) => Promise<void>;
  handleTransitionMainAction: (action: SessionIssueTransition) => Promise<void>;
  rawTeamCollabContent: ReactNode;
  renderTeamCollabContent?: (actions: TeamCollabWorkspaceActions) => ReactNode;
  onOpenIssue?: (request: SingleWindowOpenIssueRequest) => void;
  onPromoteToWorkflow?: (sessionId: number) => void;
  onApproveTeamGate?: (sessionId: number) => void;
  onRetryTeamGate?: (sessionId: number) => void;
  onRerunTeamNote?: (sessionId: number) => void;
  onSkipFailedTeamGate?: (sessionId: number) => void;
  onCancelWorkflow?: (sessionId: number) => void;
  onRerunTeamUpstream?: (sessionId: number) => void;
  onRerunReviewWorkflow?: (sessionId: number) => void;
  activeMemberId: number | null;
  targetMember: AgentSessionListItem | null;
  explicitToggleActiveMemberMode?: (memberSessionId: number) => void;
  closeTab: (
    sessionId: number,
    tab: Exclude<SessionWorkspaceTabKind, "session">,
  ) => void;
  onCloseMemberTab?: (displayId: number, memberId: number) => void;
  refreshSessions: () => Promise<AgentSessionListItem[]>;
  showCommandErrorAlert: (error: unknown) => void;
  deleteTargetSession: AgentSessionListItem | null;
  setDeleteTargetSession: Dispatch<SetStateAction<AgentSessionListItem | null>>;
  executeDeleteSession: (
    target: AgentSessionListItem,
    deleteWorktree: boolean,
  ) => Promise<void>;
}

/**
 * 稳定化 SingleWindowSessionsPane 传给 TeamCollab、AgentsSessionPane 与 ExecutionRightDock
 * 的全部回调函数与记忆化 teamCollabContent，防止无关重渲染击穿下游 React.memo。
 */
export function useSingleWindowSessionsPaneCallbacks({
  hasSelectedSession,
  activeProjectId,
  currentSessionId,
  isActivityVisible,
  activeWorkspaceTab,
  isSessionSidePanelOpen,
  effectiveSidePanelTab,
  setIsSidePanelOpen,
  setIsTransitionMenuOpen,
  openFilePathForSession,
  openChangePathForSession,
  setSidePanelTab,
  onSessionSubagentsChange,
  handleTransitionAction,
  handleTransitionMainAction,
  rawTeamCollabContent,
  renderTeamCollabContent,
  onOpenIssue,
  onPromoteToWorkflow: rawPromoteToWorkflow,
  onApproveTeamGate: rawApproveTeamGate,
  onRetryTeamGate: rawRetryTeamGate,
  onRerunTeamNote: rawRerunTeamNote,
  onSkipFailedTeamGate: rawSkipFailedTeamGate,
  onCancelWorkflow: rawCancelWorkflow,
  onRerunTeamUpstream: rawRerunTeamUpstream,
  onRerunReviewWorkflow: rawRerunReviewWorkflow,
  activeMemberId,
  targetMember,
  explicitToggleActiveMemberMode,
  closeTab,
  onCloseMemberTab,
  refreshSessions,
  showCommandErrorAlert,
  deleteTargetSession,
  setDeleteTargetSession,
  executeDeleteSession,
}: UseSingleWindowSessionsPaneCallbacksInput) {
  const selectedSessionId = currentSessionId ?? 0;
  const switchingMemberModeRef = useRef(false);
  const transitionActionRef = useRef(handleTransitionAction);
  const transitionMainActionRef = useRef(handleTransitionMainAction);
  useLayoutEffect(() => {
    transitionActionRef.current = handleTransitionAction;
    transitionMainActionRef.current = handleTransitionMainAction;
  });

  const handleClosePaneWorkspaceTab = useCallback(
    (sessionId: number, tab: Exclude<SessionWorkspaceTabKind, "session">) => {
      closeTab(sessionId, tab);
      const closedMemberId = parseMemberTabSessionId(tab);
      if (closedMemberId !== null) {
        onCloseMemberTab?.(sessionId, closedMemberId);
      }
    },
    [closeTab, onCloseMemberTab],
  );

  const handleAutoSwitchMemberDisplayMode = useCallback(
    async (memberSession: AgentSessionListItem) => {
      if (switchingMemberModeRef.current || memberSession.sessionId <= 0) {
        return;
      }
      switchingMemberModeRef.current = true;
      try {
        await switchAgentSessionDisplayMode({
          projectId: memberSession.projectId,
          sessionId: memberSession.sessionId,
        });
        await refreshSessions();
      } catch (error) {
        showCommandErrorAlert(error);
      } finally {
        switchingMemberModeRef.current = false;
      }
    },
    [refreshSessions, showCommandErrorAlert],
  );

  const onOpenTeamCollabFilePath = useCallback(
    (filePath: string, sourceSessionId?: number | null) =>
      openSessionWorkspacePath(
        openFilePathForSession,
        selectedSessionId,
        filePath,
        sourceSessionId,
      ),
    [openFilePathForSession, selectedSessionId],
  );

  const onOpenTeamCollabDiffPath = useCallback(
    (filePath: string, sourceSessionId?: number | null) =>
      openSessionWorkspacePath(
        openChangePathForSession,
        selectedSessionId,
        filePath,
        sourceSessionId,
      ),
    [openChangePathForSession, selectedSessionId],
  );

  const onOpenChangesDrawer = useCallback(() => {
    if (selectedSessionId <= 0) {
      return;
    }
    setSidePanelTab("changes");
    setIsSidePanelOpen(true);
  }, [selectedSessionId, setIsSidePanelOpen, setSidePanelTab]);

  const isTeamCollabActive =
    isActivityVisible && activeWorkspaceTab === "session";

  const teamCollabActions = useMemo<TeamCollabWorkspaceActions>(
    () => ({
      isActive: isTeamCollabActive,
      onSessionSubagentsChange,
      onOpenFilePath: onOpenTeamCollabFilePath,
      onOpenDiffPath: onOpenTeamCollabDiffPath,
      onOpenChangesDrawer,
    }),
    [
      isTeamCollabActive,
      onOpenChangesDrawer,
      onOpenTeamCollabDiffPath,
      onOpenTeamCollabFilePath,
      onSessionSubagentsChange,
    ],
  );

  const teamCollabContent = useMemo<ReactNode>(() => {
    if (!hasSelectedSession) {
      return null;
    }
    return renderTeamCollabContent
      ? renderTeamCollabContent(teamCollabActions)
      : rawTeamCollabContent;
  }, [
    hasSelectedSession,
    rawTeamCollabContent,
    renderTeamCollabContent,
    teamCollabActions,
  ]);

  const onPromoteToWorkflow = useMemo(
    () =>
      rawPromoteToWorkflow
        ? () => rawPromoteToWorkflow(selectedSessionId)
        : undefined,
    [rawPromoteToWorkflow, selectedSessionId],
  );

  const onApproveTeamGate = useMemo(
    () =>
      rawApproveTeamGate
        ? () => rawApproveTeamGate(selectedSessionId)
        : undefined,
    [rawApproveTeamGate, selectedSessionId],
  );
  const onRetryTeamGate = useMemo(
    () =>
      rawRetryTeamGate ? () => rawRetryTeamGate(selectedSessionId) : undefined,
    [rawRetryTeamGate, selectedSessionId],
  );
  const onRerunTeamNote = useMemo(
    () =>
      rawRerunTeamNote ? () => rawRerunTeamNote(selectedSessionId) : undefined,
    [rawRerunTeamNote, selectedSessionId],
  );
  const onSkipFailedTeamGate = useMemo(
    () =>
      rawSkipFailedTeamGate
        ? () => rawSkipFailedTeamGate(selectedSessionId)
        : undefined,
    [rawSkipFailedTeamGate, selectedSessionId],
  );
  const onCancelWorkflow = useMemo(
    () =>
      rawCancelWorkflow
        ? () => rawCancelWorkflow(selectedSessionId)
        : undefined,
    [rawCancelWorkflow, selectedSessionId],
  );

  const onRerunTeamUpstream = useMemo(
    () =>
      rawRerunTeamUpstream
        ? () => rawRerunTeamUpstream(selectedSessionId)
        : undefined,
    [rawRerunTeamUpstream, selectedSessionId],
  );

  const onRerunReviewWorkflow = useMemo(
    () =>
      rawRerunReviewWorkflow
        ? () => rawRerunReviewWorkflow(selectedSessionId)
        : undefined,
    [rawRerunReviewWorkflow, selectedSessionId],
  );

  const onToggleSidePanel = useCallback(() => {
    setIsSidePanelOpen((c) => !c);
  }, [setIsSidePanelOpen]);

  const onCloseTransitionMenu = useCallback(() => {
    setIsTransitionMenuOpen(false);
  }, [setIsTransitionMenuOpen]);

  const onToggleTransitionMenu = useCallback(() => {
    setIsTransitionMenuOpen((c) => !c);
  }, [setIsTransitionMenuOpen]);

  const onTransitionAction = useCallback((act: SessionIssueTransition) => {
    void transitionActionRef.current(act);
  }, []);

  const onTransitionMainAction = useCallback((act: SessionIssueTransition) => {
    void transitionMainActionRef.current(act);
  }, []);

  const handleOpenIssueForSelectedSession = useMemo(() => {
    if (currentSessionId === null || !onOpenIssue) return undefined;
    return (issueId: number) =>
      onOpenIssue({
        issueId,
        projectId: activeProjectId,
        sessionId: currentSessionId,
        restoreSidePanel: isSessionSidePanelOpen,
        sidePanelTab: effectiveSidePanelTab,
      });
  }, [
    activeProjectId,
    currentSessionId,
    effectiveSidePanelTab,
    isSessionSidePanelOpen,
    onOpenIssue,
  ]);

  const handleToggleActiveMemberTabDisplayMode = useMemo(() => {
    if (activeMemberId !== null && explicitToggleActiveMemberMode) {
      return () => explicitToggleActiveMemberMode(activeMemberId);
    }
    if (targetMember) {
      return () => {
        void handleAutoSwitchMemberDisplayMode(targetMember);
      };
    }
    return undefined;
  }, [
    activeMemberId,
    explicitToggleActiveMemberMode,
    handleAutoSwitchMemberDisplayMode,
    targetMember,
  ]);

  const handleCloseRightDock = useCallback(() => {
    setIsSidePanelOpen(false);
  }, [setIsSidePanelOpen]);

  const handleDeleteStandaloneOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) setDeleteTargetSession(null);
    },
    [setDeleteTargetSession],
  );

  const handleConfirmDeleteStandalone = useCallback(
    (deleteWorktree: boolean) => {
      if (deleteTargetSession) {
        void executeDeleteSession(deleteTargetSession, deleteWorktree);
      }
      setDeleteTargetSession(null);
    },
    [deleteTargetSession, executeDeleteSession, setDeleteTargetSession],
  );

  const paneCallbacks = useMemo(
    () => ({
      onPromoteToWorkflow,
      onApproveTeamGate,
      onRetryTeamGate,
      onRerunTeamNote,
      onSkipFailedTeamGate,
      onCancelWorkflow,
      onRerunTeamUpstream,
      onRerunReviewWorkflow,
      onToggleSidePanel,
      onCloseTransitionMenu,
      onToggleTransitionMenu,
      onTransitionAction,
      onTransitionMainAction,
    }),
    [
      onApproveTeamGate,
      onCancelWorkflow,
      onCloseTransitionMenu,
      onPromoteToWorkflow,
      onRerunReviewWorkflow,
      onRerunTeamNote,
      onRerunTeamUpstream,
      onRetryTeamGate,
      onSkipFailedTeamGate,
      onToggleSidePanel,
      onToggleTransitionMenu,
      onTransitionAction,
      onTransitionMainAction,
    ],
  );

  return {
    teamCollabContent,
    paneCallbacks,
    handleClosePaneWorkspaceTab,
    handleOpenIssueForSelectedSession,
    handleToggleActiveMemberTabDisplayMode,
    handleCloseRightDock,
    handleDeleteStandaloneOpenChange,
    handleConfirmDeleteStandalone,
  };
}
