// composer 核心 hook：管理文本、附件、Think effort、提交错误与排队追问。
// `isSending` 派生自 `turnStatus === "running"`，`isSubmitting` 锁住点击到事件回流空窗。
// 排队追问按 sessionId 隔离存内存并在非 running 时水平触发发出；停止当前 Turn 不丢队。
// 附件落盘成功后转为 `saved` 并随消息发送；`saving` 状态会阻止提交。

import { useCallback, useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";

import {
  cancelAgentTurn,
  saveAgentAttachment,
  sendAgentMessage,
  setAgentThinking,
} from "../agent-session-commands";
import type { AgentMessageAttachment } from "../agent-session-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import {
  clearAllQueuedFollowUps,
  deleteQueuedFollowUpEntry,
  notifyMessageSent,
  toPayloadAttachments,
  useQueuedFollowUp,
  type QueuedFollowUp,
} from "./composer-queued-follow-up";
import { steerOrStartRunningTurn } from "./steer-running-turn";
import { useI18n } from "../../../shared/i18n/i18n";
import {
  basenameOf,
  createLocalAttachmentId,
  inferKind,
} from "./attachment-utils";
import type { ComposerAttachment, ComposerEffort } from "./composer-types";
import type { TurnStatus } from "../message-stream/message-stream-types";

export type { QueuedFollowUp };

interface UseAgentComposerArgs {
  projectId: number;
  sessionId: number;
  turnStatus: TurnStatus;
  canSteerRunningTurn?: boolean;
  currentEffort?: ComposerEffort;
  isReadOnly?: boolean;
  onBeforeSend?: () => Promise<void>;
  onBeforeSetEffort?: () => Promise<void>;
  onMessageSent?: (
    message: string,
    attachments?: AgentMessageAttachment[],
  ) => void;
  onCustomSubmit?: (payload: {
    message: string;
    attachments: ComposerAttachment[];
  }) => Promise<void> | void;
}

export interface UseAgentComposerResult {
  text: string;
  setText: (value: string) => void;
  attachments: ComposerAttachment[];
  effort: ComposerEffort;
  submitError: string | null;
  cancelToastMessage: string | null;
  /** 派生自 turnStatus，供组件切换发送/取消按钮。 */
  isSending: boolean;
  /** 本地提交进行中：用于点击后立即禁用发送按钮，防止重复提交。 */
  isSubmitting: boolean;
  /** 是否正在请求取消当前 turn（防重复点击，给按钮 loading 态）。 */
  isCancelling: boolean;
  /** 提交当前文本与已保存附件；双空时不发。 */
  handleSubmit: () => Promise<void>;
  /** 取消当前 turn。 */
  handleCancel: () => Promise<void>;
  /** 打开文件选择器并落盘附件。 */
  handleAddAttachment: () => Promise<void>;
  /** 移除指定 id 的附件草稿。 */
  handleRemoveAttachment: (id: string) => void;
  /** 切换 Think effort。 */
  handleSetEffort: (effort: ComposerEffort) => Promise<void>;
  /** 当前 Session 未发出的排队追问；无排队时为 null。 */
  queuedFollowUp: QueuedFollowUp | null;
  /** 取消已排队追问，不停止当前 Turn。 */
  handleCancelQueuedFollowUp: () => void;
}

/** Session 输入草稿缓存：按 sessionId 隔离的内存 Map（见 ADR 0006：删除时须清理防 id 复用串号）。 */
const composerDraftCache = new Map<number, string>();

/** 清除指定 sessionId 的输入草稿与排队追问（供 deleteAgentSession 成功后调用）。 */
export function clearComposerDraft(sessionId: number): void {
  composerDraftCache.delete(sessionId);
  deleteQueuedFollowUpEntry(sessionId);
}

/** 清空全部输入草稿与排队追问缓存，仅供测试隔离使用。 */
export function clearComposerDraftCacheForTest(): void {
  composerDraftCache.clear();
  clearAllQueuedFollowUps();
}

