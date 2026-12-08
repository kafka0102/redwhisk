import { getLastUsedAgentLaunch } from "../commands/agent-launch-preference-commands";
import { invokeCommand } from "../commands/command-client";
import {
  resolveInitialAgentModelSelection,
  resolveRememberedInitialProfileId,
  type AgentLaunchModelCandidate,
} from "./agent-launch-preference";
import { isAgentProfileTypeVisible } from "./agent-profile-visibility";
import type { AgentType } from "./agent-type";

export interface AutoLaunchStandaloneSessionInput {
  projectId: number;
  initialPrompt: string;
  workspaceMode?: "current_branch" | "worktree";
}

export type AutoLaunchStandaloneSessionResult =
  | { status: "launched"; sessionId: number }
  | { status: "no_enabled_agent" };

interface AutoLaunchAgentProfile {
  id: number;
  name: string;
  agentType: AgentType;
  scope: "project" | "global";
  projectId: number | null;
  displayMode: "json" | "tui";
  enabled: boolean;
  displayOrder: number;
}

interface ListAgentProfilesResponse {
  profiles: AutoLaunchAgentProfile[];
}

interface ListAgentProfileModelsResponse {
  models: AgentLaunchModelCandidate[];
}

interface StartStandaloneSessionResponse {
  sessionId: number;
}

/**
 * 使用全局最近使用的 Agent 与模型（不可用时按 displayOrder 回退首个可见已启用 Profile）
 * 启动独立 Session，并立即发送初始提示词。
 */
export async function launchStandaloneSessionWithLastUsedAgent(
  input: AutoLaunchStandaloneSessionInput,
): Promise<AutoLaunchStandaloneSessionResult> {
  const [projectRes, globalRes, remembered] = await Promise.all([
    invokeCommand<ListAgentProfilesResponse>("list_agent_profiles", {
      input: { scope: "project", projectId: input.projectId },
    }),
    invokeCommand<ListAgentProfilesResponse>("list_agent_profiles", {
      input: { scope: "global", projectId: null },
    }),
    getLastUsedAgentLaunch().catch(() => ({
      agentProfileId: null,
      modelId: null,
    })),
  ]);

  const profiles = [...projectRes.profiles, ...globalRes.profiles]
    .filter(
      (profile) =>
        isAgentProfileTypeVisible(profile.agentType) &&
        profile.enabled === true,
    )
    .sort((left, right) => left.displayOrder - right.displayOrder);

  const selectedProfileId = resolveRememberedInitialProfileId(
    profiles,
    remembered.agentProfileId,
  );
  const selectedProfile = profiles.find(
    (profile) => profile.id === selectedProfileId,
  );
  if (!selectedProfile) {
    return { status: "no_enabled_agent" };
  }

  let selectedModel: string | null = null;
  const trimmedRememberedModelId = remembered.modelId
    ? remembered.modelId.trim()
    : "";
  if (
    remembered.agentProfileId === selectedProfile.id &&
    trimmedRememberedModelId.length > 0
  ) {
    const catalog = await invokeCommand<ListAgentProfileModelsResponse>(
      "list_agent_profile_models",
      {
        input: {
          projectId: input.projectId,
          agentProfileId: selectedProfile.id,
        },
      },
    ).catch(() => null);
    if (catalog) {
      const selection = resolveInitialAgentModelSelection({
        agentProfileId: selectedProfile.id,
        models: catalog.models,
        remembered,
      });
      if (selection.isRememberedHit) {
        selectedModel = selection.selectedModelId;
      }
    }
  }

  const workspaceMode = input.workspaceMode ?? "current_branch";
  const baseInput = {
    projectId: input.projectId,
    agentProfileId: selectedProfile.id,
    workspaceMode,
    ...(selectedModel ? { model: selectedModel } : {}),
  };

  if (selectedProfile.displayMode === "tui") {
    const result = await invokeCommand<StartStandaloneSessionResponse>(
      "start_standalone_agent_session",
      {
        input: {
          ...baseInput,
          initialPrompt: input.initialPrompt,
        },
      },
    );
    return { status: "launched", sessionId: result.sessionId };
  }

  const result = await invokeCommand<StartStandaloneSessionResponse>(
    "start_standalone_agent_session",
    {
      input: baseInput,
    },
  );
  try {
    await invokeCommand<void>("send_agent_message", {
      input: {
        projectId: input.projectId,
        sessionId: result.sessionId,
        message: input.initialPrompt,
      },
    });
  } catch (error) {
    // 清理已建出的孤儿会话，避免首条消息投递失败在列表残留空会话。
    await invokeCommand("delete_agent_session", {
      input: {
        projectId: input.projectId,
        sessionId: result.sessionId,
        deleteWorktree: workspaceMode === "worktree",
      },
    }).catch(() => undefined);
    throw error;
  }

  return { status: "launched", sessionId: result.sessionId };
}
