import type { SetStateAction } from "react";

import type { AgentSessionListItem } from "../../features/agents/agent-session-commands";
import { isSessionInProjectScope } from "../../features/agents/single-window/single-window-session-grouping";
import {
  getDefaultProjectTerminalsActivityState,
  type ProjectTerminalsActivityState,
} from "../../features/terminals/project-terminals-activity-state";
import type { SingleWindowProjectScope } from "./single-window-types";

/** 判断当前选中会话是否存在且越出目标项目范围（未找到会话时保守返回 false）。 */
export function isSelectedSessionOutOfScope(
  sessions: readonly AgentSessionListItem[],
  selectedSessionId: number | null,
  projectScope: SingleWindowProjectScope,
): boolean {
  if (selectedSessionId === null) {
    return false;
  }
  const matched = sessions.find(
    (session) => session.sessionId === selectedSessionId,
  );
  return (
    matched !== undefined && !isSessionInProjectScope(matched, projectScope)
  );
}

/** 返回落在当前项目范围内的选中会话，不存在或越界时返回 null。 */
export function findScopedSelectedSession(
  sessions: readonly AgentSessionListItem[],
  selectedSessionId: number | null,
  projectScope: SingleWindowProjectScope,
): AgentSessionListItem | null {
  if (selectedSessionId === null) {
    return null;
  }
  const matched = sessions.find(
    (session) => session.sessionId === selectedSessionId,
  );
  return matched && isSessionInProjectScope(matched, projectScope)
    ? matched
    : null;
}

/** 切到终端视图时判断是否应把项目登记为已打开终端项目。 */
export function shouldMarkTerminalProjectOpened(
  terminalsState: ProjectTerminalsActivityState | undefined,
): boolean {
  return (
    !terminalsState?.hasHydrated ||
    terminalsState.terminalCards.some((card) => card.sessionId !== 0)
  );
}

/** 生成更新指定项目终端状态后的新映射对象。 */
export function updateProjectTerminalsStateMap(
  currentMap: Record<number, ProjectTerminalsActivityState>,
  projectId: number,
  nextState: SetStateAction<ProjectTerminalsActivityState>,
): Record<number, ProjectTerminalsActivityState> {
  const current =
    currentMap[projectId] ?? getDefaultProjectTerminalsActivityState();
  const resolved =
    typeof nextState === "function" ? nextState(current) : nextState;
  return { ...currentMap, [projectId]: resolved };
}
