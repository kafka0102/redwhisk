import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { listAgentSessions } from "../../features/agents/agent-session-commands";
import { listProjects } from "../../features/project/project-commands";
import { getDefaultProjectTerminalsActivityState } from "../../features/terminals/project-terminals-activity-state";
import { I18nProvider } from "../../shared/i18n/i18n";
import { makeSingleWindowProjectItem } from "./single-window-test-fixtures";
import { useSingleWindowWorkbench } from "./use-single-window-workbench";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(vi.fn())),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));
vi.mock("../../features/agents/agent-session-commands", () => ({
  listAgentSessions: vi.fn(),
}));
vi.mock("../../features/project/project-commands", () => ({
  createProject: vi.fn(),
  listProjects: vi.fn(),
  validateProjectRepoPath: vi.fn(),
}));

const listProjectsMock = vi.mocked(listProjects);
const listAgentSessionsMock = vi.mocked(listAgentSessions);

function renderWorkbenchHook() {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <I18nProvider initialLocale="zh">{children}</I18nProvider>
  );
  return renderHook(() => useSingleWindowWorkbench(), { wrapper });
}

describe("useSingleWindowWorkbench terminals view sync", () => {
  beforeEach(() => {
    listProjectsMock.mockReset().mockResolvedValue({
      projects: [
        makeSingleWindowProjectItem(1, "redwhisk"),
        makeSingleWindowProjectItem(2, "acme-api"),
      ],
    });
    listAgentSessionsMock.mockReset().mockResolvedValue({ sessions: [] });
  });

  it("marks single-project terminal opened only when unhydrated or active terminals exist, and skips hydrated empty or inactive-only projects", async () => {
    const { result } = renderWorkbenchHook();

    await act(async () => {
      await result.current.refreshProjects();
    });
    expect(result.current.projects).toHaveLength(2);

    // 1) projectScope === "all" 时切到 terminals 不登记任何项目
    act(() => {
      result.current.handleSelectPrimaryView("terminals");
    });
    expect(result.current.openedTerminalProjectIds).toEqual([]);

    // 2) 单项目 1 未水合（state=undefined）时切到 terminals 应登记 1
    act(() => {
      result.current.handleSelectProjectScope(1);
      result.current.handleSelectPrimaryView("terminals");
    });
    expect(result.current.openedTerminalProjectIds).toEqual([1]);

    // 3) 水合后确认为 0 终端并同步移出，再切去 issues 后切回 terminals 不得重挂项目 1
    act(() => {
      result.current.handleProjectTerminalsStateChange(1, {
        ...getDefaultProjectTerminalsActivityState(),
        hasHydrated: true,
        terminalCards: [],
      });
      result.current.syncTerminalProjectActiveState(1, false);
      result.current.handleSelectPrimaryView("issues");
    });
    expect(result.current.openedTerminalProjectIds).toEqual([]);

    act(() => {
      result.current.handleSelectPrimaryView("terminals");
    });
    expect(result.current.openedTerminalProjectIds).toEqual([]);

    // 4) 已水合但仅包含非活跃配置（sessionId === 0）时同样不得重挂项目 1
    act(() => {
      result.current.handleProjectTerminalsStateChange(1, {
        ...getDefaultProjectTerminalsActivityState(),
        hasHydrated: true,
        terminalCards: [
          {
            configId: 101,
            sessionId: 0,
            name: "Worker",
            workingDir: "/tmp/redwhisk",
            launchCommand: "pnpm worker",
          },
        ],
      });
      result.current.handleSelectPrimaryView("issues");
    });
    act(() => {
      result.current.handleSelectPrimaryView("terminals");
    });
    expect(result.current.openedTerminalProjectIds).toEqual([]);

    // 5) 已水合且存在活跃项目终端（sessionId !== 0）时切到 terminals 应登记（含函数式 updater 与同帧更新）
    act(() => {
      result.current.handleSelectPrimaryView("issues");
    });
    act(() => {
      result.current.handleProjectTerminalsStateChange(1, (current) => ({
        ...current,
        hasHydrated: true,
        terminalCards: [
          {
            configId: 101,
            sessionId: -101,
            name: "API",
            workingDir: "/tmp/redwhisk",
            launchCommand: "pnpm dev",
          },
        ],
      }));
      result.current.handleSelectPrimaryView("terminals");
    });
    expect(result.current.openedTerminalProjectIds).toEqual([1]);
  });
});
