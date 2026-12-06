import type { AgentSessionListItem } from "../../features/agents/agent-session-commands";
import { formatSessionTitle } from "../../features/agents/agent-session-formatters";
import type { SessionTerminalPanelsState } from "../../features/agents/session-workspace/session-terminal-panels-store";
import type { ProjectSessionTerminalEntry } from "../../features/terminals/project-terminals-activity-state";

export interface BuildProjectSessionTerminalEntriesParams {
  projectId: number;
  allSessions: ReadonlyArray<AgentSessionListItem>;
  terminalPanelsBySessionId: SessionTerminalPanelsState;
  t?: (key: string, params?: Record<string, unknown>) => string;
}

/**
 * 按会话列表与面板终端顺序汇聚指定项目的活跃 Session 终端条目。
 * 排除已标记关闭中或尚无有效 PTY sessionId 的终端项。
 */
export function buildProjectSessionTerminalEntries({
  projectId,
  allSessions,
  terminalPanelsBySessionId,
}: BuildProjectSessionTerminalEntriesParams): ProjectSessionTerminalEntry[] {
  const entries: ProjectSessionTerminalEntry[] = [];

  for (const session of allSessions) {
    if (session.projectId !== projectId) {
      continue;
    }
    const panelState = terminalPanelsBySessionId[session.sessionId];
    if (!panelState || panelState.terminals.length === 0) {
      continue;
    }

    const closingSet = new Set(panelState.closingTerminalSessionIds);
    const sessionPrefix =
      session.issueNumber !== null
        ? `#${session.issueNumber}`
        : formatSessionTitle(session) || `Session #${session.sessionId}`;

    for (const terminal of panelState.terminals) {
      if (
        terminal.terminalSessionId === 0 ||
        closingSet.has(terminal.terminalSessionId)
      ) {
        continue;
      }
      entries.push({
        projectId: session.projectId,
        terminalSessionId: terminal.terminalSessionId,
        label: `${sessionPrefix} · ${terminal.name}`,
        workingDir: terminal.workingDir,
      });
    }
  }

  return entries;
}
