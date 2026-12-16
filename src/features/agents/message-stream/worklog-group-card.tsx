// WorkLog 同轮普通工具分组折叠卡片与外露图片缩略图条。
//
// 默认折叠为单行摘要；展开后逐条渲染 `ToolCallCard` 并完整透传 `logOffset` 与
// `expandedEntryIds` / `entryLoadErrors` / `onEntryExpandedChange`，保证按字节偏移
// 懒回读。组内涉及图片路径时，无论折叠还是展开都在底部外露缩略图条并接入统一 Lightbox。

import { ChevronRight, Image as ImageIcon } from "lucide-react";
import { memo, useState } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import type { MessageLightboxImage } from "./message-image-lightbox";
import type { MessageStreamEntry } from "./message-stream-types";
import type { SessionFileLinks } from "./session-file-links";
import { ToolCallCard } from "./tool-call-card";
import {
  buildLoadedImageGallery,
  useSessionImagePreview,
} from "./use-session-image-preview";

export interface WorklogGroupCardProps {
  entries: readonly MessageStreamEntry[];
  viewedImagePaths: readonly string[];
  expandedEntryIds?: readonly string[];
  entryLoadErrors?: Readonly<Record<string, string>>;
  onEntryExpandedChange?: (entryId: string, expanded: boolean) => void;
  sessionFileLinks: SessionFileLinks | undefined;
  onOpenImageLightbox?: (images: MessageLightboxImage[], index: number) => void;
}

