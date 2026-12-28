// Agent 结构化会话视图：组合消息流 + 权限卡片 + composer。
//
// 解决双订阅问题：本组件调一次 `useAgentMessageStream` 拿到 `{ state, dispatch }`，
// 把 `state` 下传给 `AgentMessageStreamView`（纯渲染），把 `turnStatus` / `usage` /
// `currentModelId` 下传给 `AgentComposer`，避免消息流与 composer 各自订阅形成双数据源。
// 若外层工作区已通过 `stream` prop 注入订阅，直接复用，不再重复读取 timeline。
//
// 权限卡片消费 `state.pendingPermissions`；用户点击审批后由 reducer 的
// `permission_resolved` 事件自动移除。乐观用户消息合并：composer 发送成功后经
// `onMessageSent` 回调 dispatch `OPTIMISTIC_USER_MESSAGE`，立即在流中展示用户消息。
//
// 性能优化：使用 LRU 缓存 session 状态，切换时立即恢复，避免重新读取 timeline。
//
// 规范遵循（agent-development-rules.md / DESIGN_GUIDE）：
// - L188：composer 是 Codex Session View 底部固定输入框
// - L214：上下文窗口用量来自 usage_updated 事件 → state.usage

import {
  useCallback,
  useEffect,
  memo,
  useMemo,
  useRef,
  type Dispatch,
} from "react";

import { AgentComposer } from "../composer/agent-composer";
import { canSteerRunningTurnForAgent } from "../composer/steer-running-turn";
import { formatAgentTypeLabel } from "../agent-visuals";
import { AgentMessageStreamView } from "../message-stream/agent-message-stream";
import { useExpandTimelineEntry } from "../message-stream/use-expand-timeline-entry";
import { useAgentMessageStream } from "../message-stream/use-agent-message-stream";
import { PermissionCard } from "../message-stream/permission-card";
import {
  computeEffectiveTurnStatus,
  projectMessageStream,
  turnStatusForComposer,
} from "../message-stream/output-source";
import {
  buildSortedSubagentItems,
  type SubagentDisplayItem,
} from "../message-stream/subagent-roster";
import { useI18n } from "../../../shared/i18n/i18n";
import { isTerminalIssueStatus } from "../../../shared/issues/issue-stages";
import {
  resumeAgentSession,
  type AgentMessageAttachment,
  type AgentSessionAttention,
  type AgentSessionStatus,
  type AgentType,
  type IssueStatus,
} from "../agent-session-commands";
import { shouldAutoScrollJsonSessionOnReturn } from "../message-stream/message-stream-return-scroll";
import type {
  MessageStreamAction,
  MessageStreamState,
} from "../message-stream/message-stream-types";
import type { SessionFileLinks } from "../message-stream/session-file-links";
import { useHomePath } from "../../../shared/paths/use-home-path";

// eslint-disable-next-line react-refresh/only-export-components -- 保持既有导出以兼容单测，实际定义在 output-source.ts
export { computeEffectiveTurnStatus };

export interface AgentSessionStreamHandle {
  state: MessageStreamState;
  dispatch: Dispatch<MessageStreamAction>;
  isSyncing?: boolean;
  hasPendingHiddenSync?: () => boolean;
  syncVersion?: number;
  loadEarlier?: () => void;
  loadLater?: () => void;
  jumpToLatest?: () => void;
}

interface AgentSessionViewProps {
  projectId: number;
  sessionId: number;
  agentType: AgentType;
  agentProfileId?: number | null;
  agentProfileName?: string | null;
  sessionStatus?: AgentSessionStatus;
  attention?: AgentSessionAttention;
  issueNumber?: number | null;
  issueStatus?: IssueStatus | null;
  isTurnRunning?: boolean;
  /** 本 session 是否为当前选中的 session（实例池模式下未被 hidden 遮蔽）。
   * 透传给消息流，用于在切换到本 session 时定位到底部。 */
  isActive?: boolean;
  /** 已完成回看切到只读消息流。未传时仍按 Issue 已完成或完成态独立会话隐藏输入。 */
  readOnly?: boolean;
  /** 是否为已完成 Session（含已完成 Issue 与已完成归档的独立 Session）。 */
  isCompletedSession?: boolean;
  /** 本 session 工作区根绝对路径；用于把消息里的绝对路径 / `~/` 收成工作区相对路径。 */
  workspacePath?: string | null;
  /** 打开本 session 工作区内的文件（由 `AgentsActivity` 透传
   * `workspaceCache.openFilePathForSession`）。缺省时消息里的本地路径只显示文本。
   * 必须传稳定引用：内联包装会在流式重渲染时换掉能力对象身份，破坏 memo 浅比较。 */
  onOpenFilePath?: (sessionId: number, filePath: string) => void;
  /** 外层已订阅好的消息流；传入时复用，不再重复调用 `useAgentMessageStream`。 */
  stream?: AgentSessionStreamHandle;
  /** 当前中区激活的 Subagent ID，用于在主消息流卡片中高亮对应行。 */
  activeSubagentId?: string | null;
  /** 点击主消息流中的 Subagent 行时回调，由工作区宿主打开独立 Tab。 */
  onOpenSubagentTab?: (subagentId: string) => void;
  /** 可选：仅用于未由 `JsonSessionWorkspaceHost` 托管的场景（如小队成员 Tab）上报花名册。 */
  onSessionSubagentsChange?: (
    sessionId: number,
    subagents: SubagentDisplayItem[],
  ) => void;
}

