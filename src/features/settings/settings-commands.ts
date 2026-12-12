import { invokeCommand } from "../../shared/commands/command-client";
import type { AgentSkillScope } from "../../shared/agent-skills/agent-skill-commands";
import type {
  SavedAgentSkillPath,
  SavedAgentSkillRecord,
  SkillSourceKind,
} from "../../shared/agent-skills/managed-skill-commands";

// AgentType 统一定义在中性共享模块，避免多处定义冲突与 cross-feature 类型依赖。
// 后端 AgentType 枚举（Codex/Claude）序列化为 "codex"/"claude"；
// "claude_code" 为前端 UI 别名（agent-visuals 视作 Claude）。
export type { AgentType } from "../../shared/agents/agent-type";

export {
  deleteAgentProfile,
  detectCodexCommand,
  listAgentProfiles,
  previewAgentCommandArgs,
  saveAgentDisplayOrder,
  saveAgentProfile,
  testAgentCommand,
  type AgentCommandCheckResult,
  type AgentDisplayMode,
  type AgentProfileListResponse,
  type AgentProfileRecord,
  type AgentScope,
  type DeleteAgentProfileInput,
  type ListAgentProfilesInput,
  type PreviewAgentCommandArgsInput,
  type SaveAgentDisplayOrderInput,
  type SaveAgentProfileInput,
  type TestAgentCommandInput,
} from "../../shared/commands/agent-profile-commands";

export {
  listAgentSkills,
  reconcileSavedAgentSkills,
  refreshAgentSkills,
  type AgentSkillListResponse,
  type AgentSkillRecord,
  type AgentSkillRefreshStatus,
  type AgentSkillScope,
  type ListAgentSkillsInput,
  type ReconcileSavedAgentSkillsInput,
  type RefreshAgentSkillsInput,
  type RefreshAgentSkillsResult,
} from "../../shared/agent-skills/agent-skill-commands";
export {
  isGlobalLabelOverridden,
  listProjectLabels,
  type ListProjectLabelsInput,
  type ProjectLabelListResponse,
  type ProjectLabelRecord,
  type ProjectLabelScope,
} from "../../shared/commands/label-commands";
export {
  listSavedAgentSkills,
  type ListSavedAgentSkillsInput,
  type SavedAgentSkillListResponse,
} from "../../shared/agent-skills/managed-skill-commands";

export interface SaveSavedAgentSkillInput {
  id?: number;
  name: string;
  scope: AgentSkillScope;
  projectId?: number | null;
  skillPaths: SavedAgentSkillPath[];
}

export interface DeleteSavedAgentSkillInput {
  id: number;
}

export type { SavedAgentSkillPath, SavedAgentSkillRecord, SkillSourceKind };

export {
  USER_PROFILE_CHANGED_EVENT,
  getUserProfile,
  updateUserProfile,
  type UpdateUserProfileInput,
  type UserProfileChangedEvent,
  type UserProfileRecord,
} from "../../shared/commands/user-profile-commands";

export function saveSavedAgentSkill(
  input: SaveSavedAgentSkillInput,
): Promise<SavedAgentSkillRecord> {
  return invokeCommand("save_saved_agent_skill", {
    input,
  });
}

export function deleteSavedAgentSkill(
  input: DeleteSavedAgentSkillInput,
): Promise<void> {
  return invokeCommand("delete_saved_agent_skill", {
    input,
  });
}