function extractFallbackImageName(rawPath: string): string {
  const withoutQuery = rawPath.trim().split(/[?#]/, 1)[0] ?? rawPath;
  const segments = withoutQuery
    .replace(/\\/g, "/")
    .split("/")
    .filter((segment) => segment.length > 0);
  return segments[segments.length - 1] ?? rawPath;
}

function WorklogImageThumbnail({
  path,
  sessionFileLinks,
  onSelect,
}: {
  path: string;
  sessionFileLinks: SessionFileLinks | undefined;
  onSelect: (path: string) => void;
}) {
  const { t } = useI18n();
  const preview = useSessionImagePreview(path, sessionFileLinks);
  const label = preview.displayName ?? extractFallbackImageName(path);

  if (preview.status === "loaded" && preview.url !== null) {
    return (
      <button
        type="button"
        className="agents-message__worklog-thumb"
        aria-label={t("agentsFeature.imagePreviewOpen", { name: label })}
        title={label}
        onClick={() => onSelect(path)}
      >
        <img
          className="agents-message__worklog-thumb-img"
          src={preview.url}
          alt={label}
        />
        <span className="agents-message__worklog-thumb-caption">{label}</span>
      </button>
    );
  }

  return (
    <div
      className="agents-message__worklog-thumb agents-message__worklog-thumb--placeholder"
      title={t("agentsFeature.worklogViewedImage", { name: label })}
    >
      <div className="agents-message__worklog-thumb-placeholder-box">
        <ImageIcon
          aria-hidden="true"
          size={14}
          strokeWidth={1.7}
          className="agents-message__worklog-thumb-placeholder-icon"
        />
      </div>
      <span className="agents-message__worklog-thumb-caption">{label}</span>
    </div>
  );
}

const EMPTY_EXPANDED_IDS: readonly string[] = [];
const EMPTY_LOAD_ERRORS: Readonly<Record<string, string>> = {};

function areArrayItemsSameRef<T>(
  left: readonly T[],
  right: readonly T[],
): boolean {
  if (left === right) {
    return true;
  }
  if (left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return false;
    }
  }
  return true;
}

function areGroupEntryStatesEqual(
  entries: readonly MessageStreamEntry[],
  prevExpandedIds: readonly string[],
  nextExpandedIds: readonly string[],
  prevErrors: Readonly<Record<string, string>>,
  nextErrors: Readonly<Record<string, string>>,
): boolean {
  const sameExpanded = prevExpandedIds === nextExpandedIds;
  const sameErrors = prevErrors === nextErrors;
  if (sameExpanded && sameErrors) {
    return true;
  }
  for (const entry of entries) {
    if (
      !sameExpanded &&
      prevExpandedIds.includes(entry.id) !== nextExpandedIds.includes(entry.id)
    ) {
      return false;
    }
    if (!sameErrors && prevErrors[entry.id] !== nextErrors[entry.id]) {
      return false;
    }
  }
  return true;
}

function areWorklogGroupPropsEqual(
  prev: WorklogGroupCardProps,
  next: WorklogGroupCardProps,
): boolean {
  return (
    prev.onEntryExpandedChange === next.onEntryExpandedChange &&
    prev.sessionFileLinks === next.sessionFileLinks &&
    prev.onOpenImageLightbox === next.onOpenImageLightbox &&
    areArrayItemsSameRef(prev.entries, next.entries) &&
    areArrayItemsSameRef(prev.viewedImagePaths, next.viewedImagePaths) &&
    areGroupEntryStatesEqual(
      next.entries,
      prev.expandedEntryIds ?? EMPTY_EXPANDED_IDS,
      next.expandedEntryIds ?? EMPTY_EXPANDED_IDS,
      prev.entryLoadErrors ?? EMPTY_LOAD_ERRORS,
      next.entryLoadErrors ?? EMPTY_LOAD_ERRORS,
    )
  );
}

/** 渲染同轮连续普通工具的折叠组卡片，并在底部外露组内图片缩略图条。 */
export const WorklogGroupCard = memo(function WorklogGroupCard({
  entries,
  viewedImagePaths,
  expandedEntryIds = EMPTY_EXPANDED_IDS,
  entryLoadErrors = EMPTY_LOAD_ERRORS,
  onEntryExpandedChange,
  sessionFileLinks,
  onOpenImageLightbox,
}: WorklogGroupCardProps) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);

  const handleSelectImage = (clickedPath: string) => {
    if (!onOpenImageLightbox) {
      return;
    }
    const gallery = buildLoadedImageGallery(
      viewedImagePaths,
      clickedPath,
      sessionFileLinks,
    );
    if (gallery !== null) {
      onOpenImageLightbox(gallery.images, gallery.index);
    }
  };

  return (
    <article className="agents-message__entry agents-message__entry--worklog">
      <div className="agents-message__worklog">
        <button
          type="button"
          className="agents-message__worklog-head"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          <span className="agents-message__worklog-head-left">
            <ChevronRight
              aria-hidden="true"
              size={13}
              strokeWidth={1.8}
              className="agents-message__worklog-chevron"
            />
            <span>
              {t("agentsFeature.worklogSummary", { count: entries.length })}
            </span>
          </span>
          <span className="agents-message__worklog-toggle">
            {expanded
              ? t("agentsFeature.worklogCollapse")
              : t("agentsFeature.worklogExpand")}
          </span>
        </button>

        {expanded ? (
          <div className="agents-message__worklog-body">
            {entries.map((entry) =>
              entry.item.type === "tool_call" ? (
                <ToolCallCard
                  key={entry.id}
                  item={entry.item}
                  entryId={entry.id}
                  logOffset={entry.logOffset}
                  isDetailOpen={expandedEntryIds.includes(entry.id)}
                  loadError={entryLoadErrors[entry.id]}
                  onEntryExpandedChange={onEntryExpandedChange}
                  sessionFileLinks={sessionFileLinks}
                />
              ) : null,
            )}
          </div>
        ) : null}

        {viewedImagePaths.length > 0 ? (
          <div className="agents-message__worklog-images">
            {viewedImagePaths.map((path) => (
              <WorklogImageThumbnail
                key={path}
                path={path}
                sessionFileLinks={sessionFileLinks}
                onSelect={handleSelectImage}
              />
            ))}
          </div>
        ) : null}
      </div>
    </article>
  );
}, areWorklogGroupPropsEqual);
