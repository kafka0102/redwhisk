import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDefaultSessionInlineTerminalPanelState } from "../../features/agents/session-workspace/session-inline-terminal-panel-state";
import {
  clearSessionTerminalPanelsStoreForTest,
  getSessionTerminalPanelsState,
  setSessionTerminalPanelsState,
} from "../../features/agents/session-workspace/session-terminal-panels-store";
import {
  getDefaultProjectTerminalsActivityState,
  type ProjectSessionTerminalEntry,
  type ProjectTerminalsActivityState,
} from "../../features/terminals/project-terminals-activity-state";
import {
  ensureProjectTerminals,
  listProjectTerminals,
} from "../../features/terminals/project-terminal-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { makeAgentSession } from "../../test/agent-session-fixture";
import type { ProjectSummary } from "../app";
import { buildProjectSessionTerminalEntries } from "./single-window-session-terminals";
import { SingleWindowTerminalsHost } from "./single-window-terminals-host";
import type { SingleWindowPrimaryView } from "./single-window-types";

const terminalMountRecorder = vi.hoisted(() => ({
  mountsByProjectId: new Map<number, number>(),
  unmountsByProjectId: new Map<number, number>(),
  latestSessionTerminalsByProjectId: new Map<
    number,
    ReadonlyArray<ProjectSessionTerminalEntry>
  >(),
}));

vi.mock("../../features/terminals/project-terminal-commands", () => ({
  ensureProjectTerminals: vi.fn(),
  listProjectTerminals: vi.fn(),
}));

vi.mock("../../features/terminals/project-terminals-activity", async () => {
  const React = await import("react");
  return {
    ProjectTerminalsActivity: ({
      projectId,
      isVisible = true,
      sessionTerminals,
      onSyncActiveSessionTerminalIds,
    }: {
      projectId: number;
      isVisible?: boolean;
      sessionTerminals?: ReadonlyArray<ProjectSessionTerminalEntry>;
      onSyncActiveSessionTerminalIds?: (payload: {
        activeTemporarySessionIds: number[];
        candidateSessionTerminalIds: number[];
      }) => void;
    }) => {
      const prevVisibleRef = React.useRef(isVisible);
      const sessionTerminalsRef = React.useRef(sessionTerminals);

      React.useEffect(() => {
        sessionTerminalsRef.current = sessionTerminals;
      }, [sessionTerminals]);

      React.useEffect(() => {
        terminalMountRecorder.mountsByProjectId.set(
          projectId,
          (terminalMountRecorder.mountsByProjectId.get(projectId) ?? 0) + 1,
        );
        void listProjectTerminals({ projectId });
        void ensureProjectTerminals({ projectId });
        return () => {
          terminalMountRecorder.unmountsByProjectId.set(
            projectId,
            (terminalMountRecorder.unmountsByProjectId.get(projectId) ?? 0) + 1,
          );
        };
      }, [projectId]);

      React.useEffect(() => {
        const wasVisible = prevVisibleRef.current;
        prevVisibleRef.current = isVisible;
        if (!wasVisible && isVisible) {
          const candidates = (sessionTerminalsRef.current ?? []).map(
            (entry) => entry.terminalSessionId,
          );
          void Promise.resolve(listProjectTerminals({ projectId })).then(
            (res) => {
              if (res?.activeTemporarySessionIds !== undefined) {
                onSyncActiveSessionTerminalIds?.({
                  activeTemporarySessionIds: res.activeTemporarySessionIds,
                  candidateSessionTerminalIds: candidates,
                });
              }
            },
          );
        }
      }, [isVisible, onSyncActiveSessionTerminalIds, projectId]);

      if (sessionTerminals) {
        terminalMountRecorder.latestSessionTerminalsByProjectId.set(
          projectId,
          sessionTerminals,
        );
      }

      return (
        <div
          data-testid={`mock-terminals-activity:${projectId}`}
          data-visible={String(isVisible)}
        >
          Terminals:{projectId}:{sessionTerminals?.length ?? 0}
        </div>
      );
    },
  };
});

const listProjectTerminalsMock = vi.mocked(listProjectTerminals);
const ensureProjectTerminalsMock = vi.mocked(ensureProjectTerminals);

const PROJECTS: ProjectSummary[] = [
  {
    id: 1,
    name: "redwhisk",
    path: "/tmp/redwhisk",
    worktreeLocation: "repo_sibling",
    worktreeSetupCommand: "",
    recentOpenedAt: "2026-12-05T00:00:00Z",
    status: "available",
    hasOpenWindow: false,
    codeWorkspaces: [
      { branch: "main", path: "/tmp/redwhisk", isProjectRoot: true },
    ],
  },
  {
    id: 2,
    name: "acme-api",
    path: "/tmp/acme-api",
    worktreeLocation: "repo_sibling",
    worktreeSetupCommand: "",
    recentOpenedAt: "2026-12-05T00:00:00Z",
    status: "available",
    hasOpenWindow: false,
    codeWorkspaces: [
      { branch: "develop", path: "/tmp/acme-api", isProjectRoot: true },
    ],
  },
];

