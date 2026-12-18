import { useCallback, useEffect, useRef, useState } from "react";

import { subscribeTauriEvent } from "../tauri-event/use-tauri-event";
import { useWindowFocus } from "../window/use-window-focus";
import { createInFlightRequests, refreshAfterIdle } from "./in-flight-requests";
import { useConditionalPolling } from "./use-conditional-polling";
import {
  CODE_WORKSPACE_ROOTS_UPDATED_EVENT,
  listCodeWorkspaceRoots,
  type CodeWorkspaceRoot,
  type CodeWorkspaceRootsUpdatedEvent,
} from "./workspace-commands";

const ROOTS_REFRESH_INTERVAL_MS = 15_000;

export interface UseCodeWorkspaceRootsResult {
  roots: CodeWorkspaceRoot[];
}

function buildRootsRequestKey(projectId: number): string {
  return `roots:${projectId}`;
}

/**
 * 代码工作区分支下拉的数据源（「代码」与「变更」视图共用）。
 *
 * - `initialRoots` 作为首帧快照立即渲染（父层 open / list project 时已 populate），
 *   消除等待首次 IPC 的空窗；之后由本 hook 接管。
 * - 激活挂载 / 切项目 / 恢复聚焦或可见时经 `useConditionalPolling` 拉取最新（不双发首拉），
 *   并通过 `createInFlightRequests` + `requestEpochRef` + `isMountedRef` 避免在途叠加与旧响应覆盖。
 * - 监听 `CODE_WORKSPACE_ROOTS_UPDATED_EVENT` 即时应用并作废旧在途响应；若此刻仍有在途请求，
 *   经 `refreshAfterIdle` 在结算后按需补拉一次。
 * - 可见且窗口聚焦时按 15s 定时轮询兜底，隐藏或失焦时不轮询，重新可见 / 聚焦立即补拉一次。
 */
export function useCodeWorkspaceRoots(
  projectId: number,
  initialRoots: CodeWorkspaceRoot[],
  enabled: boolean,
): UseCodeWorkspaceRootsResult {
  // useState 仅吃首帧 initialRoots；后续由拉取 / 事件 / 轮询覆盖，不回退到父层快照。
  const [roots, setRoots] = useState<CodeWorkspaceRoot[]>(initialRoots);
  const [isVisible, setIsVisible] = useState(
    () => document.visibilityState === "visible",
  );
  // 失焦窗口（多窗口时的后台窗口）不轮询，重新聚焦立即补拉一次。
  const isWindowFocused = useWindowFocus();
  const isPollingActive = isVisible && isWindowFocused;
  const [inFlightRequests] = useState(createInFlightRequests);
  const isMountedRef = useRef(true);
  const requestEpochRef = useRef(0);
  const activeScopeRef = useRef({ projectId, enabled, isPollingActive });

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    activeScopeRef.current = { projectId, enabled, isPollingActive };
  }, [projectId, enabled, isPollingActive]);

  useEffect(() => {
    requestEpochRef.current += 1;
  }, [enabled, projectId]);

  const fetchRoots = useCallback(() => {
    const requestKey = buildRootsRequestKey(projectId);
    if (!inFlightRequests.tryBegin(requestKey)) {
      return;
    }
    const epoch = requestEpochRef.current;
    void listCodeWorkspaceRoots(projectId)
      .then((response) => {
        if (requestEpochRef.current !== epoch) {
          return;
        }
        setRoots((current) =>
          hasSameRoots(current, response.roots) ? current : response.roots,
        );
      })
      .catch(() => {
        // 拉取失败保留既有 roots，下次轮询 / 事件重试。
      })
      .finally(() => {
        inFlightRequests.settle(requestKey);
      });
  }, [inFlightRequests, projectId]);

  // 订阅后端 roots 更新事件：立即应用事件 roots 并作废旧在途响应；若当前在途则结算后按需补拉。
  useEffect(() => {
    if (!enabled) return;

    const requestKey = buildRootsRequestKey(projectId);
    return subscribeTauriEvent<CodeWorkspaceRootsUpdatedEvent>(
      CODE_WORKSPACE_ROOTS_UPDATED_EVENT,
      (payload) => {
        if (payload.projectId !== projectId) return;
        requestEpochRef.current += 1;
        setRoots((current) =>
          hasSameRoots(current, payload.roots) ? current : payload.roots,
        );
        if (inFlightRequests.isInFlight(requestKey)) {
          refreshAfterIdle(
            requestKey,
            inFlightRequests,
            fetchRoots,
            () =>
              isMountedRef.current &&
              activeScopeRef.current.enabled &&
              activeScopeRef.current.projectId === projectId &&
              activeScopeRef.current.isPollingActive,
          );
        }
      },
    );
  }, [enabled, fetchRoots, inFlightRequests, projectId]);

  // 可见性监听：enabled 期间同步真实可见性，visibilitychange 时更新。
  // setState 放进微任务，避免 react-hooks/set-state-in-effect。
  useEffect(() => {
    if (!enabled) return;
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
  }, [enabled]);

  // 统一收口激活首拉、15s 定时兜底与恢复聚焦/可见立即补拉。
  useConditionalPolling({
    refresh: fetchRoots,
    intervalMs: ROOTS_REFRESH_INTERVAL_MS,
    isActive: enabled && isPollingActive,
    refreshOnActivate: true,
  });

  return { roots };
}

/** 按 branch+path+isProjectRoot 比较两组 roots，顺序敏感（后端已排序）。 */
function hasSameRoots(
  current: CodeWorkspaceRoot[],
  next: CodeWorkspaceRoot[],
): boolean {
  if (current === next) return true;
  if (current.length !== next.length) return false;
  return current.every((root, index) => {
    const candidate = next[index];
    return (
      candidate.path === root.path &&
      candidate.branch === root.branch &&
      candidate.isProjectRoot === root.isProjectRoot
    );
  });
}
