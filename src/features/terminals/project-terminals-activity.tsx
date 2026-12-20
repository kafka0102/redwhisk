import {
  type CSSProperties,
  type Dispatch,
  type SetStateAction,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Plus } from "lucide-react";

import { Button } from "../../components/ui/button";
import { CenteredLoading } from "@/components/ui/centered-loading";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import { useI18n } from "../../shared/i18n/i18n";
import { toast } from "../../shared/toast";
import {
  DEFAULT_ACTIVITY_SIDEBAR_WIDTH,
  SIDEBAR_RESIZE_STEP,
} from "../../shared/layout/sidebar-width";
import { ProjectTerminalEditDialog } from "./project-terminal-edit-dialog";
import { ProjectTerminal } from "./project-terminal";
import {
  createProjectTerminal,
  deleteProjectTerminalConfig,
} from "./project-terminal-commands";
import type {
  ProjectSessionTerminalEntry,
  ProjectTerminalCardState,
  ProjectTerminalsActivityState,
} from "./project-terminals-activity-state";
import { ProjectTerminalsWorkspaceSidebar } from "./project-terminals-workspace-sidebar";
import { useProjectTerminalBatchActions } from "./use-project-terminal-batch-actions";
import {
  useProjectTerminalsSync,
  type ActiveSessionTerminalsSyncPayload,
} from "./use-project-terminals-sync";

export type ProjectTerminalExternalAction =
  | { kind: "create" | "reset" | "clear"; token: number }
  | { kind: "edit" | "delete"; configId: number; token: number };

interface ProjectTerminalsActivityProps {
  externalTerminalAction?: ProjectTerminalExternalAction | null;
  hideSidebar?: boolean;
  isVisible?: boolean;
  onExternalCreateSettled?: (token: number, succeeded: boolean) => void;
  onStateChange: Dispatch<SetStateAction<ProjectTerminalsActivityState>>;
  onSyncActiveSessionTerminalIds?: (
    payload: ActiveSessionTerminalsSyncPayload,
  ) => void;
  projectId: number;
  projectName: string;
  projectPath?: string;
  sessionTerminals?: ReadonlyArray<ProjectSessionTerminalEntry>;
  state: ProjectTerminalsActivityState;
}

const PROJECT_TERMINALS_SIDEBAR_MAX_WIDTH = 420;
const MAX_MOUNTED_SESSION_TERMINALS = 4;
const EMPTY_SESSION_TERMINALS: ReadonlyArray<ProjectSessionTerminalEntry> = [];