describe("buildProjectSessionTerminalEntries", () => {
  it("formats issueNumber and session title fallbacks, excludes closing and zero sessionId, and filters by project in order", () => {
    const entries = buildProjectSessionTerminalEntries({
      projectId: 10,
      allSessions: [
        makeAgentSession({
          sessionId: 1,
          projectId: 10,
          issueId: 8,
          issueNumber: 430,
          issueTitle: "Issue 标题",
          title: "Ignored title",
        }),
        makeAgentSession({
          sessionId: 2,
          projectId: 10,
          issueId: null,
          issueNumber: null,
          issueTitle: null,
          title: "独立命名会话",
        }),
        makeAgentSession({
          sessionId: 3,
          projectId: 10,
          issueId: null,
          issueNumber: null,
          issueTitle: null,
          title: null,
        }),
        makeAgentSession({
          sessionId: 4,
          projectId: 20,
          issueId: 9,
          issueNumber: 999,
          issueTitle: "Other project",
        }),
      ],
      terminalPanelsBySessionId: {
        1: {
          ...createDefaultSessionInlineTerminalPanelState(),
          closingTerminalSessionIds: [1002],
          terminals: [
            {
              terminalSessionId: 1001,
              name: "终端 1",
              workingDir: "/repo/a",
              launchCommand: "/bin/zsh",
            },
            {
              terminalSessionId: 1002,
              name: "终端 2",
              workingDir: "/repo/b",
              launchCommand: "/bin/zsh",
            },
            {
              terminalSessionId: 0,
              name: "占位终端",
              workingDir: "/repo/zero",
              launchCommand: "/bin/zsh",
            },
          ],
        },
        2: {
          ...createDefaultSessionInlineTerminalPanelState(),
          terminals: [
            {
              terminalSessionId: 2001,
              name: "终端 1",
              workingDir: "/repo/c",
              launchCommand: "/bin/zsh",
            },
          ],
        },
        3: {
          ...createDefaultSessionInlineTerminalPanelState(),
          terminals: [
            {
              terminalSessionId: 3001,
              name: "终端 1",
              workingDir: "/repo/d",
              launchCommand: "/bin/zsh",
            },
          ],
        },
        4: {
          ...createDefaultSessionInlineTerminalPanelState(),
          terminals: [
            {
              terminalSessionId: 4001,
              name: "终端 1",
              workingDir: "/repo/other",
              launchCommand: "/bin/zsh",
            },
          ],
        },
      },
      t: (key) => key,
    });

    expect(entries).toEqual([
      {
        projectId: 10,
        terminalSessionId: 1001,
        label: "#430 · 终端 1",
        workingDir: "/repo/a",
      },
      {
        projectId: 10,
        terminalSessionId: 2001,
        label: "独立命名会话 · 终端 1",
        workingDir: "/repo/c",
      },
      {
        projectId: 10,
        terminalSessionId: 3001,
        label: "Session #3 · 终端 1",
        workingDir: "/repo/d",
      },
    ]);
  });

  it("excludes closed sessions, completed issues, and original_session tabs while keeping stopped review shell terminals", () => {
    const entries = buildProjectSessionTerminalEntries({
      projectId: 10,
      allSessions: [
        makeAgentSession({
          sessionId: 1,
          projectId: 10,
          status: "closed",
          issueStatus: "running",
        }),
        makeAgentSession({
          sessionId: 2,
          projectId: 10,
          status: "running",
          issueStatus: "completed",
        }),
        makeAgentSession({
          sessionId: 3,
          projectId: 10,
          status: "running",
          issueStatus: "review",
        }),
        makeAgentSession({
          sessionId: 4,
          projectId: 10,
          status: "stopped",
          issueStatus: "review",
          issueNumber: 88,
        }),
      ],
      terminalPanelsBySessionId: {
        1: {
          ...createDefaultSessionInlineTerminalPanelState(),
          terminals: [
            {
              terminalSessionId: 1001,
              name: "终端 1",
              workingDir: "/repo/a",
              launchCommand: "/bin/zsh",
            },
          ],
        },
        2: {
          ...createDefaultSessionInlineTerminalPanelState(),
          terminals: [
            {
              terminalSessionId: 2001,
              name: "终端 1",
              workingDir: "/repo/b",
              launchCommand: "/bin/zsh",
            },
          ],
        },
        3: {
          ...createDefaultSessionInlineTerminalPanelState(),
          terminals: [
            {
              terminalSessionId: 3001,
              name: "Codex · 原始会话",
              workingDir: "/repo/c",
              launchCommand: "codex resume c-1",
              kind: "original_session",
            },
          ],
        },
        4: {
          ...createDefaultSessionInlineTerminalPanelState(),
          terminals: [
            {
              terminalSessionId: 4001,
              name: "终端 1",
              workingDir: "/repo/d",
              launchCommand: "/bin/zsh",
              kind: "shell",
            },
          ],
        },
      },
    });
    expect(entries).toEqual([
      {
        projectId: 10,
        terminalSessionId: 4001,
        label: "#88 · 终端 1",
        workingDir: "/repo/d",
      },
    ]);
  });
});

