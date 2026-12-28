// 结构化消息流的顶层组件。
//
// 负责滚动容器、空态文案、轮次运行指示器与自动滚动到底部。自动滚动策略：
// 用户停留在底部附近时跟随新内容滚动；手动上滚后停止跟随（避免抢夺滚动位置）。
// 长内容（超过两屏）时在右下角显示跳转按钮：停稳后保持刚才的滚动方向；
// 打开时贴顶或中段默认向下、贴底默认向上；真正到顶一律向下，真正到底一律向上。
//
// 拆分为两层：
// - `AgentMessageStream`：自包含，内部调 `useAgentMessageStream` 订阅，用于独立场景/测试。
// - `AgentMessageStreamView`：纯渲染，接收外部 `state`，供 `AgentSessionView` 父组件
//   统一订阅后下传，避免双订阅。

import { LoaderCircle } from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type UIEvent,
} from "react";

import type { AgentTimelineItem } from "../agent-stream-types";
import type { AgentType } from "../agent-session-commands";
import { isCleanStopReason } from "./message-stream-reducer";
import { useI18n } from "../../../shared/i18n/i18n";
import { useAppWindowFocus } from "../../../shared/window/use-app-window-focus";
import { useAgentMessageStream } from "./use-agent-message-stream";
import { useExpandTimelineEntry } from "./use-expand-timeline-entry";
import { AgentMessageCards } from "./agent-message-cards";
import { MessageStreamActiveContext } from "./message-stream-active-context";
import { LoadEarlierHistoryBar } from "./load-earlier-history-bar";
import { LoadLaterHistoryBar } from "./load-later-history-bar";
import { useMessageStreamRenderWindow } from "./use-message-stream-render-window";
import { usePrependScrollAnchor } from "./use-prepend-scroll-anchor";
import { installSelectionDragClamp } from "./selection-drag-clamp";
import { hasTrailingActiveReasoning } from "./reasoning-state";
import { useParentOutputStalled } from "./parent-output-stall";
import {
  shouldAutoScrollJsonSessionOnReturn,
  useMessageStreamReturnScroll,
} from "./message-stream-return-scroll";
import { PIN_TO_BOTTOM_THRESHOLD_PX, useScrollNav } from "./scroll-nav";
import { markProgrammaticScroll } from "../session-pane/programmatic-scroll-guard";
import { ScrollNavButton } from "./scroll-nav-button";
import type {
  MessageStreamEntry,
  MessageStreamState,
} from "./message-stream-types";
import type { SessionFileLinks } from "./session-file-links";
import type { SubagentDisplayItem } from "./subagent-roster";
import { groupMessageStreamBlocks } from "./worklog-blocks";

interface AgentMessageStreamProps {
  projectId: number;
  sessionId: number;
  /** 本地文件链接能力；独立场景（无侧栏）不传，本地路径只显示文本。 */
  sessionFileLinks?: SessionFileLinks;
}

/** 自包含变体：内部订阅事件流，用于独立场景与测试。 */
export function AgentMessageStream({
  projectId,
  sessionId,
  sessionFileLinks,
}: AgentMessageStreamProps) {
  const { state, dispatch, isSyncing, loadEarlier, loadLater, jumpToLatest } =
    useAgentMessageStream({
      projectId,
      sessionId,
    });
  const onEntryExpandedChange = useExpandTimelineEntry(
    projectId,
    sessionId,
    state,
    dispatch,
  );
  const autoScrollOnActivate = shouldAutoScrollJsonSessionOnReturn({
    effectiveTurnStatus: state.turnStatus,
    pendingPermissionsCount: state.pendingPermissions.length,
  });
  return (
    <AgentMessageStreamView
      state={state}
      sessionId={sessionId}
      isSyncing={isSyncing}
      autoScrollOnActivate={autoScrollOnActivate}
      onEntryExpandedChange={onEntryExpandedChange}
      onLoadEarlier={loadEarlier}
      onLoadLater={loadLater}
      onJumpToLatest={jumpToLatest}
      sessionFileLinks={sessionFileLinks}
    />
  );
}

