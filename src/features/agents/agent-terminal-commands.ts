import { invokeCommand } from "../../shared/commands/command-client";

export interface WriteAgentSessionTerminalInput {
  projectId: number;
  sessionId: number;
  data: string;
}

export interface ResizeAgentSessionTerminalInput {
  projectId: number;
  sessionId: number;
  rows: number;
  cols: number;
}

export interface RestoreAgentSessionTerminalInput {
  projectId: number;
  sessionId: number;
  sinceSequence?: number;
}

export interface RestoreAgentSessionTerminalResult {
  sessionId: number;
  sequence: number;
  chunks: number[][];
  isComplete: boolean;
  isActive: boolean;
  deltaBase64?: string;
}

export interface SubscribeAgentSessionTerminalOutputInput {
  projectId: number;
  sessionId: number;
}

export interface ReadAgentSessionTerminalInput {
  projectId: number;
  sessionId: number;
  maxBytes?: number;
  /** 缺省读归档或当前会话日志。runtimeReplay 读完成后留下的运行日志副本。 */
  source?: "log" | "runtimeReplay";
}

export interface ReadAgentSessionTerminalResult {
  sessionId: number;
  snapshot: string;
  isActive: boolean;
  isTruncated?: boolean;
}

export function writeAgentSessionTerminal(
  input: WriteAgentSessionTerminalInput,
): Promise<void> {
  return invokeCommand("write_agent_session_terminal", { input });
}

export function resizeAgentSessionTerminal(
  input: ResizeAgentSessionTerminalInput,
): Promise<void> {
  return invokeCommand("resize_agent_session_terminal", { input });
}

export function restoreAgentSessionTerminal(
  input: RestoreAgentSessionTerminalInput,
): Promise<RestoreAgentSessionTerminalResult> {
  return invokeCommand("restore_agent_session_terminal", { input });
}

export function subscribeAgentSessionTerminalOutput(
  input: SubscribeAgentSessionTerminalOutputInput,
): Promise<void> {
  return invokeCommand("subscribe_agent_session_terminal_output", { input });
}

export function unsubscribeAgentSessionTerminalOutput(
  input: SubscribeAgentSessionTerminalOutputInput,
): Promise<void> {
  return invokeCommand("unsubscribe_agent_session_terminal_output", { input });
}

export function readAgentSessionTerminal(
  input: ReadAgentSessionTerminalInput,
): Promise<ReadAgentSessionTerminalResult> {
  return invokeCommand("read_agent_session_terminal", { input });
}
