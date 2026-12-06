import { useState } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import type { MessageLightboxImage } from "./message-image-lightbox";
import type { SessionFileLinks } from "./session-file-links";
import {
  classifyImageSource,
  useSessionImagePreview,
} from "./use-session-image-preview";

export interface MarkdownInlineImageProps {
  src?: string;
  alt?: string;
  title?: string;
  width?: number | null;
  height?: number | null;
  sessionFileLinks?: SessionFileLinks;
  onOpenImageLightbox?: (image: MessageLightboxImage) => void;
}

export function MarkdownInlineImage({
  src,
  alt,
  title,
  width = null,
  height = null,
  sessionFileLinks,
  onOpenImageLightbox,
}: MarkdownInlineImageProps) {
  const { t } = useI18n();
  const [erroredUrl, setErroredUrl] = useState<string | null>(null);

  const trimmedSrc = src?.trim() ?? "";
  const classification =
    trimmedSrc.length === 0
      ? ({ kind: "rejected", reason: "empty" } as const)
      : classifyImageSource(trimmedSrc, sessionFileLinks);

  const preview = useSessionImagePreview(
    classification.kind === "rejected" ? null : trimmedSrc,
    sessionFileLinks,
  );

  const fallbackLabel =
    alt !== undefined && alt.trim().length > 0
      ? alt.trim()
      : title !== undefined && title.trim().length > 0
        ? title.trim()
        : trimmedSrc;

  if (classification.kind === "rejected") {
    return (
      <span className="agents-message__inline-image-fallback">
        {t("agentsFeature.imagePreviewUnavailable", { label: fallbackLabel })}
      </span>
    );
  }

  const displayName =
    preview.displayName ??
    classification.displayName ??
    (fallbackLabel || trimmedSrc);

  const resolvedWidth = preview.width ?? width ?? null;
  const resolvedHeight = preview.height ?? height ?? null;
  const aspectRatioStyle =
    resolvedWidth !== null &&
    resolvedHeight !== null &&
    resolvedWidth > 0 &&
    resolvedHeight > 0
      ? { aspectRatio: `${resolvedWidth} / ${resolvedHeight}` }
      : undefined;

  if (preview.status === "loading" || preview.status === "idle") {
    return (
      <span
        className="agents-message__inline-image-placeholder"
        style={aspectRatioStyle ?? { aspectRatio: "16 / 9" }}
      >
        {t("agentsFeature.imagePreviewLoading", { name: displayName })}
      </span>
    );
  }

  if (
    preview.status === "error" ||
    preview.url === null ||
    erroredUrl === preview.url
  ) {
    return (
      <span className="agents-message__inline-image-fallback">
        {t("agentsFeature.imagePreviewFailed", { name: displayName })}
      </span>
    );
  }

  const loadedUrl = preview.url;
  const accessibleAlt = alt !== undefined && alt.length > 0 ? alt : displayName;
  const lightboxTitle =
    title !== undefined && title.length > 0 ? title : displayName;

  return (
    <span className="agents-message__inline-image">
      <button
        type="button"
        className="agents-message__inline-image-trigger"
        aria-label={t("agentsFeature.imagePreviewOpen", { name: displayName })}
        onClick={() => {
          onOpenImageLightbox?.({
            id: trimmedSrc || loadedUrl,
            src: loadedUrl,
            alt: accessibleAlt,
            title: lightboxTitle,
            width: resolvedWidth,
            height: resolvedHeight,
          });
        }}
      >
        <img
          className="agents-message__inline-image-img"
          src={loadedUrl}
          alt={accessibleAlt}
          title={title}
          width={resolvedWidth ?? undefined}
          height={resolvedHeight ?? undefined}
          style={aspectRatioStyle}
          onError={() => setErroredUrl(loadedUrl)}
        />
      </button>
    </span>
  );
}