interface AgentMessageStreamViewProps {
  state: MessageStreamState;
  /**
   * 完整未裁剪的原始流条目（包含 `turn_boundary` 与子智能体工具变更）。
   * 省略时由下游卡片层回退使用 `state.entries`。
   */
  sourceEntries?: readonly MessageStreamEntry[];
  /**
   * 停滞检测监测的消息流条目。
   * 主会话传入未裁剪的全量流（含活跃子智能体输出），避免等待子智能体时误报停滞；
   * 省略时回退使用当前视图的 `state.entries`（供子智能体 Tab 仅监测自身输出）。
   */
  activityEntries?: readonly MessageStreamEntry[];
  isTurnRunning?: boolean;
  /** 当前 session 的 agent 类型，用于区分 Claude / Codex 的渲染策略。 */
  agentType?: AgentType;
  /** 本 session 是否为当前选中（实例池模式下未被 hidden 遮蔽）。
   * 由 false 变 true 表示用户切换到了本 session。 */
  isActive?: boolean;
  /** 消息流追平或隐藏缓冲待排空时为 true，防止过早消费 confirm_bottom token。 */
  isSyncing?: boolean;
  /** 仅在 layout effect 中读取隐藏缓冲待排空状态，避免后台写入触发 React 重渲染。 */
  hasPendingHiddenSync?: () => boolean;
  /** 非溢出隐藏缓冲排空时递增，确保仅含控制事件时也能重跑滚底消费 effect。 */
  syncVersion?: number;
  /** 切换到本 session（isActive 由 false 变 true）及单帧 rAF 贴底跟随门控。
   * 仅无待确认权限/提问的活跃运行态传 true；其它状态保持原滚动位置。 */
  autoScrollOnActivate?: boolean;
  /** 当前 session id：用于按 session 记录并恢复滚动位置。缺省（未提供）时不恢复。 */
  sessionId?: number;
  onEntryExpandedChange?: (entryId: string, expanded: boolean) => void;
  /** 向上分页加载更早历史回调。缺省时不渲染顶部加载按钮。 */
  onLoadEarlier?: () => void;
  /** 向下分页加载更新历史回调。 */
  onLoadLater?: () => void;
  /** 无游标跳到最新窗口回调。 */
  onJumpToLatest?: () => void;
  /**
   * 本地文件链接能力（由 `AgentSessionView` 组装后透传）。
   * 必填但可为 `undefined`：调用方必须显式声明本流是否接侧栏，
   * 未接的流（自包含变体）本地路径只显示文本。
   */
  sessionFileLinks: SessionFileLinks | undefined;
  subagents?: readonly SubagentDisplayItem[];
  agentLabel?: string | null;
  activeSubagentId?: string | null;
  onOpenSubagentTab?: (subagentId: string) => void;
}

/**
 * 纯渲染变体：接收外部 state，不自行订阅。
 *
 * 供 `AgentSessionView` 等父组件统一调 `useAgentMessageStream` 后下传，
 * 避免消息流与 composer 各自订阅形成双数据源。
 *
 * memo 化：实例池模式下 state 引用稳定（reducer 不 dispatch 时不变），
 * 父组件因 sessions 列表刷新重渲染时跳过本子树。
 */
