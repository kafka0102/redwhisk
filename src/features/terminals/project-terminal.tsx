import { memo, useCallback, useMemo, useRef } from "react";

import { subscribeAgentSessionTerminalOutput } from "../agents/agent-terminal-events";
import {
  TerminalSurface,
  type TerminalSurfaceHandle,
} from "./terminal-surface";
import { ProjectTerminalStatusBar } from "./project-terminal-status-bar";
import {
  readProjectTerminal,
  resizeProjectTerminal,
  restoreProjectTerminal,
  subscribeProjectTerminalOutput,
  unsubscribeProjectTerminalOutput,
  writeProjectTerminal,
} from "./project-terminal-commands";

interface ProjectTerminalProps {
  projectId: number;
  sessionId: number;
  /** 该终端是否为当前展示的 pane；非当前 pane 隐藏挂载，不轮询 cwd。 */
  isActive?: boolean;
}

export const ProjectTerminal = memo(function ProjectTerminal({
  projectId,
  sessionId,
  isActive = true,
}: ProjectTerminalProps) {
  const terminalSurfaceRef = useRef<TerminalSurfaceHandle | null>(null);
  const transport = useMemo(
    () => ({
      readSnapshot: (maxBytes: number) =>
        readProjectTerminal({ projectId, sessionId, maxBytes }),
      resize: (rows: number, cols: number) =>
        resizeProjectTerminal({ projectId, sessionId, rows, cols }),
      restore: (sinceSequence?: number) =>
        restoreProjectTerminal({
          projectId,
          sessionId,
          ...(sinceSequence !== undefined ? { sinceSequence } : {}),
        }),
      setLiveSubscription: (active: boolean) =>
        active
          ? subscribeProjectTerminalOutput({ projectId, sessionId })
          : unsubscribeProjectTerminalOutput({ projectId, sessionId }),
      subscribeOutput: (
        handler: (event: { sequence: number; data: string }) => void,
      ) =>
        subscribeAgentSessionTerminalOutput(
          (event) => {
            if (
              event.projectId !== projectId ||
              event.sessionId !== sessionId
            ) {
              return;
            }
            handler({ sequence: event.sequence, data: event.data });
          },
          { sessionId },
        ),
      write: (data: string) =>
        writeProjectTerminal({ projectId, sessionId, data }),
    }),
    [projectId, sessionId],
  );
  const focusTerminal = useCallback(() => {
    terminalSurfaceRef.current?.focus();
  }, []);

  return (
    <div className="project-terminal-shell">
      <TerminalSurface
        ref={terminalSurfaceRef}
        ariaLabel="Project terminal"
        isActive={isActive}
        transport={transport}
        transportKey={`project:${projectId}:${sessionId}`}
      />
      <ProjectTerminalStatusBar
        isActive={isActive}
        projectId={projectId}
        sessionId={sessionId}
        focusTerminal={focusTerminal}
      />
    </div>
  );
});
