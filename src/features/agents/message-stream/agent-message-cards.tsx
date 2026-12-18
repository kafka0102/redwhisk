// 结构化消息流的卡片渲染层。
//
// 按 `MessageStreamEntry.kind` 分发到对应的子卡片组件。视觉遵循 DESIGN_GUIDE：
// 黑白灰优先、13px body、1px 边框、无阴影、状态不只靠颜色（Badge + 文字）。

import {
  AlertCircle,
  Check,
  ChevronDown,
  ListChecks,
  Sparkles,
} from "lucide-react";
import { memo, useCallback, useMemo, useState } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import type { AgentTimelineItem } from "../agent-stream-types";
import { AgentMarkdown } from "./agent-markdown";
import { deriveAssistantWorkspaceHtmlPreviewPaths } from "./html-prototype-utils";
import {
  MessageImageLightbox,
  type MessageLightboxImage,
} from "./message-image-lightbox";
import type { MessageStreamEntry } from "./message-stream-types";
import type { SessionFileLinks } from "./session-file-links";
import { SubagentActivityGroupCard } from "./subagent-activity-card";
import type { SubagentDisplayItem } from "./subagent-roster";
import { ToolCallCard } from "./tool-call-card";
import { extractUserMessageImageAttachments } from "./use-session-image-preview";
import { UserMessageAttachments } from "./user-message-attachments";
import { UserMessageBubble } from "./user-message-bubble";
import { groupMessageStreamBlocks } from "./worklog-blocks";
import { isTrailingActiveReasoningBlock } from "./reasoning-state";
import { WorklogGroupCard } from "./worklog-group-card";

interface AgentMessageCardsProps {
  entries: MessageStreamEntry[];
  /**
   * 完整未裁剪的流条目（保留 `turn_boundary` 与子智能体工具变更），用于推导
   * 当前轮可预览的 HTML 文件；省略时回退使用 `entries`。
   */
  sourceEntries?: readonly MessageStreamEntry[];
  /** 当前轮次仍在跑。为 false 时，没有时长的思考不再显示「正在思考」。 */
  reasoningInProgress?: boolean;
  expandedEntryIds?: readonly string[];
  entryLoadErrors?: Readonly<Record<string, string>>;
  onEntryExpandedChange?: (entryId: string, expanded: boolean) => void;
  /** 本地文件链接能力；`undefined` 表示本条流未接侧栏（路径只显示文本）。 */
  sessionFileLinks: SessionFileLinks | undefined;
  subagents?: readonly SubagentDisplayItem[];
  agentLabel?: string | null;
  activeSubagentId?: string | null;
  isActive?: boolean;
  onOpenSubagentTab?: (subagentId: string) => void;
}

const NO_WORKSPACE_HTML_PREVIEW_PATHS: readonly string[] = [];
const EMPTY_EXPANDED_IDS: readonly string[] = [];
const EMPTY_LOAD_ERRORS: Readonly<Record<string, string>> = {};