export const AgentMessageStreamView = memo(function AgentMessageStreamView({
  state,
  sourceEntries,
  activityEntries,
  isTurnRunning = false,
  agentType,
  isActive = true,
  isSyncing = false,
  hasPendingHiddenSync,
  syncVersion,
  autoScrollOnActivate = false,
  sessionId,
  onEntryExpandedChange,
  onLoadEarlier,
  onLoadLater,
  onJumpToLatest,
  sessionFileLinks,
  subagents,
  agentLabel,
  activeSubagentId,
  onOpenSubagentTab,
}: AgentMessageStreamViewProps) {
  const { messages, t } = useI18n();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const isPinnedRef = useRef(true);
  const {
    navTarget,
    measureNav,
    handleScroll: trackScrollDirection,
  } = useScrollNav(scrollRef);
  const {
    entries,
    turnStatus,
    isInitialized,
    lastError,
    turnInterrupted,
    interruptedStopReason,
    subagentInterrupted,
  } = state;
  const hasLaterHistory = state.hasLaterHistory === true;
  const isClaude = agentType === "claude" || agentType === "claude_code";
  // 历史分页窗口（尾部仍有更新记录）强制禁止活跃思考/流式状态，避免误显示「正在思考」。
  const isTurnActive =
    !hasLaterHistory && (turnStatus === "running" || isTurnRunning);
  // Claude 一旦有任意产出就永久隐藏首轮等待占位行；非 Claude 若末尾已有一张
  // 活跃的无时长思考卡且未发生 5 分钟停滞，同样隐藏底部重复的「正在思考…」。
  const hasClaudeOutput =
    isClaude && entries.some((entry) => entry.kind !== "user_message");
  const parentOutputStalled = useParentOutputStalled(
    activityEntries ?? entries,
    isTurnActive,
  );
  const hasTrailingActiveReasoningCard = hasTrailingActiveReasoning(
    entries,
    isTurnActive,
  );
  const shouldShowThinking =
    isTurnActive &&
    (!isClaude || !hasClaudeOutput) &&
    (!hasTrailingActiveReasoningCard || parentOutputStalled);

  // 新内容到达时，若用户贴底则滚动到底。
  const lastSignature =
    entries.length > 0 ? signatureOf(entries[entries.length - 1]) : "";
  const windowFocused = useAppWindowFocus();
  const contentVersion = [
    entries.length,
    lastSignature,
    isInitialized,
    turnStatus,
    shouldShowThinking,
    hasTrailingActiveReasoningCard,
    parentOutputStalled,
    hasClaudeOutput,
    turnInterrupted,
    subagentInterrupted,
    syncVersion,
  ].join(":");
  const allBlocks = useMemo(() => groupMessageStreamBlocks(entries), [entries]);
  const expandEarlierWindowRef = useRef<() => boolean>(() => false);
  const handleNeedEarlierContent = useCallback(
    () => expandEarlierWindowRef.current(),
    [],
  );
  // 返回目标尚未落地前抑制贴底跟随；仅返回时仍在运行才定位到底部，
  // 非运行态与待确认态均恢复原阅读位置。
  const { pendingReturnScrollRef, rememberScrollPosition } =
    useMessageStreamReturnScroll({
      scrollRef,
      isPinnedRef,
      sessionId,
      isActive,
      isTurnRunning: autoScrollOnActivate,
      isInitialized,
      isSyncing,
      hasPendingHiddenSync,
      windowFocused,
      contentVersion,
      onNeedEarlierContent: handleNeedEarlierContent,
    });
  const {
    visibleBlocks,
    hiddenBlockCount,
    expandEarlierWindow,
    handleWindowScroll,
  } = useMessageStreamRenderWindow({
    allBlocks,
    sessionId,
    isActive,
    scrollRef,
    isPinnedRef,
    pendingReturnScrollRef,
    rememberScrollPosition,
    measureNav,
  });
  useEffect(() => {
    expandEarlierWindowRef.current = expandEarlierWindow;
  }, [expandEarlierWindow]);
  const handleLoadEarlier = usePrependScrollAnchor({
    scrollRef,
    isPinnedRef,
    entries,
    isActive,
    isLoadingEarlier: state.isLoadingEarlier === true,
    onLoadEarlier,
    rememberScrollPosition,
    measureNav,
  });
  // 拖拽选择修正：指针落到命中不到文本的位置（滚动容器 padding、容器外相邻区域）时，
  // 内核会把选区端点夹到容器内容起点（长会话表现为整段被选中），这里把端点贴回内容盒
  // 边缘的可见文本。详见 selection-drag-clamp.ts。
  useEffect(() => {
    const node = scrollRef.current;
    if (!node) {
      return;
    }
    return installSelectionDragClamp({ element: node });
  }, []);
  // 内容或激活状态变化后在单帧 rAF 内先读后写：集中读取滚动盒几何属性，
  // 再同步更新跳转按钮与贴底位置，避免同步写后读引发的强制回流。
  useEffect(() => {
    if (!isActive) {
      return;
    }
    const id = requestAnimationFrame(() => {
      const node = scrollRef.current;
      if (!node) {
        return;
      }
      const { scrollHeight, clientHeight, scrollTop } = node;
      const shouldAutoScroll =
        autoScrollOnActivate &&
        !pendingReturnScrollRef.current &&
        isPinnedRef.current &&
        clientHeight > 0;
      const effectiveScrollTop = shouldAutoScroll
        ? Math.max(0, scrollHeight - clientHeight)
        : scrollTop;
      measureNav({
        scrollHeight,
        clientHeight,
        scrollTop: effectiveScrollTop,
      });
      if (shouldAutoScroll) {
        markProgrammaticScroll(node);
        node.scrollTop = scrollHeight;
      }
    });
    return () => cancelAnimationFrame(id);
  }, [
    isActive,
    autoScrollOnActivate,
    entries.length,
    lastSignature,
    turnStatus,
    shouldShowThinking,
    hasTrailingActiveReasoningCard,
    parentOutputStalled,
    hasClaudeOutput,
    turnInterrupted,
    subagentInterrupted,
    measureNav,
    pendingReturnScrollRef,
  ]);
  function handleScroll(event: UIEvent<HTMLDivElement>) {
    const node = event.currentTarget;
    // 缓存始终跟随滚动更新，切走再回来即可恢复。
    // 恢复过程中的程序化滚动不改写待恢复目标；零高度（被其它子 tab 遮蔽）时也不写，
    // 否则会把真实位置覆盖成瞬时顶部。
    rememberScrollPosition(node);
    const distanceFromBottom =
      node.scrollHeight - node.scrollTop - node.clientHeight;
    const isNearBottom = distanceFromBottom <= PIN_TO_BOTTOM_THRESHOLD_PX;
    isPinnedRef.current = isNearBottom;
    trackScrollDirection(node);
    handleWindowScroll(node);
    if (
      isNearBottom &&
      hasLaterHistory &&
      state.isLoadingLater !== true &&
      onLoadLater
    ) {
      onLoadLater();
    }
  }

  return (
    <div
      className="agents-message-stream"
      aria-label={messages.agentsFeature.messageStream}
      data-initialized={isInitialized}
    >
      <div
        ref={scrollRef}
        className="agents-message-stream__scroll"
        onScroll={handleScroll}
      >
        {!isInitialized ? (
          <div className="agents-message-stream__loading" role="status">
            <LoaderCircle
              aria-hidden="true"
              size={15}
              strokeWidth={2}
              className="agents-message__spinner"
            />
            <span>{messages.settings.loading}</span>
          </div>
        ) : null}
        {isInitialized && entries.length === 0 && !lastError ? (
          <p className="agents-message-stream__empty">
            {messages.agentsFeature.emptyMessageStream}
          </p>
        ) : null}
        {lastError && entries.length === 0 ? (
          <p className="agents-message-stream__error" role="status">
            {lastError}
          </p>
        ) : null}
        {isInitialized && state.reasoningOmitted === true ? (
          <p className="agents-message-stream__empty text-xs" role="status">
            {t("agentsFeature.reasoningOmittedNotice")}
          </p>
        ) : null}
        {isInitialized &&
        hiddenBlockCount === 0 &&
        state.hasEarlierHistory === true &&
        handleLoadEarlier ? (
          <LoadEarlierHistoryBar
            isLoading={state.isLoadingEarlier === true}
            error={state.loadEarlierError}
            onLoadEarlier={handleLoadEarlier}
          />
        ) : null}
        <MessageStreamActiveContext.Provider value={isActive}>
          <AgentMessageCards
            entries={entries}
            blocks={visibleBlocks}
            sourceEntries={sourceEntries ?? entries}
            reasoningInProgress={isTurnActive}
            expandedEntryIds={state.expandedEntryIds}
            entryLoadErrors={state.entryLoadErrors}
            onEntryExpandedChange={onEntryExpandedChange}
            sessionFileLinks={sessionFileLinks}
            subagents={subagents}
            agentLabel={agentLabel}
            activeSubagentId={activeSubagentId}
            onOpenSubagentTab={onOpenSubagentTab}
          />
        </MessageStreamActiveContext.Provider>
        {isInitialized && hasLaterHistory && onLoadLater ? (
          <LoadLaterHistoryBar
            isLoading={state.isLoadingLater === true}
            error={state.loadLaterError}
            onLoadLater={onLoadLater}
            onJumpToLatest={onJumpToLatest}
          />
        ) : null}
        {turnInterrupted ? (
          <div className="agents-message__entry agents-message__entry--interrupted">
            <p className="agents-message-stream__interrupted" role="status">
              {interruptedStopReason &&
              !isCleanStopReason(interruptedStopReason)
                ? messages.agentsFeature.turnInterruptedWithReason(
                    interruptedStopReason,
                  )
                : messages.agentsFeature.turnInterrupted}
            </p>
          </div>
        ) : null}
        {subagentInterrupted ? (
          <div className="agents-message__entry agents-message__entry--interrupted">
            <p className="agents-message-stream__interrupted" role="status">
              {t("agentsFeature.subagentInterrupted")}
            </p>
          </div>
        ) : null}
        {shouldShowThinking ? (
          <div className="agents-message__entry agents-message__entry--running">
            <div
              className="agents-message-stream__running"
              role="status"
              aria-live="polite"
            >
              <LoaderCircle
                aria-hidden="true"
                size={13}
                strokeWidth={2}
                className="agents-message__spinner"
              />
              <span>
                {parentOutputStalled
                  ? t("agentsFeature.parentOutputStalled")
                  : messages.agentsFeature.thinking}
              </span>
            </div>
          </div>
        ) : null}
      </div>
      <ScrollNavButton navTarget={navTarget} scrollRef={scrollRef} />
    </div>
  );
});

/** 生成最后一条 entry 的内容签名，用于驱动自动滚动 effect 依赖。 */
function signatureOf(entry: MessageStreamEntry): string {
  const item: AgentTimelineItem = entry.item;
  switch (item.type) {
    case "assistant_message":
    case "reasoning":
      return `${item.type}:${item.text.length}`;
    case "tool_call":
      return `${item.type}:${item.status}:${item.detail.type}`;
    default:
      return item.type;
  }
}
