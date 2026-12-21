import type { AgentSkillListResponse } from "../../../shared/agent-skills/agent-skill-commands";
import type { ListAgentSlashCommandsResponse } from "../agent-slash-commands";
import type {
  AgentModel,
  SaveAgentAttachmentResult,
} from "../agent-stream-types";
import type {
  LaunchAgentProfile,
  LaunchGitBranchListResult,
} from "../session-create/standalone-session-commands";
import type { SingleWindowDraftProject } from "./single-window-draft-view";

export const DEMO_PROJECT: SingleWindowDraftProject = {
  id: 42,
  name: "RedWhisk",
  path: "/tmp/redwhisk",
  worktreeSetupCommand: "pnpm install",
};

export const CODEX_JSON_PROFILE: LaunchAgentProfile = {
  id: 101,
  name: "Codex",
  agentType: "codex",
  scope: "global",
  projectId: null,
  displayMode: "json",
  enabled: true,
  displayOrder: 0,
};

export const OPENCODE_TUI_PROFILE: LaunchAgentProfile = {
  id: 102,
  name: "OpenCode",
  agentType: "opencode",
  scope: "project",
  projectId: 42,
  displayMode: "tui",
  enabled: true,
  displayOrder: 1,
};

export const DEFAULT_BRANCH_LIST: LaunchGitBranchListResult = {
  currentBranch: "main",
  localBranches: ["main", "develop"],
};

export const EMPTY_AGENT_SKILLS_RESULT: AgentSkillListResponse = {
  skills: [],
  globalStatus: "ready",
  projectStatus: "ready",
  lastError: null,
};

export const PENDING_SLASH_COMMANDS_RESULT: ListAgentSlashCommandsResponse = {
  commands: [],
  availability: "pending_connection",
};

interface DraftModelSeed {
  modelId: string;
  wireModel?: string;
  displayName?: string;
  isDefault?: boolean;
  costTier?: "free" | "paid";
}

export function makeModelsResult(models: DraftModelSeed[]): {
  models: AgentModel[];
  isReadOnly: boolean;
  capabilities: {
    modelTypeLabel: string;
    canShowModel: boolean;
    supportsModelSwitching: boolean;
    supportsReasoningEffort: boolean;
    supportsModes: boolean;
    supportsTuiResume: boolean;
  };
} {
  return {
    models: models.map((item) => ({
      modelId: item.modelId,
      ...(item.wireModel !== undefined ? { wireModel: item.wireModel } : {}),
      ...(item.displayName !== undefined
        ? { displayName: item.displayName }
        : {}),
      isDefault: item.isDefault ?? false,
      costTier: item.costTier,
      supportedReasoningEfforts: [],
    })),
    isReadOnly: false,
    capabilities: {
      modelTypeLabel: "Model",
      canShowModel: true,
      supportsModelSwitching: true,
      supportsReasoningEffort: true,
      supportsModes: true,
      supportsTuiResume: true,
    },
  };
}

export function resolveDefaultModelsForProfile({
  agentProfileId,
}: {
  agentProfileId: number;
}): ReturnType<typeof makeModelsResult> {
  if (agentProfileId === OPENCODE_TUI_PROFILE.id) {
    return makeModelsResult([
      { modelId: "free-model", isDefault: true, costTier: "free" },
      { modelId: "paid-model", isDefault: false, costTier: "paid" },
    ]);
  }
  return makeModelsResult([
    { modelId: "gpt-5.3-codex", isDefault: true },
    { modelId: "gpt-5.2-codex", isDefault: false },
  ]);
}

export function buildSavedAttachmentResult({
  sessionId,
  displayName,
}: {
  sessionId: number;
  displayName: string;
}): SaveAgentAttachmentResult {
  return {
    path: `/data/agent-attachments/${sessionId}/${displayName}`,
    displayName,
    kind: displayName.endsWith(".png") ? "image" : "generic",
  };
}
