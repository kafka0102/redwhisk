import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  type ReactElement,
} from "react";

import { AppErrorBoundary } from "./app-error-boundary";
import { resolveAppSurface } from "./app-surface";
import "./app.css";
import { installBlockDefaultContextMenu } from "./block-default-context-menu";
import { installBlockEscapeDefaultAction } from "./block-escape-default-action";
import { WindowAnimationPauseSync } from "./sync-window-animation-state";
import type { ProjectWorktreeLocation } from "../features/project/project-commands";
import { I18nProvider } from "../shared/i18n/i18n";
import { getDefaultLocale } from "../shared/i18n/i18n-instance";
import type { CodeWorkspaceRoot } from "../shared/workspace/workspace-commands";

const SingleWindowWorkbenchApp = lazy(async () => {
  const module = await import("./single-window/single-window-workbench-app");
  return { default: module.SingleWindowWorkbenchApp };
});

const SessionMonitorSurface = lazy(async () => {
  const module =
    await import("../features/agents/session-notifications/session-monitor-surface");
  return { default: module.SessionMonitorSurface };
});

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
  defaultWorkflowId?: number | null;
  createdAt?: number;
  codeWorkspaces?: CodeWorkspaceRoot[];
}

export function App(): ReactElement {
  const appSurface = resolveAppSurface(window.location.search);

  useEffect(() => installBlockEscapeDefaultAction(), []);
  useEffect(() => installBlockDefaultContextMenu(), []);

  useLayoutEffect(() => {
    if (appSurface.type !== "session-monitor") {
      return undefined;
    }

    document.documentElement.classList.add("session-monitor-window");
    document.body.classList.add("session-monitor-window");

    return () => {
      document.documentElement.classList.remove("session-monitor-window");
      document.body.classList.remove("session-monitor-window");
    };
  }, [appSurface.type]);

  if (appSurface.type === "session-monitor") {
    return (
      <>
        <WindowAnimationPauseSync />
        <AppErrorBoundary surface="session-monitor">
          <Suspense fallback={null}>
            <SessionMonitorSurface
              ownerWindowLabel={appSurface.ownerWindowLabel}
            />
          </Suspense>
        </AppErrorBoundary>
      </>
    );
  }

  return (
    <>
      <WindowAnimationPauseSync />
      <AppErrorBoundary surface="main">
        <I18nProvider initialLocale={getDefaultLocale()}>
          <Suspense fallback={null}>
            <SingleWindowWorkbenchApp />
          </Suspense>
        </I18nProvider>
      </AppErrorBoundary>
    </>
  );
}
