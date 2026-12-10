import { useEffect, type ReactElement } from "react";

import { resolveAppSurface } from "./app-surface";
import "./app.css";
import { installBlockEscapeDefaultAction } from "./block-escape-default-action";
import { SingleWindowWorkbenchApp } from "./single-window/single-window-workbench-app";
import { SessionMonitorSurface } from "../features/agents/session-notifications/session-monitor-surface";
import type { ProjectWorktreeLocation } from "../features/project/project-commands";
import { I18nProvider } from "../shared/i18n/i18n";
import { getDefaultLocale } from "../shared/i18n/i18n-instance";
import { WindowModeProvider } from "../shared/window-mode/window-mode-context";
import type { CodeWorkspaceRoot } from "../shared/workspace/workspace-commands";

export interface ProjectSummary {
  id: number;
  name: string;
  path: string;
  worktreeLocation: ProjectWorktreeLocation;
  worktreeSetupCommand: string;
  recentOpenedAt: string;
  status: "available" | "missing";
  hiddenInAll?: boolean;
  pinnedAt?: number | null;
  lastIssueActivityAt?: number | null;
  createdAt?: number;
  codeWorkspaces?: CodeWorkspaceRoot[];
}

export function App(): ReactElement {
  const appSurface = resolveAppSurface(window.location.search);

  useEffect(() => installBlockEscapeDefaultAction(), []);

  if (appSurface.type === "session-monitor") {
    return (
      <SessionMonitorSurface ownerWindowLabel={appSurface.ownerWindowLabel} />
    );
  }

  return (
    <I18nProvider initialLocale={getDefaultLocale()}>
      <WindowModeProvider>
        <SingleWindowWorkbenchApp />
      </WindowModeProvider>
    </I18nProvider>
  );
}
