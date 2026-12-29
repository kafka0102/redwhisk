import type { WorkflowNodeType } from "../../../../shared/commands/workflow-commands";
import type {
  AgentTimelineItem,
  ToolCallDetail,
} from "../../agent-stream-types";
import type { MessageStreamEntry } from "../../message-stream/message-stream-types";
import type {
  TeamCollabConversationAgentTurn,
  TeamCollabConversationTurn,
  TeamCollabConversationUserTurn,
  TeamCollabEmbeddedSteer,
  TeamCollabPendingSteer,
} from "./team-collab-types";

export interface ParsedWorkflowNodeInitialPrompt {
  issuePrompt: string | null;
  reworkReason: string | null;
  hasSystemSections: boolean;
}

export interface BuildTeamCollabConversationTurnsInput {
  entries: readonly MessageStreamEntry[];
  isFirstConversationSlot: boolean;
  nodeType: WorkflowNodeType;
  suppressReworkPrompt?: boolean;
  embeddedSteers?: readonly TeamCollabEmbeddedSteer[];
  pendingSteers?: readonly TeamCollabPendingSteer[];
}

export interface BuildTeamCollabConversationTurnsResult {
  turns: TeamCollabConversationTurn[];
  liveStatus: string | null;
}

type PromptSection =
  | "issue"
  | "instruction"
  | "rework"
  | "upstream"
  | "blocking"
  | "baseline"
  | "footer";

const SECTION_HEADERS = new Map<string, PromptSection>([
  ["Workflow step instruction:", "instruction"],
  ["Rework / rerun reason:", "rework"],
  ["Upstream feedback summary:", "upstream"],
  ["Blocking checklist to resolve:", "blocking"],
  ["Baseline review standard (Auto Retro isolation):", "baseline"],
]);
const FOOTER_PREFIX = "When finished, you MUST submit your result";

function normalizeNonEmpty(lines: readonly string[]): string | null {
  const joined = lines.join("\n").trim();
  return joined.length > 0 ? joined : null;
}

/**
 * 解析节点首条用户提示词，剥离引擎拼接段落，仅保留 Issue 正文（含可选前置上下文）与返工原因。
 */
export function parseWorkflowNodeInitialPrompt(
  rawText: string,
): ParsedWorkflowNodeInitialPrompt {
  if (rawText.trim().length === 0) {
    return { issuePrompt: null, reworkReason: null, hasSystemSections: false };
  }

  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  const issueLines: string[] = [];
  const reworkLines: string[] = [];
  let section: PromptSection = "issue";
  let hasSystemSections = false;

  for (const line of lines) {
    const trimmed = line.trim();
    const nextSection =
      SECTION_HEADERS.get(trimmed) ??
      (trimmed.startsWith(FOOTER_PREFIX) ? "footer" : null);
    if (nextSection) {
      hasSystemSections = true;
      section = nextSection;
      continue;
    }
    if (section === "issue") issueLines.push(line);
    else if (section === "rework") reworkLines.push(line);
  }

  return {
    issuePrompt: normalizeNonEmpty(issueLines),
    reworkReason: normalizeNonEmpty(reworkLines),
    hasSystemSections,
  };
}

function extractFirstLine(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "";
  const newlineIndex = trimmed.indexOf("\n");
  return (newlineIndex >= 0 ? trimmed.slice(0, newlineIndex) : trimmed).trim();
}

function extractToolDetail(detail: ToolCallDetail): string | undefined {
  switch (detail.type) {
    case "shell":
      return detail.command;
    case "read":
    case "edit":
    case "write":
      return detail.path;
    case "search":
      return detail.query;
    case "plan":
      return detail.text;
    case "sub_agent":
      return detail.childSessionId;
    case "collab_agent":
      return detail.prompt;
    case "unknown":
      return undefined;
  }
}

function formatToolSummary(
  item: Extract<AgentTimelineItem, { type: "tool_call" }>,
): string {
  const detail = extractFirstLine(extractToolDetail(item.detail));
  return detail.length > 0 ? `${item.name}: ${detail}` : item.name;
}

function consumeMatchingSteer(
  trimmedMessage: string,
  embeddedSteers: readonly TeamCollabEmbeddedSteer[],
  consumedSteerIds: Set<string>,
): TeamCollabEmbeddedSteer | undefined {
  const match = embeddedSteers.find((steer) => {
    if (consumedSteerIds.has(steer.id)) return false;
    const steerText = steer.message.trim();
    return (
      steerText === trimmedMessage ||
      trimmedMessage.startsWith(`${steerText}\n[附件]`)
    );
  });
  if (match) consumedSteerIds.add(match.id);
  return match;
}