// memo 化：entries 引用不变时跳过整棵卡片树的 map + reconciliation。
// 实例池模式下 sessions 列表刷新不再触发未变 session 的卡片重渲染。
export const AgentMessageCards = memo(function AgentMessageCards({
  entries,
  sourceEntries,
  reasoningInProgress = false,
  expandedEntryIds = EMPTY_EXPANDED_IDS,
  entryLoadErrors = EMPTY_LOAD_ERRORS,
  onEntryExpandedChange,
  sessionFileLinks,
  subagents,
  agentLabel,
  activeSubagentId,
  isActive = true,
  onOpenSubagentTab,
}: AgentMessageCardsProps) {
  const blocks = useMemo(() => groupMessageStreamBlocks(entries), [entries]);
  const workspaceHtmlPreviewPathsByEntryId = useMemo(
    () =>
      deriveAssistantWorkspaceHtmlPreviewPaths(
        sourceEntries ?? entries,
        sessionFileLinks,
      ),
    [entries, sessionFileLinks, sourceEntries],
  );
  const [lightboxState, setLightboxState] = useState<{
    images: MessageLightboxImage[];
    index: number;
  } | null>(null);

  const handleOpenSingleImageLightbox = useCallback(
    (image: MessageLightboxImage) => {
      setLightboxState({ images: [image], index: 0 });
    },
    [],
  );

  const handleOpenGalleryLightbox = useCallback(
    (images: MessageLightboxImage[], index: number) => {
      setLightboxState({ images, index });
    },
    [],
  );

  const handleCloseLightbox = useCallback(() => {
    setLightboxState(null);
  }, []);

  return (
    <>
      {blocks.map((block, blockIndex) =>
        block.kind === "subagent_group" ? (
          <SubagentActivityGroupCard
            key={block.id}
            entries={block.entries}
            subagents={subagents}
            agentLabel={agentLabel}
            activeSubagentId={activeSubagentId}
            isActive={isActive}
            onOpenSubagentTab={onOpenSubagentTab}
          />
        ) : block.kind === "worklog_group" ? (
          <WorklogGroupCard
            key={block.id}
            entries={block.entries}
            viewedImagePaths={block.viewedImagePaths}
            expandedEntryIds={expandedEntryIds}
            entryLoadErrors={entryLoadErrors}
            onEntryExpandedChange={onEntryExpandedChange}
            sessionFileLinks={sessionFileLinks}
            onOpenImageLightbox={handleOpenGalleryLightbox}
          />
        ) : (
          <MessageCard
            key={block.entry.id}
            entry={block.entry}
            reasoningInProgress={isTrailingActiveReasoningBlock(
              blocks,
              blockIndex,
              reasoningInProgress,
            )}
            isStreaming={
              reasoningInProgress &&
              blockIndex === blocks.length - 1 &&
              block.entry.item.type === "assistant_message"
            }
            isDetailOpen={expandedEntryIds.includes(block.entry.id)}
            loadError={entryLoadErrors[block.entry.id]}
            onEntryExpandedChange={onEntryExpandedChange}
            sessionFileLinks={sessionFileLinks}
            workspaceHtmlPreviewPaths={
              block.entry.item.type === "assistant_message"
                ? (workspaceHtmlPreviewPathsByEntryId.get(block.entry.id) ??
                  NO_WORKSPACE_HTML_PREVIEW_PATHS)
                : undefined
            }
            onOpenSingleImageLightbox={handleOpenSingleImageLightbox}
            onOpenGalleryLightbox={handleOpenGalleryLightbox}
          />
        ),
      )}
      {lightboxState !== null ? (
        <MessageImageLightbox
          key={`${lightboxState.index}:${lightboxState.images.map((image) => image.id).join("|")}`}
          images={lightboxState.images}
          initialIndex={lightboxState.index}
          onClose={handleCloseLightbox}
        />
      ) : null}
    </>
  );
});

interface MessageCardProps {
  entry: MessageStreamEntry;
  reasoningInProgress: boolean;
  isStreaming?: boolean;
  isDetailOpen: boolean;
  loadError?: string;
  onEntryExpandedChange?: (entryId: string, expanded: boolean) => void;
  sessionFileLinks: SessionFileLinks | undefined;
  workspaceHtmlPreviewPaths?: readonly string[];
  onOpenSingleImageLightbox: (image: MessageLightboxImage) => void;
  onOpenGalleryLightbox: (
    images: MessageLightboxImage[],
    index: number,
  ) => void;
}

function areStringListsEqual(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  if (left === right) {
    return true;
  }
  if (
    left === undefined ||
    right === undefined ||
    left.length !== right.length
  ) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return false;
    }
  }
  return true;
}

function areMessageCardPropsEqual(
  prev: MessageCardProps,
  next: MessageCardProps,
): boolean {
  return (
    prev.entry === next.entry &&
    prev.reasoningInProgress === next.reasoningInProgress &&
    prev.isStreaming === next.isStreaming &&
    prev.isDetailOpen === next.isDetailOpen &&
    prev.loadError === next.loadError &&
    prev.onEntryExpandedChange === next.onEntryExpandedChange &&
    prev.sessionFileLinks === next.sessionFileLinks &&
    prev.onOpenSingleImageLightbox === next.onOpenSingleImageLightbox &&
    prev.onOpenGalleryLightbox === next.onOpenGalleryLightbox &&
    areStringListsEqual(
      prev.workspaceHtmlPreviewPaths,
      next.workspaceHtmlPreviewPaths,
    )
  );
}

