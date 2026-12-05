import { createContext, useContext } from "react";

import type { WindowMode } from "../commands/app-commands";

export interface WindowModeContextValue {
  runningWindowMode: WindowMode;
  savedWindowMode: WindowMode;
  hasPendingRestart: boolean;
  isSaving: boolean;
  errorMessage: string | null;
  selectWindowMode: (mode: WindowMode) => Promise<void>;
  undoWindowMode: () => Promise<void>;
  restartApplication: () => Promise<void>;
}

const DEFAULT_WINDOW_MODE_CONTEXT: WindowModeContextValue = {
  runningWindowMode: "single",
  savedWindowMode: "single",
  hasPendingRestart: false,
  isSaving: false,
  errorMessage: null,
  selectWindowMode: async () => {},
  undoWindowMode: async () => {},
  restartApplication: async () => {},
};

export const WindowModeContext = createContext<WindowModeContextValue>(
  DEFAULT_WINDOW_MODE_CONTEXT,
);

export function useWindowMode(): WindowModeContextValue {
  return useContext(WindowModeContext);
}
