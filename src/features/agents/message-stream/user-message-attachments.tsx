import { openPath } from "@tauri-apps/plugin-opener";
import { FileText, Paperclip } from "lucide-react";

import type { AgentMessageAttachment } from "../../../shared/commands/standalone-agent-session-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { toast } from "../../../shared/toast";
import type { MessageLightboxImage } from "./message-image-lightbox";
import type { SessionFileLinks } from "./session-file-links";
import type { UserMessageImageAttachment } from "./session-image-source";
import {
  buildLoadedImageGallery,
  useSessionImagePreview,
} from "./use-session-image-preview";

export interface UserMessageAttachmentsProps {
  /** 兼容旧调用方（如 `TeamCollabUserCard`）；与 `images` 同时传入时优先使用 `images`。 */
  paths?: readonly string[];
  images?: readonly UserMessageImageAttachment[];
  files?: readonly AgentMessageAttachment[];
  sessionFileLinks: SessionFileLinks | undefined;
  onOpenImageLightbox: (images: MessageLightboxImage[], index: number) => void;
}

function extractFileName(path: string): string {
  return path.split(/[/\\]/).pop() || path;
}

function isDocumentAttachmentKind(
  kind: AgentMessageAttachment["kind"],
): boolean {
  return kind === "pdf" || kind === "word" || kind === "text";
}

function UserMessageAttachmentThumb({
  image,
  sessionFileLinks,
  onSelect,
}: {
  image: UserMessageImageAttachment;
  sessionFileLinks: SessionFileLinks | undefined;
  onSelect: (path: string) => void;
}) {
  const { t } = useI18n();
  const preview = useSessionImagePreview(image.path, sessionFileLinks);
  const label =
    image.displayName || preview.displayName || extractFileName(image.path);

  if (preview.status === "loading" || preview.status === "idle") {
    return (
      <span className="agents-message__user-thumb-status" title={image.path}>
        {t("agentsFeature.imagePreviewLoading", { name: label })}
      </span>
    );
  }

  if (preview.status === "error" || preview.url === null) {
    return (
      <span className="agents-message__user-thumb-status" title={image.path}>
        {t("agentsFeature.imagePreviewFailed", { name: label })}
      </span>
    );
  }

  return (
    <div className="agents-message__user-thumb-card" title={image.path}>
      <button
        type="button"
        className="agents-message__user-thumb-btn"
        aria-label={t("agentsFeature.imagePreviewOpen", { name: label })}
        title={image.path}
        onClick={() => onSelect(image.path)}
      >
        <img
          className="agents-message__user-thumb-img"
          src={preview.url}
          alt={label}
        />
      </button>
      <span className="agents-message__user-thumb-name" title={image.path}>
        {label}
      </span>
    </div>
  );
}

function UserMessageFileChip({
  attachment,
}: {
  attachment: AgentMessageAttachment;
}) {
  const { t } = useI18n();
  const Icon = isDocumentAttachmentKind(attachment.kind) ? FileText : Paperclip;

  const handleOpen = async () => {
    try {
      await openPath(attachment.path);
    } catch {
      toast.error(
        t("agentsFeature.openAttachmentFailed", {
          name: attachment.displayName,
        }),
      );
    }
  };

  return (
    <button
      type="button"
      className="agents-message__user-file-chip"
      title={attachment.path}
      aria-label={t("agentsFeature.openAttachmentFile", {
        name: attachment.displayName,
      })}
      onClick={() => void handleOpen()}
    >
      <Icon aria-hidden="true" size={14} strokeWidth={1.8} />
      <span className="agents-message__user-file-name">
        {attachment.displayName}
      </span>
    </button>
  );
}

export function UserMessageAttachments({
  paths,
  images,
  files,
  sessionFileLinks,
  onOpenImageLightbox,
}: UserMessageAttachmentsProps) {
  const resolvedImages: readonly UserMessageImageAttachment[] =
    images !== undefined
      ? images
      : (paths ?? []).map((path) => ({
          path,
          displayName: extractFileName(path),
        }));
  const resolvedFiles = files ?? [];

  if (resolvedImages.length === 0 && resolvedFiles.length === 0) {
    return null;
  }

  const handleSelect = (clickedPath: string) => {
    const displayNameByPath = new Map(
      resolvedImages.map((image) => [image.path, image.displayName]),
    );
    const gallery = buildLoadedImageGallery(
      resolvedImages.map((image) => image.path),
      clickedPath,
      sessionFileLinks,
    );
    if (gallery !== null) {
      onOpenImageLightbox(
        gallery.images.map((item) => {
          const preferredName = displayNameByPath.get(item.id);
          return preferredName
            ? { ...item, alt: preferredName, title: preferredName }
            : item;
        }),
        gallery.index,
      );
    }
  };

  return (
    <div className="agents-message__user-attachments">
      {resolvedImages.map((image) => (
        <UserMessageAttachmentThumb
          key={image.path}
          image={image}
          sessionFileLinks={sessionFileLinks}
          onSelect={handleSelect}
        />
      ))}
      {resolvedFiles.map((attachment) => (
        <UserMessageFileChip key={attachment.path} attachment={attachment} />
      ))}
    </div>
  );
}
