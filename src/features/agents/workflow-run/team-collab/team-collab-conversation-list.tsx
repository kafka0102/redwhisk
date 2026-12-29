import { useCallback, useState, type ReactElement } from "react";

import { Badge } from "@/components/ui/badge";
import type { WorkflowRunNodeRecord } from "../../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import { AgentMarkdown } from "../../message-stream/agent-markdown";
import {
  MessageImageLightbox,
  type MessageLightboxImage,
} from "../../message-stream/message-image-lightbox";
import type { SessionFileLinks } from "../../message-stream/session-file-links";
import { TeamCollabAgentCardShell } from "./team-collab-header";
import { TeamCollabLiveStatusLine } from "./team-collab-live-status-line";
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
  liveStatus?: string | null;
  sessionFileLinks?: SessionFileLinks;
  onOpenMemberTab?: (sessionId: number, node: WorkflowRunNodeRecord) => void;
}

/** 顺序渲染小队成员对话流的 `User Card ↔ Agent Card` 卡片列表并共享图片灯箱预览。 */
export function TeamCollabConversationList({
  turns,
  slot,
  isTurnRunning = false,
  liveStatus = null,
  sessionFileLinks,
  onOpenMemberTab,
}: TeamCollabConversationListProps): ReactElement {
  const { locale, t } = useI18n();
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
      {turns.map((turn, index) => {
        if (turn.role === "user") {
          return (
            <TeamCollabUserCard
              key={turn.id}
              sessionFileLinks={sessionFileLinks}
              turn={turn}
              onOpenImageLightbox={handleGallery}
            />
          );
        }
        const isLastStreaming = isTurnRunning && index === turns.length - 1;
        const segments =
          turn.segments && turn.segments.length > 0
            ? turn.segments
            : [turn.text];
        return (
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
            ) : segments.length <= 1 ? (
              <div className="tf-conclusion">
                <AgentMarkdown
                  isStreaming={isLastStreaming}
                  sessionFileLinks={sessionFileLinks}
                  onOpenImageLightbox={handleSingleImage}
                >
                  {segments[0]}
                </AgentMarkdown>
              </div>
            ) : (
              <div className="tf-agent-timeline">
                {segments.map((segment, segmentIndex) => {
                  const isLatestSegment = segmentIndex === segments.length - 1;
                  if (!isLatestSegment) {
                    return (
                      <div
                        key={`${turn.id}:seg:${segmentIndex}`}
                        className="tf-agent-step tf-agent-step--past"
                      >
                        <span
                          aria-hidden="true"
                          className="tf-agent-step__dot"
                        />
                        <div className="tf-agent-step__text">
                          <AgentMarkdown
                            sessionFileLinks={sessionFileLinks}
                            onOpenImageLightbox={handleSingleImage}
                          >
                            {segment}
                          </AgentMarkdown>
                        </div>
                      </div>
                    );
                  }
                  const latestStepCls = isLastStreaming
                    ? "tf-agent-step tf-agent-step--latest tf-agent-step--streaming"
                    : "tf-agent-step tf-agent-step--latest";
                  return (
                    <div
                      key={`${turn.id}:seg:${segmentIndex}`}
                      className={latestStepCls}
                    >
                      <span aria-hidden="true" className="tf-agent-step__dot" />
                      <div className="tf-agent-step__meta">
                        <Badge
                          className={
                            isLastStreaming
                              ? "tf-agent-step__badge--streaming"
                              : undefined
                          }
                          variant={isLastStreaming ? "outline" : "secondary"}
                        >
                          {t(
                            isLastStreaming
                              ? "agentsFeature.workflowRun.latestProgressBadge"
                              : "agentsFeature.workflowRun.finalReplyBadge",
                          )}
                        </Badge>
                      </div>
                      <div className="tf-agent-step__text tf-conclusion">
                        <AgentMarkdown
                          isStreaming={isLastStreaming}
                          sessionFileLinks={sessionFileLinks}
                          onOpenImageLightbox={handleSingleImage}
                        >
                          {segment}
                        </AgentMarkdown>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            {isLastStreaming && liveStatus ? (
              <TeamCollabLiveStatusLine text={liveStatus} />
            ) : null}
          </TeamCollabAgentCardShell>
        );
      })}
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
