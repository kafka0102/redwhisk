import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import { useWindowFocus } from "../../../shared/window/use-window-focus";
import {
  createInFlightRequests,
  refreshAfterIdle,
} from "../../../shared/workspace/in-flight-requests";
import { useConditionalPolling } from "../../../shared/workspace/use-conditional-polling";
import { listAgentSessions } from "../agent-session-commands";
import type { AgentSessionListItem } from "../agent-session-commands";
import { subscribeDebouncedSessionListChange } from "../agent-session-list-change-subscription";
import { listMonitoredAgentSessions } from "./session-monitor-commands";
import { selectSessionMonitorItems } from "./session-monitor-rules";

export const DEFAULT_MONITOR_REFRESH_INTERVAL_MS = 10_000;

export interface UseAgentSessionMonitorOptions {
  isOpen: boolean;
  projectId?: number;
  refreshIntervalMs?: number;
}

export interface UseAgentSessionMonitorResult {
  errorMessage: string | null;
  isLoading: boolean;
  visibleSessions: AgentSessionListItem[];
}

function getMonitorRequestKey(projectId: number | undefined): string {
  return projectId == null
    ? "session-monitor:all"
    : `session-monitor:${projectId}`;
}

function buildMonitorSessionsSignature(
  sessions: readonly AgentSessionListItem[],
): string {
  return JSON.stringify(
    sessions.map((session) => [
      session.sessionId,
      session.projectId,
      session.status,
      session.attention,
      session.isTurnRunning,
      session.issueStatus,
      session.issueTitle,
      session.title,
      session.lastActiveAt,
    ]),
  );
}

/**
 * 会话监控浮窗的数据拉取与刷新控制：
 * - 展开期间持续订阅 `agent-session-list-changed`（去抖 + 在途结算后补拉），保证桌面浮窗 hover 未聚焦也可更新；
 * - 定时兜底（默认 10s）受 `isOpen && isVisible && isWindowFocused` 门控并由 `useConditionalPolling` 管理；
 * - 同资源在途去重 + 列表 signature 跳过无效重渲染，错误恢复必清 `errorMessage`。
 */
export function useAgentSessionMonitor({
  isOpen,
  projectId,
  refreshIntervalMs = DEFAULT_MONITOR_REFRESH_INTERVAL_MS,
}: UseAgentSessionMonitorOptions): UseAgentSessionMonitorResult {
  const { t } = useI18n();
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [sessions, setSessions] = useState<AgentSessionListItem[]>([]);
  const [isVisible, setIsVisible] = useState(
    () => document.visibilityState === "visible",
  );
  const isWindowFocused = useWindowFocus();
  const [inFlightRequests] = useState(createInFlightRequests);
  const scopedProjectId = projectId ?? null;
  const isMountedRef = useRef(true);
  const isOpenRef = useRef(isOpen);
  const activeProjectIdRef = useRef<number | null>(scopedProjectId);
  const requestSeqRef = useRef(0);
  const signatureRef = useRef<string | null>(null);
  const translateRef = useRef(t);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    isOpenRef.current = isOpen;
    activeProjectIdRef.current = scopedProjectId;
  }, [isOpen, scopedProjectId]);

  useEffect(() => {
    translateRef.current = t;
  }, [t]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    void Promise.resolve().then(() => {
      setIsVisible(document.visibilityState === "visible");
    });
    const handleVisibilityChange = () => {
      setIsVisible(document.visibilityState === "visible");
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [isOpen]);

  const loadSessions = useCallback(
    (showLoading: boolean) => {
      const requestKey = getMonitorRequestKey(projectId);
      if (!inFlightRequests.tryBegin(requestKey)) {
        return;
      }
      const seq = (requestSeqRef.current += 1);
      void (async () => {
        try {
          await Promise.resolve();
          if (requestSeqRef.current !== seq) {
            return;
          }
          if (showLoading) {
            setIsLoading(true);
          }
          setErrorMessage(null);
          const response =
            projectId == null
              ? await listMonitoredAgentSessions()
              : await listAgentSessions(projectId);
          if (requestSeqRef.current !== seq) {
            return;
          }
          const nextSignature = buildMonitorSessionsSignature(
            response.sessions,
          );
          setErrorMessage(null);
          if (signatureRef.current !== nextSignature) {
            signatureRef.current = nextSignature;
            setSessions(response.sessions);
          }
        } catch (error: unknown) {
          if (requestSeqRef.current !== seq) {
            return;
          }
          setErrorMessage(getCommandErrorMessage(error, translateRef.current));
        } finally {
          inFlightRequests.settle(requestKey);
          if (requestSeqRef.current === seq) {
            setIsLoading(false);
          }
        }
      })();
    },
    [inFlightRequests, projectId],
  );

  // 展开首拉 / 切换 projectId 时发 1 次带 loading 请求；若当前已有同 key 在途请求（如快速
  // true -> false -> true 或 1 -> 2 -> 1 切回），先保持 loading 并在旧请求结算后立刻补拉。
  // 聚焦态下随后运行的 useConditionalPolling 会被同 key 的 inFlightRequests.tryBegin 拦截不双发。
  useEffect(() => {
    if (!isOpen) {
      void Promise.resolve().then(() => {
        setIsLoading(false);
      });
      return;
    }
    const requestKey = getMonitorRequestKey(projectId);
    if (inFlightRequests.isInFlight(requestKey)) {
      void Promise.resolve().then(() => {
        setErrorMessage(null);
        setIsLoading(true);
      });
      refreshAfterIdle(
        requestKey,
        inFlightRequests,
        () => loadSessions(true),
        () =>
          isMountedRef.current &&
          isOpenRef.current &&
          activeProjectIdRef.current === scopedProjectId,
      );
    } else {
      loadSessions(true);
    }
    return () => {
      requestSeqRef.current += 1;
    };
  }, [inFlightRequests, isOpen, loadSessions, projectId, scopedProjectId]);

  // 展开期间持续订阅会话变更事件（桌面悬浮未聚焦同样实时刷新）。
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    let isStillWanted = true;
    const requestKey = getMonitorRequestKey(projectId);
    const unsubscribe = subscribeDebouncedSessionListChange(
      { projectId: scopedProjectId },
      () => {
        refreshAfterIdle(
          requestKey,
          inFlightRequests,
          () => loadSessions(false),
          () => isStillWanted,
        );
      },
    );
    return () => {
      isStillWanted = false;
      unsubscribe();
    };
  }, [inFlightRequests, isOpen, loadSessions, projectId, scopedProjectId]);

  const pollSessions = useCallback(() => {
    loadSessions(false);
  }, [loadSessions]);

  const isPollingActive = isOpen && isVisible && isWindowFocused;

  useConditionalPolling({
    refresh: pollSessions,
    intervalMs: refreshIntervalMs,
    isActive: isPollingActive,
    refreshOnActivate: true,
  });

  const visibleSessions = useMemo(
    () => selectSessionMonitorItems(sessions),
    [sessions],
  );

  return {
    errorMessage,
    isLoading,
    visibleSessions,
  };
}
