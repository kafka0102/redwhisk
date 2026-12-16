import { createKeyedTauriEventSubscriber } from "../../shared/tauri-event/shared-tauri-event-bus";

export const AGENT_SESSION_TERMINAL_OUTPUT_EVENT =
  "agent-session-terminal-output";

export interface AgentSessionTerminalOutputEvent {
  projectId: number;
  sessionId: number;
  sequence: number;
  /** base64-encoded terminal bytes */
  data: string;
}

export interface SubscribeAgentSessionTerminalOutputOptions {
  /** 指定时仅接收该 sessionId 的事件；省略则接收全部事件。 */
  sessionId?: number | null;
}

const subscribeTerminalOutputBus = createKeyedTauriEventSubscriber<
  AgentSessionTerminalOutputEvent,
  number
>(AGENT_SESSION_TERMINAL_OUTPUT_EVENT, (event) => event.sessionId);

export function subscribeAgentSessionTerminalOutput(
  handler: (event: AgentSessionTerminalOutputEvent) => void,
  options?: SubscribeAgentSessionTerminalOutputOptions,
): Promise<() => void> {
  return subscribeTerminalOutputBus(handler, { key: options?.sessionId });
}
