import { resolveRememberedInitialProfileId } from "../../../shared/agents/agent-launch-preference";
import {
  evictLruEntries,
  touchLruEntry,
} from "../../../shared/workspace/lru-map";
import type {
  StandaloneInitialAttachmentInput,
  StartStandaloneAgentSessionInput,
  WorkspaceMode,
} from "../agent-session-commands";
import type {
  LaunchAgentProfile,
  LaunchGitBranchListResult,
} from "./standalone-session-commands";

export interface StandaloneCreatePreferences {
  agentProfileId?: number;
  workspaceMode?: WorkspaceMode;
}

export interface ResolveStandaloneDraftInitialContextArgs {
  profiles: readonly LaunchAgentProfile[];
  branches: LaunchGitBranchListResult;
  rememberedAgentProfileId: number | null | undefined;
  projectPreference?: StandaloneCreatePreferences;
}

export interface StandaloneDraftInitialContext {
  initialProfileId: number | null;
  workspaceMode: WorkspaceMode;
  targetBranch: string;
}

export interface BuildStartStandaloneAgentSessionInputArgs {
  projectId: number;
  agentProfileId: number;
  workspaceMode: WorkspaceMode;
  targetBranch: string;
  worktreeSetupCommand?: string;
  modelId: string | null;
  shouldIncludeModel: boolean;
  initialAttachments?: readonly StandaloneInitialAttachmentInput[] | null;
  requestId?: string | null;
}

const MAX_STANDALONE_CREATE_PREFERENCES = 64;

const preferencesByProject = new Map<number, StandaloneCreatePreferences>();

function isMainlineBranch(branch: string): boolean {
  const normalized = branch.trim();
  return normalized === "main" || normalized === "master";
}

/** 主线分支默认 worktree，其余分支沿用记忆或当前分支。 */
export function resolveStandaloneInitialWorkspaceMode(
  currentBranch: string,
  remembered?: WorkspaceMode,
): WorkspaceMode {
  if (isMainlineBranch(currentBranch)) {
    return "worktree";
  }
  return remembered === "worktree" ? "worktree" : "current_branch";
}

/** 解析独立会话启动的目标基分支：已选分支优先，其次当前分支或首个本地分支。 */
export function resolveStandaloneTargetBranch(
  branches: LaunchGitBranchListResult,
  selectedBranch = "",
): string {
  return (
    selectedBranch ||
    branches.currentBranch.trim() ||
    branches.localBranches[0] ||
    ""
  );
}

/** 统一解析独立草稿 / 创建弹窗初始化的 Agent Profile、工作区模式与基分支。 */
export function resolveStandaloneDraftInitialContext({
  profiles,
  branches,
  rememberedAgentProfileId,
  projectPreference,
}: ResolveStandaloneDraftInitialContextArgs): StandaloneDraftInitialContext {
  return {
    initialProfileId: resolveRememberedInitialProfileId(
      profiles,
      rememberedAgentProfileId,
      projectPreference?.agentProfileId,
    ),
    workspaceMode: resolveStandaloneInitialWorkspaceMode(
      branches.currentBranch,
      projectPreference?.workspaceMode,
    ),
    targetBranch: resolveStandaloneTargetBranch(branches),
  };
}

/** 构造独立会话启动请求参数，统一处理 worktree 与模型覆盖字段边界。 */
export function buildStartStandaloneAgentSessionInput({
  projectId,
  agentProfileId,
  workspaceMode,
  targetBranch,
  worktreeSetupCommand,
  modelId,
  shouldIncludeModel,
  initialAttachments,
  requestId,
}: BuildStartStandaloneAgentSessionInputArgs): StartStandaloneAgentSessionInput {
  const trimmedSetup = worktreeSetupCommand?.trim() ?? "";
  const trimmedModel = modelId?.trim() ?? "";
  const trimmedRequestId = requestId?.trim() ?? "";
  return {
    projectId,
    agentProfileId,
    workspaceMode,
    ...(workspaceMode === "worktree" && targetBranch ? { targetBranch } : {}),
    ...(workspaceMode === "worktree" && trimmedSetup.length > 0
      ? { worktreeSetupCommand: trimmedSetup }
      : {}),
    ...(shouldIncludeModel && trimmedModel.length > 0
      ? { model: trimmedModel }
      : {}),
    ...(initialAttachments && initialAttachments.length > 0
      ? { initialAttachments: [...initialAttachments] }
      : {}),
    ...(trimmedRequestId.length > 0 ? { requestId: trimmedRequestId } : {}),
  };
}

export function getStandaloneCreatePreferences(
  projectId: number,
): StandaloneCreatePreferences | undefined {
  const preferences = preferencesByProject.get(projectId);
  if (preferences === undefined) {
    return undefined;
  }
  touchLruEntry(preferencesByProject, projectId, preferences);
  return preferences;
}

export function saveStandaloneCreatePreferences(
  projectId: number,
  preferences: StandaloneCreatePreferences,
): void {
  touchLruEntry(preferencesByProject, projectId, preferences);
  evictLruEntries(
    preferencesByProject,
    MAX_STANDALONE_CREATE_PREFERENCES,
    () => false,
  );
}

export function resetStandaloneCreatePreferencesForTests(): void {
  preferencesByProject.clear();
}
