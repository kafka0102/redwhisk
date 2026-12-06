import { useI18n } from "../../../shared/i18n/i18n";
import type { MessageLightboxImage } from "./message-image-lightbox";
import type { SessionFileLinks } from "./session-file-links";
import {
  getResolvedSessionImagePreview,
  useSessionImagePreview,
} from "./use-session-image-preview";

interface UserMessageAttachmentsProps {
  paths: readonly string[];
  sessionFileLinks: SessionFileLinks | undefined;
  onOpenImageLightbox: (images: MessageLightboxImage[], index: number) => void;
}

function buildLoadedGallery(
  paths: readonly string[],
  clickedPath: string,
  sessionFileLinks: SessionFileLinks | undefined,
): { images: MessageLightboxImage[]; index: number } | null {
  const images: MessageLightboxImage[] = [];
  let clickedIndex = -1;

  for (const path of paths) {
    const resolved = getResolvedSessionImagePreview(path, sessionFileLinks);
    if (resolved === null || resolved.url === null) {
      continue;
    }
    const label = resolved.displayName ?? path;
    if (path === clickedPath) {
      clickedIndex = images.length;
    }
    images.push({
      id: path,
      src: resolved.url,
      alt: label,
      title: label,
      width: resolved.width,
      height: resolved.height,
    });
  }

  if (images.length === 0 || clickedIndex < 0) {
    return null;
  }
  return { images, index: clickedIndex };
}

function UserMessageAttachmentThumb({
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
  const label = preview.displayName ?? path.split(/[/\\]/).pop() ?? path;

  if (preview.status === "loading" || preview.status === "idle") {
    return (
      <span className="agents-message__user-thumb-status">
        {t("agentsFeature.imagePreviewLoading", { name: label })}
      </span>
    );
  }

  if (preview.status === "error" || preview.url === null) {
    return (
      <span className="agents-message__user-thumb-status">
        {t("agentsFeature.imagePreviewFailed", { name: label })}
      </span>
    );
  }

  return (
    <button
      type="button"
      className="agents-message__user-thumb-btn"
      aria-label={t("agentsFeature.imagePreviewOpen", { name: label })}
      onClick={() => onSelect(path)}
    >
      <img
        className="agents-message__user-thumb-img"
        src={preview.url}
        alt={label}
      />
    </button>
  );
}

export function UserMessageAttachments({
  paths,
  sessionFileLinks,
  onOpenImageLightbox,
}: UserMessageAttachmentsProps) {
  if (paths.length === 0) {
    return null;
  }

  const handleSelect = (clickedPath: string) => {
    const gallery = buildLoadedGallery(paths, clickedPath, sessionFileLinks);
    if (gallery !== null) {
      onOpenImageLightbox(gallery.images, gallery.index);
    }
  };

  return (
    <div className="agents-message__user-attachments">
      {paths.map((path) => (
        <UserMessageAttachmentThumb
          key={path}
          path={path}
          sessionFileLinks={sessionFileLinks}
          onSelect={handleSelect}
        />
      ))}
    </div>
  );
}
