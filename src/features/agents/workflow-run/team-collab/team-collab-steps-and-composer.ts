import { canSteerRunningTurnForAgent } from "../../composer/steer-running-turn";
import type {
  MapTimelineEntriesToCollabStepsInput,
  MapTimelineEntriesToCollabStepsResult,
  ResolveTeamCollabComposerStateInput,
  TeamCollabComposerState,
  TeamCollabMemberSlotItem,
  TeamCollabStepItem,
} from "./team-collab-types";

function formatToolLabel(
  item: Extract<
    MapTimelineEntriesToCollabStepsInput["entries"][number]["item"],
    { type: "tool_call" }
  >,
): string {
  switch (item.detail.type) {
    case "shell":
      return `${item.name}: ${item.detail.command}`;
    case "read":
    case "edit":
    case "write":
      return `${item.name}: ${item.detail.path}`;
    case "search":
      return `${item.name}: ${item.detail.query}`;
    case "plan":
      return `${item.name}: ${item.detail.text}`;
    case "sub_agent":
    case "collab_agent":
    case "unknown":
      return item.name;
  }
}

/**
 * 将单个成员会话的 MessageStreamEntry 映射为小队协作流步骤，
 * 跳过 agent 节点的首条引擎提示词并去重合并嵌入式插话。
 */
export function mapTimelineEntriesToCollabSteps(
  input: MapTimelineEntriesToCollabStepsInput,
): MapTimelineEntriesToCollabStepsResult {
  const { entries, nodeType, embeddedSteers = [] } = input;
  const steps: TeamCollabStepItem[] = [];
  const matchedSteerIds = new Set<string>();
  let skippedInitialPrompt = false;
  let liveStatus: string | null = null;
  let streamDraft: string | null = null;

  for (const entry of entries) {
    const { item } = entry;
    switch (item.type) {
      case "user_message": {
        if (nodeType === "agent" && !skippedInitialPrompt) {
          skippedInitialPrompt = true;
          continue;
        }
        const trimmed = item.text.trim();
        const matchedSteer = embeddedSteers.find(
          (steer) =>
            !matchedSteerIds.has(steer.id) && steer.message.trim() === trimmed,
        );
        if (matchedSteer) {
          matchedSteerIds.add(matchedSteer.id);
        }
        steps.push({
          id: entry.id,
          kind: "steer",
          label: trimmed,
          status: matchedSteer?.deliveryMode,
          timestamp: matchedSteer?.deliveredAt ?? null,
        });
        break;
      }
      case "reasoning": {
        const text = item.text.trim();
        if (text.length > 0) {
          liveStatus = text;
        }
        steps.push({
          id: entry.id,
          kind: "thinking",
          label: text || "Thinking",
          detail: item.durationMs != null ? `${item.durationMs}ms` : undefined,
        });
        break;
      }
      case "tool_call": {
        const label = formatToolLabel(item);
        if (item.status === "running") {
          liveStatus = label;
        }
        steps.push({
          id: entry.id,
          kind: "tool",
          label,
          detail: item.error,
          status: item.status,
        });
        break;
      }
      case "assistant_message": {
        const text = item.text.trim();
        if (text.length > 0) {
          streamDraft = item.text;
          steps.push({
            id: entry.id,
            kind: "output",
            label: text,
          });
        }
        break;
      }
      case "error": {
        steps.push({
          id: entry.id,
          kind: "output",
          label: item.message,
          status: "failed",
        });
        break;
      }
      case "todo":
      case "compaction":
      case "subagent_roster":
        break;
    }
  }

  for (const steer of embeddedSteers) {
    if (matchedSteerIds.has(steer.id)) continue;
    steps.push({
      id: steer.id,
      kind: "steer",
      label: steer.message.trim(),
      status: steer.deliveryMode,
      timestamp: steer.deliveredAt,
    });
  }

  return { steps, liveStatus, streamDraft };
}

