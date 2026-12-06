import { Cloud, GitBranch } from "lucide-react";
import { useCallback, useState } from "react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "../../components/ui/context-menu";
import { copyTextToClipboard } from "../commands/copy-text-to-clipboard";
import { useI18n } from "../i18n/i18n";
import { toast } from "../toast";
import type { MultiDiffViewMode } from "./multi-diff-types";
import { openCommitOnGithub } from "./open-commit-on-github";
import type { WorkspaceGithubRemote } from "./workspace-commands";
import type {
  WorkspaceChangedFile,
  WorkspaceCommitChangedFile,
  WorkspaceCommitRecord,
} from "./workspace-commands";
import {
  getChangeKindStatusClassName,
  getChangeKindStatusLabel,
} from "./workspace-change-status";
import {
  getCommitFileStatusClassName,
  renderCommitFileStatusIcon,
} from "./workspace-commit-file-status";
import {
  WorkspacePathContextMenu,
  type WorkspacePathContextMenuTarget,
} from "./workspace-path-context-menu";

interface CommitContextMenuState {
  commit: WorkspaceCommitRecord;
  x: number;
  y: number;
}

interface CommittedChangesTimelineProps {
  commits: WorkspaceCommitRecord[];
  errorMessage: string | null;
  expandedCommitHashes: ReadonlySet<string>;
  isWorktree: boolean;
  isLoading: boolean;
  // worktree 场景下解析出的分叉基分支名；非 worktree / 主分支 / 解析失败时为 null。
  // 由父层从 getProjectWorktreeCommitHistory 响应透传，用于首条黄色提交右侧渲染
  // 黄色 base Tag（spec F3/F5）。
  baseBranch?: string | null;
  onOpenCommittedChangedFile: (
    commitHash: string,
    file: WorkspaceCommitChangedFile,
  ) => void;
  onOpenSourceFile?: (relativePath: string) => void;
  /** 提交上下文菜单「打开变更详情」/「打开变更摘要」；按模式进入提交级多文件视图。 */
  onOpenCommitChanges?: (
    commit: WorkspaceCommitRecord,
    mode: MultiDiffViewMode,
  ) => void;
  /** 可解析的 github.com remote；有值时显示「在 GitHub 上打开」，与 isPushed 无关。 */
  githubRemote?: WorkspaceGithubRemote | null;
  onToggleCommit: (hash: string) => void;
  // worktree / 代码根的绝对路径，用于已提交文件行复制绝对路径；为空时隐藏该项。
  workspacePath?: string | null;
}

