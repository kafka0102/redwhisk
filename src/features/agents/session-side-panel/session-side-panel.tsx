import { X } from "lucide-react";
import { Suspense, lazy } from "react";

import { SessionChangesPanel } from "../session-workspace/session-changes-panel";
import { SessionIssuePanel } from "./session-issue-panel";
import { SessionSubagentPanel } from "./session-subagent-panel";
import {
  SessionTeamMembersPanel,
  type TeamMemberCardItem,
  type TeamMemberCardStatus,
} from "./session-team-members-panel";
import type { LinkedSessionIssue } from "../session-pane/agents-session-pane";
import type { AgentSessionListItem } from "../agent-session-commands";
import type { ExecutionKind } from "../single-window/execution-card-model";
import {
  shouldShowSubagentSidePanelTab,
  type SubagentDisplayItem,
} from "../message-stream/subagent-roster";
import { useI18n } from "../../../shared/i18n/i18n";
import type {
  WorkspaceChangeKind,
  WorkspaceCommitChangedFile,
  WorkspaceCommitRecord,
  WorkspaceChangedFile,
  WorkspaceFileTreeNode,
} from "../session-workspace/session-workspace-commands";
import {
  resolveEffectiveSidePanelTab,
  type SessionSidePanelTab,
} from "../session-workspace/session-workspace-types";
import type { MultiDiffViewMode } from "../../../shared/workspace/multi-diff-types";

const LazySessionFileTreePanel = lazy(async () => {
  const module = await import("../session-workspace/session-file-tree-panel");
  return { default: module.SessionFileTreePanel };
});

interface SessionSidePanelProps {
  activeTab: SessionSidePanelTab;
  changes: WorkspaceChangedFile[];
  /** 文件树装饰：文件路径 → kind（徽标 + 文件名着色）。 */
  changedFileKinds?: ReadonlyMap<string, WorkspaceChangeKind>;
  /** 文件树装饰：目录路径 → 聚合 kind（仅目录名着色）。 */
  directoryKinds?: ReadonlyMap<string, WorkspaceChangeKind>;
  changesErrorMessage: string | null;
  commitHistory: WorkspaceCommitRecord[];
  isCommitFromWorktree: boolean;
  // worktree 场景下解析出的分叉基分支名；非 worktree / 主分支 / 解析失败时为 null。
  // 透传给 SessionChangesPanel 渲染首条黄色提交右侧的黄色 base Tag。
  baseBranch?: string | null;
  commitHistoryErrorMessage: string | null;
  fileTree: WorkspaceFileTreeNode[];
  fileTreeErrorMessage: string | null;
  isChangesLoading: boolean;
  isCommitHistoryLoading: boolean;
  isFileTreeLoading: boolean;
  isCommittedChangesExpanded: boolean;
  isUncommittedChangesExpanded: boolean;
  expandedCommitHashes?: ReadonlySet<string>;
  onToggleCommit?: (hash: string) => void;
  fileTreeOpenFolders?: Record<string, boolean>;
  onFileTreeOpenFoldersChange?: (openFolders: Record<string, boolean>) => void;
  isOpeningOriginalSession?: boolean;
  linkedIssue: LinkedSessionIssue | null;
  session: AgentSessionListItem | null;
  onActiveTabChange: (tab: SessionSidePanelTab) => void;
  onOpenChangedFile: (file: WorkspaceChangedFile) => void;
  onOpenSourceFile?: (relativePath: string) => void;
  onOpenCommittedChangedFile: (
    commitHash: string,
    file: WorkspaceCommitChangedFile,
  ) => void;
  onOpenCommitChanges?: (
    commit: WorkspaceCommitRecord,
    mode: MultiDiffViewMode,
  ) => void;
  onOpenIssue: (issueId: number) => void;
  onOpenOriginalSession?: (session: AgentSessionListItem) => void;
  onOpenFile: (file: WorkspaceFileTreeNode) => void;
  onDirectoryOpen?: (directoryPath: string) => void;
  onToggleCommittedChangesExpanded: () => void;
  onToggleUncommittedChangesExpanded: () => void;
  hasMoreCommitHistory?: boolean;
  isLoadingMoreCommitHistory?: boolean;
  loadMoreCommitHistoryErrorMessage?: string | null;
  onLoadMoreCommitHistory?: () => void;
  projectId: number;
  workspacePath?: string | null;
  subagents?: readonly SubagentDisplayItem[];
  activeSubagentId?: string | null;
  subagentOwnerLabel?: string | null;
  subagentOwnerTitle?: string | null;
  subagentOwnerStatus?: TeamMemberCardStatus | null;
  subagentContextKey?: string | null;
  dragRegion?: boolean;
  variant?: "tabs" | "drawer";
  executionKind?: ExecutionKind;
  teamMembers?: readonly TeamMemberCardItem[];
  activeMemberSessionId?: number | null;
  onOpenSubagentTab?: (subagentId: string) => void;
  onOpenMemberTab?: (member: TeamMemberCardItem) => void;
  onPromoteToWorkflow?: () => void;
  onClose?: () => void;
}

