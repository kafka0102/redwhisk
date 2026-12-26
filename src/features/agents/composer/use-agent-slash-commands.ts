import { useEffect, useMemo, useState } from "react";
import type { AgentType } from "../../../shared/agents/agent-type";
import { toCommandError } from "../../../shared/commands/command-error";
import type {
  AgentSlashCommand,
  AgentSlashCommandAvailability,
} from "../agent-slash-commands";
import { subscribeAgentSessionStream } from "../message-stream/agent-stream-events";
import {
  fetchAgentSlashCommandsCached,
  writeAgentSlashCommandsCache,
} from "./agent-slash-commands-cache";

export interface UseAgentSlashCommandsOptions {
  projectId: number | null | undefined;
  sessionId?: number | null;
  agentProfileId?: number | null;
  agentType?: AgentType | null;
  workspacePath?: string | null;
  enabled?: boolean;
}

export interface UseAgentSlashCommandsResult {
  commands: AgentSlashCommand[];
  availability: AgentSlashCommandAvailability;
  isLoading: boolean;
  error: string | null;
}

interface SlashCommandsRequestState {
  requestKey: string;
  commands: AgentSlashCommand[];
  availability: AgentSlashCommandAvailability;
  isLoading: boolean;
  error: string | null;
}

const EMPTY_COMMANDS: AgentSlashCommand[] = [];

/**
 * 加载当前会话或 Draft Profile 的可用原生 Slash Command，
 * 在活跃会话期间订阅流式 `available_commands_updated` 并防止陈旧响应竞态覆盖。
 */
export function useAgentSlashCommands({
  projectId,
  sessionId = null,
  agentProfileId = null,
  agentType = null,
  workspacePath = null,
  enabled = true,
}: UseAgentSlashCommandsOptions): UseAgentSlashCommandsResult {
  const [state, setState] = useState<SlashCommandsRequestState | null>(null);

  const queryTarget = useMemo(
    () =>
      enabled &&
      projectId != null &&
      (sessionId != null || agentProfileId != null)
        ? {
            projectId,
            requestKey: `${projectId}::${sessionId ?? "draft"}::${agentProfileId ?? "none"}::${agentType ?? "none"}::${workspacePath ?? "none"}`,
          }
        : null,
    [agentProfileId, agentType, enabled, projectId, sessionId, workspacePath],
  );

  useEffect(() => {
    if (!queryTarget) {
      return;
    }

    const { projectId: activeProjectId, requestKey } = queryTarget;
    let disposed = false;
    let receivedLiveUpdate = false;
    let unlisten: (() => void) | null = null;

    const scope = {
      projectId: activeProjectId,
      sessionId,
      agentProfileId,
      workspacePath,
    };

    void fetchAgentSlashCommandsCached(scope)
      .then((response) => {
        if (disposed || receivedLiveUpdate) {
          return;
        }
        setState({
          requestKey,
          commands: response.commands,
          availability: response.availability,
          isLoading: false,
          error: null,
        });
      })
      .catch((error: unknown) => {
        if (disposed || receivedLiveUpdate) {
          return;
        }
        setState({
          requestKey,
          commands: EMPTY_COMMANDS,
          availability: "pending_connection",
          isLoading: false,
          error: toCommandError(error).message,
        });
      });

    if (sessionId != null) {
      void subscribeAgentSessionStream(
        (envelope) => {
          if (
            disposed ||
            envelope.sessionId !== sessionId ||
            envelope.event.type !== "available_commands_updated"
          ) {
            return;
          }
          receivedLiveUpdate = true;
          writeAgentSlashCommandsCache(scope, {
            commands: envelope.event.commands,
            availability: "ready",
          });
          setState({
            requestKey,
            commands: envelope.event.commands,
            availability: "ready",
            isLoading: false,
            error: null,
          });
        },
        { sessionId },
      ).then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      });
    }

    return () => {
      disposed = true;
      if (unlisten) {
        unlisten();
        unlisten = null;
      }
    };
  }, [agentProfileId, queryTarget, sessionId, workspacePath]);

  if (!queryTarget) {
    return {
      commands: EMPTY_COMMANDS,
      availability: "pending_connection",
      isLoading: false,
      error: null,
    };
  }

  if (state == null || state.requestKey !== queryTarget.requestKey) {
    return {
      commands: EMPTY_COMMANDS,
      availability: "pending_connection",
      isLoading: true,
      error: null,
    };
  }

  return {
    commands: state.commands,
    availability: state.availability,
    isLoading: state.isLoading,
    error: state.error,
  };
}