// memo 化：props 均为 primitive（projectId/sessionId/agentType/sessionStatus/
// issueStatus/isTurnRunning/workspacePath）或稳定回调（onOpenFilePath 来自
// workspaceCache，身份稳定）。实例池模式下 sessions 列表刷新会传入新 session
// 对象引用，但字段值不变时 memo 浅比较可跳过重渲染，避免常驻实例全量重跑
// 消息流 reconciliation（这是切回大 session 极慢的根因）。
export const AgentSessionView = memo(function AgentSessionView(
  props: AgentSessionViewProps,
) {
  if (props.stream) {
    return <AgentSessionViewInner {...props} stream={props.stream} />;
  }
  return <ConnectedAgentSessionView {...props} />;
});

function isAgentSessionReadOnly({
  readOnly,
  isCompletedSession,
  issueStatus,
}: Pick<
  AgentSessionViewProps,
  "readOnly" | "isCompletedSession" | "issueStatus"
>): boolean {
  return Boolean(
    readOnly || isCompletedSession || isTerminalIssueStatus(issueStatus),
  );
}

function ConnectedAgentSessionView(
  props: Omit<AgentSessionViewProps, "stream">,
) {
  const isReadOnly = isAgentSessionReadOnly(props);
  const stream = useAgentMessageStream({
    projectId: props.projectId,
    sessionId: props.sessionId,
    readOnly: isReadOnly,
    isActive: props.isActive,
  });
  return <AgentSessionViewInner {...props} stream={stream} />;
}

interface AgentSessionViewInnerProps extends Omit<
  AgentSessionViewProps,
  "stream"
> {
  stream: AgentSessionStreamHandle;
}

