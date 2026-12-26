import { useEffect, useRef, useState } from "react";

import type {
  AgentSessionListItem,
  OriginalSessionUnavailableReason,
} from "../agent-session-commands";
import { getOriginalSessionAvailability } from "../original-session-commands";

interface UseOriginalSessionAvailabilityParams {
  projectId: number;
  session: AgentSessionListItem | null;
  isCompletedSession: boolean;
}

interface ProbeState {
  requestKey: string;
  reason: OriginalSessionUnavailableReason | null;
}

/**
 * 仅在已完成会话且 DB 规则放行（`originalSessionUnavailableReason == null`）时
 * 异步探测工作区/项目目录可用性；失败降级为 `null` 不阻塞按钮。
 */
export function useOriginalSessionAvailability({
  projectId,
  session,
  isCompletedSession,
}: UseOriginalSessionAvailabilityParams): OriginalSessionUnavailableReason | null {
  const candidate = isCompletedSession ? session : null;
  const dbReason = candidate?.originalSessionUnavailableReason ?? null;
  const sessionId = dbReason == null ? (candidate?.sessionId ?? null) : null;
  const workspacePath = candidate?.workspacePath ?? "";
  const workingDir = candidate?.workingDir ?? "";
  const requestKey =
    sessionId == null
      ? null
      : `${projectId}:${sessionId}:${workspacePath}:${workingDir}`;

  const [probeState, setProbeState] = useState<ProbeState | null>(null);
  const [prevRequestKey, setPrevRequestKey] = useState<string | null>(
    requestKey,
  );
  if (requestKey !== prevRequestKey) {
    setPrevRequestKey(requestKey);
    setProbeState(null);
  }

  const epochRef = useRef(0);

  useEffect(() => {
    if (sessionId == null) {
      return;
    }

    const activeRequestKey = `${projectId}:${sessionId}:${workspacePath}:${workingDir}`;
    epochRef.current += 1;
    const currentEpoch = epochRef.current;

    void getOriginalSessionAvailability({ projectId, sessionId })
      .then((response) => {
        if (epochRef.current !== currentEpoch) {
          return;
        }
        setProbeState({
          requestKey: activeRequestKey,
          reason: response.unavailableReason ?? null,
        });
      })
      .catch(() => {
        if (epochRef.current !== currentEpoch) {
          return;
        }
        setProbeState({
          requestKey: activeRequestKey,
          reason: null,
        });
      });

    return () => {
      epochRef.current += 1;
    };
  }, [projectId, sessionId, workingDir, workspacePath]);

  if (dbReason != null) {
    return dbReason;
  }
  if (requestKey == null) {
    return null;
  }
  return probeState?.requestKey === requestKey ? probeState.reason : null;
}