function userTurn(
  id: string,
  text: string,
  timestamp: number | null,
): TeamCollabConversationUserTurn {
  return {
    role: "user",
    id,
    text,
    timestamp,
    isInitialIssuePrompt: false,
    isRework: false,
    receiptStatus: "none",
  };
}

type BuiltAgentTurn = TeamCollabConversationAgentTurn & {
  segments: string[];
};

function appendAssistantText(
  turns: TeamCollabConversationTurn[],
  lastAgentTurn: BuiltAgentTurn | null,
  entryId: string,
  rawText: string,
): BuiltAgentTurn | null {
  const text = rawText.trim();
  if (text.length === 0) return lastAgentTurn;
  if (lastAgentTurn) {
    lastAgentTurn.text = `${lastAgentTurn.text}\n\n${text}`;
    lastAgentTurn.segments.push(text);
    return lastAgentTurn;
  }
  const turn: BuiltAgentTurn = {
    role: "agent",
    id: entryId,
    text,
    segments: [text],
    timestamp: null,
    isError: false,
  };
  turns.push(turn);
  return turn;
}

/**
 * 将单个成员节点会话流条目与插话队列转换为顺序 `User ↔ Agent` 对话卡片列表，
 * 并提取顶部吸顶状态条的单行 `liveStatus`。
 */
export function buildTeamCollabConversationTurns(
  input: BuildTeamCollabConversationTurnsInput,
): BuildTeamCollabConversationTurnsResult {
  const {
    entries,
    isFirstConversationSlot,
    suppressReworkPrompt = false,
    embeddedSteers = [],
    pendingSteers = [],
  } = input;

  const turns: TeamCollabConversationTurn[] = [];
  const consumedSteerIds = new Set<string>();
  const matchSteer = (text: string) =>
    consumeMatchingSteer(text, embeddedSteers, consumedSteerIds);
  let handledFirstUserMessage = false;
  let lastAgentTurn: BuiltAgentTurn | null = null;
  let runningToolStatus: string | null = null;
  let lastActivityStatus: string | null = null;

  for (const entry of entries) {
    if (entry.kind === "turn_boundary") continue;
    const { item } = entry;
    if (
      "subagentId" in item &&
      typeof item.subagentId === "string" &&
      item.subagentId.trim().length > 0
    ) {
      continue;
    }
    switch (item.type) {
      case "user_message": {
        if (!handledFirstUserMessage) {
          handledFirstUserMessage = true;
          const parsed = parseWorkflowNodeInitialPrompt(item.text);
          const freeText = !parsed.hasSystemSections
            ? parsed.issuePrompt
            : null;
          const steer = freeText ? matchSteer(freeText) : undefined;
          const primaryText = isFirstConversationSlot
            ? parsed.issuePrompt
            : freeText;
          if (primaryText) {
            turns.push({
              ...userTurn(entry.id, primaryText, steer?.deliveredAt ?? null),
              isInitialIssuePrompt: isFirstConversationSlot,
            });
            lastAgentTurn = null;
          }
          if (parsed.reworkReason && !suppressReworkPrompt) {
            turns.push({
              ...userTurn(`${entry.id}:rework`, parsed.reworkReason, null),
              isRework: true,
            });
            lastAgentTurn = null;
          }
          break;
        }
        const trimmed = item.text.trim();
        if (trimmed.length === 0) break;
        const steer = matchSteer(trimmed);
        turns.push(userTurn(entry.id, trimmed, steer?.deliveredAt ?? null));
        lastAgentTurn = null;
        break;
      }
      case "reasoning": {
        const summary = extractFirstLine(item.text);
        if (summary.length > 0) lastActivityStatus = summary;
        break;
      }
      case "tool_call": {
        const summary = formatToolSummary(item);
        lastActivityStatus = summary;
        if (item.status === "running") runningToolStatus = summary;
        break;
      }
      case "assistant_message":
        lastAgentTurn = appendAssistantText(
          turns,
          lastAgentTurn,
          entry.id,
          item.text,
        );
        break;
      case "error":
        turns.push({
          role: "agent",
          id: entry.id,
          text: item.message,
          timestamp: null,
          isError: true,
        });
        lastAgentTurn = null;
        break;
      case "todo":
      case "compaction":
      case "subagent_roster":
        break;
    }
  }

  for (const steer of embeddedSteers) {
    if (consumedSteerIds.has(steer.id)) continue;
    turns.push(userTurn(steer.id, steer.message.trim(), steer.deliveredAt));
  }

  for (const pending of pendingSteers) {
    const id = `pending-steer:${pending.clientId}`;
    turns.push({
      ...userTurn(id, pending.message.trim(), pending.createdAt),
      receiptStatus: pending.status,
      errorMessage: pending.errorMessage,
      attachments: pending.attachments,
    });
  }

  return { turns, liveStatus: runningToolStatus ?? lastActivityStatus };
}