describe("SingleWindowTerminalsHost", () => {
  beforeEach(() => {
    terminalMountRecorder.mountsByProjectId.clear();
    terminalMountRecorder.unmountsByProjectId.clear();
    terminalMountRecorder.latestSessionTerminalsByProjectId.clear();
    listProjectTerminalsMock.mockReset();
    ensureProjectTerminalsMock.mockReset();
    clearSessionTerminalPanelsStoreForTest();
  });

  afterEach(() => {
    clearSessionTerminalPanelsStoreForTest();
  });

  it("defers terminal loading until entering terminals view with selected project, keeps visited terminals alive across view switches and guide fallback, and evicts removed projects", async () => {
    const user = userEvent.setup();

    setSessionTerminalPanelsState(() => ({
      91: {
        ...createDefaultSessionInlineTerminalPanelState(),
        activeTerminalSessionId: 8001,
        terminals: [
          {
            terminalSessionId: 8001,
            name: "终端 1",
            workingDir: "/tmp/redwhisk-wt",
            launchCommand: "/bin/zsh",
          },
        ],
      },
    }));

    function Harness() {
      const [projects, setProjects] = useState<ProjectSummary[]>(PROJECTS);
      const [activeView, setActiveView] =
        useState<SingleWindowPrimaryView>("code");
      const [selectedProjectId, setSelectedProjectId] = useState<number | null>(
        null,
      );
      const [terminalsState, setTerminalsState] = useState<
        Record<number, ProjectTerminalsActivityState>
      >({});

      const effectiveProject =
        projects.find((p) => p.id === selectedProjectId) ?? null;

      return (
        <I18nProvider initialLocale="zh">
          <div>
            <button type="button" onClick={() => setActiveView("sessions")}>
              去 Sessions
            </button>
            <button type="button" onClick={() => setActiveView("code")}>
              去 代码
            </button>
            <button type="button" onClick={() => setActiveView("terminals")}>
              去 终端
            </button>
            <button type="button" onClick={() => setSelectedProjectId(null)}>
              清空项目记忆
            </button>
            <button
              type="button"
              onClick={() =>
                setProjects((prev) => prev.filter((p) => p.id !== 1))
              }
            >
              移除项目 1
            </button>

            <SingleWindowTerminalsHost
              activeView={activeView}
              effectiveTerminalProject={effectiveProject}
              projects={projects}
              allSessions={[
                makeAgentSession({
                  sessionId: 91,
                  projectId: 1,
                  issueNumber: 430,
                }),
              ]}
              projectTerminalsStateByProjectId={terminalsState}
              onSelectTerminalProject={(pid) => setSelectedProjectId(pid)}
              onRequestAddProject={() => {}}
              onProjectTerminalsStateChange={(pid, next) =>
                setTerminalsState((prev) => ({
                  ...prev,
                  [pid]:
                    typeof next === "function"
                      ? next(
                          prev[pid] ??
                            getDefaultProjectTerminalsActivityState(),
                        )
                      : next,
                }))
              }
            />
          </div>
        </I18nProvider>
      );
    }

    render(<Harness />);

    // 1. 非终端视图且未选项目时不挂载、不加载，也不渲染引导页
    expect(listProjectTerminalsMock).not.toHaveBeenCalled();
    expect(ensureProjectTerminalsMock).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("region", { name: "选择项目以查看终端" }),
    ).toBeNull();

    // 2. 进入终端视图但无项目记忆时展示引导页且仍不加载终端
    await user.click(screen.getByRole("button", { name: "去 终端" }));
    expect(
      screen.getByRole("region", { name: "选择项目以查看终端" }),
    ).toBeInTheDocument();
    expect(listProjectTerminalsMock).not.toHaveBeenCalled();
    expect(ensureProjectTerminalsMock).not.toHaveBeenCalled();

    // 3. 在引导页选中项目 1 后才挂载并调用终端接口
    await user.click(screen.getByRole("button", { name: /redwhisk/ }));
    const termHostNode = await screen.findByTestId("mock-terminals-activity:1");
    expect(termHostNode).toHaveTextContent("Terminals:1:1");
    expect(listProjectTerminalsMock).toHaveBeenCalledTimes(1);
    expect(listProjectTerminalsMock).toHaveBeenCalledWith({ projectId: 1 });
    expect(ensureProjectTerminalsMock).toHaveBeenCalledWith({ projectId: 1 });
    expect(terminalMountRecorder.mountsByProjectId.get(1)).toBe(1);

    // 4. 切去 代码 / sessions 或清空项目记忆回到引导页时保持终端实例 hidden 不卸载
    await user.click(screen.getByRole("button", { name: "去 代码" }));
    expect(
      screen
        .getByTestId("mock-terminals-activity:1")
        .closest(".activity-keep-alive-host"),
    ).toHaveAttribute("hidden");

    await user.click(screen.getByRole("button", { name: "去 Sessions" }));
    expect(
      screen
        .getByTestId("mock-terminals-activity:1")
        .closest(".activity-keep-alive-host"),
    ).toHaveAttribute("hidden");

    await user.click(screen.getByRole("button", { name: "去 终端" }));
    await user.click(screen.getByRole("button", { name: "清空项目记忆" }));
    expect(
      screen.getByRole("region", { name: "选择项目以查看终端" }),
    ).toBeInTheDocument();
    expect(
      screen
        .getByTestId("mock-terminals-activity:1")
        .closest(".activity-keep-alive-host"),
    ).toHaveAttribute("hidden");

    await user.click(screen.getByRole("button", { name: /redwhisk/ }));
    expect(
      screen
        .getByTestId("mock-terminals-activity:1")
        .closest(".activity-keep-alive-host"),
    ).not.toHaveAttribute("hidden");
    expect(terminalMountRecorder.mountsByProjectId.get(1)).toBe(1);
    expect(terminalMountRecorder.unmountsByProjectId.get(1) ?? 0).toBe(0);

    // 5. 移除项目 1 时同步剔除卸载
    await user.click(screen.getByRole("button", { name: "移除项目 1" }));
    await waitFor(() => {
      expect(
        screen.queryByTestId("mock-terminals-activity:1"),
      ).not.toBeInTheDocument();
    });
    expect(terminalMountRecorder.unmountsByProjectId.get(1)).toBe(1);
  });

  it("initializes visited projects directly when first rendered on terminals view with effective project and prunes stale session terminals", async () => {
    const user = userEvent.setup();
    listProjectTerminalsMock
      .mockResolvedValueOnce({
        terminals: [],
        activeTemporarySessionIds: [8001],
      })
      .mockResolvedValueOnce({
        terminals: [],
        activeTemporarySessionIds: [],
      });

    setSessionTerminalPanelsState(() => ({
      91: {
        ...createDefaultSessionInlineTerminalPanelState(),
        activeTerminalSessionId: 8001,
        terminals: [
          {
            terminalSessionId: 8001,
            name: "终端 1",
            workingDir: "/tmp/redwhisk-wt",
            launchCommand: "/bin/zsh",
          },
        ],
      },
    }));

    function HostHarness() {
      const [activeView, setActiveView] =
        useState<SingleWindowPrimaryView>("terminals");
      const [terminalsState, setTerminalsState] = useState<
        Record<number, ProjectTerminalsActivityState>
      >({});

      return (
        <I18nProvider initialLocale="zh">
          <button type="button" onClick={() => setActiveView("sessions")}>
            去 Sessions
          </button>
          <button type="button" onClick={() => setActiveView("terminals")}>
            回 Terminals
          </button>
          <SingleWindowTerminalsHost
            activeView={activeView}
            effectiveTerminalProject={PROJECTS[0]}
            projects={PROJECTS}
            allSessions={[
              makeAgentSession({
                sessionId: 91,
                projectId: 1,
                issueNumber: 430,
              }),
            ]}
            projectTerminalsStateByProjectId={terminalsState}
            onSelectTerminalProject={vi.fn()}
            onRequestAddProject={vi.fn()}
            onProjectTerminalsStateChange={(pid, next) =>
              setTerminalsState((prev) => ({
                ...prev,
                [pid]:
                  typeof next === "function"
                    ? next(
                        prev[pid] ?? getDefaultProjectTerminalsActivityState(),
                      )
                    : next,
              }))
            }
          />
        </I18nProvider>
      );
    }

    render(<HostHarness />);

    expect(
      await screen.findByTestId("mock-terminals-activity:1"),
    ).toHaveTextContent("Terminals:1:1");

    await user.click(screen.getByRole("button", { name: "去 Sessions" }));
    expect(screen.getByTestId("mock-terminals-activity:1")).toHaveAttribute(
      "data-visible",
      "false",
    );

    await user.click(screen.getByRole("button", { name: "回 Terminals" }));

    await waitFor(() => {
      expect(screen.getByTestId("mock-terminals-activity:1")).toHaveTextContent(
        "Terminals:1:0",
      );
    });
    expect(getSessionTerminalPanelsState()[91]).toBeUndefined();
  });
});
