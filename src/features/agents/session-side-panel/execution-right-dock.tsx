import {
  memo,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
} from "react";

import type { AgentSessionListItem } from "../agent-session-commands";
import {
  shouldShowSubagentSidePanelTab,
  type SubagentDisplayItem,
} from "../message-stream/subagent-roster";
import type { LinkedSessionIssue } from "../session-pane/agents-session-pane";
import {
  resolveEffectiveSidePanelTab,
  type SessionSidePanelTab,
} from "../session-workspace/session-workspace-types";
import type { useSessionWorkspaceCache } from "../session-workspace/use-session-workspace-cache";
import type { ExecutionKind } from "../single-window/execution-card-model";
import {
  SESSION_SIDE_PANEL_MAX_WIDTH,
  SESSION_SIDE_PANEL_MIN_WIDTH,
} from "../use-splitter-drag";
import { ExecutionRightRail } from "./execution-right-rail";
import { SessionSidePanel } from "./session-side-panel";
import type {
  TeamMemberCardItem,
  TeamMemberCardStatus,
} from "./session-team-members-panel";

type WorkspaceCacheResult = ReturnType<typeof useSessionWorkspaceCache>;

export interface ExecutionRightDockProps {
  isOpen?: boolean;
  resizeAriaLabel: string;
  sidePanelWidth: number;
  effectiveSidePanelTab: SessionSidePanelTab;
  activeSubagentId: string | null;
  activeSubagents: readonly SubagentDisplayItem[];
  subagentOwnerLabel?: string | null;
  subagentOwnerTitle?: string | null;
  subagentOwnerStatus?: TeamMemberCardStatus | null;
  subagentContextKey?: string | null;
  isOpeningOriginalSession: boolean;
  linkedIssue: LinkedSessionIssue | null;
  selectedSession: AgentSessionListItem;
  workspaceCache: WorkspaceCacheResult;
  executionKind?: ExecutionKind;
  teamMembers?: readonly TeamMemberCardItem[];
  activeMemberSessionId?: number | null;
  onSplitterMouseDown: (event: MouseEvent<HTMLDivElement>) => void;
  onSplitterKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onOpenIssue?: (issueId: number) => void;
  onOpenSubagentTab: (subagentId: string) => void;
  onOpenOriginalSession: (session: AgentSessionListItem) => void;
  onOpenMemberTab?: (member: TeamMemberCardItem) => void;
  onPromoteToWorkflow?: () => void;
  onOpenChange?: (open: boolean) => void;
  onClose?: () => void;
}

const NOOP_OPEN_ISSUE = () => {};

/**
 * 单窗口执行区右侧组合容器：固定 38px 窄工具栏 + 按需展开的拖拽分隔条与抽屉内容。
 */
