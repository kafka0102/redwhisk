// 结构化消息流的纯函数 reducer。
//
// 消费 `AgentStreamEvent`（来自 agent-session-stream-event 广播）与 hook 内部
// 动作（RESET/HYDRATE/HYDRATE_FAILED），折叠成 `MessageStreamState`。
//
// 增量合并语义（与后端 `codex_app_server/session.rs` 的广播策略对齐）：
// - assistant_message 带 messageId：每个 delta 携带完整累积文本 → 按 messageId
//   幂等 upsert。同 id 仍是时间线尾项时原地替换；若中间已插入 reasoning 等
//   条目，则把正文条目挪到尾部再替换，保持「先思考、后提问」的到达顺序。
// - reasoning 无 id：后端每次发完整最新文本 → 合并到上一条 reasoning（若尾项是
//   reasoning 则替换，否则 append），保证只剩最终完整推理。
// - tool_call：按 callId upsert；item/started→running，item/completed→终态。
// - todo：codex plan 渐进更新 → 若尾项是 todo 则替换，否则 append。
// - user_message：按 messageId 或文本合并乐观消息与后端回显；同文不同次发送保留多条。
// - error / compaction：直接 append。
//
// reducer 为纯函数，不依赖 React，便于单测。

import type { AgentTimelineItem } from "../agent-stream-types";
import { appendLaterHistoryEntries } from "./message-stream-append";
import { createCopyOnWriteDraft } from "./message-stream-draft";
import { hydrateTimelineDraft } from "./message-stream-draft-apply";
import {
  applyEventsWithDraft,
  foldState,
  isCleanStopReason,
} from "./message-stream-event-batch";
import {
  applyWindowBudgetToState,
  maxValidLogOffset,
  mergeSubagentSummariesIntoRoster,
} from "./message-stream-memory";
import { prependEarlierHistory } from "./message-stream-prepend";
import type {
  MessageStreamAction,
  MessageStreamEntry,
  MessageStreamState,
  TurnStatus,
} from "./message-stream-types";
import { claimsUnclaimedUserEcho } from "./user-echo-claim";

export { isCleanStopReason };

/** 创建初始状态。 */
export function createInitialState(): MessageStreamState {
  return {
    entries: [],
    turnStatus: "idle",
    usage: null,
    pendingPermissions: [],
    mode: null,
    model: null,
    effort: null,
    lastSeq: null,
    lastError: null,
    turnInterrupted: false,
    interruptedStopReason: null,
    subagentInterrupted: false,
    subagents: [],
    isInitialized: false,
    expandedEntryIds: [],
    entryLoadErrors: {},
    unclaimedUserEchoId: null,
    hasEarlierHistory: false,
    earliestLogOffset: null,
    isLoadingEarlier: false,
    loadEarlierError: null,
    needsDeltaResync: false,
    viewScope: "all",
    subagentId: null,
    hasLaterHistory: false,
    latestLogOffset: null,
    isLoadingLater: false,
    loadLaterError: null,
    logSizeBytes: 0,
    reasoningOmitted: false,
    estimatedMemoryBytes: 0,
    readOnly: false,
  };
}