function getOwnerStatusDotClass(status: TeamMemberCardStatus): string {
  if (status === "waiting_approval" || status === "failed") {
    return "exec-dot exec-dot--confirm";
  }
  if (status === "running") {
    return "exec-dot exec-dot--running";
  }
  if (status === "succeeded") {
    return "exec-dot exec-dot--done";
  }
  return "exec-dot exec-dot--stopped";
}

export function SessionSidePanel({
  activeTab,
  changes,
  changedFileKinds,
  directoryKinds,
  changesErrorMessage,
  commitHistory,
  isCommitFromWorktree,
  baseBranch,
  commitHistoryErrorMessage,
  fileTree,
  fileTreeErrorMessage,
  isChangesLoading,
  isCommitHistoryLoading,
  isFileTreeLoading,
  isCommittedChangesExpanded,
  isUncommittedChangesExpanded,
  expandedCommitHashes,
  onToggleCommit,
  fileTreeOpenFolders,
  onFileTreeOpenFoldersChange,
  isOpeningOriginalSession = false,
  linkedIssue,
  session,
  onActiveTabChange,
  onOpenChangedFile,
  onOpenSourceFile,
  onOpenCommittedChangedFile,
  onOpenCommitChanges,
  onOpenIssue,
  onOpenOriginalSession,
  onOpenFile,
  onDirectoryOpen,
  onToggleCommittedChangesExpanded,
  onToggleUncommittedChangesExpanded,
  hasMoreCommitHistory,
  isLoadingMoreCommitHistory,
  loadMoreCommitHistoryErrorMessage,
  onLoadMoreCommitHistory,
  projectId,
  workspacePath,
  subagents = [],
  activeSubagentId = null,
  subagentOwnerLabel = null,
  subagentOwnerTitle = null,
  subagentOwnerStatus = null,
  subagentContextKey = null,
  dragRegion = false,
  variant = "tabs",
  executionKind,
  teamMembers,
  activeMemberSessionId = null,
  onOpenSubagentTab,
  onOpenMemberTab,
  onPromoteToWorkflow,
  onClose,
}: SessionSidePanelProps) {
  const { messages, t } = useI18n();
  const hasMembersPanel =
    executionKind === "team" || (teamMembers?.length ?? 0) > 0;
  const hasSubagentsPanel = shouldShowSubagentSidePanelTab(subagents);
  const effectiveActiveTab = resolveEffectiveSidePanelTab(activeTab, {
    hasMembersPanel,
    hasSubagentsPanel,
  });
  const activeMembersCount = (teamMembers ?? []).filter(
    (member) =>
      member.status === "running" || member.status === "waiting_approval",
  ).length;
  const runningSubagentCount = subagents.filter(
    (item) => item.status === "running",
  ).length;
  const trimmedOwnerLabel = subagentOwnerLabel?.trim() || null;
  const trimmedOwnerTitle = subagentOwnerTitle?.trim() || null;
  const showSubagentOwnerChip =
    effectiveActiveTab === "subagent" && trimmedOwnerLabel !== null;

  const drawerTitle =
    effectiveActiveTab === "issue"
      ? linkedIssue
        ? t("agentsFeature.railIssueInfo")
        : t("agentsFeature.railExecutionInfo")
      : effectiveActiveTab === "files"
        ? t("agentsFeature.railFiles")
        : effectiveActiveTab === "changes"
          ? t("agentsFeature.railChanges")
          : effectiveActiveTab === "members"
            ? t("agentsFeature.railTeamMembers")
            : t("agentsFeature.railSubagents");

  return (
    <aside
      className={`session-side-panel${
        variant === "drawer" ? " session-side-panel--drawer" : ""
      }`}
      aria-label={messages.agentsFeature.sessionSidePanel}
    >
      {variant === "drawer" ? (
        <div
          className="exec-right-drawer__head"
          data-tauri-drag-region={dragRegion ? "deep" : undefined}
        >
          <div className="exec-right-drawer__head-main">
            <strong className="exec-right-drawer__title">{drawerTitle}</strong>
            {showSubagentOwnerChip ? (
              <span
                className="exec-right-drawer__agent-chip"
                title={trimmedOwnerTitle ?? trimmedOwnerLabel}
              >
                {subagentOwnerStatus != null ? (
                  <span
                    aria-hidden="true"
                    className={getOwnerStatusDotClass(subagentOwnerStatus)}
                  />
                ) : null}
                <span className="exec-right-drawer__agent-chip__name">
                  {trimmedOwnerLabel}
                </span>
              </span>
            ) : null}
          </div>
          <button
            aria-label={t("agentsFeature.drawerClose")}
            className="exec-right-drawer__close"
            title={t("agentsFeature.drawerClose")}
            type="button"
            onClick={onClose}
          >
            <X aria-hidden="true" size={14} strokeWidth={1.8} />
          </button>
        </div>
      ) : (
        <div
          className="session-side-panel__tabs"
          role="tablist"
          data-tauri-drag-region={dragRegion ? "deep" : undefined}
        >
          <button
            aria-selected={effectiveActiveTab === "issue"}
            className="session-side-panel__tab"
            role="tab"
            type="button"
            onClick={() => onActiveTabChange("issue")}
          >
            {linkedIssue
              ? messages.agentsFeature.issueTab
              : t("agentsFeature.sidePanelSessionTab")}
          </button>
          <button
            aria-selected={effectiveActiveTab === "changes"}
            className="session-side-panel__tab"
            role="tab"
            type="button"
            onClick={() => onActiveTabChange("changes")}
          >
            {messages.agentsFeature.changes}
          </button>
          <button
            aria-selected={effectiveActiveTab === "files"}
            className="session-side-panel__tab"
            role="tab"
            type="button"
            onClick={() => onActiveTabChange("files")}
          >
            {messages.agentsFeature.files}
          </button>
          {hasMembersPanel ? (
            <button
              aria-selected={effectiveActiveTab === "members"}
              className="session-side-panel__tab"
              role="tab"
              type="button"
              onClick={() => onActiveTabChange("members")}
            >
              <span>{t("agentsFeature.railTeamMembers")}</span>
              {activeMembersCount > 0 ? (
                <span className="session-side-panel__tab-badge">
                  {activeMembersCount}
                </span>
              ) : null}
            </button>
          ) : null}
          {hasSubagentsPanel ? (
            <button
              aria-selected={effectiveActiveTab === "subagent"}
              className="session-side-panel__tab"
              role="tab"
              type="button"
              onClick={() => onActiveTabChange("subagent")}
            >
              <span>{t("agentsFeature.subagentTab")}</span>
              {runningSubagentCount > 0 ? (
                <span className="session-side-panel__tab-badge">
                  {runningSubagentCount}
                </span>
              ) : null}
            </button>
          ) : null}
        </div>
      )}
      <div className="session-side-panel__content" role="tabpanel">
        {effectiveActiveTab === "issue" ? (
          <SessionIssuePanel
            issueId={linkedIssue?.issueId ?? null}
            issueTitle={linkedIssue?.issueTitle ?? null}
            projectId={projectId}
            session={session}
            isOpeningOriginalSession={isOpeningOriginalSession}
            onOpenIssue={onOpenIssue}
            onOpenOriginalSession={onOpenOriginalSession}
            onPromoteToWorkflow={onPromoteToWorkflow}
          />
        ) : effectiveActiveTab === "changes" ? (
          <SessionChangesPanel
            changes={changes}
            commitHistory={commitHistory}
            isWorktree={isCommitFromWorktree}
            baseBranch={baseBranch}
            commitHistoryErrorMessage={commitHistoryErrorMessage}
            errorMessage={changesErrorMessage}
            isCommitHistoryLoading={isCommitHistoryLoading}
            isLoading={isChangesLoading}
            isUncommittedExpanded={isUncommittedChangesExpanded}
            isCommittedExpanded={isCommittedChangesExpanded}
            expandedCommitHashes={expandedCommitHashes}
            onToggleCommit={onToggleCommit}
            onToggleUncommittedExpanded={onToggleUncommittedChangesExpanded}
            onToggleCommittedExpanded={onToggleCommittedChangesExpanded}
            onOpenChangedFile={onOpenChangedFile}
            onOpenSourceFile={onOpenSourceFile}
            onOpenCommittedChangedFile={onOpenCommittedChangedFile}
            onOpenCommitChanges={onOpenCommitChanges}
            workspaceInput={{
              projectId,
              sessionId: session?.sessionId ?? null,
              workspacePath: workspacePath ?? null,
            }}
            hasMoreCommitHistory={hasMoreCommitHistory}
            isLoadingMoreCommitHistory={isLoadingMoreCommitHistory}
            loadMoreCommitHistoryErrorMessage={
              loadMoreCommitHistoryErrorMessage
            }
            onLoadMoreCommitHistory={onLoadMoreCommitHistory}
          />
        ) : effectiveActiveTab === "members" ? (
          <SessionTeamMembersPanel
            activeMemberSessionId={activeMemberSessionId}
            teamMembers={teamMembers ?? []}
            onOpenMemberTab={onOpenMemberTab}
          />
        ) : effectiveActiveTab === "subagent" ? (
          <SessionSubagentPanel
            key={subagentContextKey ?? session?.sessionId ?? "none"}
            activeSubagentId={activeSubagentId}
            subagents={subagents}
            onOpenSubagentTab={onOpenSubagentTab}
          />
        ) : (
          <Suspense fallback={null}>
            <LazySessionFileTreePanel
              key={session?.sessionId ?? "none"}
              changedFileKinds={changedFileKinds}
              directoryKinds={directoryKinds}
              errorMessage={fileTreeErrorMessage}
              fileTree={fileTree}
              initialOpenState={fileTreeOpenFolders}
              isLoading={isFileTreeLoading}
              onDirectoryOpen={onDirectoryOpen}
              onOpenFile={onOpenFile}
              onOpenStateChange={onFileTreeOpenFoldersChange}
              workspacePath={workspacePath}
            />
          </Suspense>
        )}
      </div>
    </aside>
  );
}