function buildDisabledComposerState(
  reason: TeamCollabComposerState["reason"],
  mode: "disabled_status" | "disabled_unsupported" = "disabled_status",
  overrides: Partial<TeamCollabComposerState> = {},
): TeamCollabComposerState {
  return {
    mode,
    disabled: true,
    targetNodeId: null,
    targetSessionId: null,
    targetMemberName: null,
    targetAgentType: null,
    targetDisplayMode: null,
    reason,
    ...overrides,
  };
}

/**
 * 判定小队协作流底部统一 Composer 的 5 种交互模式。
 */
export function resolveTeamCollabComposerState(
  input: ResolveTeamCollabComposerStateInput,
): TeamCollabComposerState {
  const { detail, feed, sessions, activeTurnBusy } = input;
  if (!detail) {
    return buildDisabledComposerState("no_detail");
  }
  if (detail.run.status !== "running") {
    return buildDisabledComposerState("run_not_running");
  }
  const runningNode = detail.nodes.find((n) => n.status === "running");
  if (!runningNode) {
    return buildDisabledComposerState("no_running_node");
  }
  if (
    runningNode.nodeType !== "agent" &&
    runningNode.nodeType !== "interactive"
  ) {
    return buildDisabledComposerState("non_steerable_node", "disabled_status", {
      targetNodeId: runningNode.nodeId,
      targetMemberName: runningNode.name,
    });
  }

  const slot = feed.find(
    (item): item is TeamCollabMemberSlotItem =>
      item.kind === "member_slot" &&
      item.nodeId === runningNode.nodeId &&
      item.attempt === runningNode.attempt,
  );
  const sessionId = runningNode.sessionId ?? slot?.sessionId ?? null;
  if (sessionId == null || sessionId <= 0) {
    return buildDisabledComposerState(
      "synthetic_or_missing_session",
      "disabled_status",
      {
        targetNodeId: runningNode.nodeId,
        targetMemberName:
          slot?.memberName ??
          runningNode.memberNameSnapshot ??
          runningNode.name,
      },
    );
  }

  const session = sessions.find((s) => s.sessionId === sessionId);
  const displayMode = session?.displayMode ?? slot?.displayMode ?? "json";
  const agentType =
    session?.agentType ?? slot?.agentType ?? runningNode.agentTypeSnapshot;
  const memberName =
    slot?.memberName ?? runningNode.memberNameSnapshot ?? runningNode.name;

  if (displayMode === "tui") {
    return buildDisabledComposerState("tui_mode", "disabled_unsupported", {
      targetNodeId: runningNode.nodeId,
      targetSessionId: sessionId,
      targetMemberName: memberName,
      targetAgentType: agentType,
      targetDisplayMode: "tui",
    });
  }

  if (runningNode.nodeType === "interactive") {
    const isBusy = activeTurnBusy ?? session?.isTurnRunning ?? false;
    if (!isBusy) {
      return {
        mode: "interactive_idle",
        disabled: false,
        targetNodeId: runningNode.nodeId,
        targetSessionId: sessionId,
        targetMemberName: memberName,
        targetAgentType: agentType,
        targetDisplayMode: displayMode,
        reason: "interactive_ready",
      };
    }
  }

  if (agentType != null && canSteerRunningTurnForAgent(agentType)) {
    return {
      mode: "steer",
      disabled: false,
      targetNodeId: runningNode.nodeId,
      targetSessionId: sessionId,
      targetMemberName: memberName,
      targetAgentType: agentType,
      targetDisplayMode: displayMode,
      reason: "steer_ready",
    };
  }

  return buildDisabledComposerState(
    "provider_unsupported",
    "disabled_unsupported",
    {
      targetNodeId: runningNode.nodeId,
      targetSessionId: sessionId,
      targetMemberName: memberName,
      targetAgentType: agentType,
      targetDisplayMode: displayMode,
    },
  );
}
