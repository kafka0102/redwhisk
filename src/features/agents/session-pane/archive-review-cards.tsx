import { useCallback, useMemo, useState } from "react";

import { AgentMarkdown } from "../message-stream/agent-markdown";
import {
  MessageImageLightbox,
  type MessageLightboxImage,
} from "../message-stream/message-image-lightbox";
import type { SessionFileLinks } from "../message-stream/session-file-links";
import { resolveUserMessageAttachments } from "../message-stream/session-image-source";
import { UserMessageAttachments } from "../message-stream/user-message-attachments";
import { UserMessageBubble } from "../message-stream/user-message-bubble";
import type { JsonArchiveReviewCard } from "./agent-tui-archive-path";

type ReviewCard = JsonArchiveReviewCard;

export function ReviewCards({
  cards,
  sessionFileLinks,
}: {
  cards: ReviewCard[];
  sessionFileLinks?: SessionFileLinks;
}) {
  const [lightboxState, setLightboxState] = useState<{
    images: MessageLightboxImage[];
    index: number;
  } | null>(null);

  const handleOpenImageLightbox = useCallback(
    (images: MessageLightboxImage[], index: number) => {
      setLightboxState({ images, index });
    },
    [],
  );

  const handleCloseLightbox = useCallback(() => {
    setLightboxState(null);
  }, []);

  return (
    <div className="agent-tui-archive-markdown__body">
      {cards.map((card, index) => (
        <ReviewCardView
          key={`${card.kind}-${index}`}
          card={card}
          sessionFileLinks={sessionFileLinks}
          onOpenImageLightbox={handleOpenImageLightbox}
        />
      ))}
      {lightboxState !== null ? (
        <MessageImageLightbox
          key={`${lightboxState.index}:${lightboxState.images.map((image) => image.id).join("|")}`}
          images={lightboxState.images}
          initialIndex={lightboxState.index}
          onClose={handleCloseLightbox}
        />
      ) : null}
    </div>
  );
}

function ReviewCardView({
  card,
  sessionFileLinks,
  onOpenImageLightbox,
}: {
  card: ReviewCard;
  sessionFileLinks: SessionFileLinks | undefined;
  onOpenImageLightbox: (images: MessageLightboxImage[], index: number) => void;
}) {
  const attachments = useMemo(
    () =>
      card.kind === "user"
        ? resolveUserMessageAttachments(card, sessionFileLinks)
        : null,
    [card, sessionFileLinks],
  );

  if (card.kind === "user") {
    const hasAttachments =
      attachments !== null &&
      (attachments.images.length > 0 || attachments.files.length > 0);
    return (
      <article className="agents-message__entry agents-message__entry--user">
        <UserMessageBubble text={card.text}>
          {hasAttachments ? (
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
  if (card.kind === "error") {
    return (
      <article className="agents-message__entry agents-message__entry--error">
        <div className="agents-message__error">
          <p>{card.text}</p>
        </div>
      </article>
    );
  }
  return (
    <article className="agents-message__entry agents-message__entry--assistant">
      <div className="agents-message__bubble agents-message__bubble--assistant">
        <AgentMarkdown>{card.text}</AgentMarkdown>
      </div>
    </article>
  );
}
