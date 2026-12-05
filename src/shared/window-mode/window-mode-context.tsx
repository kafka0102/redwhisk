import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  getInitialWindowMode,
  getWindowMode,
  restartApp,
  setWindowMode,
  writeWindowModeMirror,
  type WindowMode,
  type WindowModeState,
} from "../commands/app-commands";
import { getCommandErrorMessage } from "../commands/command-error";
import { useI18n } from "../i18n/i18n";
import {
  WindowModeContext,
  type WindowModeContextValue,
} from "./use-window-mode";

export type { WindowModeContextValue } from "./use-window-mode";

export interface WindowModeProviderProps {
  children: ReactNode;
  initialState?: Partial<WindowModeState>;
}

export function WindowModeProvider({
  children,
  initialState,
}: WindowModeProviderProps) {
  const { t } = useI18n();
  const [windowModeState, setWindowModeState] = useState<WindowModeState>(
    () => {
      const initialMirror = getInitialWindowMode();
      const runningWindowMode =
        initialState?.runningWindowMode ?? initialMirror;
      const savedWindowMode =
        initialState?.savedWindowMode ?? runningWindowMode;
      return {
        runningWindowMode,
        savedWindowMode,
      };
    },
  );
  const [isSaving, setIsSaving] = useState(false);
  const [lastError, setLastError] = useState<unknown>(null);
  const stateRef = useRef(windowModeState);
  useEffect(() => {
    stateRef.current = windowModeState;
  }, [windowModeState]);

  const hasInitialState = initialState !== undefined;

  useEffect(() => {
    if (hasInitialState) {
      return;
    }

    let isMounted = true;
    void getWindowMode()
      .then((backendState) => {
        if (!isMounted || !backendState) {
          return;
        }
        setWindowModeState(backendState);
        writeWindowModeMirror(backendState.savedWindowMode);
      })
      .catch(() => {
        // 保持首帧镜像回退值，不阻塞工作台渲染。
      });

    return () => {
      isMounted = false;
    };
  }, [hasInitialState]);

  const selectWindowMode = useCallback(async (mode: WindowMode) => {
    setIsSaving(true);
    setLastError(null);
    try {
      const nextState = await setWindowMode({ windowMode: mode });
      setWindowModeState(nextState);
      writeWindowModeMirror(nextState.savedWindowMode);
    } catch (error: unknown) {
      setLastError(error);
    } finally {
      setIsSaving(false);
    }
  }, []);

  const undoWindowMode = useCallback(async () => {
    await selectWindowMode(stateRef.current.runningWindowMode);
  }, [selectWindowMode]);

  const restartApplication = useCallback(async () => {
    setIsSaving(true);
    setLastError(null);
    try {
      await restartApp();
    } catch (error: unknown) {
      setLastError(error);
    } finally {
      setIsSaving(false);
    }
  }, []);

  const errorMessage = useMemo(
    () => (lastError ? getCommandErrorMessage(lastError, t) : null),
    [lastError, t],
  );

  const value = useMemo<WindowModeContextValue>(
    () => ({
      runningWindowMode: windowModeState.runningWindowMode,
      savedWindowMode: windowModeState.savedWindowMode,
      hasPendingRestart:
        windowModeState.savedWindowMode !== windowModeState.runningWindowMode,
      isSaving,
      errorMessage,
      selectWindowMode,
      undoWindowMode,
      restartApplication,
    }),
    [
      windowModeState,
      isSaving,
      errorMessage,
      selectWindowMode,
      undoWindowMode,
      restartApplication,
    ],
  );

  return (
    <WindowModeContext.Provider value={value}>
      {children}
    </WindowModeContext.Provider>
  );
}