export function CommittedChangesTimeline({
  commits,
  errorMessage,
  expandedCommitHashes,
  isWorktree,
  isLoading,
  baseBranch,
  onOpenCommittedChangedFile,
  onOpenSourceFile,
  onOpenCommitChanges,
  githubRemote = null,
  onToggleCommit,
  workspacePath,
}: CommittedChangesTimelineProps) {
  const { messages, t } = useI18n();
  const [menu, setMenu] = useState<CommitContextMenuState | null>(null);

  const handleCopy = useCallback(
    async (text: string) => {
      if (await copyTextToClipboard(text)) {
        toast.success(messages.agentsFeature.copiedToClipboard);
      }
      // 剪贴板写入失败时静默忽略，与文件树 / terminal 既有处理一致。
    },
    [messages.agentsFeature.copiedToClipboard],
  );

  const handleOpenCommitChanges = useCallback(
    (commit: WorkspaceCommitRecord, mode: MultiDiffViewMode) => {
      onOpenCommitChanges?.(commit, mode);
      // 「打开变更详情」/「打开变更摘要」顺带展开；已展开则保持，避免 toggle 收起。
      if (!expandedCommitHashes.has(commit.hash)) {
        onToggleCommit(commit.hash);
      }
    },
    [expandedCommitHashes, onOpenCommitChanges, onToggleCommit],
  );

  const handleOpenOnGithub = useCallback(
    async (commit: WorkspaceCommitRecord) => {
      if (!githubRemote) {
        return;
      }
      const outcome = await openCommitOnGithub({
        owner: githubRemote.owner,
        repo: githubRemote.repo,
        commitHash: commit.hash,
      });
      if (outcome === "not_found") {
        toast.error(messages.agentsFeature.commitNotFoundOnGithub);
        return;
      }
      if (outcome === "network_error" || outcome === "open_failed") {
        toast.error(messages.agentsFeature.openCommitOnGithubNetworkError);
      }
    },
    [
      githubRemote,
      messages.agentsFeature.commitNotFoundOnGithub,
      messages.agentsFeature.openCommitOnGithubNetworkError,
    ],
  );

  if (commits.length === 0) {
    if (errorMessage) {
      return <p className="session-side-panel__empty">{errorMessage}</p>;
    }
    return (
      <p className="session-side-panel__empty">
        {isLoading
          ? messages.agentsFeature.loadingChanges
          : messages.agentsFeature.noCommittedChanges}
      </p>
    );
  }

  const firstPushedIndex = commits.findIndex(
    (commit) => commit.isPushed && commit.pushedTo,
  );
  // base Tag 落在 worktree 模式下首条黄色提交（fork point / merge-base）。仅在
  // baseBranch 提供时计算，否则保持 -1 完全不影响 pushed Tag 现状（spec F3）。
  const firstBaseTagIndex = baseBranch
    ? commits.findIndex((commit) => !commit.isCreatedInWorktree)
    : -1;
  const showBaseTagAt = firstBaseTagIndex >= 0 ? firstBaseTagIndex : -1;
  // F4 共存：当首条黄色提交同时是首条已 push 提交时，base Tag 占右侧位，pushed Tag
  // 顺延到其后首个已 push 提交；不同 commit 时各自显示；无 baseBranch 时不变。
  let pushedTagIndex = firstPushedIndex;
  if (showBaseTagAt >= 0 && showBaseTagAt === firstPushedIndex) {
    pushedTagIndex = commits.findIndex(
      (commit, i) => i > showBaseTagAt && commit.isPushed && commit.pushedTo,
    );
  }

  return (
    <>
      {errorMessage ? (
        <p className="session-side-panel__empty">{errorMessage}</p>
      ) : null}
      <ol
        aria-label={messages.agentsFeature.committedTimeline}
        className="session-commit-timeline"
      >
        {commits.map((commit, index) => {
          const isExpanded = expandedCommitHashes.has(commit.hash);
          const showBaseTag = index === showBaseTagAt;
          const showPushedTag = index === pushedTagIndex;
          return (
            <li className="session-commit-timeline__item" key={commit.hash}>
              <span
                className="session-commit-timeline__rail"
                aria-hidden="true"
              >
                <span
                  className={`session-commit-timeline__dot${getCommitTimelineDotModifier(commit, isWorktree)}`}
                />
              </span>
              <button
                aria-expanded={isExpanded}
                className="session-commit-row"
                type="button"
                onClick={() => onToggleCommit(commit.hash)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setMenu({
                    commit,
                    x: event.clientX,
                    y: event.clientY,
                  });
                }}
              >
                <span className="session-commit-row__content">
                  <span className="session-commit-row__message">
                    {commit.message || commit.shortHash}
                  </span>
                  <span className="session-commit-row__author">
                    {commit.authorName}
                  </span>
                </span>
                {showBaseTag && baseBranch ? (
                  <span
                    aria-label={messages.agentsFeature.baseBranchTag}
                    className="session-commit-row__base-tag"
                    title={messages.agentsFeature.baseBranchTag}
                  >
                    <GitBranch aria-hidden="true" size={11} strokeWidth={1.8} />
                    <span>{baseBranch}</span>
                  </span>
                ) : null}
                {showPushedTag ? (
                  <span
                    aria-label={messages.agentsFeature.pushedToRemote}
                    className="session-commit-row__remote-tag"
                    title={messages.agentsFeature.pushedToRemote}
                  >
                    <Cloud aria-hidden="true" size={11} strokeWidth={1.8} />
                    <span>{commit.pushedTo}</span>
                  </span>
                ) : null}
              </button>
              {isExpanded ? (
                <ul className="session-commit-files">
                  {commit.files.map((file) => (
                    <CommittedFileRow
                      commitHash={commit.hash}
                      file={file}
                      key={`${commit.hash}:${file.status}:${file.filePath}:${file.oldPath ?? ""}`}
                      onOpenCommittedChangedFile={onOpenCommittedChangedFile}
                      onOpenSourceFile={onOpenSourceFile}
                      workspacePath={workspacePath}
                    />
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ol>
      <ContextMenu
        open={menu !== null}
        onOpenChange={(open) => {
          if (!open) {
            setMenu(null);
          }
        }}
      >
        <ContextMenuContent anchor={menu ? { x: menu.x, y: menu.y } : null}>
          <ContextMenuItem
            onClick={() => {
              if (menu) {
                handleOpenCommitChanges(menu.commit, "details");
              }
            }}
          >
            {t("agentsFeature.openCommitDetails")}
          </ContextMenuItem>
          <ContextMenuItem
            onClick={() => {
              if (menu) {
                handleOpenCommitChanges(menu.commit, "summary");
              }
            }}
          >
            {t("agentsFeature.openCommitSummary")}
          </ContextMenuItem>
          {githubRemote ? (
            <ContextMenuItem
              onClick={() => {
                if (menu) {
                  void handleOpenOnGithub(menu.commit);
                }
              }}
            >
              {messages.agentsFeature.openCommitOnGithub}
            </ContextMenuItem>
          ) : null}
          {githubRemote ? <ContextMenuSeparator /> : null}
          <ContextMenuItem
            onClick={() => {
              if (menu) {
                void handleCopy(menu.commit.hash);
              }
            }}
          >
            {messages.agentsFeature.copyCommitId}
          </ContextMenuItem>
          <ContextMenuItem
            onClick={() => {
              if (menu) {
                void handleCopy(menu.commit.message);
              }
            }}
          >
            {messages.agentsFeature.copyCommitMessage}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    </>
  );
}

// timeline 圆点着色修饰类：worktree 场景按是否当前 worktree 创建区分蓝/橘黄；
// 非 worktree 场景按是否已 push 到远端区分紫/蓝。
function getCommitTimelineDotModifier(
  commit: WorkspaceCommitRecord,
  isWorktree: boolean,
): string {
  if (isWorktree) {
    return commit.isCreatedInWorktree
      ? ""
      : " session-commit-timeline__dot--other-worktree";
  }
  return commit.isPushed ? " session-commit-timeline__dot--pushed" : "";
}

interface CommittedFileRowProps {
  commitHash: string;
  file: WorkspaceCommitChangedFile;
  onOpenCommittedChangedFile: (
    commitHash: string,
    file: WorkspaceCommitChangedFile,
  ) => void;
  onOpenSourceFile?: (relativePath: string) => void;
  workspacePath?: string | null;
}

function CommittedFileRow({
  commitHash,
  file,
  onOpenCommittedChangedFile,
  onOpenSourceFile,
  workspacePath,
}: CommittedFileRowProps) {
  const [isTooltipVisible, setIsTooltipVisible] = useState(false);
  const [pathMenu, setPathMenu] =
    useState<WorkspacePathContextMenuTarget | null>(null);
  const parentPath = getParentPath(file.filePath);
  return (
    <li>
      <button
        aria-label={`${file.fileName} ${parentPath} ${file.status}`}
        className="session-commit-file"
        type="button"
        onBlur={() => setIsTooltipVisible(false)}
        onClick={() => onOpenCommittedChangedFile(commitHash, file)}
        onContextMenu={(event) => {
          event.preventDefault();
          setPathMenu({
            displayName: file.fileName,
            relativePath: file.filePath,
            x: event.clientX,
            y: event.clientY,
          });
        }}
        onFocus={() => setIsTooltipVisible(true)}
        onMouseEnter={() => setIsTooltipVisible(true)}
        onMouseLeave={() => setIsTooltipVisible(false)}
      >
        {renderCommitFileStatusIcon(file.status)}
        <span className="session-commit-file__identity">
          <span className="session-commit-file__name">{file.fileName}</span>
          {parentPath ? (
            <span className="session-commit-file__path">{parentPath}</span>
          ) : null}
        </span>
        <span
          className={`session-commit-file__status ${getCommitFileStatusClassName(file.status)}`}
        >
          {file.status}
        </span>
        {isTooltipVisible ? (
          <span className="session-commit-file__tooltip" role="tooltip">
            {file.filePath}
          </span>
        ) : null}
      </button>
      <WorkspacePathContextMenu
        target={pathMenu}
        workspacePath={workspacePath}
        onOpenSourceFile={
          canOpenChangedSourceFile(file, workspacePath)
            ? onOpenSourceFile
            : undefined
        }
        onClose={() => setPathMenu(null)}
      />
    </li>
  );
}

interface ChangedFileRowProps {
  file: WorkspaceChangedFile;
  onOpenChangedFile: (file: WorkspaceChangedFile) => void;
  onOpenSourceFile?: (relativePath: string) => void;
  workspacePath?: string | null;
}

export function ChangedFileRow({
  file,
  onOpenChangedFile,
  onOpenSourceFile,
  workspacePath,
}: ChangedFileRowProps) {
  const [isTooltipVisible, setIsTooltipVisible] = useState(false);
  const [pathMenu, setPathMenu] =
    useState<WorkspacePathContextMenuTarget | null>(null);
  const kindStatus = getChangeKindStatusLabel(file.kind);
  const kindStatusClassName = getChangeKindStatusClassName(file.kind);

  return (
    <>
      <button
        className={`session-change-row${file.kind === "deleted" ? " session-change-row--deleted" : ""}`}
        type="button"
        onBlur={() => setIsTooltipVisible(false)}
        onClick={() => onOpenChangedFile(file)}
        onContextMenu={(event) => {
          event.preventDefault();
          setPathMenu({
            displayName: file.fileName,
            relativePath: file.filePath,
            x: event.clientX,
            y: event.clientY,
          });
        }}
        onFocus={() => setIsTooltipVisible(true)}
        onMouseEnter={() => setIsTooltipVisible(true)}
        onMouseLeave={() => setIsTooltipVisible(false)}
      >
        <span className="session-change-row__name">
          <span>{file.fileName}</span>
          <span className="session-change-row__path">
            {getParentPath(file.filePath)}
          </span>
        </span>
        <span className="session-change-row__actions">
          <span className="session-change-row__stats">
            <span className="session-change-row__added">{`+${file.additions}`}</span>
            <span className="session-change-row__deleted">{`-${file.deletions}`}</span>
          </span>
          <span
            className={`session-change-row__status session-commit-file__status ${kindStatusClassName}`}
          >
            {kindStatus}
          </span>
        </span>
        {isTooltipVisible ? (
          <span className="session-change-row__tooltip" role="tooltip">
            {file.filePath}
          </span>
        ) : null}
      </button>
      <WorkspacePathContextMenu
        target={pathMenu}
        workspacePath={workspacePath}
        onOpenSourceFile={
          canOpenChangedSourceFile(file, workspacePath)
            ? onOpenSourceFile
            : undefined
        }
        onClose={() => setPathMenu(null)}
      />
    </>
  );
}

function getParentPath(filePath: string): string {
  const lastSlashIndex = filePath.lastIndexOf("/");
  return lastSlashIndex >= 0 ? filePath.slice(0, lastSlashIndex) : "";
}

function canOpenChangedSourceFile(
  file: {
    kind: string;
    status: string;
  },
  workspacePath: string | null | undefined,
): boolean {
  return (
    Boolean(workspacePath) && file.kind !== "deleted" && file.status !== "D"
  );
}
