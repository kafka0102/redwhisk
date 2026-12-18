import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type SetStateAction,
} from "react";
import { toast } from "sonner";

import {
  updateAgentSessionTitle,
  type AgentSessionListItem,
} from "../../features/agents/agent-session-commands";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import { useI18n } from "../../shared/i18n/i18n";

export interface UseSingleWindowSessionRenameOptions {
  allSessions: AgentSessionListItem[];
  setAllSessions: Dispatch<SetStateAction<AgentSessionListItem[]>>;
  refreshSessions: () => Promise<AgentSessionListItem[]>;
}

export function useSingleWindowSessionRename({
  allSessions,
  setAllSessions,
  refreshSessions,
}: UseSingleWindowSessionRenameOptions): (
  sessionId: number,
  title: string,
) => Promise<void> {
  const { t } = useI18n();
  const allSessionsRef = useRef(allSessions);

  useEffect(() => {
    allSessionsRef.current = allSessions;
  }, [allSessions]);

  return useCallback(
    async (sessionId: number, title: string) => {
      const target = allSessionsRef.current.find(
        (session) => session.sessionId === sessionId,
      );
      if (!target || target.issueId !== null) {
        return;
      }

      const trimmedTitle = title.trim();
      if (!trimmedTitle) {
        return;
      }

      try {
        const result = await updateAgentSessionTitle({
          projectId: target.projectId,
          sessionId,
          title: trimmedTitle,
        });
        setAllSessions((currentSessions) =>
          currentSessions.map((session) =>
            session.sessionId === result.sessionId
              ? {
                  ...session,
                  title: result.title,
                  lastActiveAt: session.lastActiveAt + 1,
                }
              : session,
          ),
        );
        await refreshSessions();
      } catch (error: unknown) {
        toast.error(getCommandErrorMessage(error, t));
        throw error;
      }
    },
    [refreshSessions, setAllSessions, t],
  );
}
