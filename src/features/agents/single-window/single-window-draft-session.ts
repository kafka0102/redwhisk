import {
  deleteAgentSession,
  saveAgentAttachment,
  sendAgentMessage,
  startStandaloneAgentSession,
  type AgentMessageAttachment,
  type StandaloneInitialAttachmentInput,
  type StartStandaloneAgentSessionInput,
} from "../agent-session-commands";
import type { AgentModel } from "../agent-stream-types";
import type { LaunchAgentDisplayMode } from "../session-create/standalone-session-commands";

export interface SingleWindowDraftModelsEntry {
  models: AgentModel[];
  isReadOnly: boolean;
  isLoading: boolean;
  error: string | null;
  loaded: boolean;
}

export const EMPTY_DRAFT_MODELS_ENTRY: SingleWindowDraftModelsEntry = {
  models: [],
  isReadOnly: false,
  isLoading: false,
  error: null,
  loaded: false,
};

export function patchDraftModelsEntry(
  current: Record<number, SingleWindowDraftModelsEntry>,
  agentProfileId: number,
  patch: Partial<SingleWindowDraftModelsEntry>,
): Record<number, SingleWindowDraftModelsEntry> {
  return {
    ...current,
    [agentProfileId]: {
      ...(current[agentProfileId] ?? EMPTY_DRAFT_MODELS_ENTRY),
      ...patch,
    },
  };
}

export interface LaunchStandaloneDraftSessionArgs {
  projectId: number;
  displayMode: LaunchAgentDisplayMode;
  baseInput: StartStandaloneAgentSessionInput;
  initialMessage: string;
  attachments?: readonly StandaloneInitialAttachmentInput[];
  onSendingInitialMessage?: () => void;
}

/**
 * 创建独立会话并投递草稿首条消息：
 * - TUI 模式随创建命令直接注入 initialPrompt 与可选 initialAttachments；
 * - JSON 模式先建会话再落盘附件并发送首条消息，任一失败时同步回收孤儿会话与 worktree。
 */
export async function launchStandaloneDraftSession({
  projectId,
  displayMode,
  baseInput,
  initialMessage,
  attachments,
  onSendingInitialMessage,
}: LaunchStandaloneDraftSessionArgs): Promise<number> {
  if (displayMode === "tui") {
    const resolvedAttachments =
      baseInput.initialAttachments && baseInput.initialAttachments.length > 0
        ? baseInput.initialAttachments
        : attachments && attachments.length > 0
          ? attachments.map(({ sourcePath, displayName }) => ({
              sourcePath,
              displayName,
            }))
          : undefined;
    const result = await startStandaloneAgentSession({
      ...baseInput,
      initialPrompt: initialMessage,
      ...(resolvedAttachments
        ? { initialAttachments: resolvedAttachments }
        : {}),
    });
    return result.sessionId;
  }

  const result = await startStandaloneAgentSession(baseInput);
  onSendingInitialMessage?.();
  try {
    const savedAttachments: AgentMessageAttachment[] = [];
    if (attachments && attachments.length > 0) {
      for (const attachment of attachments) {
        const saved = await saveAgentAttachment({
          projectId,
          sessionId: result.sessionId,
          sourcePath: attachment.sourcePath,
          displayName: attachment.displayName,
        });
        savedAttachments.push({
          path: saved.path,
          displayName: saved.displayName,
          kind: saved.kind,
        });
      }
    }
    await sendAgentMessage({
      projectId,
      sessionId: result.sessionId,
      message: initialMessage,
      ...(savedAttachments.length > 0 ? { attachments: savedAttachments } : {}),
    });
  } catch (sendError) {
    // 清理已建出的孤儿会话，避免附件保存或首条消息失败在列表残留空会话。
    await deleteAgentSession({
      projectId,
      sessionId: result.sessionId,
      deleteWorktree: baseInput.workspaceMode === "worktree",
    }).catch(() => undefined);
    throw sendError;
  }
  return result.sessionId;
}
