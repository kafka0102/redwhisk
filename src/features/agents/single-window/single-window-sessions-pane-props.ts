import {
  useMemo,
  type ComponentProps,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";

import { getDisplayModeDefaults } from "../../../shared/agents/agent-display-mode";
import type { useI18n } from "../../../shared/i18n/i18n";
import { isTerminalIssueStatus } from "../../../shared/issues/issue-stages";
import type { AgentSessionListItem } from "../agent-session-commands";
import type { AgentsSessionPane } from "../session-pane/agents-session-pane";
import type { useSessionSubagentsState } from "../session-pane/use-session-subagents-state";
import type { SessionWorkspaceMemberTab } from "../session-workspace/session-workspace-tabs";
import {
  parseMemberTabSessionId,
  type SessionSidePanelTab,
  type SessionWorkspaceTabKind,
} from "../session-workspace/session-workspace-types";
import type { useSessionWorkspaceCache } from "../session-workspace/use-session-workspace-cache";
import type { useSessionLifecycleActions } from "../use-session-lifecycle-actions";
import type { useSessionToolTabs } from "../use-session-tool-tabs";
import type { ExecutionDisplayMeta } from "./execution-card-model";
import type { useSingleWindowSessionActions } from "./use-single-window-session-actions";

type Lifecycle = ReturnType<typeof useSessionLifecycleActions>;
type ToolTabs = ReturnType<typeof useSessionToolTabs>;
type Actions = ReturnType<typeof useSingleWindowSessionActions>;
type WorkspaceCache = ReturnType<typeof useSessionWorkspaceCache>;
type Subagents = ReturnType<typeof useSessionSubagentsState>;
type PaneProps = ComponentProps<typeof AgentsSessionPane>;
type Translate = ReturnType<typeof useI18n>["t"];

export interface SingleWindowOpenIssueRequest {
  issueId: number;
  projectId: number;
  sessionId?: number;
  restoreSidePanel?: boolean;
  sidePanelTab?: SessionSidePanelTab;
}

export interface SingleWindowCompletionPromptsRenderProps {
  dirty: Lifecycle["dirtyWorkspaceDialog"];
  closeout: Lifecycle["closeoutDialog"];
  remoteCloseRetry: Lifecycle["remoteCloseRetryDialog"];
  onDirtyDecision: Lifecycle["resolveDirtyWorkspaceDecision"];
  onCloseoutDecision: Lifecycle["resolveCloseoutDecision"];
  onRemoteCloseRetryDecision: Lifecycle["resolveRemoteCloseRetryDecision"];
}

export function buildCompletionPromptsRenderProps(
  lifecycle: Lifecycle,
): SingleWindowCompletionPromptsRenderProps {
  return {
    dirty: lifecycle.dirtyWorkspaceDialog,
    closeout: lifecycle.closeoutDialog,
    remoteCloseRetry: lifecycle.remoteCloseRetryDialog,
    onDirtyDecision: lifecycle.resolveDirtyWorkspaceDecision,
    onCloseoutDecision: lifecycle.resolveCloseoutDecision,
    onRemoteCloseRetryDecision: lifecycle.resolveRemoteCloseRetryDecision,
  };
}

export function resolveMemberTabSwitchMeta(a: {
  activeMemberSessionId: number | null;
  explicitLabel: string | null | undefined;
  memberTabs: readonly SessionWorkspaceMemberTab[] | undefined;
  sessionsById: ReadonlyMap<number, AgentSessionListItem>;
  t: Translate;
}): {
  label: string | null;
  memberSession: AgentSessionListItem | null;
  activeMemberId: number | null;
} {
  const { activeMemberSessionId: id, explicitLabel } = a;
  if (explicitLabel !== undefined) {
    return {
      label: explicitLabel,
      memberSession: null,
      activeMemberId: explicitLabel && id !== null ? id : null,
    };
  }
  const m =
    id !== null && a.memberTabs?.some((tab) => tab.sessionId === id)
      ? a.sessionsById.get(id)
      : undefined;
  if (
    !m ||
    m.status === "closed" ||
    isTerminalIssueStatus(m.issueStatus) ||
    !getDisplayModeDefaults(m.agentType).canSwitch
  ) {
    return { label: null, memberSession: null, activeMemberId: null };
  }
  return {
    label: a.t(
      m.displayMode === "json"
        ? "agentsFeature.workflowRun.switchActiveMemberTabToTui"
        : "agentsFeature.workflowRun.switchActiveMemberTabToJson",
    ),
    memberSession: m,
    activeMemberId: m.sessionId,
  };
}

export interface TeamCollabWorkspaceActions {
  isActive?: boolean;
  onOpenFilePath: (filePath: string, sourceSessionId?: number | null) => void;
  onOpenDiffPath: (filePath: string, sourceSessionId?: number | null) => void;
  onOpenChangesDrawer: () => void;
}

export interface MemberTabRenderContext {
  isActive: boolean;
  onOpenFilePath: (sessionId: number, filePath: string) => void;
}

function openSessionWorkspacePath(
  openFn: (
    targetSessionId: number,
    filePath: string,
    readSessionId?: number | null,
  ) => void,
  selectedSessionId: number,
  filePath: string,
  sourceSessionId?: number | null,
): void {
  const readId =
    sourceSessionId != null && sourceSessionId > 0
      ? sourceSessionId
      : selectedSessionId;
  openFn(selectedSessionId, filePath, readId);
}

function buildTeamCollabWorkspaceActions(input: {
  selectedSessionId: number;
  isActive: boolean;
  workspaceCache: Pick<
    WorkspaceCache,
    "openFilePathForSession" | "openChangePathForSession" | "setSidePanelTab"
  >;
  setIsSidePanelOpen: Dispatch<SetStateAction<boolean>>;
}): TeamCollabWorkspaceActions {
  const { selectedSessionId, isActive, workspaceCache, setIsSidePanelOpen } =
    input;
  return {
    isActive,
    onOpenFilePath: (filePath, sourceSessionId) =>
      openSessionWorkspacePath(
        workspaceCache.openFilePathForSession,
        selectedSessionId,
        filePath,
        sourceSessionId,
      ),
    onOpenDiffPath: (filePath, sourceSessionId) =>
      openSessionWorkspacePath(
        workspaceCache.openChangePathForSession,
        selectedSessionId,
        filePath,
        sourceSessionId,
      ),
    onOpenChangesDrawer: () => {
      if (selectedSessionId <= 0) {
        return;
      }
      workspaceCache.setSidePanelTab("changes");
      setIsSidePanelOpen(true);
    },
  };
}

type OpenFilePathForSessionFn = (
  targetSessionId: number,
  filePath: string,
  readSessionId?: number | null,
) => void;

interface CachedResolvedMemberTab {
  isActive: boolean;
  onOpenFilePath: MemberTabRenderContext["onOpenFilePath"];
  renderMemberTabContent: (
    memberSessionId: number,
    context: MemberTabRenderContext,
  ) => ReactNode;
  resolvedTab: SessionWorkspaceMemberTab;
}

const resolvedMemberTabCache = new WeakMap<
  SessionWorkspaceMemberTab,
  CachedResolvedMemberTab
>();

const openFilePathCallbackCache = new WeakMap<
  OpenFilePathForSessionFn,
  Map<number, MemberTabRenderContext["onOpenFilePath"]>
>();

function getStableMemberOpenFilePath(
  openFilePathForSession: OpenFilePathForSessionFn,
  selectedSessionId: number,
): MemberTabRenderContext["onOpenFilePath"] {
  let bySessionId = openFilePathCallbackCache.get(openFilePathForSession);
  if (!bySessionId) {
    bySessionId = new Map();
    openFilePathCallbackCache.set(openFilePathForSession, bySessionId);
  }
  let callback = bySessionId.get(selectedSessionId);
  if (!callback) {
    callback = (memberSessionId: number, filePath: string) => {
      openFilePathForSession(selectedSessionId, filePath, memberSessionId);
    };
    bySessionId.set(selectedSessionId, callback);
  }
  return callback;
}

export function resolveMemberTabsForPane(input: {
  selectedSessionId: number | null;
  memberTabs: SessionWorkspaceMemberTab[] | undefined;
  activeMemberSessionId: number | null;
  isActivityVisible: boolean;
  renderMemberTabContent?: (
    memberSessionId: number,
    context: MemberTabRenderContext,
  ) => ReactNode;
  openFilePathForSession: OpenFilePathForSessionFn;
}): SessionWorkspaceMemberTab[] | undefined {
  const { memberTabs, renderMemberTabContent, selectedSessionId } = input;
  if (selectedSessionId === null || !memberTabs || !renderMemberTabContent) {
    return memberTabs;
  }
  const onOpenFilePath = getStableMemberOpenFilePath(
    input.openFilePathForSession,
    selectedSessionId,
  );
  return memberTabs.map((tab) => {
    const isActive =
      input.isActivityVisible && input.activeMemberSessionId === tab.sessionId;
    const cached = resolvedMemberTabCache.get(tab);
    if (
      cached &&
      cached.isActive === isActive &&
      cached.onOpenFilePath === onOpenFilePath &&
      cached.renderMemberTabContent === renderMemberTabContent
    ) {
      return cached.resolvedTab;
    }
    const resolvedTab: SessionWorkspaceMemberTab = {
      ...tab,
      content: renderMemberTabContent(tab.sessionId, {
        isActive,
        onOpenFilePath,
      }),
    };
    resolvedMemberTabCache.set(tab, {
      isActive,
      onOpenFilePath,
      renderMemberTabContent,
      resolvedTab,
    });
    return resolvedTab;
  });
}

function useResolvedMemberTabs(input: {
  selectedSessionId: number | null;
  memberTabsBySessionId?: Readonly<Record<number, SessionWorkspaceMemberTab[]>>;
  activeMemberSessionId: number | null;
  isActivityVisible: boolean;
  renderMemberTabContent?: (
    memberSessionId: number,
    context: MemberTabRenderContext,
  ) => ReactNode;
  openFilePathForSession: OpenFilePathForSessionFn;
}): SessionWorkspaceMemberTab[] | undefined {
  const {
    selectedSessionId,
    memberTabsBySessionId,
    activeMemberSessionId,
    isActivityVisible,
    renderMemberTabContent,
    openFilePathForSession,
  } = input;
  const rawMemberTabs =
    selectedSessionId !== null
      ? memberTabsBySessionId?.[selectedSessionId]
      : undefined;

  return useMemo(
    () =>
      resolveMemberTabsForPane({
        selectedSessionId,
        memberTabs: rawMemberTabs,
        activeMemberSessionId,
        isActivityVisible,
        renderMemberTabContent,
        openFilePathForSession,
      }),
    [
      activeMemberSessionId,
      isActivityVisible,
      openFilePathForSession,
      rawMemberTabs,
      renderMemberTabContent,
      selectedSessionId,
    ],
  );
}

export function useSingleWindowMemberTabState(input: {
  selectedSessionId: number | null;
  activeWorkspaceTab: SessionWorkspaceTabKind;
  isActivityVisible: boolean;
  explicitSwitchLabel: string | null | undefined;
  memberTabsBySessionId?: Readonly<Record<number, SessionWorkspaceMemberTab[]>>;
  renderMemberTabContent?: (
    memberSessionId: number,
    context: MemberTabRenderContext,
  ) => ReactNode;
  openFilePathForSession: OpenFilePathForSessionFn;
  sessionsById: ReadonlyMap<number, AgentSessionListItem>;
  t: Translate;
}) {
  const activeMemberSessionId = parseMemberTabSessionId(
    input.activeWorkspaceTab,
  );
  const memberTabs = useResolvedMemberTabs({
    selectedSessionId: input.selectedSessionId,
    memberTabsBySessionId: input.memberTabsBySessionId,
    activeMemberSessionId,
    isActivityVisible: input.isActivityVisible,
    renderMemberTabContent: input.renderMemberTabContent,
    openFilePathForSession: input.openFilePathForSession,
  });
  const memberSwitchMeta = resolveMemberTabSwitchMeta({
    activeMemberSessionId,
    explicitLabel: input.explicitSwitchLabel,
    memberTabs,
    sessionsById: input.sessionsById,
    t: input.t,
  });
  return {
    activeMemberSessionId,
    memberTabs,
    memberSwitchMeta,
  };
}

interface BuildPanePropsInput {
  selectedSession: AgentSessionListItem;
  executionMeta: ExecutionDisplayMeta | undefined;
  linkedIssue: PaneProps["linkedIssue"];
  isActivityVisible: boolean;
  activeWorkspaceTab?: SessionWorkspaceTabKind;
  isSidePanelOpen: boolean;
  setIsSidePanelOpen: Dispatch<SetStateAction<boolean>>;
  isTransitionMenuOpen: boolean;
  setIsTransitionMenuOpen: Dispatch<SetStateAction<boolean>>;
  teamCollabContent: ReactNode;
  renderTeamCollabContent?: (actions: TeamCollabWorkspaceActions) => ReactNode;
  memberTabs: SessionWorkspaceMemberTab[] | undefined;
  activeMemberSessionId: number | null;
  renderMemberTabContent?: (
    memberSessionId: number,
    context: MemberTabRenderContext,
  ) => ReactNode;
  activeMemberTabSwitchLabel: string | null;
  transitionButtonLabel: string | null;
  subagents: Subagents;
  workspaceCache: WorkspaceCache;
  toolTabs: ToolTabs;
  actions: Actions;
  lifecycle: Lifecycle;
  onCloseWorkspaceTab: PaneProps["onCloseWorkspaceTab"];
  onDisplayModeSwitchError: (error: unknown) => void;
  onOpenIssue?: (issueId: number) => void;
  onPromoteToWorkflow?: (sessionId: number) => void;
  onApproveTeamGate?: (sessionId: number) => void;
  onRerunTeamUpstream?: (sessionId: number) => void;
  canRerunReviewWorkflow?: boolean;
  onRerunReviewWorkflow?: (sessionId: number) => void;
}

export function buildAgentsSessionPaneProps(a: BuildPanePropsInput): PaneProps {
  const sid = a.selectedSession.sessionId;
  const wrap = (fn?: (id: number) => void) => (fn ? () => fn(sid) : undefined);
  const teamCollabContent = a.renderTeamCollabContent
    ? a.renderTeamCollabContent(
        buildTeamCollabWorkspaceActions({
          selectedSessionId: sid,
          isActive:
            a.isActivityVisible &&
            (a.activeWorkspaceTab ?? "session") === "session",
          workspaceCache: a.workspaceCache,
          setIsSidePanelOpen: a.setIsSidePanelOpen,
        }),
      )
    : a.teamCollabContent;
  const memberTabs = resolveMemberTabsForPane({
    selectedSessionId: sid,
    memberTabs: a.memberTabs,
    activeMemberSessionId: a.activeMemberSessionId,
    isActivityVisible: a.isActivityVisible,
    renderMemberTabContent: a.renderMemberTabContent,
    openFilePathForSession: a.workspaceCache.openFilePathForSession,
  });
  return {
    layoutMode: "single-row",
    executionKind: a.executionMeta?.kind,
    teamName: a.executionMeta?.teamName,
    hasWaitingApprovalGate:
      a.executionMeta?.activeNodeStatus === "waiting_approval",
    canRerunReviewWorkflow: a.canRerunReviewWorkflow,
    activeMemberTabSwitchLabel: a.activeMemberTabSwitchLabel,
    teamCollabContent,
    memberTabs,
    canRenderSidePanelToggle: false,
    canRenderTransitionButton: a.lifecycle.canRenderTransitionButton,
    canRenderTransitionMenu: a.lifecycle.canRenderTransitionMenu,
    isActivityVisible: a.isActivityVisible,
    isTransitionMenuOpen: a.isTransitionMenuOpen,
    isTransitionPending: a.lifecycle.isTransitionPending,
    isCompletingStandalone: a.lifecycle.isCompletingStandalone,
    isDeletingSession: a.lifecycle.isDeletingAnySession,
    isRenamingSessionTitle: a.actions.isRenamingSessionTitle,
    isSidePanelOpen: a.isSidePanelOpen,
    linkedIssue: a.linkedIssue,
    cachedSessionIds: a.actions.cachedSessionIds,
    onAcknowledgeSessionAttention: a.lifecycle.acknowledgeSessionAttention,
    onCloseWorkspaceTab: a.onCloseWorkspaceTab,
    onCreateBrowserTab: a.toolTabs.handleCreateBrowserTabForSession,
    onCreateTerminalTab: a.toolTabs.handleOpenTerminalPanelForSession,
    onCompleteStandaloneSession: a.lifecycle.handleCompleteStandaloneSession,
    onDeleteLinkedIssue: a.lifecycle.handleRequestDeleteLinkedIssue,
    onDeleteSession: a.actions.handleDeleteSession,
    onDisplayModeSwitchError: a.onDisplayModeSwitchError,
    onRenameSessionTitle: a.actions.handleRenameSessionTitle,
    onSelectWorkspaceTab: a.workspaceCache.selectWorkspaceTabForSession,
    onOpenFilePath: a.workspaceCache.openFilePathForSession,
    onOpenSubagentTab: a.subagents.handleOpenSubagentTab,
    onSessionSubagentsChange: a.subagents.handleSessionSubagentsChange,
    onToggleSidePanel: () => a.setIsSidePanelOpen((c) => !c),
    onOpenIssue: a.onOpenIssue,
    onPromoteToWorkflow: wrap(a.onPromoteToWorkflow),
    onApproveTeamGate: wrap(a.onApproveTeamGate),
    onRerunTeamUpstream: wrap(a.onRerunTeamUpstream),
    onRerunReviewWorkflow: wrap(a.onRerunReviewWorkflow),
    onCloseTransitionMenu: () => a.setIsTransitionMenuOpen(false),
    onToggleTransitionMenu: () => a.setIsTransitionMenuOpen((c) => !c),
    onTransitionAction: (act) => {
      void a.lifecycle.handleTransitionAction(act);
    },
    onTransitionMainAction: (act) => {
      void a.lifecycle.handleTransitionMainAction(act);
    },
    projectId: a.selectedSession.projectId,
    selectedSession: a.selectedSession,
    sessionWorkspaces: a.actions.sessionWorkspaces,
    transitionButtonLabel: a.transitionButtonLabel,
    transitionMenuOptions: a.lifecycle.transitionMenuOptions,
    transitionPhase: a.lifecycle.sessionTransitionPhase,
  };
}
