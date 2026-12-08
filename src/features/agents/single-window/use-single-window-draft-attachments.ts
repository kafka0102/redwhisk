import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";

import { useI18n } from "../../../shared/i18n/i18n";
import type { StandaloneInitialAttachmentInput } from "../agent-session-commands";
import {
  basenameOf,
  createLocalAttachmentId,
  inferKind,
} from "../composer/attachment-utils";
import type { ComposerAttachment } from "../composer/composer-types";

export interface SingleWindowDraftAttachment extends ComposerAttachment {
  sourcePath: string;
}

interface DraftAttachmentsState {
  projectId: number;
  items: SingleWindowDraftAttachment[];
}

/** 管理单窗口草稿本地已选附件列表，切换 projectId 时自动隔离重置。 */
export function useSingleWindowDraftAttachments(
  projectId: number,
  isDisabled: boolean,
) {
  const { t } = useI18n();
  const [state, setState] = useState<DraftAttachmentsState>(() => ({
    projectId,
    items: [],
  }));
  const activeProjectIdRef = useRef(projectId);

  useEffect(() => {
    activeProjectIdRef.current = projectId;
  }, [projectId]);

  const attachments = useMemo(
    () => (state.projectId === projectId ? state.items : []),
    [projectId, state.items, state.projectId],
  );

  const handleAddAttachment = useCallback(async () => {
    if (isDisabled) {
      return;
    }
    const requestProjectId = projectId;
    const sourcePath = await open({
      directory: false,
      multiple: false,
      title: t("agentsFeature.selectAttachmentTitle"),
    });
    if (
      typeof sourcePath !== "string" ||
      activeProjectIdRef.current !== requestProjectId
    ) {
      return;
    }
    const displayName = basenameOf(sourcePath);
    const nextItem: SingleWindowDraftAttachment = {
      id: createLocalAttachmentId(),
      displayName,
      kind: inferKind(displayName),
      savedPath: sourcePath,
      sourcePath,
      status: "saved",
    };
    setState((current) => {
      const items = current.projectId === requestProjectId ? current.items : [];
      return { projectId: requestProjectId, items: [...items, nextItem] };
    });
  }, [isDisabled, projectId, t]);

  const handleRemoveAttachment = useCallback(
    (id: string) => {
      setState((current) => {
        const items = current.projectId === projectId ? current.items : [];
        return {
          projectId,
          items: items.filter((attachment) => attachment.id !== id),
        };
      });
    },
    [projectId],
  );

  const initialAttachments = useMemo<StandaloneInitialAttachmentInput[]>(
    () =>
      attachments.map((attachment) => ({
        sourcePath: attachment.sourcePath,
        displayName: attachment.displayName,
      })),
    [attachments],
  );

  return {
    attachments,
    initialAttachments,
    handleAddAttachment,
    handleRemoveAttachment,
  };
}
