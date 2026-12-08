import {
  deleteAgentSession,
  sendAgentMessage,
  startStandaloneAgentSession,
  type StartStandaloneAgentSessionInput,
} from "../agent-session-commands";
import type { LaunchAgentDisplayMode } from "../session-create/standalone-session-commands";

export interface LaunchStandaloneDraftSessionArgs {
  projectId: number;
  displayMode: LaunchAgentDisplayMode;
  baseInput: StartStandaloneAgentSessionInput;
  initialMessage: string;
  onSendingInitialMessage?: () => void;
}

/**
 * 创建独立会话并投递草稿首条消息：
 * - TUI 模式随创建命令直接注入 initialPrompt；
 * - JSON 模式先建会话再发送首条消息，发送失败时同步回收孤儿会话与 worktree。
 */
export async function launchStandaloneDraftSession({
  projectId,
  displayMode,
  baseInput,
  initialMessage,
  onSendingInitialMessage,
}: LaunchStandaloneDraftSessionArgs): Promise<number> {
  if (displayMode === "tui") {
    const result = await startStandaloneAgentSession({
      ...baseInput,
      initialPrompt: initialMessage,
    });
    return result.sessionId;
  }

  const result = await startStandaloneAgentSession(baseInput);
  onSendingInitialMessage?.();
  try {
    await sendAgentMessage({
      projectId,
      sessionId: result.sessionId,
      message: initialMessage,
    });
  } catch (sendError) {
    // 清理已建出的孤儿会话，避免首条消息失败在列表残留空会话。
    await deleteAgentSession({
      projectId,
      sessionId: result.sessionId,
      deleteWorktree: baseInput.workspaceMode === "worktree",
    }).catch(() => undefined);
    throw sendError;
  }
  return result.sessionId;
}
