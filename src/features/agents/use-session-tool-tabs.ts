import { useCallback, useEffect, useRef, useState } from "react";

import {
  openOriginalAgentSession,
  type AgentSessionListItem,
} from "./agent-session-commands";
import { formatAgentTypeLabel } from "./agent-visuals";
import {
  closeProjectTerminal,
  createTemporaryProjectTerminal,
} from "../terminals/project-terminal-commands";
import {
  createDefaultSessionInlineTerminalPanelState,
  type SessionInlineTerminalPanelState,
} from "./session-workspace/session-inline-terminal-panel-state";
import {
  clearSessionTerminalPanelsStoreForTest,
  clearShellTerminalsForSession as clearShellTerminalsFromStore,
  getSessionTerminalPanelsState,
  setSessionTerminalPanelsState,
  subscribeSessionTerminalPanelsState,
} from "./session-workspace/session-terminal-panels-store";
import type { SessionWorkspaceTabKind } from "./session-workspace/session-workspace-types";
import type { useSessionWorkspaceCache } from "./session-workspace/use-session-workspace-cache";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import type { useI18n } from "../../shared/i18n/i18n";
import { toast } from "../../shared/toast";

type Messages = ReturnType<typeof useI18n>["messages"];
type Translate = ReturnType<typeof useI18n>["t"];
type WorkspaceCache = ReturnType<typeof useSessionWorkspaceCache>;

const MAX_SESSION_TERMINAL_TABS = 10;
const MAX_SESSION_BROWSER_TABS = 5;

export interface SessionBrowserToolTab {
  id: number;
}

let browserTabsBySessionIdStore: Record<number, SessionBrowserToolTab[]> = {};
let nextBrowserTabId = 1;

/**
 * 清空全部 session tool tab 状态。仅供测试隔离使用：module-level 单例会跨用例残留。
 */
export function clearSessionToolTabsCacheForTest(): void {
  clearSessionTerminalPanelsStoreForTest();
  browserTabsBySessionIdStore = {};
  nextBrowserTabId = 1;
}

type CloseableWorkspaceTab = Exclude<SessionWorkspaceTabKind, "session">;

function isTerminalToolTab(
  tab: CloseableWorkspaceTab,
): tab is `terminal:${number}` {
  return tab.startsWith("terminal:");
}

function isBrowserToolTab(
  tab: CloseableWorkspaceTab,
): tab is `browser:${number}` {
  return tab.startsWith("browser:");
}

interface UseSessionToolTabsOptions {
  projectId: number;
  messages: Messages;
  t: Translate;
  workspaceCache: WorkspaceCache;
  onCommandError?: (error: unknown) => void;
  /** 可选：跨项目场景按 sessionId 解析所属 projectId；未传时回退 projectId。 */
  resolveProjectIdForSession?: (sessionId: number) => number | undefined;
}

/**
 * agents-activity 的 inline terminal / browser tool tabs 状态机：
 * 每个 session 维护一组 terminal 面板状态与 browser 标签页，负责创建 / 关闭 /
 * 选中，并把选中态同步给 workspaceCache。terminal / browser 的 React 元素由
 * 容器的 sessionWorkspaces memo 持有（保证池化不卸载），本 hook 只管数据。
 * tab 列表存在 module-level，切走 Activity 再回来时仍能恢复。
 */
