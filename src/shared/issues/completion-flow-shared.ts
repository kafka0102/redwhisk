import i18n from "../i18n/i18n-instance";
import type { Locale } from "../i18n/messages";

/** dirty 工作区三选项。 */
export type DirtyWorkspaceOption = "auto_commit" | "skip" | "cancel";

export interface DirtyWorkspaceDialogState {
  issueId?: number | null;
  branchName: string | null;
  branchNameEditable: boolean;
}

export type DirtyWorkspaceDecisionResolver = (
  decision: DirtyWorkspaceOption,
  branchName: string | null,
) => void;

export interface WorktreeMergeDetail {
  message?: string | null;
  targetBranch?: string | null;
  workspaceBranch?: string | null;
  workspacePath?: string | null;
}

export interface WorktreeMergeConflictSessionDetail extends WorktreeMergeDetail {
  sessionId?: number | null;
  workflowRunId?: number | null;
}

export interface CompletionFlowBlockedResult {
  action: string;
  message: string;
  mergeBlockReason: string | null;
  targetBranch: string | null;
  workspaceBranch: string | null;
  workspacePath: string | null;
  sessionId: number | null;
  workflowRunId?: number | null;
}

export class CompletionCancelledError extends Error {
  constructor() {
    super("completion cancelled");
    this.name = "CompletionCancelledError";
  }
}

export class WorktreeMergeConflictError extends Error {
  constructor(readonly detail: WorktreeMergeConflictSessionDetail) {
    super("worktree merge conflict");
    this.name = "WorktreeMergeConflictError";
  }
}

/** 非 merge_conflict 的 blocked 终态，携带完整 flow 结果供 surface 适配。 */
export class CompletionFlowBlockedError<
  TResult extends CompletionFlowBlockedResult = CompletionFlowBlockedResult,
> extends Error {
  constructor(readonly result: TResult) {
    super(result.message);
    this.name = "CompletionFlowBlockedError";
  }
}

export function buildWorktreeMergeConflictPrompt(
  detail: WorktreeMergeDetail,
  locale: Locale,
): string {
  const targetBranch = detail.targetBranch || "target branch";
  const workspaceBranch = detail.workspaceBranch || "temporary issue branch";
  const workspacePath = detail.workspacePath || "current worktree";
  const t = i18n.getFixedT(locale);

  return [
    detail.message || t("issues.mergeConflictNeedsHandoff"),
    t("issues.mergeConflictResolvePrompt", { workspaceBranch, targetBranch }),
    t("issues.mergeConflictRelatedWorktree", { workspacePath }),
    t("issues.mergeConflictCompleteMerge"),
  ].join("\n");
}
