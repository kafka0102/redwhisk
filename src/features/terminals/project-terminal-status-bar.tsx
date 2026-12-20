import { Settings, TerminalSquare } from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/ui";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import { useI18n } from "../../shared/i18n/i18n";
import { formatHomePathForDisplay } from "../../shared/paths/home-path";
import { useWindowFocus } from "../../shared/window/use-window-focus";
import {
  createInFlightRequests,
  workspaceRequestKey,
} from "../../shared/workspace/in-flight-requests";
import { useConditionalPolling } from "../../shared/workspace/use-conditional-polling";
import {
  deleteProjectTerminalShortcutCommand,
  listProjectTerminalShortcutCommands,
  readProjectTerminalCwd,
  saveProjectTerminalShortcutCommand,
  writeProjectTerminal,
} from "./project-terminal-commands";
import {
  currentProjectTerminalShortcutCommandGeneration,
  invalidateProjectTerminalShortcutCommands,
  isProjectTerminalShortcutCommandCacheStale,
  publishProjectTerminalShortcutCommands,
  readProjectTerminalShortcutCommands,
  subscribeProjectTerminalShortcutCommands,
} from "./project-terminal-shortcut-command-cache";
import { TerminalShortcutCommandsDialog } from "./terminal-shortcut-commands-dialog";

const TERMINAL_CWD_POLL_MS = 2_000;

interface ProjectTerminalStatusBarProps {
  projectId: number;
  sessionId: number;
  /** 该终端是否为当前展示的 pane（非当前 pane 被 hidden 挂载，不轮询 cwd）。 */
  isActive?: boolean;
  /** 插入常用命令后，菜单关闭时把焦点还给终端（含滚到底部）。 */
  focusTerminal?: () => void;
}