/** 主 reducer。 */
export function messageStreamReducer(
  state: MessageStreamState,
  action: MessageStreamAction,
): MessageStreamState {
  switch (action.type) {
    case "RESET":
      return createInitialState();

    case "RESTORE":
      // 缓存恢复：重入会话只按日志字节补读时间轴条目，不会重放
      // turn_started / turn_completed，所以缓存里的 turn 运行态是「离开那一刻的
      // 推断」——离开期间这一轮可能已经结束。沿用它会造成会话卡片已因 grace
      // 结束变蓝点、消息流却永远停在「正在思考」。从 idle 起步，running 由后续
      // 实时事件与 grace 感知的 isTurnRunning 重新推出。
      return {
        ...action.state,
        turnStatus: "idle",
        isLoadingEarlier: false,
        loadEarlierError: null,
        isLoadingLater: false,
        loadLaterError: null,
      };

    case "SYNC_PENDING_PERMISSIONS":
      // 用日志快照覆盖待审批列表。重入会话时审批事件不会重放（只有时间轴条目
      // 会补读），离开期间挂起的审批只能靠日志快照恢复；覆盖而非合并，才能把
      // 离开期间已经审批过的请求一并清掉。
      return { ...state, pendingPermissions: action.requests };

    case "HYDRATE": {
      const hydrated = hydrateTimelineDraft(action.items);
      const subagents = mergeSubagentSummariesIntoRoster(
        hydrated.subagents,
        action.subagentSummaries,
      );
      const latestOffset =
        action.windowEndOffset ?? maxValidLogOffset(hydrated.entries);
      return applyWindowBudgetToState(
        foldState({
          ...createInitialState(),
          entries: hydrated.entries,
          subagents,
          effort: action.effort ?? null,
          model: action.model ?? null,
          pendingPermissions: action.pendingPermissions ?? [],
          expandedEntryIds: state.expandedEntryIds,
          isInitialized: true,
          hasEarlierHistory:
            action.hasEarlier === true && action.windowStartOffset != null,
          earliestLogOffset:
            action.hasEarlier === true
              ? (action.windowStartOffset ?? null)
              : null,
          hasLaterHistory: action.hasLater === true && latestOffset != null,
          latestLogOffset: latestOffset,
          logSizeBytes: action.logSizeBytes ?? 0,
          reasoningOmitted: action.reasoningOmitted === true,
          viewScope: action.viewScope ?? "all",
          subagentId: action.subagentId ?? null,
          readOnly: action.readOnly === true,
        }),
        "trim_head",
      );
    }

    case "HYDRATE_FAILED":
      return { ...state, isInitialized: true, lastError: action.error };

    case "LOAD_EARLIER_START":
      return { ...state, isLoadingEarlier: true, loadEarlierError: null };

    case "PREPEND_HISTORY":
      return foldState(prependEarlierHistory(state, action));

    case "LOAD_EARLIER_FAILED":
      return {
        ...state,
        isLoadingEarlier: false,
        loadEarlierError: action.error,
      };

    case "LOAD_LATER_START":
    case "JUMP_TO_LATEST_START":
      return { ...state, isLoadingLater: true, loadLaterError: null };

    case "APPEND_HISTORY":
      return foldState(appendLaterHistoryEntries(state, action));

    case "LOAD_LATER_FAILED":
      return {
        ...state,
        isLoadingLater: false,
        loadLaterError: action.error,
      };

    case "EVENT": {
      const draft = createCopyOnWriteDraft(
        state.entries,
        state.subagents,
        state.expandedEntryIds,
      );
      const next = applyEventsWithDraft(
        state,
        draft,
        [{ event: action.event, logOffset: action.logOffset }],
        false,
      );
      return next;
    }

    case "EVENT_BATCH": {
      const draft = createCopyOnWriteDraft(
        state.entries,
        state.subagents,
        state.expandedEntryIds,
      );
      return applyEventsWithDraft(state, draft, action.events, true);
    }

    case "SET_ENTRY_EXPANDED": {
      const expanded = action.expanded
        ? state.expandedEntryIds.includes(action.entryId)
          ? state.expandedEntryIds
          : [...state.expandedEntryIds, action.entryId]
        : state.expandedEntryIds.filter((id) => id !== action.entryId);
      if (expanded === state.expandedEntryIds) {
        return state;
      }
      return foldState({ ...state, expandedEntryIds: expanded });
    }

    case "RESTORE_ENTRY_BODY": {
      const index = state.entries.findIndex(
        (entry) => entry.id === action.entryId,
      );
      if (index < 0) {
        return state;
      }
      const current = state.entries[index];
      if (
        current.item.type !== "tool_call" ||
        action.item.type !== "tool_call"
      ) {
        return state;
      }
      const entryLoadErrors = { ...state.entryLoadErrors };
      delete entryLoadErrors[action.entryId];
      return foldState({
        ...state,
        entryLoadErrors,
        entries: replaceAt(state.entries, index, {
          ...current,
          item: action.item,
        }),
      });
    }

    case "SET_ENTRY_LOAD_ERROR": {
      if (action.error == null) {
        if (!(action.entryId in state.entryLoadErrors)) {
          return state;
        }
        const entryLoadErrors = { ...state.entryLoadErrors };
        delete entryLoadErrors[action.entryId];
        return { ...state, entryLoadErrors };
      }
      return {
        ...state,
        entryLoadErrors: {
          ...state.entryLoadErrors,
          [action.entryId]: action.error,
        },
      };
    }

    case "OPTIMISTIC_USER_MESSAGE": {
      // 乐观插入用户消息：发送成功后立即展示，不等后端 timeline 回显。
      // 后端回显到达后通过文本匹配替换该乐观条目，避免重复展示。
      //
      // 竞态保护：回显可能先于 invoke 响应到达，其后还可能已有 turn_boundary
      // 或运行中 Turn 的流式输出。由未认领的同文回显认领本次插入，见 user-echo-claim。
      if (claimsUnclaimedUserEcho(state, action.text, action.attachments)) {
        return { ...state, unclaimedUserEchoId: null };
      }
      const localId = state.entries.length;
      const item: AgentTimelineItem =
        action.attachments && action.attachments.length > 0
          ? {
              type: "user_message",
              text: action.text,
              attachments: action.attachments,
            }
          : {
              type: "user_message",
              text: action.text,
            };
      const entry: MessageStreamEntry = {
        id: `optimistic-${localId}`,
        kind: "user_message",
        item,
      };
      return {
        ...state,
        entries: [...state.entries, entry],
        turnInterrupted: false,
        interruptedStopReason: null,
        subagentInterrupted: false,
        unclaimedUserEchoId: null,
      };
    }

    default:
      return state;
  }
}

function replaceAt(
  entries: MessageStreamEntry[],
  index: number,
  entry: MessageStreamEntry,
): MessageStreamEntry[] {
  const next = entries.slice();
  next[index] = entry;
  return next;
}

/** 仅供测试：把 TurnStatus 字符串映射暴露，便于断言。 */
export const TURN_STATUS_VALUES: ReadonlyArray<TurnStatus> = [
  "idle",
  "running",
  "failed",
  "canceled",
];
