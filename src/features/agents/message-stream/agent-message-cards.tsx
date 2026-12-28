// 结构化消息流的卡片渲染层。
//
// 按 `MessageStreamEntry.kind` 分发到对应的子卡片组件。视觉遵循 DESIGN_GUIDE：
// 黑白灰优先、13px body、1px 边框、无阴影、状态不只靠颜色（Badge + 文字）。

import { memo, useCallback, useMemo, useState } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import type { AgentTimelineItem } from "../agent-stream-types";
import { AgentMarkdown } from "./agent-markdown";
import { deriveAssistantWorkspaceHtmlPreviewPaths } from "./html-prototype-utils";
import {
  MessageImageLightbox,
  type MessageLightboxImage,
} from "./message-image-lightbox";
import {
  MESSAGE_STREAM_INITIAL_WINDOW_BLOCKS,
  sliceMessageStreamWindow,
} from "./message-stream-render-window";
import {
  CompactionCard,
  ErrorCard,
  ReasoningCard,
  TodoCard,
} from "./message-stream-simple-cards";
import type { MessageStreamEntry } from "./message-stream-types";
import type { SessionFileLinks } from "./session-file-links";
import { SubagentActivityGroupCard } from "./subagent-activity-card";
import type { SubagentDisplayItem } from "./subagent-roster";
import { ToolCallCard } from "./tool-call-card";
import { resolveUserMessageAttachments } from "./session-image-source";
import { UserMessageAttachments } from "./user-message-attachments";
import { UserMessageBubble } from "./user-message-bubble";
import {
  groupMessageStreamBlocks,
  type StreamRenderBlock,
} from "./worklog-blocks";
import { isTrailingActiveReasoningBlock } from "./reasoning-state";
import { WorklogGroupCard } from "./worklog-group-card";

interface AgentMessageCardsProps {
  entries: MessageStreamEntry[];
  /** 已切片的渲染块；省略时内部按尾部 48 块窗口切片。 */
  blocks?: readonly StreamRenderBlock[];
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
  blocks,
  sourceEntries,
  reasoningInProgress = false,
  expandedEntryIds = EMPTY_EXPANDED_IDS,
  entryLoadErrors = EMPTY_LOAD_ERRORS,
  onEntryExpandedChange,
  sessionFileLinks,
  subagents,
  agentLabel,
  activeSubagentId,
  isActive,
  onOpenSubagentTab,
}: AgentMessageCardsProps) {
  const renderedBlocks = useMemo(() => {
    if (blocks !== undefined) {
      return blocks;
    }
    return sliceMessageStreamWindow(
      groupMessageStreamBlocks(entries),
      MESSAGE_STREAM_INITIAL_WINDOW_BLOCKS,
    ).visibleBlocks;
  }, [blocks, entries]);
  const expandedEntryIdSet = useMemo(
    () => new Set(expandedEntryIds),
    [expandedEntryIds],
  );
  // 使用未裁剪的 sourceEntries（窗口已封顶 <= 300 条）以保留跨 turn_boundary / 子智能体工具的 HTML 原型预览契约。
  const htmlPreviewSourceEntries = sourceEntries ?? entries;
  const workspaceHtmlPreviewPathsByEntryId = useMemo(
    () =>
      deriveAssistantWorkspaceHtmlPreviewPaths(
        htmlPreviewSourceEntries,
        sessionFileLinks,
      ),
    [htmlPreviewSourceEntries, sessionFileLinks],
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
      {renderedBlocks.map((block, blockIndex) =>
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
              renderedBlocks,
              blockIndex,
              reasoningInProgress,
            )}
            isStreaming={
              reasoningInProgress &&
              blockIndex === renderedBlocks.length - 1 &&
              block.entry.item.type === "assistant_message"
            }
            isDetailOpen={expandedEntryIdSet.has(block.entry.id)}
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
  const attachments = useMemo(
    () => resolveUserMessageAttachments(item, sessionFileLinks),
    [item, sessionFileLinks],
  );
  return (
    <article className="agents-message__entry agents-message__entry--user">
      <UserMessageBubble text={item.text}>
        {attachments.images.length > 0 || attachments.files.length > 0 ? (
          <UserMessageAttachments
            images={attachments.images}
            files={attachments.files}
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