export const ProjectTerminalsActivity = memo(function ProjectTerminalsActivity({
  externalTerminalAction = null,
  hideSidebar = false,
  isVisible = true,
  onExternalCreateSettled,
  onStateChange,
  onSyncActiveSessionTerminalIds,
  projectId,
  projectPath,
  sessionTerminals = EMPTY_SESSION_TERMINALS,
  state,
}: ProjectTerminalsActivityProps) {
  const { messages, t } = useI18n();
  const [creatingTerminal, setCreatingTerminal] = useState(false);
  const [closingConfigId, setClosingConfigId] = useState<number | null>(null);
  const [terminalStatusMessage, setTerminalStatusMessage] = useState<
    string | null
  >(null);
  const [editingTerminal, setEditingTerminal] =
    useState<ProjectTerminalCardState | null>(null);
  const [mountedSessionTerminalIds, setMountedSessionTerminalIds] = useState<
    number[]
  >([]);
  const dragStateRef = useRef<{
    startWidth: number;
    startX: number;
  } | null>(null);
  const {
    hasHydrated,
    selectedConfigId,
    selectedSessionTerminalId,
    sidebarWidth,
    terminalCards,
  } = state;

  const activeTerminal = useMemo(() => {
    const selectedTerminal =
      terminalCards.find((card) => card.configId === selectedConfigId) ?? null;
    return selectedTerminal ?? terminalCards[0] ?? null;
  }, [selectedConfigId, terminalCards]);

  const activeSessionTerminal = useMemo(() => {
    if (selectedSessionTerminalId === null) {
      return null;
    }
    return (
      sessionTerminals.find(
        (entry) => entry.terminalSessionId === selectedSessionTerminalId,
      ) ?? null
    );
  }, [selectedSessionTerminalId, sessionTerminals]);

  const nextMountedSessionTerminalIds = useMemo(() => {
    const validIds = new Set(
      sessionTerminals.map((entry) => entry.terminalSessionId),
    );
    const nextIds = mountedSessionTerminalIds.filter((id) => validIds.has(id));
    const activeId = activeSessionTerminal?.terminalSessionId ?? null;
    if (activeId !== null) {
      const existingIndex = nextIds.indexOf(activeId);
      if (existingIndex !== -1) {
        nextIds.splice(existingIndex, 1);
      }
      nextIds.push(activeId);
    }
    if (nextIds.length > MAX_MOUNTED_SESSION_TERMINALS) {
      nextIds.splice(0, nextIds.length - MAX_MOUNTED_SESSION_TERMINALS);
    }
    return nextIds;
  }, [activeSessionTerminal, mountedSessionTerminalIds, sessionTerminals]);

  if (
    nextMountedSessionTerminalIds.length !== mountedSessionTerminalIds.length ||
    nextMountedSessionTerminalIds.some(
      (id, index) => id !== mountedSessionTerminalIds[index],
    )
  ) {
    setMountedSessionTerminalIds(nextMountedSessionTerminalIds);
  }

  const mountedSessionTerminals = useMemo(() => {
    const mountedSet = new Set(nextMountedSessionTerminalIds);
    return sessionTerminals.filter((entry) =>
      mountedSet.has(entry.terminalSessionId),
    );
  }, [nextMountedSessionTerminalIds, sessionTerminals]);

  const activeSessionId = activeSessionTerminal
    ? activeSessionTerminal.terminalSessionId
    : activeTerminal && activeTerminal.sessionId !== 0
      ? activeTerminal.sessionId
      : null;

  const selectTerminal = useCallback(
    (configId: number) => {
      onStateChange((currentState) => ({
        ...currentState,
        selectedConfigId: configId,
        selectedSessionTerminalId: null,
      }));
    },
    [onStateChange],
  );

  const selectSessionTerminal = useCallback(
    (terminalSessionId: number) => {
      onStateChange((currentState) => ({
        ...currentState,
        selectedSessionTerminalId: terminalSessionId,
      }));
    },
    [onStateChange],
  );

  useEffect(() => {
    if (selectedSessionTerminalId !== null && activeSessionTerminal === null) {
      onStateChange((currentState) =>
        currentState.selectedSessionTerminalId === null
          ? currentState
          : {
              ...currentState,
              selectedSessionTerminalId: null,
            },
      );
    }
  }, [activeSessionTerminal, onStateChange, selectedSessionTerminalId]);

  const setSidebarWidth = useCallback(
    (width: SetStateAction<number>) => {
      onStateChange((currentState) => ({
        ...currentState,
        sidebarWidth:
          typeof width === "function"
            ? width(currentState.sidebarWidth)
            : width,
      }));
    },
    [onStateChange],
  );

  const { hydratingTerminals } = useProjectTerminalsSync({
    projectId,
    hasHydrated,
    isVisible,
    sessionTerminals,
    onSyncActiveSessionTerminalIds,
    onStateChange,
    setTerminalStatusMessage,
    t,
  });

  const clearDragState = useCallback(() => {
    if (!dragStateRef.current) {
      return;
    }

    dragStateRef.current = null;
    window.document.body.style.cursor = "";
    window.document.body.style.userSelect = "";
  }, []);

  useEffect(() => {
    function handleMouseMove(event: MouseEvent) {
      if (!dragStateRef.current) {
        return;
      }

      const nextWidth =
        dragStateRef.current.startWidth +
        event.clientX -
        dragStateRef.current.startX;
      setSidebarWidth(clampProjectTerminalsSidebarWidth(nextWidth));
    }

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", clearDragState);
    window.addEventListener("blur", clearDragState);

    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", clearDragState);
      window.removeEventListener("blur", clearDragState);
      clearDragState();
    };
  }, [clearDragState, setSidebarWidth]);

  const reportTerminalActionError = useCallback(
    (error: unknown) => {
      const message = getCommandErrorMessage(error, t);
      setTerminalStatusMessage(message);
      if (hideSidebar) {
        toast.error(message);
      }
    },
    [hideSidebar, t],
  );

  const clearEditingTerminal = useCallback(() => {
    setEditingTerminal(null);
  }, []);

  const {
    mutatingTerminals,
    confirmationDialog,
    requestResetTerminals,
    requestClearTerminals,
  } = useProjectTerminalBatchActions({
    projectId,
    terminalCards,
    onStateChange,
    setTerminalStatusMessage,
    reportTerminalActionError,
    clearEditingTerminal,
  });

  const handleCreateTerminal = useCallback(async (): Promise<
    boolean | null
  > => {
    if (creatingTerminal) {
      return null;
    }

    setTerminalStatusMessage(null);
    setCreatingTerminal(true);

    try {
      const terminal = await createProjectTerminal({ projectId });
      onStateChange((currentState) => ({
        ...currentState,
        hasHydrated: true,
        selectedConfigId: terminal.configId,
        selectedSessionTerminalId: null,
        terminalCards: [
          ...currentState.terminalCards,
          {
            configId: terminal.configId,
            sessionId: terminal.sessionId,
            name: terminal.name,
            workingDir: terminal.workingDir,
            launchCommand: terminal.launchCommand,
          },
        ],
      }));
      return terminal.sessionId !== 0;
    } catch (error: unknown) {
      reportTerminalActionError(error);
      return false;
    } finally {
      setCreatingTerminal(false);
    }
  }, [creatingTerminal, onStateChange, projectId, reportTerminalActionError]);

  const handleDeleteTerminal = useCallback(
    async (configId: number) => {
      setTerminalStatusMessage(null);
      setClosingConfigId(configId);

      try {
        await deleteProjectTerminalConfig({ projectId, configId });
        onStateChange((currentState) => {
          const remainingCards = currentState.terminalCards.filter(
            (card) => card.configId !== configId,
          );
          const nextSelectedConfigId =
            currentState.selectedConfigId === configId
              ? (remainingCards[0]?.configId ?? null)
              : currentState.selectedConfigId;

          return {
            ...currentState,
            selectedConfigId: nextSelectedConfigId,
            terminalCards: remainingCards,
          };
        });
        setEditingTerminal((current) =>
          current?.configId === configId ? null : current,
        );
        toast.success(messages.toast.deleteSuccess);
      } catch (error: unknown) {
        reportTerminalActionError(error);
      } finally {
        setClosingConfigId(null);
      }
    },
    [
      messages.toast.deleteSuccess,
      onStateChange,
      projectId,
      reportTerminalActionError,
    ],
  );

  const lastHandledExternalTokenRef = useRef<number | null>(null);
  const externalActionHandlersRef = useRef({
    handleCreateTerminal,
    handleDeleteTerminal,
    onExternalCreateSettled,
    requestClearTerminals,
    requestResetTerminals,
    terminalCards,
  });

  useEffect(() => {
    externalActionHandlersRef.current = {
      handleCreateTerminal,
      handleDeleteTerminal,
      onExternalCreateSettled,
      requestClearTerminals,
      requestResetTerminals,
      terminalCards,
    };
  }, [
    handleCreateTerminal,
    handleDeleteTerminal,
    onExternalCreateSettled,
    requestClearTerminals,
    requestResetTerminals,
    terminalCards,
  ]);

  useEffect(() => {
    if (!externalTerminalAction) {
      return;
    }
    if (!hasHydrated || hydratingTerminals) {
      return;
    }
    if (lastHandledExternalTokenRef.current === externalTerminalAction.token) {
      return;
    }

    const action = externalTerminalAction;
    const timeoutId = window.setTimeout(() => {
      lastHandledExternalTokenRef.current = action.token;

      switch (action.kind) {
        case "create": {
          const actionToken = action.token;
          void externalActionHandlersRef.current
            .handleCreateTerminal()
            .then((succeeded) => {
              if (succeeded !== null) {
                externalActionHandlersRef.current.onExternalCreateSettled?.(
                  actionToken,
                  succeeded,
                );
              }
            });
          return;
        }
        case "reset":
          void externalActionHandlersRef.current.requestResetTerminals();
          return;
        case "clear":
          void externalActionHandlersRef.current.requestClearTerminals();
          return;
        case "edit": {
          const targetCard =
            externalActionHandlersRef.current.terminalCards.find(
              (card) => card.configId === action.configId,
            ) ?? null;
          if (targetCard) {
            setEditingTerminal(targetCard);
          }
          return;
        }
        case "delete":
          void externalActionHandlersRef.current.handleDeleteTerminal(
            action.configId,
          );
          return;
      }
    }, 0);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [externalTerminalAction, hasHydrated, hydratingTerminals]);

  function handleTerminalSaved(terminal: ProjectTerminalCardState) {
    onStateChange((currentState) => ({
      ...currentState,
      terminalCards: currentState.terminalCards.map((card) =>
        card.configId === terminal.configId ? terminal : card,
      ),
    }));
    setEditingTerminal(null);
  }

  if (!hasHydrated || hydratingTerminals) {
    return (
      <main
        className={`activity-surface activity-surface--terminals-empty${
          hideSidebar ? " activity-surface--terminals--no-sidebar" : ""
        }`}
      >
        <CenteredLoading label={messages.settings.loadingTerminals} />
      </main>
    );
  }

  return (
    <>
      <main
        className={`activity-surface activity-surface--terminals${
          hideSidebar ? " activity-surface--terminals--no-sidebar" : ""
        }`}
        style={
          {
            "--project-terminals-sidebar-width": `${sidebarWidth}px`,
          } as CSSProperties
        }
      >
        {hideSidebar ? null : (
          <>
            <ProjectTerminalsWorkspaceSidebar
              activeConfigId={activeTerminal?.configId ?? null}
              activeSessionTerminalId={
                activeSessionTerminal?.terminalSessionId ?? null
              }
              closingConfigId={closingConfigId}
              creatingTerminal={creatingTerminal}
              mutatingTerminals={mutatingTerminals}
              projectPath={projectPath}
              sessionTerminals={sessionTerminals}
              terminalCards={terminalCards}
              terminalStatusMessage={terminalStatusMessage}
              onClearTerminals={() => {
                void requestClearTerminals();
              }}
              onCreateTerminal={() => {
                void handleCreateTerminal();
              }}
              onDeleteTerminal={(configId) => {
                void handleDeleteTerminal(configId);
              }}
              onEditTerminal={setEditingTerminal}
              onResetTerminals={() => {
                void requestResetTerminals();
              }}
              onSelectProjectTerminal={selectTerminal}
              onSelectSessionTerminal={selectSessionTerminal}
            />

            <div
              aria-label={messages.settings.splitterLabel}
              aria-orientation="vertical"
              aria-valuemax={PROJECT_TERMINALS_SIDEBAR_MAX_WIDTH}
              aria-valuemin={DEFAULT_ACTIVITY_SIDEBAR_WIDTH}
              aria-valuenow={sidebarWidth}
              className="project-terminals-splitter"
              role="separator"
              tabIndex={0}
              onMouseDown={(event) => {
                if (event.button !== 0) {
                  return;
                }

                event.preventDefault();
                dragStateRef.current = {
                  startWidth: sidebarWidth,
                  startX: event.clientX,
                };
                window.document.body.style.cursor = "col-resize";
                window.document.body.style.userSelect = "none";
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowLeft") {
                  event.preventDefault();
                  setSidebarWidth((currentWidth) =>
                    clampProjectTerminalsSidebarWidth(
                      currentWidth - SIDEBAR_RESIZE_STEP,
                    ),
                  );
                }

                if (event.key === "ArrowRight") {
                  event.preventDefault();
                  setSidebarWidth((currentWidth) =>
                    clampProjectTerminalsSidebarWidth(
                      currentWidth + SIDEBAR_RESIZE_STEP,
                    ),
                  );
                }

                if (event.key === "Home") {
                  event.preventDefault();
                  setSidebarWidth(DEFAULT_ACTIVITY_SIDEBAR_WIDTH);
                }

                if (event.key === "End") {
                  event.preventDefault();
                  setSidebarWidth(PROJECT_TERMINALS_SIDEBAR_MAX_WIDTH);
                }
              }}
            />
          </>
        )}

        <section
          className="project-terminals-workspace"
          aria-label={messages.agentsFeature.workspaceLabel}
        >
          {/* 所有活跃 session 常驻挂载，用 hidden 切换显隐，避免切终端 Tab 时
              卸载 xterm → 再 catch-up 整段 log（Codex 花屏/空白的主因之一）。 */}
          {terminalCards.some((card) => card.sessionId !== 0) ||
          mountedSessionTerminals.length > 0 ? (
            <div
              className="project-terminals-workspace__surface"
              hidden={activeSessionId === null}
            >
              {terminalCards
                .filter((card) => card.sessionId !== 0)
                .map((card) => {
                  const isPaneActive =
                    activeSessionTerminal === null &&
                    card.configId === activeTerminal?.configId;
                  return (
                    <div
                      key={`project:${card.configId}:${card.sessionId}`}
                      className="project-terminals-workspace__pane"
                      hidden={!isPaneActive}
                    >
                      <ProjectTerminal
                        isActive={isVisible && isPaneActive}
                        projectId={projectId}
                        sessionId={card.sessionId}
                      />
                    </div>
                  );
                })}
              {mountedSessionTerminals.map((entry) => {
                const isPaneActive =
                  activeSessionTerminal?.terminalSessionId ===
                  entry.terminalSessionId;
                return (
                  <div
                    key={`session:${entry.terminalSessionId}`}
                    className="project-terminals-workspace__pane"
                    hidden={!isPaneActive}
                  >
                    <ProjectTerminal
                      isActive={isVisible && isPaneActive}
                      projectId={entry.projectId}
                      sessionId={entry.terminalSessionId}
                    />
                  </div>
                );
              })}
            </div>
          ) : null}
          {activeSessionId === null ? (
            <div className="project-terminals-workspace__empty">
              {activeTerminal ? (
                <div className="project-terminals-workspace__empty-copy">
                  <h3>{activeTerminal.name}</h3>
                  <p>{messages.settings.terminalUnavailable}</p>
                </div>
              ) : null}
              <Button
                aria-label={messages.settings.newTerminal}
                className="project-terminals-workspace__empty-create-button"
                disabled={creatingTerminal}
                size="lg"
                type="button"
                variant="outline"
                onClick={() => {
                  void handleCreateTerminal();
                }}
              >
                <Plus aria-hidden="true" size={16} strokeWidth={2} />
                <span>{messages.settings.newTerminal}</span>
              </Button>
            </div>
          ) : null}
        </section>
      </main>

      {editingTerminal ? (
        <ProjectTerminalEditDialog
          projectId={projectId}
          terminal={editingTerminal}
          onClose={() => {
            setEditingTerminal(null);
          }}
          onSaved={handleTerminalSaved}
        />
      ) : null}
      {confirmationDialog}
    </>
  );
});

function clampProjectTerminalsSidebarWidth(width: number) {
  return Math.min(
    PROJECT_TERMINALS_SIDEBAR_MAX_WIDTH,
    Math.max(DEFAULT_ACTIVITY_SIDEBAR_WIDTH, width),
  );
}
