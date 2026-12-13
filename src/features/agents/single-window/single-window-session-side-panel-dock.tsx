import type { KeyboardEvent, MouseEvent, ReactElement } from "react";

import type { AgentSessionListItem } from "../agent-session-commands";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import type { LinkedSessionIssue } from "../session-pane/agents-session-pane";
import { SessionSidePanel } from "../session-side-panel/session-side-panel";
import type { SessionSidePanelTab } from "../session-workspace/session-workspace-types";
import type { useSessionWorkspaceCache } from "../session-workspace/use-session-workspace-cache";
import {
  SESSION_SIDE_PANEL_MAX_WIDTH,
  SESSION_SIDE_PANEL_MIN_WIDTH,
} from "../use-splitter-drag";

type WorkspaceCacheResult = ReturnType<typeof useSessionWorkspaceCache>;

export interface SingleWindowSessionSidePanelDockProps {
  isOpen: boolean;
  resizeAriaLabel: string;
  sidePanelWidth: number;
  effectiveSidePanelTab: SessionSidePanelTab;
  activeSubagentId: string | null;
  activeSubagents: SubagentDisplayItem[];
  isOpeningOriginalSession: boolean;
  linkedIssue: LinkedSessionIssue | null;
  selectedSession: AgentSessionListItem;
  workspaceCache: WorkspaceCacheResult;
  onSplitterMouseDown: (event: MouseEvent<HTMLDivElement>) => void;
  onSplitterKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onOpenIssue?: (issueId: number) => void;
  onOpenSubagentTab: (subagentId: string) => void;
  onOpenOriginalSession: (session: AgentSessionListItem) => void;
}

const NOOP_OPEN_ISSUE = () => {};

/**
 * 单窗口会话右侧抽屉与拖拽分隔条宿主，收口右侧边栏渲染边界。
 */
export function SingleWindowSessionSidePanelDock({
  isOpen,
  resizeAriaLabel,
  sidePanelWidth,
  effectiveSidePanelTab,
  activeSubagentId,
  activeSubagents,
  isOpeningOriginalSession,
  linkedIssue,
  selectedSession,
  workspaceCache,
  onSplitterMouseDown,
  onSplitterKeyDown,
  onOpenIssue,
  onOpenSubagentTab,
  onOpenOriginalSession,
}: SingleWindowSessionSidePanelDockProps): ReactElement | null {
  if (!isOpen) {
    return null;
  }

  return (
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
        activeSubagentId={activeSubagentId}
        activeTab={effectiveSidePanelTab}
        baseBranch={workspaceCache.baseBranch}
        changedFileKinds={workspaceCache.changedFileKinds}
        changes={workspaceCache.changes}
        changesErrorMessage={workspaceCache.changesErrorMessage}
        commitHistory={workspaceCache.commitHistory}
        commitHistoryErrorMessage={workspaceCache.commitHistoryErrorMessage}
        directoryKinds={workspaceCache.directoryKinds}
        dragRegion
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
        isLoadingMoreCommitHistory={workspaceCache.isLoadingMoreCommitHistory}
        isOpeningOriginalSession={isOpeningOriginalSession}
        isUncommittedChangesExpanded={workspaceCache.uncommittedChangesExpanded}
        linkedIssue={linkedIssue}
        loadMoreCommitHistoryErrorMessage={
          workspaceCache.loadMoreCommitHistoryErrorMessage
        }
        projectId={selectedSession.projectId}
        session={selectedSession}
        subagents={activeSubagents}
        workspacePath={selectedSession.workspacePath}
        onActiveTabChange={workspaceCache.setSidePanelTab}
        onDirectoryOpen={workspaceCache.loadDirectory}
        onFileTreeOpenFoldersChange={workspaceCache.setFileTreeOpenFolders}
        onLoadMoreCommitHistory={workspaceCache.loadMoreCommitHistory}
        onOpenChangedFile={workspaceCache.openChange}
        onOpenCommitChanges={workspaceCache.openCommitChanges}
        onOpenCommittedChangedFile={workspaceCache.openCommittedChange}
        onOpenFile={workspaceCache.openFile}
        onOpenIssue={onOpenIssue ?? NOOP_OPEN_ISSUE}
        onOpenOriginalSession={onOpenOriginalSession}
        onOpenSourceFile={(relativePath) => {
          workspaceCache.openFilePathForSession(
            selectedSession.sessionId,
            relativePath,
          );
        }}
        onOpenSubagentTab={onOpenSubagentTab}
        onToggleCommit={workspaceCache.toggleCommitExpanded}
        onToggleCommittedChangesExpanded={
          workspaceCache.toggleCommittedChangesExpanded
        }
        onToggleUncommittedChangesExpanded={
          workspaceCache.toggleUncommittedChangesExpanded
        }
      />
    </>
  );
}