const MessageCard = memo(function MessageCard({
  entry,
  reasoningInProgress,
  isStreaming,
  isDetailOpen,
  loadError,
  onEntryExpandedChange,
  sessionFileLinks,
  workspaceHtmlPreviewPaths,
  onOpenSingleImageLightbox,
  onOpenGalleryLightbox,
}: MessageCardProps) {
  const { messages } = useI18n();
  const item = entry.item;
  switch (item.type) {
    case "user_message":
      return (
        <UserMessageCard
          item={item}
          sessionFileLinks={sessionFileLinks}
          onOpenImageLightbox={onOpenGalleryLightbox}
        />
      );
    case "assistant_message":
      return (
        <AssistantMessageCard
          item={item}
          isStreaming={isStreaming}
          sessionFileLinks={sessionFileLinks}
          workspaceHtmlPreviewPaths={workspaceHtmlPreviewPaths}
          onOpenImageLightbox={onOpenSingleImageLightbox}
        />
      );
    case "reasoning":
      return (
        <ReasoningCard
          item={item}
          inProgress={reasoningInProgress}
          thinkingLabel={messages.agentsFeature.reasoningTitle}
          settledLabel={messages.agentsFeature.reasoningSettled}
          completedLabel={messages.agentsFeature.reasoningDuration}
        />
      );
    case "tool_call":
      return (
        <ToolCallCard
          item={item}
          entryId={entry.id}
          logOffset={entry.logOffset}
          isDetailOpen={isDetailOpen}
          loadError={loadError}
          onEntryExpandedChange={onEntryExpandedChange}
          sessionFileLinks={sessionFileLinks}
        />
      );
    case "todo":
      return <TodoCard item={item} />;
    case "error":
      return <ErrorCard item={item} />;
    case "compaction":
      return <CompactionCard item={item} />;
    default:
      return null;
  }
}, areMessageCardPropsEqual);

function UserMessageCard({
  item,
  sessionFileLinks,
  onOpenImageLightbox,
}: {
  item: Extract<AgentTimelineItem, { type: "user_message" }>;
  sessionFileLinks: SessionFileLinks | undefined;
  onOpenImageLightbox: (images: MessageLightboxImage[], index: number) => void;
}) {
  const imageAttachmentPaths = useMemo(
    () => extractUserMessageImageAttachments(item.text, sessionFileLinks),
    [item.text, sessionFileLinks],
  );
  return (
    <article className="agents-message__entry agents-message__entry--user">
      <UserMessageBubble text={item.text}>
        {imageAttachmentPaths.length > 0 ? (
          <UserMessageAttachments
            paths={imageAttachmentPaths}
            sessionFileLinks={sessionFileLinks}
            onOpenImageLightbox={onOpenImageLightbox}
          />
        ) : null}
      </UserMessageBubble>
    </article>
  );
}

function AssistantMessageCard({
  item,
  isStreaming,
  sessionFileLinks,
  workspaceHtmlPreviewPaths,
  onOpenImageLightbox,
}: {
  item: Extract<AgentTimelineItem, { type: "assistant_message" }>;
  isStreaming?: boolean;
  sessionFileLinks: SessionFileLinks | undefined;
  workspaceHtmlPreviewPaths?: readonly string[];
  onOpenImageLightbox: (image: MessageLightboxImage) => void;
}) {
  return (
    <article className="agents-message__entry agents-message__entry--assistant">
      <div className="agents-message__bubble agents-message__bubble--assistant">
        <AgentMarkdown
          isStreaming={isStreaming}
          sessionFileLinks={sessionFileLinks}
          workspaceHtmlPreviewPaths={workspaceHtmlPreviewPaths}
          onOpenImageLightbox={onOpenImageLightbox}
        >
          {item.text}
        </AgentMarkdown>
      </div>
    </article>
  );
}

