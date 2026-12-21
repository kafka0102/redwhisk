import type {
  AgentSessionAttention,
  AgentSessionStatus,
} from "../agent-session-commands";

export interface ResolveTuiScrollToBottomOnReturnInput {
  sessionStatus?: AgentSessionStatus;
  isTurnRunning: boolean;
  attention?: AgentSessionAttention;
  isReadOnly?: boolean;
}

/**
 * 解析 Agent TUI 视图切回或窗口重聚焦时传给 `TerminalSurface` 的 `scrollToBottomOnReturn`：
 * 仅在非只读、无待确认提问/审批（`attention !== "requested"`）、进程未进入非 running 态
 * 且当前明确处于 `isTurnRunning === true` 时定位到底部；其余情况统一返回 `false` 保持离开前视口。
 */
export function resolveTuiScrollToBottomOnReturn({
  sessionStatus,
  isTurnRunning,
  attention = "none",
  isReadOnly = false,
}: ResolveTuiScrollToBottomOnReturnInput): boolean {
  if (isReadOnly || attention === "requested") {
    return false;
  }
  if (sessionStatus !== undefined && sessionStatus !== "running") {
    return false;
  }
  return isTurnRunning;
}
