import { invokeCommand } from "./command-client";

/** 与 Rust `LastUsedAgentLaunchPreference` 同步（camelCase）。 */
export interface LastUsedAgentLaunchPreference {
  agentProfileId: number | null;
  modelId: string | null;
}

/** 查询全局最近一次成功启动的 Agent 配置与模型偏好。 */
export function getLastUsedAgentLaunch(): Promise<LastUsedAgentLaunchPreference> {
  return invokeCommand<LastUsedAgentLaunchPreference>(
    "get_last_used_agent_launch",
  );
}