export function useAgentComposer({
  projectId,
  sessionId,
  turnStatus,
  canSteerRunningTurn = false,
  currentEffort,
  isReadOnly = false,
  onBeforeSend,
  onBeforeSetEffort,
  onMessageSent,
  onCustomSubmit,
}: UseAgentComposerArgs): UseAgentComposerResult {
  const { t } = useI18n();
  const [text, setTextState] = useState(
    () => composerDraftCache.get(sessionId) ?? "",
  );
  const textRef = useRef(text);
  const setText = useCallback(
    (value: string) => {
      textRef.current = value;
      composerDraftCache.set(sessionId, value);
      setTextState(value);
    },
    [sessionId],
  );
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [effort, setEffort] = useState<ComposerEffort>(currentEffort ?? null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [cancelToastMessage, setCancelToastMessage] = useState<string | null>(
    null,
  );
  const cancelToastTimeoutRef = useRef<number | null>(null);
  const submitLockRef = useRef(false);

  const isSending = turnStatus === "running";
  const { queuedFollowUp, enqueueFollowUp, dropQueuedFollowUp } =
    useQueuedFollowUp({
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
    });

  useEffect(
    () => () => {
      if (cancelToastTimeoutRef.current !== null) {
        window.clearTimeout(cancelToastTimeoutRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    setEffort(currentEffort ?? null);
  }, [currentEffort]);

  const showCancelToast = useCallback((message: string) => {
    setCancelToastMessage(message);
    if (cancelToastTimeoutRef.current !== null) {
      window.clearTimeout(cancelToastTimeoutRef.current);
    }
    cancelToastTimeoutRef.current = window.setTimeout(() => {
      setCancelToastMessage(null);
      cancelToastTimeoutRef.current = null;
    }, 3_000);
  }, []);

  const handleSubmit = useCallback(async () => {
    const message = text.trim();
    // 附件仍在落盘时阻止提交，避免发出不完整附件集。
    if (attachments.some((attachment) => attachment.status === "saving")) {
      setSubmitError(t("agentsFeature.attachmentsUploading"));
      return;
    }
    const savedAttachments = attachments.filter(
      (attachment) => attachment.status === "saved",
    );
    if (message === "" && savedAttachments.length === 0) {
      return;
    }
    if (onCustomSubmit) {
      if (isReadOnly || submitLockRef.current) {
        return;
      }
      setSubmitError(null);
      submitLockRef.current = true;
      setIsSubmitting(true);
      try {
        await onCustomSubmit({ message, attachments: savedAttachments });
        setText("");
        clearComposerDraft(sessionId);
        setAttachments([]);
        onMessageSent?.(message);
      } catch (error) {
        setSubmitError(getCommandErrorMessage(error, t));
      } finally {
        submitLockRef.current = false;
        setIsSubmitting(false);
      }
      return;
    }
    const payloadAttachments = toPayloadAttachments(savedAttachments);
    if (isSending && canSteerRunningTurn && !isReadOnly) {
      setSubmitError(null);
      setText("");
      clearComposerDraft(sessionId);
      setAttachments([]);
      const outcome = await steerOrStartRunningTurn({
        projectId,
        sessionId,
        message,
        attachments: payloadAttachments,
        onBeforeSend,
        onMessageSent,
        t,
      });
      if (outcome.kind === "queue") {
        enqueueFollowUp(message, savedAttachments);
      } else if (outcome.kind === "failed") {
        if (textRef.current.trim() === "") {
          setText(message);
          setAttachments(savedAttachments);
        }
        setSubmitError(outcome.message);
      }
      return;
    }
    if (isReadOnly || submitLockRef.current) {
      return;
    }
    if (isSending) {
      enqueueFollowUp(message, savedAttachments);
      setSubmitError(null);
      setText("");
      composerDraftCache.delete(sessionId);
      setAttachments([]);
      return;
    }
    setSubmitError(null);
    submitLockRef.current = true;
    setIsSubmitting(true);
    try {
      await onBeforeSend?.();
      await sendAgentMessage({
        projectId,
        sessionId,
        message,
        attachments: payloadAttachments,
      });
      setText("");
      // 发送成功后从草稿缓存删除该项（见 ADR 0006）。
      clearComposerDraft(sessionId);
      setAttachments([]);
      notifyMessageSent(onMessageSent, message, payloadAttachments);
    } catch (error) {
      setSubmitError(getCommandErrorMessage(error, t));
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  }, [
    canSteerRunningTurn,
    enqueueFollowUp,
    isSending,
    isReadOnly,
    text,
    attachments,
    onBeforeSend,
    onCustomSubmit,
    projectId,
    sessionId,
    setText,
    onMessageSent,
    t,
  ]);

  const handleCancel = useCallback(async () => {
    if (isCancelling) {
      return;
    }
    // 停止当前 Turn 不丢排队，取消后由上方 effect 自动发出。
    setSubmitError(null);
    setIsCancelling(true);
    try {
      await cancelAgentTurn({ projectId, sessionId });
    } catch (error) {
      showCancelToast(getCommandErrorMessage(error, t));
    } finally {
      setIsCancelling(false);
    }
  }, [isCancelling, projectId, sessionId, showCancelToast, t]);

  const handleAddAttachment = useCallback(async () => {
    if (isReadOnly) {
      return;
    }
    const sourcePath = await open({
      directory: false,
      multiple: false,
      title: t("agentsFeature.selectAttachmentTitle"),
    });
    if (typeof sourcePath !== "string") {
      return;
    }
    const displayName = basenameOf(sourcePath);
    const id = createLocalAttachmentId();
    const draft: ComposerAttachment = {
      id,
      displayName,
      kind: inferKind(displayName),
      savedPath: sourcePath,
      status: "saving",
    };
    setAttachments((current) => [...current, draft]);
    try {
      const result = await saveAgentAttachment({
        projectId,
        sessionId,
        sourcePath,
        displayName,
      });
      setAttachments((current) =>
        current.map((attachment) =>
          attachment.id === id
            ? {
                ...attachment,
                status: "saved",
                savedPath: result.path,
                displayName: result.displayName,
                kind: result.kind,
              }
            : attachment,
        ),
      );
    } catch (error) {
      setAttachments((current) =>
        current.map((attachment) =>
          attachment.id === id
            ? {
                ...attachment,
                status: "error",
                error: getCommandErrorMessage(error, t),
              }
            : attachment,
        ),
      );
    }
  }, [isReadOnly, projectId, sessionId, t]);

  const handleRemoveAttachment = useCallback((id: string) => {
    setAttachments((current) =>
      current.filter((attachment) => attachment.id !== id),
    );
  }, []);

  const handleSetEffort = useCallback(
    async (nextEffort: ComposerEffort) => {
      const previous = effort;
      setEffort(nextEffort);
      setSubmitError(null);
      try {
        await onBeforeSetEffort?.();
        await setAgentThinking({
          projectId,
          sessionId,
          effort: nextEffort ?? undefined,
        });
      } catch (error) {
        setEffort(previous);
        setSubmitError(getCommandErrorMessage(error, t));
      }
    },
    [effort, onBeforeSetEffort, projectId, sessionId, t],
  );

  return {
    text,
    setText,
    attachments,
    effort,
    submitError,
    cancelToastMessage,
    isSending,
    isSubmitting,
    isCancelling,
    handleSubmit,
    handleCancel,
    handleAddAttachment,
    handleRemoveAttachment,
    handleSetEffort,
    queuedFollowUp,
    handleCancelQueuedFollowUp: dropQueuedFollowUp,
  };
}
