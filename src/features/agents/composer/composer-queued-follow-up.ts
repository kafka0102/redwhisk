// 排队追问模块级缓存与水平触发发送 hook：按 sessionId 隔离，供 useAgentComposer 卸载/重挂后恢复。
//
// 非显然约束：agent_sessions.id 无 AUTOINCREMENT，删除后可能被复用，因此 Session 删除
// 流程经 clearComposerDraft 调用 deleteQueuedFollowUpEntry 清除该项，防止串入新 Session。

import { useCallback, useEffect, useState, type RefObject } from "react";
import type { TFunction } from "i18next";

import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import {
  sendAgentMessage,
  type AgentMessageAttachment,
} from "../agent-session-commands";
import {
  deleteQueuedFollowUp,
  readQueuedFollowUp,
  writeQueuedFollowUp,
  type QueuedFollowUp,
} from "./composer-draft-cache";
import type { ComposerAttachment } from "./composer-types";

export type { QueuedFollowUp };

export function toPayloadAttachments(
  attachments: ComposerAttachment[],
): AgentMessageAttachment[] {
  return attachments.map((attachment) => ({
    path: attachment.savedPath,
    displayName: attachment.displayName,
    kind: attachment.kind,
  }));
}

export function notifyMessageSent(
  onMessageSent:
    | ((message: string, attachments?: AgentMessageAttachment[]) => void)
    | undefined,
  message: string,
  attachments: AgentMessageAttachment[],
): void {
  if (attachments.length > 0) {
    onMessageSent?.(message, attachments);
    return;
  }
  onMessageSent?.(message);
}

export function deleteQueuedFollowUpEntry(sessionId: number): void {
  deleteQueuedFollowUp(sessionId);
}

interface UseQueuedFollowUpArgs {
  projectId: number;
  sessionId: number;
  isSending: boolean;
  isReadOnly: boolean;
  submitLockRef: RefObject<boolean>;
  setIsSubmitting: (value: boolean) => void;
  setSubmitError: (value: string | null) => void;
  setText: (value: string) => void;
  setAttachments: (value: ComposerAttachment[]) => void;
  onBeforeSend: (() => Promise<void>) | undefined;
  onMessageSent:
    | ((message: string, attachments?: AgentMessageAttachment[]) => void)
    | undefined;
  t: TFunction;
}

async function runQueuedFollowUp({
  projectId,
  sessionId,
  isReadOnly,
  submitLockRef,
  setQueuedFollowUp,
  setIsSubmitting,
  setSubmitError,
  setText,
  setAttachments,
  onBeforeSend,
  onMessageSent,
  t,
}: Omit<UseQueuedFollowUpArgs, "isSending"> & {
  setQueuedFollowUp: (value: QueuedFollowUp | null) => void;
}): Promise<void> {
  if (isReadOnly || submitLockRef.current) {
    return;
  }
  const queued = readQueuedFollowUp(sessionId);
  if (queued === undefined) {
    return;
  }
  deleteQueuedFollowUp(sessionId);
  setQueuedFollowUp(null);
  const payloadAttachments = toPayloadAttachments(queued.attachments);
  submitLockRef.current = true;
  setIsSubmitting(true);
  setSubmitError(null);
  try {
    await onBeforeSend?.();
    await sendAgentMessage({
      projectId,
      sessionId,
      message: queued.message,
      attachments: payloadAttachments,
    });
    notifyMessageSent(onMessageSent, queued.message, payloadAttachments);
  } catch (error) {
    setText(queued.message);
    setAttachments(queued.attachments);
    setSubmitError(getCommandErrorMessage(error, t));
  } finally {
    submitLockRef.current = false;
    setIsSubmitting(false);
  }
}

export function useQueuedFollowUp({
  projectId,
  sessionId,
  isSending,
  isReadOnly,
  submitLockRef,
  setIsSubmitting,
  setSubmitError,
  setText,
  setAttachments,
  onBeforeSend,
  onMessageSent,
  t,
}: UseQueuedFollowUpArgs) {
  const [queuedFollowUp, setQueuedFollowUp] = useState<QueuedFollowUp | null>(
    () => readQueuedFollowUp(sessionId) ?? null,
  );

  const enqueueFollowUp = useCallback(
    (message: string, savedAttachments: ComposerAttachment[]) => {
      const queued: QueuedFollowUp = { message, attachments: savedAttachments };
      writeQueuedFollowUp(sessionId, queued);
      setQueuedFollowUp(queued);
    },
    [sessionId],
  );

  const dropQueuedFollowUp = useCallback(() => {
    deleteQueuedFollowUp(sessionId);
    setQueuedFollowUp(null);
  }, [sessionId]);

  // 水平触发：卸载重挂后无 running→非 running 边沿（issue #241）；并发靠 submitLockRef 早退。
  useEffect(() => {
    if (isSending || queuedFollowUp === null) {
      return;
    }
    void runQueuedFollowUp({
      projectId,
      sessionId,
      isReadOnly,
      submitLockRef,
      setQueuedFollowUp,
      setIsSubmitting,
      setSubmitError,
      setText,
      setAttachments,
      onBeforeSend,
      onMessageSent,
      t,
    });
  }, [
    isReadOnly,
    isSending,
    onBeforeSend,
    onMessageSent,
    projectId,
    queuedFollowUp,
    sessionId,
    setAttachments,
    setIsSubmitting,
    setSubmitError,
    setText,
    submitLockRef,
    t,
  ]);

  return {
    queuedFollowUp,
    enqueueFollowUp,
    dropQueuedFollowUp,
  };
}
