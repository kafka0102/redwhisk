import {
  Suspense,
  useCallback,
  useSyncExternalStore,
  type ComponentType,
} from "react";

import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
} from "../../../shared/commands/workflow-run-commands";
import type {
  MemberTabRenderContext,
  TeamCollabWorkspaceActions,
} from "../single-window/single-window-sessions-pane-props";
import type { TeamCollabOverviewPanelProps } from "./team-collab-overview-panel";
import type { WorkflowMemberTabHostProps } from "./workflow-member-tab-host";
import type {
  SessionByIdStore,
  TeamSessionsStore,
} from "./workflow-bridge-stores";

export function TeamCollabPanelBridge({
  Panel,
  detail,
  isActive,
  isWaitingConfirmation,
  pendingNodeId,
  teamSessionsStore,
  onNoticeError,
  onApproveGate,
  onRetryNode,
  onSkipFailedGate,
  onCompleteInteractiveNode,
  onOpenChangesDrawer,
  onOpenDiffPath,
  onOpenFilePath,
  onSessionSubagentsChange,
  onRefreshRun,
  onOpenMemberTab,
  onOpenRetroDeepDiveSession,
  onRejectToUpstream,
  onReturnToStage,
  onRerunNode,
}: {
  Panel: ComponentType<TeamCollabOverviewPanelProps>;
  detail: WorkflowRunDetail;
  isActive: boolean;
  isWaitingConfirmation: boolean;
  pendingNodeId: string | null;
  teamSessionsStore: TeamSessionsStore;
  onNoticeError: (message: string) => void;
  onApproveGate: (node: WorkflowRunNodeRecord) => void;
  onRetryNode: (node: WorkflowRunNodeRecord) => void;
  onSkipFailedGate: (node: WorkflowRunNodeRecord) => void;
  onCompleteInteractiveNode: (node: WorkflowRunNodeRecord) => void;
  onOpenChangesDrawer?: TeamCollabWorkspaceActions["onOpenChangesDrawer"];
  onOpenDiffPath?: TeamCollabWorkspaceActions["onOpenDiffPath"];
  onOpenFilePath?: TeamCollabWorkspaceActions["onOpenFilePath"];
  onSessionSubagentsChange?: TeamCollabWorkspaceActions["onSessionSubagentsChange"];
  onRefreshRun: () => void;
  onOpenMemberTab: (memberId: number) => void;
  onOpenRetroDeepDiveSession: (sessionId: number) => void;
  onRejectToUpstream: (node: WorkflowRunNodeRecord) => void;
  onReturnToStage: (node: WorkflowRunNodeRecord, reviewMode: boolean) => void;
  onRerunNode: (node: WorkflowRunNodeRecord) => void;
}) {
  const sessions = useSyncExternalStore(
    teamSessionsStore.subscribe,
    teamSessionsStore.getSnapshot,
    teamSessionsStore.getSnapshot,
  );
  return (
    <Suspense fallback={null}>
      <Panel
        key={detail.run.id}
        detail={detail}
        isActive={isActive}
        isWaitingConfirmation={isWaitingConfirmation}
        pendingNodeId={pendingNodeId}
        sessions={sessions}
        onApproveGate={onApproveGate}
        onRetryNode={onRetryNode}
        onSkipFailedGate={onSkipFailedGate}
        onCompleteInteractiveNode={onCompleteInteractiveNode}
        onNoticeError={onNoticeError}
        onOpenChangesDrawer={onOpenChangesDrawer}
        onOpenDiffPath={onOpenDiffPath}
        onOpenFilePath={onOpenFilePath}
        onOpenMemberTab={onOpenMemberTab}
        onOpenRetroDeepDiveSession={onOpenRetroDeepDiveSession}
        onRefreshRun={onRefreshRun}
        onRejectToUpstream={onRejectToUpstream}
        onReturnToStage={onReturnToStage}
        onRerunNode={onRerunNode}
        onSessionSubagentsChange={onSessionSubagentsChange}
      />
    </Suspense>
  );
}

export function WorkflowMemberTabBridge({
  Host,
  memberSessionId,
  sessionsStore,
  activeSubagentId,
  isActive,
  onOpenFilePath,
  onOpenSubagentTab,
  onSessionSubagentsChange,
}: {
  Host: ComponentType<WorkflowMemberTabHostProps>;
  memberSessionId: number;
  sessionsStore: SessionByIdStore;
  activeSubagentId?: MemberTabRenderContext["activeSubagentId"];
  isActive?: MemberTabRenderContext["isActive"];
  onOpenFilePath?: MemberTabRenderContext["onOpenFilePath"];
  onOpenSubagentTab?: MemberTabRenderContext["onOpenSubagentTab"];
  onSessionSubagentsChange?: MemberTabRenderContext["onSessionSubagentsChange"];
}) {
  const subscribe = useCallback(
    (listener: () => void) =>
      sessionsStore.subscribeSession(memberSessionId, listener),
    [memberSessionId, sessionsStore],
  );
  const getSnapshot = useCallback(
    () => sessionsStore.getSession(memberSessionId),
    [memberSessionId, sessionsStore],
  );
  const session = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return (
    <Suspense fallback={null}>
      <Host
        activeSubagentId={activeSubagentId}
        isActive={isActive}
        session={session}
        onOpenFilePath={onOpenFilePath}
        onOpenSubagentTab={onOpenSubagentTab}
        onSessionSubagentsChange={onSessionSubagentsChange}
      />
    </Suspense>
  );
}