export function useSessionToolTabs({
  projectId,
  messages,
  t,
  workspaceCache,
  onCommandError,
  resolveProjectIdForSession,
}: UseSessionToolTabsOptions) {
  const resolveSessionProjectId = useCallback(
    (targetSessionId: number): number =>
      resolveProjectIdForSession?.(targetSessionId) ?? projectId,
    [projectId, resolveProjectIdForSession],
  );
  const { getWorkspaceTabState, selectWorkspaceTabForSession } = workspaceCache;
  const [terminalPanelStateBySessionId, setTerminalPanelStateBySessionId] =
    useState<Record<number, SessionInlineTerminalPanelState>>(() =>
      getSessionTerminalPanelsState(),
    );

  useEffect(() => {
    setTerminalPanelStateBySessionId(getSessionTerminalPanelsState());
    return subscribeSessionTerminalPanelsState(() => {
      setTerminalPanelStateBySessionId(getSessionTerminalPanelsState());
    });
  }, []);
  const [browserTabsBySessionId, setBrowserTabsBySessionId] = useState<
    Record<number, SessionBrowserToolTab[]>
  >(() => browserTabsBySessionIdStore);
  const [
    openingOriginalSessionSessionIds,
    setOpeningOriginalSessionSessionIds,
  ] = useState<number[]>([]);
  const openingOriginalSessionIdsRef = useRef<Set<number>>(new Set());

  const setTerminalPanelState = useCallback(
    (
      sessionId: number,
      updater: (
        currentState: SessionInlineTerminalPanelState,
      ) => SessionInlineTerminalPanelState | null,
    ) => {
      const nextStateBySessionId = setSessionTerminalPanelsState(
        (currentStateBySessionId) => {
          const currentState =
            currentStateBySessionId[sessionId] ??
            createDefaultSessionInlineTerminalPanelState();
          const nextState = updater(currentState);
          if (nextState === null) {
            if (!(sessionId in currentStateBySessionId)) {
              return currentStateBySessionId;
            }
            const { [sessionId]: _removedState, ...remainingStateBySessionId } =
              currentStateBySessionId;
            return remainingStateBySessionId;
          }

          return {
            ...currentStateBySessionId,
            [sessionId]: nextState,
          };
        },
      );
      setTerminalPanelStateBySessionId(nextStateBySessionId);
    },
    [],
  );

  async function createInlineTerminal(agentSessionId: number) {
    const currentState = getSessionTerminalPanelsState()[agentSessionId];
    if (currentState?.isCreating) {
      return;
    }

    if ((currentState?.terminals.length ?? 0) >= MAX_SESSION_TERMINAL_TABS) {
      toast.error(messages.agentsFeature.sessionTerminalLimit);
      return;
    }

    setTerminalPanelState(agentSessionId, (panelState) => ({
      ...panelState,
      errorMessage: null,
      isCreating: true,
    }));

    try {
      const terminal = await createTemporaryProjectTerminal({
        projectId: resolveSessionProjectId(agentSessionId),
        agentSessionId,
      });
      setTerminalPanelState(agentSessionId, (panelState) => ({
        ...panelState,
        activeTerminalSessionId: terminal.sessionId,
        errorMessage: null,
        isCreating: false,
        isMaximized: false,
        terminals: [
          ...panelState.terminals,
          {
            terminalSessionId: terminal.sessionId,
            name: terminal.name,
            workingDir: terminal.workingDir,
            launchCommand: terminal.launchCommand,
          },
        ],
      }));
      workspaceCache.selectWorkspaceTabForSession(
        agentSessionId,
        `terminal:${terminal.sessionId}`,
      );
    } catch (error) {
      toast.error(getCommandErrorMessage(error, t));
      setTerminalPanelState(agentSessionId, (panelState) => ({
        ...panelState,
        errorMessage: getCommandErrorMessage(error, t),
        isCreating: false,
      }));
    }
  }

  function handleOpenTerminalPanelForSession(sessionId: number) {
    void createInlineTerminal(sessionId);
  }

  const openOriginalSessionTab = useCallback(
    async (session: AgentSessionListItem) => {
      const existingOriginalTerminal = getSessionTerminalPanelsState()[
        session.sessionId
      ]?.terminals.find((terminal) => terminal.kind === "original_session");
      if (existingOriginalTerminal) {
        selectWorkspaceTabForSession(
          session.sessionId,
          `terminal:${existingOriginalTerminal.terminalSessionId}`,
        );
        return;
      }

      if (openingOriginalSessionIdsRef.current.has(session.sessionId)) {
        return;
      }

      openingOriginalSessionIdsRef.current.add(session.sessionId);
      setOpeningOriginalSessionSessionIds((currentIds) =>
        currentIds.includes(session.sessionId)
          ? currentIds
          : [...currentIds, session.sessionId],
      );

      try {
        const result = await openOriginalAgentSession({
          projectId: resolveSessionProjectId(session.sessionId),
          sessionId: session.sessionId,
        });
        const tabLabel = t("agentsFeature.originalSessionTabLabel", {
          agent: formatAgentTypeLabel(session.agentType),
        });

        setTerminalPanelState(session.sessionId, (panelState) => {
          const alreadyExists = panelState.terminals.some(
            (terminal) =>
              terminal.terminalSessionId === result.terminalSessionId,
          );
          const nextTerminals = alreadyExists
            ? panelState.terminals
            : [
                ...panelState.terminals,
                {
                  terminalSessionId: result.terminalSessionId,
                  name: tabLabel,
                  workingDir: result.workingDir,
                  launchCommand: result.launchCommand,
                  kind: "original_session" as const,
                },
              ];

          return {
            ...panelState,
            activeTerminalSessionId: result.terminalSessionId,
            errorMessage: null,
            isMaximized: false,
            terminals: nextTerminals,
          };
        });
        selectWorkspaceTabForSession(
          session.sessionId,
          `terminal:${result.terminalSessionId}`,
        );
      } catch (error) {
        if (onCommandError) {
          onCommandError(error);
        } else {
          toast.error(getCommandErrorMessage(error, t));
        }
      } finally {
        openingOriginalSessionIdsRef.current.delete(session.sessionId);
        setOpeningOriginalSessionSessionIds((currentIds) =>
          currentIds.filter((id) => id !== session.sessionId),
        );
      }
    },
    [
      onCommandError,
      resolveSessionProjectId,
      selectWorkspaceTabForSession,
      setTerminalPanelState,
      t,
    ],
  );

  function handleCreateBrowserTabForSession(sessionId: number) {
    if (
      (browserTabsBySessionIdStore[sessionId]?.length ?? 0) >=
      MAX_SESSION_BROWSER_TABS
    ) {
      toast.error(
        t("agentsFeature.sessionBrowserLimit", {
          max: MAX_SESSION_BROWSER_TABS,
        }),
      );
      return;
    }
    const browserTab: SessionBrowserToolTab = {
      id: nextBrowserTabId,
    };
    nextBrowserTabId += 1;
    // 同步推进模块级 store，避免同帧连续调用时 React 尚未执行 updater 闭包导致突破上限。
    const nextTabsBySessionId = {
      ...browserTabsBySessionIdStore,
      [sessionId]: [
        ...(browserTabsBySessionIdStore[sessionId] ?? []),
        browserTab,
      ],
    };
    browserTabsBySessionIdStore = nextTabsBySessionId;
    setBrowserTabsBySessionId(nextTabsBySessionId);
    workspaceCache.selectWorkspaceTabForSession(
      sessionId,
      `browser:${browserTab.id}`,
    );
  }

  async function handleCloseInlineTerminal(
    agentSessionId: number,
    terminalSessionId: number,
  ) {
    setTerminalPanelState(agentSessionId, (panelState) => ({
      ...panelState,
      closingTerminalSessionIds: [
        ...panelState.closingTerminalSessionIds,
        terminalSessionId,
      ],
      errorMessage: null,
    }));

    try {
      await closeProjectTerminal({
        projectId: resolveSessionProjectId(agentSessionId),
        sessionId: terminalSessionId,
      });
      setTerminalPanelState(agentSessionId, (panelState) => {
        const remainingTerminals = panelState.terminals.filter(
          (terminal) => terminal.terminalSessionId !== terminalSessionId,
        );
        if (remainingTerminals.length === 0) {
          return null;
        }

        const activeTerminalSessionId =
          panelState.activeTerminalSessionId === terminalSessionId
            ? remainingTerminals[0].terminalSessionId
            : panelState.activeTerminalSessionId;

        return {
          ...panelState,
          activeTerminalSessionId,
          closingTerminalSessionIds:
            panelState.closingTerminalSessionIds.filter(
              (closingTerminalSessionId) =>
                closingTerminalSessionId !== terminalSessionId,
            ),
          terminals: remainingTerminals,
        };
      });
      const closedTabId = `terminal:${terminalSessionId}` as const;
      if (
        getWorkspaceTabState(agentSessionId).activeWorkspaceTab === closedTabId
      ) {
        selectWorkspaceTabForSession(agentSessionId, "session");
      }
    } catch (error) {
      setTerminalPanelState(agentSessionId, (panelState) => ({
        ...panelState,
        closingTerminalSessionIds: panelState.closingTerminalSessionIds.filter(
          (closingTerminalSessionId) =>
            closingTerminalSessionId !== terminalSessionId,
        ),
        errorMessage: getCommandErrorMessage(error, t),
      }));
    }
  }

  function handleCloseWorkspaceTab(
    sessionId: number,
    tab: CloseableWorkspaceTab,
  ) {
    if (isTerminalToolTab(tab)) {
      void handleCloseInlineTerminal(
        sessionId,
        Number(tab.slice("terminal:".length)),
      );
      return;
    }

    if (isBrowserToolTab(tab)) {
      const browserTabId = Number(tab.slice("browser:".length));
      const remainingTabs = (
        browserTabsBySessionIdStore[sessionId] ?? []
      ).filter((browserTab) => browserTab.id !== browserTabId);

      if (remainingTabs.length === 0) {
        const { [sessionId]: _removed, ...remaining } =
          browserTabsBySessionIdStore;
        browserTabsBySessionIdStore = remaining;
        setBrowserTabsBySessionId(remaining);
      } else {
        const nextTabsBySessionId = {
          ...browserTabsBySessionIdStore,
          [sessionId]: remainingTabs,
        };
        browserTabsBySessionIdStore = nextTabsBySessionId;
        setBrowserTabsBySessionId(nextTabsBySessionId);
      }
      const tabState = workspaceCache.getWorkspaceTabState(sessionId);
      if (tabState.activeWorkspaceTab === tab) {
        workspaceCache.selectWorkspaceTabForSession(sessionId, "session");
      }
      return;
    }

    workspaceCache.closeWorkspaceTabForSession(sessionId, tab);
  }

  /** Session 完成/关闭时清掉普通 shell 终端（保留 original_session），并回退激活的终端 tab。 */
  const clearShellTerminalsForSession = useCallback(
    (sessionId: number) => {
      const removedIds = clearShellTerminalsFromStore(sessionId);
      if (removedIds.length === 0) {
        return;
      }
      setTerminalPanelStateBySessionId(getSessionTerminalPanelsState());
      const activeWorkspaceTab =
        getWorkspaceTabState(sessionId).activeWorkspaceTab;
      if (
        removedIds.some(
          (terminalId) => activeWorkspaceTab === `terminal:${terminalId}`,
        )
      ) {
        selectWorkspaceTabForSession(sessionId, "session");
      }
    },
    [getWorkspaceTabState, selectWorkspaceTabForSession],
  );

  /** 删除 session 时清掉它名下的 terminal / browser 标签页状态。 */
  function clearToolTabsForSession(sessionId: number) {
    openingOriginalSessionIdsRef.current.delete(sessionId);
    setOpeningOriginalSessionSessionIds((currentIds) =>
      currentIds.filter((id) => id !== sessionId),
    );
    const nextTerminalStateBySessionId = setSessionTerminalPanelsState(
      (currentState) => {
        if (!(sessionId in currentState)) {
          return currentState;
        }
        const { [sessionId]: _removedState, ...remainingState } = currentState;
        return remainingState;
      },
    );
    setTerminalPanelStateBySessionId(nextTerminalStateBySessionId);
    const { [sessionId]: _removedState, ...remainingBrowserState } =
      browserTabsBySessionIdStore;
    browserTabsBySessionIdStore = remainingBrowserState;
    setBrowserTabsBySessionId(remainingBrowserState);
  }

  return {
    terminalPanelStateBySessionId,
    browserTabsBySessionId,
    openingOriginalSessionSessionIds,
    handleOpenTerminalPanelForSession,
    openOriginalSessionTab,
    handleCreateBrowserTabForSession,
    handleCloseWorkspaceTab,
    clearShellTerminalsForSession,
    clearToolTabsForSession,
  };
}
