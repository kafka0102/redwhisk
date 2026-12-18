import { useCallback, useState, type ReactElement } from "react";

import type { WorkflowRunNodeRecord } from "../../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import { AgentMarkdown } from "../../message-stream/agent-markdown";
import {
  MessageImageLightbox,
  type MessageLightboxImage,
} from "../../message-stream/message-image-lightbox";
import type { SessionFileLinks } from "../../message-stream/session-file-links";
import { TeamCollabAgentCardShell } from "./team-collab-header";
import { formatCollabTime } from "./team-collab-steps-and-composer";
import type {
  TeamCollabConversationTurn,
  TeamCollabMemberSlotItem,
} from "./team-collab-types";
import { TeamCollabUserCard } from "./team-collab-user-card";

export interface TeamCollabConversationListProps {
  turns: readonly TeamCollabConversationTurn[];
  slot: TeamCollabMemberSlotItem;
  isTurnRunning?: boolean;
  sessionFileLinks?: SessionFileLinks;
  onOpenMemberTab?: (sessionId: number, node: WorkflowRunNodeRecord) => void;
}

/** 顺序渲染小队成员对话流的 `User Card ↔ Agent Card` 卡片列表并共享图片灯箱预览。 */
export function TeamCollabConversationList({
  turns,
  slot,
  isTurnRunning = false,
  sessionFileLinks,
  onOpenMemberTab,
}: TeamCollabConversationListProps): ReactElement {
  const { locale } = useI18n();
  const [lightboxState, setLightboxState] = useState<{
    images: MessageLightboxImage[];
    index: number;
  } | null>(null);
  const handleGallery = useCallback(
    (images: MessageLightboxImage[], index: number) => {
      setLightboxState({ images, index });
    },
    [],
  );
  const handleSingleImage = useCallback((image: MessageLightboxImage) => {
    setLightboxState({ images: [image], index: 0 });
  }, []);

  return (
    <div className="tf-conversation-list">
      {turns.map((turn, index) =>
        turn.role === "user" ? (
          <TeamCollabUserCard
            key={turn.id}
            sessionFileLinks={sessionFileLinks}
            turn={turn}
            onOpenImageLightbox={handleGallery}
          />
        ) : (
          <TeamCollabAgentCardShell
            key={turn.id}
            slot={slot}
            timeText={formatCollabTime(
              turn.timestamp ?? slot.finishedAt ?? slot.startedAt,
              locale,
            )}
            onOpenMemberTab={onOpenMemberTab}
          >
            {turn.isError ? (
              <p className="wf-node-card__alert" role="alert">
                {turn.text}
              </p>
            ) : (
              <div className="tf-conclusion">
                <AgentMarkdown
                  isStreaming={isTurnRunning && index === turns.length - 1}
                  sessionFileLinks={sessionFileLinks}
                  onOpenImageLightbox={handleSingleImage}
                >
                  {turn.text}
                </AgentMarkdown>
              </div>
            )}
          </TeamCollabAgentCardShell>
        ),
      )}
      {lightboxState ? (
        <MessageImageLightbox
          images={lightboxState.images}
          initialIndex={lightboxState.index}
          onClose={() => setLightboxState(null)}
        />
      ) : null}
    </div>
  );
}