function AgentSessionViewInner({
  projectId,
  sessionId,
  agentType,
  agentProfileId,
  agentProfileName,
  sessionStatus = "running",
  attention,
  issueNumber = null,
  issueStatus = null,
  isTurnRunning = false,
  isActive = true,
  readOnly = false,
  isCompletedSession = false,
  workspacePath = null,
  onOpenFilePath,
  stream,
  activeSubagentId = null,
  onOpenSubagentTab,
  onSessionSubagentsChange,
}: AgentSessionViewInnerProps) {
  const { messages, t } = useI18n();
  const homePath = useHomePath();
  const { state, dispatch } = stream;
  const onEntryExpandedChange = useExpandTimelineEntry(
    projectId,
    sessionId,
    state,
    dispatch,
  );
  const isReadOnly = isAgentSessionReadOnly({
    readOnly,
    isCompletedSession,
    issueStatus,
  });
  const canUseExternalTurnRunning = sessionStatus === "running" && !isReadOnly;

  // 使用 useMemo 避免不必要的重新计算
  const effectiveTurnStatus = useMemo(
    () =>
      computeEffectiveTurnStatus(
        state.turnStatus,
        isTurnRunning,
        canUseExternalTurnRunning,
      ),
    [canUseExternalTurnRunning, isTurnRunning, state.turnStatus],
  );
  const outputView = useMemo(
    () =>
      projectMessageStream(state, "main", effectiveTurnStatus === "running"),
    [effectiveTurnStatus, state],
  );
  const subagents = useMemo(
    () =>
      buildSortedSubagentItems(
        state.subagents ?? [],
        effectiveTurnStatus === "running",
        (ordinal) => t("agentsFeature.subagentDefaultName", { ordinal }),
      ),
    [effectiveTurnStatus, state.subagents, t],
  );
  const lastReportedSubagentsRef = useRef<{
    sessionId: number;
    subagents: SubagentDisplayItem[];
  } | null>(null);
  useEffect(() => {
    if (sessionId <= 0 || !isActive || !state.isInitialized) {
      return;
    }
    const last = lastReportedSubagentsRef.current;
    if (
      last !== null &&
      last.sessionId === sessionId &&
      last.subagents === subagents
    ) {
      return;
    }
    lastReportedSubagentsRef.current = { sessionId, subagents };
    onSessionSubagentsChange?.(sessionId, subagents);
  }, [
    isActive,
    onSessionSubagentsChange,
    sessionId,
    state.isInitialized,
    subagents,
  ]);
  const agentLabel =
    agentProfileName?.trim() || formatAgentTypeLabel(agentType);

  const shouldResumeBeforeSend = sessionStatus !== "running" && !isReadOnly;
  const resumeBeforeSend = useCallback(async () => {
    if (!shouldResumeBeforeSend) {
      return;
    }
    await resumeAgentSession({ projectId, sessionId });
  }, [projectId, sessionId, shouldResumeBeforeSend]);

  // 单一稳定能力对象：`openFilePath` 绑定本 session，`sessionFileLinks` 只在
  // projectId / sessionId / 工作区路径 / home 或回调变化时重建，保持下游 memo 有效。
  const openFilePath = useCallback(
    (filePath: string) => {
      onOpenFilePath?.(sessionId, filePath);
    },
    [onOpenFilePath, sessionId],
  );
  const sessionFileLinks = useMemo<SessionFileLinks | undefined>(
    () =>
      onOpenFilePath === undefined
        ? undefined
        : {
            projectId,
            sessionId,
            workspacePath,
            homePath,
            issueNumber,
            verifyFileLinks: isReadOnly,
            openFilePath,
          },
    [
      homePath,
      isReadOnly,
      issueNumber,
      onOpenFilePath,
      openFilePath,
      projectId,
      sessionId,
      workspacePath,
    ],
  );

  const streamViewState = useMemo(
    () =>
      outputView.entries === state.entries
        ? state
        : { ...state, entries: outputView.entries },
    [outputView.entries, state],
  );
  const handleMessageSent = useCallback(
    (message: string, attachments?: AgentMessageAttachment[]) => {
      if (attachments && attachments.length > 0) {
        dispatch({
          type: "OPTIMISTIC_USER_MESSAGE",
          text: message,
          attachments,
        });
        return;
      }
      dispatch({ type: "OPTIMISTIC_USER_MESSAGE", text: message });
    },
    [dispatch],
  );

  const autoScrollOnActivate = shouldAutoScrollJsonSessionOnReturn({
    effectiveTurnStatus,
    pendingPermissionsCount: state.pendingPermissions.length,
    attention,
  });

  return (
    <div
      className="agents-session-view"
      aria-label={messages.agentsFeature.structuredSessionView}
    >
      {/* 消息流区域先显示轻量加载态，再恢复缓存或历史 timeline。 */}
      <AgentMessageStreamView
        state={streamViewState}
        sourceEntries={state.entries}
        activityEntries={state.entries}
        isTurnRunning={canUseExternalTurnRunning && isTurnRunning}
        agentType={agentType}
        isActive={isActive}
        isSyncing={stream.isSyncing}
        hasPendingHiddenSync={stream.hasPendingHiddenSync}
        syncVersion={stream.syncVersion}
        autoScrollOnActivate={autoScrollOnActivate}
        sessionId={sessionId}
        onEntryExpandedChange={onEntryExpandedChange}
        onLoadEarlier={stream.loadEarlier}
        onLoadLater={stream.loadLater}
        onJumpToLatest={stream.jumpToLatest}
        sessionFileLinks={sessionFileLinks}
        subagents={subagents}
        agentLabel={agentLabel}
        activeSubagentId={activeSubagentId}
        onOpenSubagentTab={onOpenSubagentTab}
      />

      {isReadOnly ? null : (
        <>
          <div className="agents-session-view__permissions">
            {state.pendingPermissions.map((request) => (
              <PermissionCard
                key={request.id}
                request={request}
                projectId={projectId}
                sessionId={sessionId}
              />
            ))}
          </div>
          <AgentComposer
            key={sessionId}
            projectId={projectId}
            sessionId={sessionId}
            agentProfileId={agentProfileId}
            agentProfileName={agentProfileName}
            agentType={agentType}
            workspacePath={workspacePath}
            canSteerRunningTurn={canSteerRunningTurnForAgent(agentType)}
            turnStatus={turnStatusForComposer(
              effectiveTurnStatus,
              state.subagents,
            )}
            usage={state.usage}
            currentModelId={state.model}
            currentEffort={state.effort}
            isReadOnly={false}
            onBeforeSend={resumeBeforeSend}
            onBeforeSelectModel={resumeBeforeSend}
            onBeforeSetEffort={resumeBeforeSend}
            onMessageSent={handleMessageSent}
          />
        </>
      )}
    </div>
  );
}
