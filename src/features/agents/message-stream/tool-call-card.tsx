// 单条普通工具调用卡片渲染。
//
// 从 `agent-message-cards.tsx` 拆出以控制主卡片文件体积（≤ 500 行）。

import {
  ChevronRight,
  FileEdit,
  FilePlus,
  FileSearch,
  GitBranch,
  ListChecks,
  LoaderCircle,
  Search,
  Terminal,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "@/components/ui";
import { useI18n } from "../../../shared/i18n/i18n";
import type {
  AgentTimelineItem,
  ToolCallDetail,
  ToolCallStatus,
} from "../agent-stream-types";
import type { SessionFileLinks } from "./session-file-links";
import { ToolCallDetailView } from "./tool-call-detail";
import {
  buildToolCallPresentation,
  hasToolCallDetail,
  type ToolCallPresentation,
} from "./tool-call-presentation";
import { extractTaskUpdateInfo } from "./unknown-tool-payload";

interface ToolCallCardProps {
  item: Extract<AgentTimelineItem, { type: "tool_call" }>;
  entryId?: string;
  logOffset?: number;
  isDetailOpen?: boolean;
  loadError?: string;
  onEntryExpandedChange?: (entryId: string, expanded: boolean) => void;
  sessionFileLinks: SessionFileLinks | undefined;
}

export function ToolCallCard({
  item,
  entryId,
  logOffset,
  isDetailOpen = false,
  loadError,
  onEntryExpandedChange,
  sessionFileLinks,
}: ToolCallCardProps) {
  const { messages } = useI18n();
  const [localOpen, setLocalOpen] = useState(false);
  const open = onEntryExpandedChange ? isDetailOpen : localOpen;
  const setOpen = (next: boolean) => {
    if (onEntryExpandedChange && entryId) {
      onEntryExpandedChange(entryId, next);
      return;
    }
    setLocalOpen(next);
  };
  const presentation = buildToolCallPresentation(
    messages.agentsFeature,
    item.name,
    item.detail,
  );
  const hasExpandableDetail =
    hasToolCallDetail(item.detail) || logOffset != null;
  return (
    <article className="agents-message__entry agents-message__entry--tool">
      <div
        className={`agents-message__tool${
          hasExpandableDetail ? " agents-message__tool--expandable" : ""
        }`}
      >
        {hasExpandableDetail ? (
          <details className="agents-message__tool-details" open={open}>
            <summary
              className="agents-message__tool-header"
              onClick={(event) => {
                event.preventDefault();
                setOpen(!open);
              }}
            >
              <ToolCallHeader
                toolName={item.name}
                detail={item.detail}
                presentation={presentation}
                status={item.status}
                isExpandable
              />
            </summary>
            {open ? (
              <ToolCallDetailView
                name={item.name}
                detail={item.detail}
                sessionFileLinks={sessionFileLinks}
              />
            ) : null}
            {loadError ? (
              <p className="agents-message__tool-error" role="status">
                {loadError}
              </p>
            ) : null}
          </details>
        ) : (
          <>
            <div className="agents-message__tool-header">
              <ToolCallHeader
                toolName={item.name}
                detail={item.detail}
                presentation={presentation}
                status={item.status}
                isExpandable={false}
              />
            </div>
            <ToolCallDetailView
              name={item.name}
              detail={item.detail}
              sessionFileLinks={sessionFileLinks}
            />
          </>
        )}
        {item.error ? (
          <p className="agents-message__tool-error">{item.error}</p>
        ) : null}
      </div>
    </article>
  );
}

function ToolCallHeader({
  toolName,
  detail,
  presentation,
  status,
  isExpandable,
}: {
  toolName: string;
  detail: ToolCallDetail;
  presentation: ToolCallPresentation;
  status: ToolCallStatus;
  isExpandable: boolean;
}) {
  return (
    <>
      <span className="agents-message__tool-name">
        <span className="agents-message__tool-icon" aria-hidden="true">
          <span className="agents-message__tool-type-icon">
            <ToolCallIcon name={toolName} detail={detail} />
          </span>
          {isExpandable ? (
            <ChevronRight
              aria-hidden="true"
              size={13}
              strokeWidth={1.8}
              className="agents-message__tool-expand-icon"
            />
          ) : null}
        </span>
        <span className="agents-message__tool-display-name">
          {presentation.displayName}
        </span>
        {presentation.summary ? (
          <span className="agents-message__tool-summary">
            {presentation.summary}
          </span>
        ) : null}
      </span>
      <ToolCallStatusBadge status={status} />
    </>
  );
}

function ToolCallIcon({
  name,
  detail,
}: {
  name: string;
  detail: ToolCallDetail;
}) {
  switch (detail.type) {
    case "shell":
      return <Terminal aria-hidden="true" size={13} strokeWidth={1.8} />;
    case "read":
      return <FileSearch aria-hidden="true" size={13} strokeWidth={1.8} />;
    case "search":
      return <Search aria-hidden="true" size={13} strokeWidth={1.8} />;
    case "edit":
      return <FileEdit aria-hidden="true" size={13} strokeWidth={1.8} />;
    case "write":
      return <FilePlus aria-hidden="true" size={13} strokeWidth={1.8} />;
    case "sub_agent":
    case "collab_agent":
      return <GitBranch aria-hidden="true" size={13} strokeWidth={1.8} />;
    case "unknown":
      return extractTaskUpdateInfo(name, detail) ? (
        <ListChecks aria-hidden="true" size={13} strokeWidth={1.8} />
      ) : null;
    default:
      return null;
  }
}

function ToolCallStatusBadge({ status }: { status: ToolCallStatus }) {
  const { messages } = useI18n();
  if (status === "completed") {
    return null;
  }
  if (status === "running") {
    return (
      <Badge variant="secondary" className="agents-message__tool-status">
        <LoaderCircle
          aria-hidden="true"
          size={11}
          strokeWidth={2}
          className="agents-message__spinner"
        />
        {messages.agentsFeature.toolRunning}
      </Badge>
    );
  }
  if (status === "failed") {
    return (
      <Badge variant="destructive" className="agents-message__tool-status">
        {messages.agentsFeature.toolFailed}
      </Badge>
    );
  }
  if (status === "canceled") {
    return (
      <Badge variant="outline" className="agents-message__tool-status">
        {messages.agentsFeature.toolCanceled}
      </Badge>
    );
  }
}