function ReasoningCard({
  item,
  inProgress,
  thinkingLabel,
  settledLabel,
  completedLabel,
}: {
  item: Extract<AgentTimelineItem, { type: "reasoning" }>;
  inProgress: boolean;
  thinkingLabel: string;
  settledLabel: string;
  /** 已完成 reasoning 的时长文案 formatter：入参为秒。 */
  completedLabel: (seconds: number) => string;
}) {
  // durationMs 表示这块思考已经结束；只有轮次仍在跑且位于消息流末尾的
  // 无时长思考块才处于活跃态，其余前序或已结束轮次的思考块一律结算。
  const isActiveReasoning = item.durationMs == null && inProgress;
  const label =
    item.durationMs != null
      ? completedLabel(Math.max(1, Math.round(item.durationMs / 1000)))
      : isActiveReasoning
        ? thinkingLabel
        : settledLabel;
  return (
    <article className="agents-message__entry agents-message__entry--reasoning">
      <details className="agents-message__reasoning">
        <summary
          className={`agents-message__reasoning-summary${
            isActiveReasoning
              ? " agents-message__reasoning-summary--active"
              : ""
          }`}
          data-reasoning-state={isActiveReasoning ? "active" : "settled"}
        >
          {isActiveReasoning ? (
            <Sparkles
              aria-hidden="true"
              size={13}
              strokeWidth={1.8}
              className="agents-message__reasoning-icon agents-message__reasoning-icon--active"
            />
          ) : (
            <Check
              aria-hidden="true"
              size={13}
              strokeWidth={1.8}
              className="agents-message__reasoning-icon agents-message__reasoning-icon--settled"
            />
          )}
          <span>{label}</span>
          <ChevronDown
            aria-hidden="true"
            size={13}
            strokeWidth={1.8}
            className="agents-message__summary-chevron"
          />
        </summary>
        <p className="agents-message__reasoning-text">{item.text}</p>
      </details>
    </article>
  );
}

function TodoCard({
  item,
}: {
  item: Extract<AgentTimelineItem, { type: "todo" }>;
}) {
  const { messages, t } = useI18n();
  return (
    <article className="agents-message__entry agents-message__entry--todo">
      <div className="agents-message__todo">
        <div className="agents-message__todo-header">
          <ListChecks aria-hidden="true" size={13} strokeWidth={1.8} />
          <span>{messages.agentsFeature.todoList}</span>
        </div>
        <ul className="agents-message__todo-list">
          {item.items.map((todo, index) => (
            <li
              key={`${index}-${todo.text}`}
              className={`agents-message__todo-item${
                todo.completed ? " agents-message__todo-item--done" : ""
              }`}
            >
              <span
                className="agents-message__todo-check"
                aria-hidden="true"
                aria-label={
                  todo.completed
                    ? t("agentsFeature.todoCompleted")
                    : t("agentsFeature.todoIncomplete")
                }
              >
                {todo.completed ? "✓" : "○"}
              </span>
              <span className="agents-message__todo-text">{todo.text}</span>
            </li>
          ))}
        </ul>
      </div>
    </article>
  );
}

function ErrorCard({
  item,
}: {
  item: Extract<AgentTimelineItem, { type: "error" }>;
}) {
  return (
    <article className="agents-message__entry agents-message__entry--error">
      <div className="agents-message__error">
        <AlertCircle aria-hidden="true" size={13} strokeWidth={1.8} />
        <p>{item.message}</p>
      </div>
    </article>
  );
}

function CompactionCard({
  item: _item,
}: {
  item: Extract<AgentTimelineItem, { type: "compaction" }>;
}) {
  const { messages } = useI18n();
  return (
    <article className="agents-message__entry agents-message__entry--compaction">
      <p className="agents-message__compaction">
        {messages.agentsFeature.contextCompacted}
      </p>
    </article>
  );
}