export const ExecutionRightDock = memo(function ExecutionRightDock({
  isOpen,
  resizeAriaLabel,
  sidePanelWidth,
  effectiveSidePanelTab,
  activeSubagentId,
  activeSubagents,
  subagentOwnerLabel,
  subagentOwnerTitle,
  subagentOwnerStatus,
  subagentContextKey,
  isOpeningOriginalSession,
  linkedIssue,
  selectedSession,
  workspaceCache,
  executionKind,
  teamMembers,
  activeMemberSessionId = null,
  onSplitterMouseDown,
  onSplitterKeyDown,
  onOpenIssue,
  onOpenSubagentTab,
  onOpenOriginalSession,
  onOpenMemberTab,
  onPromoteToWorkflow,
  onOpenChange,
  onClose,
}: ExecutionRightDockProps): ReactElement {
  const isControlledOpen = isOpen !== undefined;
  const [internalOpen, setInternalOpen] = useState(false);
  const [internalTab, setInternalTab] = useState<SessionSidePanelTab | null>(
    null,
  );
  const resolvedIsOpen = isControlledOpen ? isOpen : internalOpen;
  const hasMembersPanel =
    executionKind === "team" || (teamMembers?.length ?? 0) > 0;
  const hasSubagentsPanel = shouldShowSubagentSidePanelTab(activeSubagents);
  const rawTab = isControlledOpen
    ? effectiveSidePanelTab
    : (internalTab ?? effectiveSidePanelTab);
  const resolvedTab = resolveEffectiveSidePanelTab(rawTab, {
    hasMembersPanel,
    hasSubagentsPanel,
  });

  const handleClose = () => {
    if (!isControlledOpen) {
      setInternalOpen(false);
    }
    onOpenChange?.(false);
    onClose?.();
  };

  const handleSelectRailTab = (tab: SessionSidePanelTab) => {
    if (resolvedIsOpen && resolvedTab === tab) {
      handleClose();
      return;
    }
    workspaceCache.setSidePanelTab(tab);
    if (!isControlledOpen) {
      setInternalTab(tab);
      setInternalOpen(true);
    }
    if (!resolvedIsOpen) {
      onOpenChange?.(true);
    }
  };

  return (
    <>
      {resolvedIsOpen ? (
        <>
          <div
            aria-label={resizeAriaLabel}
            aria-orientation="vertical"
            aria-valuemax={SESSION_SIDE_PANEL_MAX_WIDTH}
            aria-valuemin={SESSION_SIDE_PANEL_MIN_WIDTH}
            aria-valuenow={sidePanelWidth}
            className="session-side-panel-splitter"
            role="separator"
            tabIndex={0}
            onKeyDown={onSplitterKeyDown}
            onMouseDown={onSplitterMouseDown}
          />
          <SessionSidePanel
            activeMemberSessionId={activeMemberSessionId}
            activeSubagentId={activeSubagentId}
            activeTab={resolvedTab}
            baseBranch={workspaceCache.baseBranch}
            changedFileKinds={workspaceCache.changedFileKinds}
            changes={workspaceCache.changes}
            changesErrorMessage={workspaceCache.changesErrorMessage}
            commitHistory={workspaceCache.commitHistory}
            commitHistoryErrorMessage={workspaceCache.commitHistoryErrorMessage}
            directoryKinds={workspaceCache.directoryKinds}
            dragRegion
            executionKind={executionKind}
            expandedCommitHashes={workspaceCache.expandedCommitHashes}
            fileTree={workspaceCache.fileTree}
            fileTreeErrorMessage={workspaceCache.fileTreeErrorMessage}
            fileTreeOpenFolders={workspaceCache.fileTreeOpenFolders}
            hasMoreCommitHistory={workspaceCache.hasMoreCommitHistory}
            isChangesLoading={workspaceCache.isChangesLoading}
            isCommitFromWorktree={workspaceCache.isCommitFromWorktree}
            isCommitHistoryLoading={workspaceCache.isCommitHistoryLoading}
            isCommittedChangesExpanded={workspaceCache.committedChangesExpanded}
            isFileTreeLoading={workspaceCache.isFileTreeLoading}
            isLoadingMoreCommitHistory={
              workspaceCache.isLoadingMoreCommitHistory
            }
            isOpeningOriginalSession={isOpeningOriginalSession}
            isUncommittedChangesExpanded={
              workspaceCache.uncommittedChangesExpanded
            }
            linkedIssue={linkedIssue}
            loadMoreCommitHistoryErrorMessage={
              workspaceCache.loadMoreCommitHistoryErrorMessage
            }
            projectId={selectedSession.projectId}
            session={selectedSession}
            subagentContextKey={subagentContextKey}
            subagentOwnerLabel={subagentOwnerLabel}
            subagentOwnerStatus={subagentOwnerStatus}
            subagentOwnerTitle={subagentOwnerTitle}
            subagents={activeSubagents}
            teamMembers={teamMembers}
            variant="drawer"
            workspacePath={selectedSession.workspacePath}
            onActiveTabChange={workspaceCache.setSidePanelTab}
            onClose={handleClose}
            onDirectoryOpen={workspaceCache.loadDirectory}
            onFileTreeOpenFoldersChange={workspaceCache.setFileTreeOpenFolders}
            onLoadMoreCommitHistory={workspaceCache.loadMoreCommitHistory}
            onOpenChangedFile={workspaceCache.openChange}
            onOpenCommitChanges={workspaceCache.openCommitChanges}
            onOpenCommittedChangedFile={workspaceCache.openCommittedChange}
            onOpenFile={workspaceCache.openFile}
            onOpenIssue={onOpenIssue ?? NOOP_OPEN_ISSUE}
            onOpenMemberTab={onOpenMemberTab}
            onOpenOriginalSession={onOpenOriginalSession}
            onOpenSourceFile={(relativePath) => {
              workspaceCache.openFilePathForSession(
                selectedSession.sessionId,
                relativePath,
              );
            }}
            onOpenSubagentTab={onOpenSubagentTab}
            onPromoteToWorkflow={onPromoteToWorkflow}
            onToggleCommit={workspaceCache.toggleCommitExpanded}
            onToggleCommittedChangesExpanded={
              workspaceCache.toggleCommittedChangesExpanded
            }
            onToggleUncommittedChangesExpanded={
              workspaceCache.toggleUncommittedChangesExpanded
            }
          />
        </>
      ) : null}
      <ExecutionRightRail
        activeTab={resolvedIsOpen ? resolvedTab : null}
        changesCount={workspaceCache.changes.length}
        executionKind={executionKind}
        hasLinkedIssue={linkedIssue !== null}
        isOpen={resolvedIsOpen}
        subagents={activeSubagents}
        teamMembers={teamMembers}
        onSelectTab={handleSelectRailTab}
      />
    </>
  );
});
