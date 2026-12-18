import { convertFileSrc } from "@tauri-apps/api/core";
import { AlertCircle, Clock, FileText } from "lucide-react";
import { useCallback, useMemo, useState, type ReactElement } from "react";

import defaultUserProfile from "@/assets/images/default_user_profile.png";
import { Badge } from "@/components/ui/badge";
import type { AgentMessageAttachment } from "../../../../shared/commands/standalone-agent-session-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import { useUserProfile } from "../../../../shared/user-profile/use-user-profile-avatar";
import {
  MessageImageLightbox,
  type MessageLightboxImage,
} from "../../message-stream/message-image-lightbox";
import type { SessionFileLinks } from "../../message-stream/session-file-links";
import { extractUserMessageImageAttachments } from "../../message-stream/use-session-image-preview";
import { UserMessageAttachments } from "../../message-stream/user-message-attachments";
import { UserMessageBubble } from "../../message-stream/user-message-bubble";
import { formatCollabTime } from "./team-collab-steps-and-composer";
import type { TeamCollabConversationUserTurn } from "./team-collab-types";

export interface TeamCollabUserCardProps {
  turn: TeamCollabConversationUserTurn;
  sessionFileLinks?: SessionFileLinks;
  onOpenImageLightbox?: (images: MessageLightboxImage[], index: number) => void;
}

/**
 * 小队协作流中的用户卡片：消费用户档案头像与名称，复用 5 行折叠气泡、图片缩略图灯箱与非图片乐观芯片。
 */
export function TeamCollabUserCard({
  turn,
  sessionFileLinks,
  onOpenImageLightbox,
}: TeamCollabUserCardProps): ReactElement {
  const { locale, t } = useI18n();
  const profile = useUserProfile();
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [lightboxState, setLightboxState] = useState<{
    images: MessageLightboxImage[];
    index: number;
  } | null>(null);

  const currentAvatarSrc = profile.avatarPath
    ? convertFileSrc(profile.avatarPath)
    : null;
  const displayAvatarSrc =
    currentAvatarSrc && failedSrc !== currentAvatarSrc
      ? currentAvatarSrc
      : defaultUserProfile;
  const authorName =
    profile.name ?? t("agentsFeature.workflowRun.steerAuthorSelf");
  const timeText = formatCollabTime(turn.timestamp, locale);

  const { imagePaths, fileAttachments } = useMemo(() => {
    const textImages = extractUserMessageImageAttachments(
      turn.text,
      sessionFileLinks,
    );
    const seen = new Set(textImages);
    const nextImages = [...textImages];
    const nextFiles: AgentMessageAttachment[] = [];
    for (const att of turn.attachments ?? []) {
      if (att.kind === "image") {
        if (!seen.has(att.path)) {
          seen.add(att.path);
          nextImages.push(att.path);
        }
      } else if (!turn.text.includes(att.path)) {
        nextFiles.push(att);
      }
    }
    return { imagePaths: nextImages, fileAttachments: nextFiles };
  }, [sessionFileLinks, turn.attachments, turn.text]);

  const handleOpenLightbox = useCallback(
    (images: MessageLightboxImage[], index: number) => {
      if (onOpenImageLightbox) {
        onOpenImageLightbox(images, index);
        return;
      }
      setLightboxState({ images, index });
    },
    [onOpenImageLightbox],
  );

  const rowCls = turn.isRework
    ? "tf-row tf-row--user tf-row--user-rework"
    : "tf-row tf-row--user";

  return (
    <article
      className={rowCls}
      data-steer-status={turn.receiptStatus}
      data-turn-id={turn.id}
    >
      <div className="tf-row__aside">
        <div className="tf-avatar tf-avatar--user" title={authorName}>
          <img
            alt={authorName}
            src={displayAvatarSrc}
            onError={() => setFailedSrc(currentAvatarSrc)}
          />
        </div>
      </div>

      <div className="tf-row__main">
        <div className="tf-head">
          <div className="tf-head__left">
            <strong className="tf-author">{authorName}</strong>
            {turn.isRework ? (
              <Badge variant="outline">
                {t("agentsFeature.workflowRun.reworkPromptBadge")}
              </Badge>
            ) : null}
            {timeText ? <span className="tf-time">{timeText}</span> : null}
          </div>
        </div>

        <UserMessageBubble text={turn.text}>
          {imagePaths.length > 0 ? (
            <UserMessageAttachments
              paths={imagePaths}
              sessionFileLinks={sessionFileLinks}
              onOpenImageLightbox={handleOpenLightbox}
            />
          ) : null}
          {fileAttachments.length > 0 ? (
            <div className="tf-user-attachments">
              {fileAttachments.map((att) => (
                <span
                  key={att.path}
                  className="tf-artifact-chip"
                  title={att.path}
                >
                  <FileText aria-hidden="true" size={12} strokeWidth={2} />
                  <span>{att.displayName}</span>
                </span>
              ))}
            </div>
          ) : null}
        </UserMessageBubble>

        {turn.receiptStatus === "delivering" ? (
          <div className="tf-receipt tf-receipt--delivering" role="status">
            <Clock aria-hidden="true" size={12} strokeWidth={2} />
            <span>{t("agentsFeature.workflowRun.steerDelivering")}</span>
          </div>
        ) : turn.receiptStatus === "failed" ? (
          <div className="tf-receipt tf-receipt--failed" role="alert">
            <AlertCircle aria-hidden="true" size={12} strokeWidth={2} />
            <span>
              {turn.errorMessage?.trim() ||
                t("agentsFeature.workflowRun.steerFailedDefault")}
            </span>
          </div>
        ) : null}
      </div>

      {lightboxState ? (
        <MessageImageLightbox
          images={lightboxState.images}
          initialIndex={lightboxState.index}
          onClose={() => setLightboxState(null)}
        />
      ) : null}
    </article>
  );
}