export const ProjectTerminalStatusBar = memo(function ProjectTerminalStatusBar({
  projectId,
  sessionId,
  isActive = true,
  focusTerminal,
}: ProjectTerminalStatusBarProps) {
  const { messages, t } = useI18n();
  const subscribeToCommands = useCallback(
    (listener: () => void) =>
      subscribeProjectTerminalShortcutCommands(projectId, listener),
    [projectId],
  );
  const readCommands = useCallback(
    () => readProjectTerminalShortcutCommands(projectId),
    [projectId],
  );
  const commands = useSyncExternalStore(
    subscribeToCommands,
    readCommands,
    readCommands,
  );
  const [manageDialogOpen, setManageDialogOpen] = useState(false);
  const [currentCwd, setCurrentCwd] = useState<string | null>(null);
  const [commandError, setCommandError] = useState<string | null>(null);
  const [inFlightRequests] = useState(createInFlightRequests);
  const [isVisible, setIsVisible] = useState(
    () => document.visibilityState === "visible",
  );
  const isWindowFocused = useWindowFocus();
  const isMountedRef = useRef(true);
  const activeScopeRef = useRef({ projectId, sessionId });
  // 选择常用命令后，菜单关闭时把焦点还给终端，而不是默认回到触发按钮。
  const shouldFocusTerminalOnCloseRef = useRef(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    activeScopeRef.current = { projectId, sessionId };
  }, [projectId, sessionId]);

  useEffect(() => {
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
  }, []);

  const refreshCommands = useCallback(async () => {
    setCommandError(null);
    const generation =
      currentProjectTerminalShortcutCommandGeneration(projectId);
    try {
      const result = await listProjectTerminalShortcutCommands({ projectId });
      publishProjectTerminalShortcutCommands(
        projectId,
        generation,
        result.commands,
      );
    } catch (error: unknown) {
      if (
        isMountedRef.current &&
        generation ===
          currentProjectTerminalShortcutCommandGeneration(projectId)
      ) {
        setCommandError(getCommandErrorMessage(error, t));
      }
    }
  }, [projectId, t]);

  function handleShortcutMenuOpenChange(open: boolean) {
    // 只有保存/删除推进了 generation、而这份快照还没跟上时才补一次请求。
    if (!open || !isProjectTerminalShortcutCommandCacheStale(projectId)) {
      return;
    }
    void refreshCommands();
  }

  // 初次加载常用命令列表。
  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      void refreshCommands();
    }, 0);
    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [refreshCommands]);

  const pollCwd = useCallback(() => {
    const key = workspaceRequestKey(
      "terminal-cwd",
      projectId,
      String(sessionId),
    );
    if (!inFlightRequests.tryBegin(key)) {
      return;
    }

    void readProjectTerminalCwd({ projectId, sessionId })
      .then((result) => {
        if (
          activeScopeRef.current.projectId !== projectId ||
          activeScopeRef.current.sessionId !== sessionId
        ) {
          return;
        }
        setCurrentCwd((prev) => (prev === result.cwd ? prev : result.cwd));
      })
      .catch(() => {
        // cwd 查询失败时保持上次显示，避免底部路径闪烁。
      })
      .finally(() => {
        inFlightRequests.settle(key);
      });
  }, [inFlightRequests, projectId, sessionId]);

  const isCwdPollingActive = isActive && isVisible && isWindowFocused;

  // 非当前 pane / 隐藏 / 失焦窗口不轮询，避免后台终端持续触发 cwd 查询。
  useConditionalPolling({
    refresh: pollCwd,
    intervalMs: TERMINAL_CWD_POLL_MS,
    isActive: isCwdPollingActive,
    refreshOnActivate: true,
  });

  async function handleRunCommand(command: string) {
    try {
      await writeProjectTerminal({ projectId, sessionId, data: command });
    } catch (error: unknown) {
      setCommandError(getCommandErrorMessage(error, t));
    }
  }

  function handleManageClick() {
    setManageDialogOpen(true);
  }

  async function reloadCommandsAfterMutation() {
    invalidateProjectTerminalShortcutCommands(projectId);
    await refreshCommands();
  }

  async function handleSaveCommand(input: {
    id?: number;
    command: string;
    sortOrder: number;
  }) {
    await saveProjectTerminalShortcutCommand({
      id: input.id,
      projectId,
      command: input.command,
      sortOrder: input.sortOrder,
    });
    await reloadCommandsAfterMutation();
  }

  async function handleDeleteCommand(id: number) {
    await deleteProjectTerminalShortcutCommand({ id });
    await reloadCommandsAfterMutation();
  }

  const displayPath = currentCwd ? formatHomePathForDisplay(currentCwd) : "";

  return (
    <div
      className="project-terminal-status-bar"
      aria-label={messages.agentsFeature.terminalStatusBar}
      role="toolbar"
    >
      <DropdownMenu onOpenChange={handleShortcutMenuOpenChange}>
        <DropdownMenuTrigger
          aria-label={messages.agentsFeature.shortcutCommands}
          className="project-terminal-status-bar__shortcut-trigger"
        >
          <TerminalSquare aria-hidden="true" size={13} strokeWidth={1.8} />
          <span>{messages.agentsFeature.shortcutCommands}</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          side="top"
          className="project-terminal-status-bar__menu"
          finalFocus={() => {
            if (!shouldFocusTerminalOnCloseRef.current) {
              return true;
            }
            shouldFocusTerminalOnCloseRef.current = false;
            if (!focusTerminal) {
              return true;
            }
            focusTerminal();
            // 已自行聚焦终端，阻止菜单默认把焦点还回触发按钮。
            return false;
          }}
        >
          <DropdownMenuItem
            className="project-terminal-status-bar__menu-manage"
            onClick={handleManageClick}
          >
            <Settings aria-hidden="true" size={13} strokeWidth={1.8} />
            {messages.agentsFeature.shortcutCommandsManage}
          </DropdownMenuItem>
          {commands.length > 0 ? (
            <>
              {commands.map((command) => (
                <DropdownMenuItem
                  key={command.id}
                  onClick={() => {
                    shouldFocusTerminalOnCloseRef.current = true;
                    void handleRunCommand(command.command);
                  }}
                >
                  <span className="project-terminal-status-bar__menu-command">
                    {command.command}
                  </span>
                </DropdownMenuItem>
              ))}
            </>
          ) : (
            <DropdownMenuItem disabled>
              {messages.agentsFeature.shortcutCommandsEmpty}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <span
        className="project-terminal-status-bar__path"
        aria-label={messages.agentsFeature.terminalCurrentPath}
        title={displayPath}
      >
        {displayPath || messages.agentsFeature.shortcutCommandsEmpty}
      </span>

      {commandError ? (
        <span
          className="project-terminal-status-bar__error"
          role="status"
          aria-label={messages.settings.status}
        >
          {commandError}
        </span>
      ) : null}

      {manageDialogOpen ? (
        <TerminalShortcutCommandsDialog
          commands={commands}
          onClose={() => {
            setManageDialogOpen(false);
          }}
          onSave={handleSaveCommand}
          onDelete={handleDeleteCommand}
        />
      ) : null}
    </div>
  );
});
