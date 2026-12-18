import { open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useReducer, useRef } from "react";

import { getCommandErrorMessage } from "../../../../shared/commands/command-error";
import { useI18n } from "../../../../shared/i18n/i18n";
import { saveAgentAttachment } from "../../agent-session-commands";
import {
  basenameOf,
  createLocalAttachmentId,
  inferKind,
} from "../../composer/attachment-utils";
import type { ComposerAttachment } from "../../composer/composer-types";

const EMPTY_ATTACHMENTS: ComposerAttachment[] = [];

type AttachmentsAction =
  | { type: "reset" }
  | { type: "append"; item: ComposerAttachment }
  | { type: "update"; id: string; patch: Partial<ComposerAttachment> }
  | { type: "remove"; id: string };

function attachmentsReducer(
  state: ComposerAttachment[],
  action: AttachmentsAction,
): ComposerAttachment[] {
  switch (action.type) {
    case "reset":
      return EMPTY_ATTACHMENTS;
    case "append":
      return [...state, action.item];
    case "update":
      return state.map((attachment) =>
        attachment.id === action.id
          ? { ...attachment, ...action.patch }
          : attachment,
      );
    case "remove":
      return state.filter((attachment) => attachment.id !== action.id);
  }
}

export interface UseTeamCollabAttachmentsOptions {
  projectId: number;
  runId: number;
  targetSessionId: number | null;
  isSteerDisabled: boolean;
}

/**
 * 管理小队协作 Composer 的附件草稿列表与会话/Run/项目切换时的 epoch 生命周期隔离。
 */
export function useTeamCollabAttachments({
  projectId,
  runId,
  targetSessionId,
  isSteerDisabled,
}: UseTeamCollabAttachmentsOptions) {
  const { t } = useI18n();
  const [attachments, dispatch] = useReducer(
    attachmentsReducer,
    EMPTY_ATTACHMENTS,
  );
  const attachmentEpochRef = useRef(0);

  const validAttachSessionId =
    !isSteerDisabled && targetSessionId != null && targetSessionId > 0
      ? targetSessionId
      : null;
  const canAttach = validAttachSessionId !== null;

  useEffect(() => {
    const nextEpoch = attachmentEpochRef.current + 1;
    attachmentEpochRef.current = nextEpoch;
    dispatch({ type: "reset" });
    return () => {
      attachmentEpochRef.current = nextEpoch + 1;
    };
  }, [projectId, runId, targetSessionId]);

  const handleAddAttachment = useCallback(async (): Promise<void> => {
    if (validAttachSessionId === null) {
      return;
    }
    const requestEpoch = attachmentEpochRef.current;
    const sourcePath = await open({
      directory: false,
      multiple: false,
      title: t("agentsFeature.selectAttachmentTitle"),
    });
    if (
      attachmentEpochRef.current !== requestEpoch ||
      typeof sourcePath !== "string"
    ) {
      return;
    }
    const displayName = basenameOf(sourcePath);
    const id = createLocalAttachmentId();
    dispatch({
      type: "append",
      item: {
        id,
        displayName,
        kind: inferKind(displayName),
        savedPath: sourcePath,
        status: "saving",
      },
    });
    try {
      const result = await saveAgentAttachment({
        projectId,
        sessionId: validAttachSessionId,
        sourcePath,
        displayName,
      });
      if (attachmentEpochRef.current !== requestEpoch) {
        return;
      }
      dispatch({
        type: "update",
        id,
        patch: {
          status: "saved",
          savedPath: result.path,
          displayName: result.displayName,
          kind: result.kind,
        },
      });
    } catch (error: unknown) {
      if (attachmentEpochRef.current !== requestEpoch) {
        return;
      }
      dispatch({
        type: "update",
        id,
        patch: {
          status: "error",
          error: getCommandErrorMessage(error, t),
        },
      });
    }
  }, [projectId, t, validAttachSessionId]);

  const handleRemoveAttachment = useCallback((id: string): void => {
    dispatch({ type: "remove", id });
  }, []);

  const clearAttachments = useCallback((): void => {
    dispatch({ type: "reset" });
  }, []);

  return {
    attachments,
    canAttach,
    handleAddAttachment,
    handleRemoveAttachment,
    clearAttachments,
  };
}
