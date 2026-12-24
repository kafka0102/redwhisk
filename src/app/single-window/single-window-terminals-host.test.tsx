import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDefaultSessionInlineTerminalPanelState } from "../../features/agents/session-workspace/session-inline-terminal-panel-state";
import {
  clearSessionTerminalPanelsStoreForTest,
  getSessionTerminalPanelsState,
  setSessionTerminalPanelsState,
} from "../../features/agents/session-workspace/session-terminal-panels-store";
import type { ProjectTerminalExternalAction } from "../../features/terminals/project-terminals-activity";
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
import { resolveActiveAllConfigId } from "./single-window-terminals-host-model";
import type {
  SingleWindowPrimaryView,
  SingleWindowProjectScope,
} from "./single-window-types";
import { useSingleWindowProjectMru } from "./use-single-window-project-mru";

const terminalMountRecorder = vi.hoisted(() => ({
  mountsByProjectId: new Map<number, number>(),
  unmountsByProjectId: new Map<number, number>(),
  latestSessionTerminalsByProjectId: new Map<
    number,
    ReadonlyArray<ProjectSessionTerminalEntry>
  >(),
  actionsByProjectId: new Map<number, ProjectTerminalExternalAction[]>(),
  failingCreateProjectIds: new Set<number>(),
  deferredCreateResolversByProjectId: new Map<
    number,
    Array<(succeeded: boolean) => void>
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
      hideSidebar = false,
      externalTerminalAction = null,
      sessionTerminals,
      onExternalCreateSettled,
      onStateChange,
      onSyncActiveSessionTerminalIds,
    }: {
      projectId: number;
      isVisible?: boolean;
      hideSidebar?: boolean;
      externalTerminalAction?: ProjectTerminalExternalAction | null;
      sessionTerminals?: ReadonlyArray<ProjectSessionTerminalEntry>;
      onExternalCreateSettled?: (token: number, succeeded: boolean) => void;
      onStateChange?: (
        next:
          | ProjectTerminalsActivityState
          | ((
              prev: ProjectTerminalsActivityState,
            ) => ProjectTerminalsActivityState),
      ) => void;
      onSyncActiveSessionTerminalIds?: (payload: {
        activeTemporarySessionIds: number[];
        candidateSessionTerminalIds: number[];
      }) => void;
    }) => {
      const prevVisibleRef = React.useRef(isVisible);
      const sessionTerminalsRef = React.useRef(sessionTerminals);
      const lastRecordedTokenRef = React.useRef<number | null>(null);

      React.useEffect(() => {
        sessionTerminalsRef.current = sessionTerminals;
      }, [sessionTerminals]);

      React.useEffect(() => {
        if (
          externalTerminalAction &&
          externalTerminalAction.token !== lastRecordedTokenRef.current
        ) {
          lastRecordedTokenRef.current = externalTerminalAction.token;
          const prev =
            terminalMountRecorder.actionsByProjectId.get(projectId) ?? [];
          terminalMountRecorder.actionsByProjectId.set(projectId, [
            ...prev,
            externalTerminalAction,
          ]);
          if (["create", "activate"].includes(externalTerminalAction.kind)) {
            const actionToken = externalTerminalAction.token;
            const applySuccess = () => {
              const nextConfigId = projectId * 100 + actionToken + 10;
              onStateChange?.((curr) => ({
                ...curr,
                hasHydrated: true,
                selectedConfigId: nextConfigId,
                terminalCards: [
                  ...curr.terminalCards,
                  {
                    configId: nextConfigId,
                    sessionId: -nextConfigId,
                    name: `Created-${projectId}-${actionToken}`,
                    workingDir: `/tmp/proj-${projectId}`,
                    launchCommand: "/bin/zsh",
                  },
                ],
              }));
              onExternalCreateSettled?.(actionToken, true);
            };

            if (
              terminalMountRecorder.deferredCreateResolversByProjectId.has(
                projectId,
              )
            ) {
              const queue =
                terminalMountRecorder.deferredCreateResolversByProjectId.get(
                  projectId,
                )!;
              queue.push((succeeded: boolean) => {
                if (succeeded) {
                  applySuccess();
                  return;
                }
                onStateChange?.((curr) => ({ ...curr, hasHydrated: true }));
                onExternalCreateSettled?.(actionToken, false);
              });
              return;
            }

            if (terminalMountRecorder.failingCreateProjectIds.has(projectId)) {
              onStateChange?.((curr) => ({ ...curr, hasHydrated: true }));
              onExternalCreateSettled?.(actionToken, false);
              return;
            }

            applySuccess();
          }
        }
      }, [
        externalTerminalAction,
        onExternalCreateSettled,
        onStateChange,
        projectId,
      ]);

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
          data-hide-sidebar={String(hideSidebar)}
          data-last-action={
            externalTerminalAction
              ? `${externalTerminalAction.kind}:${externalTerminalAction.token}`
              : "none"
          }
        >
          Terminals:{projectId}:{sessionTerminals?.length ?? 0}
        </div>
      );
    },
  };
});

const expectEmptyMainCreateButton = () => {
  expect(screen.queryByText("暂无已打开的终端")).toBeNull();
  const el = screen.getByRole("button", { name: "新建终端" });
  expect(el).toHaveClass("project-terminals-workspace__empty-create-button");
};
const clickGroupAdd = async (
  u: ReturnType<typeof userEvent.setup>,
  p: string,
) => {
  await u.click(screen.getByRole("button", { name: `${p} 终端更多操作` }));
  await u.click(await screen.findByRole("menuitem", { name: "添加终端" }));
};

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
    terminalMountRecorder.actionsByProjectId.clear();
    terminalMountRecorder.failingCreateProjectIds.clear();
    terminalMountRecorder.deferredCreateResolversByProjectId.clear();
    listProjectTerminalsMock.mockReset();
    ensureProjectTerminalsMock.mockReset();
    clearSessionTerminalPanelsStoreForTest();
  });

  afterEach(() => {
    clearSessionTerminalPanelsStoreForTest();
  });

  it("defers terminal loading until entering terminals view with selected single project, keeps visited terminals alive across view switches and All-mode cold empty fallback, and evicts removed projects", async () => {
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
      const [projectScope, setProjectScope] =
        useState<SingleWindowProjectScope>("all");
      const [terminalsState, setTerminalsState] = useState<
        Record<number, ProjectTerminalsActivityState>
      >({});
      const mru = useSingleWindowProjectMru();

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
            <button type="button" onClick={() => setProjectScope(1)}>
              切单项目 1
            </button>
            <button type="button" onClick={() => setProjectScope("all")}>
              回所有项目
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
              projectScope={projectScope}
              projects={projects}
              allSessions={[
                makeAgentSession({
                  sessionId: 91,
                  projectId: 1,
                  issueNumber: 430,
                }),
              ]}
              mruProjectIds={mru.mruProjectIds}
              openedTerminalProjectIds={mru.openedTerminalProjectIds}
              projectTerminalsStateByProjectId={terminalsState}
              onTouchProjectMru={mru.touchProjectMru}
              onMarkTerminalProjectOpened={mru.markTerminalProjectOpened}
              onSyncTerminalProjectActiveState={
                mru.syncTerminalProjectActiveState
              }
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

    // 1. 非终端视图且未激活终端时不挂载、不加载，也不渲染空态
    expect(listProjectTerminalsMock).not.toHaveBeenCalled();
    expect(ensureProjectTerminalsMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "新建终端" })).toBeNull();

    // 2. 进入终端视图但处于 All 冷启动态时展示空态且仍不加载终端
    await user.click(screen.getByRole("button", { name: "去 终端" }));
    expect(screen.getByText("当前无已激活终端")).toBeInTheDocument();
    expectEmptyMainCreateButton();
    expect(listProjectTerminalsMock).not.toHaveBeenCalled();
    expect(ensureProjectTerminalsMock).not.toHaveBeenCalled();

    // 3. 切到单项目 1 后才挂载并调用终端接口（hideSidebar=false，包含 Session 终端）
    await user.click(screen.getByRole("button", { name: "切单项目 1" }));
    const termHostNode = await screen.findByTestId("mock-terminals-activity:1");
    expect(termHostNode).toHaveTextContent("Terminals:1:1");
    expect(termHostNode).toHaveAttribute("data-hide-sidebar", "false");
    expect(listProjectTerminalsMock).toHaveBeenCalledTimes(1);
    expect(listProjectTerminalsMock).toHaveBeenCalledWith({ projectId: 1 });
    expect(ensureProjectTerminalsMock).toHaveBeenCalledWith({ projectId: 1 });
    expect(terminalMountRecorder.mountsByProjectId.get(1)).toBe(1);

    // 4. 切去 代码 / sessions 或切回 All（0 已登记激活）时保持终端实例 hidden 不卸载
    const getHost1 = () =>
      screen
        .getByTestId("mock-terminals-activity:1")
        .closest(".activity-keep-alive-host");
    await user.click(screen.getByRole("button", { name: "去 代码" }));
    expect(getHost1()).toHaveAttribute("hidden");

    await user.click(screen.getByRole("button", { name: "去 Sessions" }));
    expect(getHost1()).toHaveAttribute("hidden");

    await user.click(screen.getByRole("button", { name: "去 终端" }));
    await user.click(screen.getByRole("button", { name: "回所有项目" }));
    expectEmptyMainCreateButton();
    expect(getHost1()).toHaveAttribute("hidden");

    await user.click(screen.getByRole("button", { name: "切单项目 1" }));
    expect(getHost1()).not.toHaveAttribute("hidden");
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

  it("initializes visited projects directly when first rendered on terminals view with single projectScope and prunes stale session terminals", async () => {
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
            projectScope={1}
            projects={PROJECTS}
            allSessions={[
              makeAgentSession({
                sessionId: 91,
                projectId: 1,
                issueNumber: 430,
              }),
            ]}
            mruProjectIds={[]}
            openedTerminalProjectIds={[]}
            projectTerminalsStateByProjectId={terminalsState}
            onTouchProjectMru={vi.fn()}
            onMarkTerminalProjectOpened={vi.fn()}
            onSyncTerminalProjectActiveState={vi.fn()}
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

  it("renders All-projects cold-start empty state without mounting ProjectTerminalsActivity and supports global/empty picker creation", async () => {
    const user = userEvent.setup();

    function PickerHarness() {
      const mru = useSingleWindowProjectMru();
      const [terminalsState, setTerminalsState] = useState<
        Record<number, ProjectTerminalsActivityState>
      >({});

      return (
        <I18nProvider initialLocale="zh">
          <SingleWindowTerminalsHost
            activeView="terminals"
            projectScope="all"
            projects={PROJECTS}
            allSessions={[
              makeAgentSession({
                sessionId: 91,
                projectId: 1,
                issueNumber: 430,
              }),
            ]}
            mruProjectIds={mru.mruProjectIds}
            openedTerminalProjectIds={mru.openedTerminalProjectIds}
            projectTerminalsStateByProjectId={terminalsState}
            onTouchProjectMru={mru.touchProjectMru}
            onMarkTerminalProjectOpened={mru.markTerminalProjectOpened}
            onSyncTerminalProjectActiveState={
              mru.syncTerminalProjectActiveState
            }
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

    const { container } = render(<PickerHarness />);

    expect(screen.getByText("当前无已激活终端")).toBeInTheDocument();
    expectEmptyMainCreateButton();
    expect(screen.queryByTestId("mock-terminals-activity:1")).toBeNull();
    expect(listProjectTerminalsMock).not.toHaveBeenCalled();
    expect(ensureProjectTerminalsMock).not.toHaveBeenCalled();

    // 经右侧空态「新建终端」选择项目 1（较小 id）触发挂载与 create action
    await user.click(screen.getByRole("button", { name: "新建终端" }));
    await user.click(screen.getByRole("option", { name: "redwhisk" }));

    const mountedRedwhisk = await screen.findByTestId(
      "mock-terminals-activity:1",
    );
    expect(mountedRedwhisk).toHaveAttribute("data-visible", "true");
    expect(mountedRedwhisk).toHaveAttribute("data-hide-sidebar", "true");
    expect(mountedRedwhisk).toHaveAttribute("data-last-action", "activate:1");

    // 经顶部全局 + 再选尚未活跃的项目 2（较大 id）触发项目 2 create action，并置顶到列表首位
    await user.click(screen.getByRole("button", { name: "选择项目新建终端" }));
    await user.click(screen.getByRole("option", { name: "acme-api" }));

    const mountedAcme = await screen.findByTestId("mock-terminals-activity:2");
    expect(mountedAcme).toHaveAttribute("data-visible", "true");
    expect(mountedAcme).toHaveAttribute("data-hide-sidebar", "true");
    expect(mountedAcme).toHaveAttribute("data-last-action", "activate:2");

    await waitFor(() => {
      const headings = Array.from(
        container.querySelectorAll(
          ".project-terminals-collapse-section__toggle",
        ),
      ).map((el) => el.textContent?.trim());
      expect(headings).toEqual(["acme-api(1)", "redwhisk(1)"]);
    });
  });

  it("does not mark project inactive while initial create is pending after empty hydration", async () => {
    const user = userEvent.setup();
    const syncSpy = vi.fn();

    function PendingHydrateHarness() {
      const [openedIds, setOpenedIds] = useState<number[]>([]);
      const [terminalsState, setTerminalsState] = useState<
        Record<number, ProjectTerminalsActivityState>
      >({
        2: {
          ...getDefaultProjectTerminalsActivityState(),
          hasHydrated: true,
          terminalCards: [],
        },
      });

      return (
        <I18nProvider initialLocale="zh">
          <SingleWindowTerminalsHost
            activeView="terminals"
            projectScope="all"
            projects={PROJECTS}
            allSessions={[]}
            mruProjectIds={[]}
            openedTerminalProjectIds={openedIds}
            projectTerminalsStateByProjectId={terminalsState}
            onTouchProjectMru={vi.fn()}
            onMarkTerminalProjectOpened={(pid) => {
              setOpenedIds((prev) =>
                prev.includes(pid) ? prev : [...prev, pid],
              );
            }}
            onSyncTerminalProjectActiveState={(pid, active) => {
              syncSpy(pid, active);
              setOpenedIds((prev) =>
                active
                  ? prev.includes(pid)
                    ? prev
                    : [...prev, pid]
                  : prev.filter((id) => id !== pid),
              );
            }}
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

    render(<PendingHydrateHarness />);

    await user.click(screen.getByRole("button", { name: "新建终端" }));
    await user.click(screen.getByRole("option", { name: "acme-api" }));

    expect(
      await screen.findByRole("button", { name: "Created-2-1" }),
    ).toBeInTheDocument();
    expect(syncSpy).not.toHaveBeenCalledWith(2, false);
    expect(syncSpy).toHaveBeenCalledWith(2, true);
  });

  it("filters hiddenInAll and inactive sessionId=0 projects, hides worktree terminals in All mode, sorts by MRU with id tiebreak, routes create/edit/delete, and removes project when last terminal closes", async () => {
    const user = userEvent.setup();
    const touchProjectMru = vi.fn();
    const markTerminalProjectOpened = vi.fn();

    const projectsWithHidden: ProjectSummary[] = [
      ...PROJECTS,
      {
        id: 3,
        name: "secret-hidden",
        path: "/tmp/secret",
        worktreeLocation: "repo_sibling",
        worktreeSetupCommand: "",
        recentOpenedAt: "2026-12-05T00:00:00Z",
        status: "available",
        hiddenInAll: true,
        codeWorkspaces: [],
      },
      {
        id: 5,
        name: "delta-z",
        path: "/tmp/delta-z",
        worktreeLocation: "repo_sibling",
        worktreeSetupCommand: "",
        recentOpenedAt: "2026-12-05T00:00:00Z",
        status: "available",
        codeWorkspaces: [],
      },
      {
        id: 4,
        name: "alpha-a",
        path: "/tmp/alpha-a",
        worktreeLocation: "repo_sibling",
        worktreeSetupCommand: "",
        recentOpenedAt: "2026-12-05T00:00:00Z",
        status: "available",
        codeWorkspaces: [],
      },
      {
        id: 6,
        name: "inactive-only",
        path: "/tmp/inactive",
        worktreeLocation: "repo_sibling",
        worktreeSetupCommand: "",
        recentOpenedAt: "2026-12-05T00:00:00Z",
        status: "available",
        codeWorkspaces: [],
      },
    ];

    setSessionTerminalPanelsState(() => ({
      91: {
        ...createDefaultSessionInlineTerminalPanelState(),
        activeTerminalSessionId: 8001,
        terminals: [
          {
            terminalSessionId: 8001,
            name: "Worktree 临时终端",
            workingDir: "/tmp/redwhisk-wt",
            launchCommand: "/bin/zsh",
          },
        ],
      },
    }));

    let triggerCloseLastTerm!: (projectId: number) => void;

    function AllModeInteractiveHarness() {
      const [mruIds, setMruIds] = useState<number[]>([2]);
      const [openedIds, setOpenedIds] = useState<number[]>([5, 1, 3, 2, 4, 6]);
      const [terminalsState, setTerminalsState] = useState<
        Record<number, ProjectTerminalsActivityState>
      >({
        1: {
          ...getDefaultProjectTerminalsActivityState(),
          hasHydrated: true,
          selectedConfigId: 101,
          terminalCards: [
            {
              configId: 101,
              sessionId: -101,
              name: "Red Term",
              workingDir: "/tmp/redwhisk",
              launchCommand: "/bin/zsh",
            },
          ],
        },
        2: {
          ...getDefaultProjectTerminalsActivityState(),
          hasHydrated: true,
          selectedConfigId: 201,
          terminalCards: [
            {
              configId: 201,
              sessionId: -201,
              name: "Acme Term",
              workingDir: "/tmp/acme",
              launchCommand: "/bin/zsh",
            },
          ],
        },
        3: {
          ...getDefaultProjectTerminalsActivityState(),
          hasHydrated: true,
          selectedConfigId: 301,
          terminalCards: [
            {
              configId: 301,
              sessionId: -301,
              name: "Hidden Term",
              workingDir: "/tmp/secret",
              launchCommand: "/bin/zsh",
            },
          ],
        },
        4: {
          ...getDefaultProjectTerminalsActivityState(),
          hasHydrated: true,
          selectedConfigId: 401,
          terminalCards: [
            {
              configId: 401,
              sessionId: -401,
              name: "Alpha Term",
              workingDir: "/tmp/alpha-a",
              launchCommand: "/bin/zsh",
            },
          ],
        },
        5: {
          ...getDefaultProjectTerminalsActivityState(),
          hasHydrated: true,
          selectedConfigId: 501,
          terminalCards: [
            {
              configId: 501,
              sessionId: -501,
              name: "Delta Term",
              workingDir: "/tmp/delta-z",
              launchCommand: "/bin/zsh",
            },
          ],
        },
        6: {
          ...getDefaultProjectTerminalsActivityState(),
          hasHydrated: true,
          selectedConfigId: 601,
          terminalCards: [
            {
              configId: 601,
              sessionId: 0,
              name: "Inactive Term",
              workingDir: "/tmp/inactive",
              launchCommand: "/bin/zsh",
            },
          ],
        },
      });

      triggerCloseLastTerm = (pid: number) => {
        setTerminalsState((prev) => ({
          ...prev,
          [pid]: {
            ...prev[pid]!,
            terminalCards: [],
          },
        }));
      };

      return (
        <I18nProvider initialLocale="zh">
          <SingleWindowTerminalsHost
            activeView="terminals"
            projectScope="all"
            projects={projectsWithHidden}
            allSessions={[
              makeAgentSession({
                sessionId: 91,
                projectId: 1,
                issueNumber: 430,
              }),
            ]}
            mruProjectIds={mruIds}
            openedTerminalProjectIds={openedIds}
            projectTerminalsStateByProjectId={terminalsState}
            onTouchProjectMru={(pid) => {
              touchProjectMru(pid);
              setMruIds((prev) => [pid, ...prev.filter((id) => id !== pid)]);
            }}
            onMarkTerminalProjectOpened={markTerminalProjectOpened}
            onSyncTerminalProjectActiveState={(pid, active) => {
              setOpenedIds((prev) => {
                if (active) {
                  return prev.includes(pid) ? prev : [...prev, pid];
                }
                return prev.includes(pid)
                  ? prev.filter((id) => id !== pid)
                  : prev;
              });
            }}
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

    const { container } = render(<AllModeInteractiveHarness />);

    expect(screen.queryByText("Hidden Term")).toBeNull();
    expect(screen.queryByText("Inactive Term")).toBeNull();
    expect(screen.queryByText(/Worktree 临时终端/)).toBeNull();

    const getSectionHeadings = () =>
      Array.from(
        container.querySelectorAll(
          ".project-terminals-collapse-section__toggle",
        ),
      ).map((el) => el.textContent?.trim());

    // MRU [2] 排首位，其余未命中 MRU 按 id 升序 [1, 4, 5]（虽然 opened 传入 [5, 1, 3, 2, 4, 6]）
    expect(getSectionHeadings()).toEqual([
      "acme-api(1)",
      "redwhisk(1)",
      "alpha-a(1)",
      "delta-z(1)",
    ]);

    // 切项目 1 后不更新 MRU、项目分组保持原位，同时隐藏 Session 终端
    await user.click(screen.getByRole("button", { name: "Red Term" }));
    expect(touchProjectMru).not.toHaveBeenCalled();
    expect(getSectionHeadings()).toEqual([
      "acme-api(1)",
      "redwhisk(1)",
      "alpha-a(1)",
      "delta-z(1)",
    ]);
    expect(screen.getByRole("button", { name: "Red Term" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Acme Term" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.getByTestId("mock-terminals-activity:1")).toHaveAttribute(
      "data-visible",
      "true",
    );
    expect(screen.getByTestId("mock-terminals-activity:1")).toHaveTextContent(
      "Terminals:1:0",
    );

    // 再切靠后项目 5 后仍保持原位且更新选中态
    await user.click(screen.getByRole("button", { name: "Delta Term" }));
    expect(touchProjectMru).not.toHaveBeenCalled();
    expect(getSectionHeadings()).toEqual([
      "acme-api(1)",
      "redwhisk(1)",
      "alpha-a(1)",
      "delta-z(1)",
    ]);
    expect(screen.getByRole("button", { name: "Delta Term" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("mock-terminals-activity:5")).toHaveAttribute(
      "data-visible",
      "true",
    );

    // 点击已有活跃终端的项目 5 分组 ... -> 添加终端 后也不重排顺序
    await clickGroupAdd(user, "delta-z");
    expect(touchProjectMru).not.toHaveBeenCalled();
    expect(screen.getByTestId("mock-terminals-activity:5")).toHaveAttribute(
      "data-last-action",
      "create:1",
    );
    await waitFor(() => {
      expect(getSectionHeadings()).toEqual([
        "acme-api(1)",
        "redwhisk(1)",
        "alpha-a(1)",
        "delta-z(2)",
      ]);
    });

    // 项目头 ... -> 添加终端、编辑与关闭路由至 externalTerminalAction
    await clickGroupAdd(user, "acme-api");
    expect(touchProjectMru).not.toHaveBeenCalled();
    expect(screen.getByTestId("mock-terminals-activity:2")).toHaveAttribute(
      "data-last-action",
      "create:2",
    );

    await user.click(
      screen.getByRole("button", { name: "编辑终端「Red Term」" }),
    );
    expect(screen.getByTestId("mock-terminals-activity:1")).toHaveAttribute(
      "data-last-action",
      "edit:3",
    );

    await user.click(
      screen.getByRole("button", { name: "删除终端「Red Term」" }),
    );
    expect(screen.getByTestId("mock-terminals-activity:1")).toHaveAttribute(
      "data-last-action",
      "delete:4",
    );

    // 关完项目 1 最后一条终端后自动从树移出
    act(() => {
      triggerCloseLastTerm(1);
    });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Red Term" })).toBeNull();
    });
  });

  it("syncs single-project active terminals into All-mode MRU tree on scope switch and removes when deactivated", async () => {
    const user = userEvent.setup();

    function SingleToAllSyncHarness() {
      const mru = useSingleWindowProjectMru();
      const [projectScope, setProjectScope] =
        useState<SingleWindowProjectScope>(1);
      const [terminalsState, setTerminalsState] = useState<
        Record<number, ProjectTerminalsActivityState>
      >({
        1: {
          ...getDefaultProjectTerminalsActivityState(),
          hasHydrated: true,
          selectedConfigId: 101,
          terminalCards: [
            {
              configId: 101,
              sessionId: -101,
              name: "Single Term",
              workingDir: "/tmp/redwhisk",
              launchCommand: "/bin/zsh",
            },
          ],
        },
      });

      return (
        <I18nProvider initialLocale="zh">
          <button type="button" onClick={() => setProjectScope("all")}>
            切到 All
          </button>
          <button type="button" onClick={() => setProjectScope(1)}>
            切回项目 1
          </button>
          <button
            type="button"
            onClick={() =>
              setTerminalsState((prev) => ({
                ...prev,
                1: {
                  ...prev[1]!,
                  terminalCards: [],
                },
              }))
            }
          >
            清空项目 1 终端
          </button>
          <SingleWindowTerminalsHost
            activeView="terminals"
            projectScope={projectScope}
            projects={PROJECTS}
            allSessions={[]}
            mruProjectIds={mru.mruProjectIds}
            openedTerminalProjectIds={mru.openedTerminalProjectIds}
            projectTerminalsStateByProjectId={terminalsState}
            onTouchProjectMru={mru.touchProjectMru}
            onMarkTerminalProjectOpened={mru.markTerminalProjectOpened}
            onSyncTerminalProjectActiveState={
              mru.syncTerminalProjectActiveState
            }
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

    render(<SingleToAllSyncHarness />);

    expect(
      await screen.findByTestId("mock-terminals-activity:1"),
    ).toHaveAttribute("data-hide-sidebar", "false");

    // 切到 All 立即可见项目 1
    await user.click(screen.getByRole("button", { name: "切到 All" }));
    expect(
      await screen.findByRole("button", { name: "Single Term" }),
    ).toBeInTheDocument();

    // 切回单项目删光终端后再切回 All，树立即移出并回到空态
    await user.click(screen.getByRole("button", { name: "切回项目 1" }));
    await user.click(screen.getByRole("button", { name: "清空项目 1 终端" }));
    await user.click(screen.getByRole("button", { name: "切到 All" }));

    expect(screen.queryByRole("button", { name: "Single Term" })).toBeNull();
    expect(screen.getByText("当前无已激活终端")).toBeInTheDocument();
  });

  it("resolves active All-mode configId with fallback to first card or null", () => {
    expect(
      resolveActiveAllConfigId({
        activeAllProjectId: 1,
        allGroups: [
          {
            projectId: 1,
            projectName: "redwhisk",
            terminalCards: [
              {
                configId: 101,
                sessionId: -101,
                name: "Term 1",
                workingDir: "/tmp/redwhisk",
                launchCommand: "/bin/zsh",
              },
            ],
          },
        ],
        projectTerminalsStateByProjectId: {
          1: {
            ...getDefaultProjectTerminalsActivityState(),
            selectedConfigId: 999,
          },
        },
      }),
    ).toBe(101);

    expect(
      resolveActiveAllConfigId({
        activeAllProjectId: 1,
        allGroups: [
          {
            projectId: 1,
            projectName: "redwhisk",
            terminalCards: [],
          },
        ],
        projectTerminalsStateByProjectId: {},
      }),
    ).toBeNull();
  });

  it("clears pendingCreateProjectId on create failure, card selection, and active-project create, and ignores stale failure tokens", async () => {
    const user = userEvent.setup();
    const extraProjects: ProjectSummary[] = [
      ...PROJECTS,
      {
        id: 3,
        name: "web-ui",
        path: "/tmp/web-ui",
        worktreeLocation: "repo_sibling",
        worktreeSetupCommand: "",
        recentOpenedAt: "2026-12-05T00:00:00Z",
        status: "available",
        codeWorkspaces: [],
      },
    ];

    function PendingFailureHarness() {
      const mru = useSingleWindowProjectMru();
      const [openedIds, setOpenedIds] = useState<number[]>([2]);
      const [terminalsState, setTerminalsState] = useState<
        Record<number, ProjectTerminalsActivityState>
      >({
        1: {
          ...getDefaultProjectTerminalsActivityState(),
          hasHydrated: true,
          terminalCards: [],
        },
        2: {
          ...getDefaultProjectTerminalsActivityState(),
          hasHydrated: true,
          selectedConfigId: 201,
          terminalCards: [
            {
              configId: 201,
              sessionId: -201,
              name: "Acme Term",
              workingDir: "/tmp/acme-api",
              launchCommand: "/bin/zsh",
            },
          ],
        },
        3: {
          ...getDefaultProjectTerminalsActivityState(),
          hasHydrated: true,
          terminalCards: [],
        },
      });

      return (
        <I18nProvider initialLocale="zh">
          <div data-testid="opened-ids">{openedIds.join(",")}</div>
          <SingleWindowTerminalsHost
            activeView="terminals"
            projectScope="all"
            projects={extraProjects}
            allSessions={[]}
            mruProjectIds={mru.mruProjectIds}
            openedTerminalProjectIds={openedIds}
            projectTerminalsStateByProjectId={terminalsState}
            onTouchProjectMru={mru.touchProjectMru}
            onMarkTerminalProjectOpened={(pid) => {
              setOpenedIds((prev) =>
                prev.includes(pid) ? prev : [...prev, pid],
              );
            }}
            onSyncTerminalProjectActiveState={(pid, active) => {
              setOpenedIds((prev) =>
                active
                  ? prev.includes(pid)
                    ? prev
                    : [...prev, pid]
                  : prev.filter((id) => id !== pid),
              );
            }}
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

    // 1) 空项目 1 新建失败：pendingCreateProjectId 清零、openedIds 清理 1、切回活跃项目 2
    terminalMountRecorder.failingCreateProjectIds.add(1);
    render(<PendingFailureHarness />);
    expect(screen.getByTestId("mock-terminals-activity:2")).toHaveAttribute(
      "data-visible",
      "true",
    );

    await user.click(screen.getByRole("button", { name: "选择项目新建终端" }));
    await user.click(screen.getByRole("option", { name: "redwhisk" }));

    await waitFor(() => {
      expect(screen.getByTestId("mock-terminals-activity:2")).toHaveAttribute(
        "data-visible",
        "true",
      );
    });
    expect(screen.getByTestId("opened-ids")).toHaveTextContent("2");
    expect(screen.getByTestId("mock-terminals-activity:1")).toHaveAttribute(
      "data-visible",
      "false",
    );

    // 2) 空项目 1 挂起期间重复点击项目 1 不重发 token；切至活跃项目 2 卡片（handleSelectTerminalInAll）立即清零 pending
    terminalMountRecorder.failingCreateProjectIds.delete(1);
    terminalMountRecorder.deferredCreateResolversByProjectId.set(1, []);

    await user.click(screen.getByRole("button", { name: "选择项目新建终端" }));
    await user.click(screen.getByRole("option", { name: "redwhisk" }));
    expect(screen.getByTestId("mock-terminals-activity:1")).toHaveAttribute(
      "data-visible",
      "true",
    );
    const countBeforeRepeat =
      terminalMountRecorder.actionsByProjectId.get(1)?.length ?? 0;

    await user.click(screen.getByRole("button", { name: "选择项目新建终端" }));
    await user.click(screen.getByRole("option", { name: "redwhisk" }));
    expect(terminalMountRecorder.actionsByProjectId.get(1)?.length ?? 0).toBe(
      countBeforeRepeat,
    );

    await user.click(screen.getByRole("button", { name: "Acme Term" }));
    expect(screen.getByTestId("mock-terminals-activity:2")).toHaveAttribute(
      "data-visible",
      "true",
    );
    expect(screen.getByTestId("mock-terminals-activity:1")).toHaveAttribute(
      "data-visible",
      "false",
    );

    // 3) 空项目 1 挂起期间切至空项目 3 再切回空项目 1（同 projectId 不同 token）：旧 token 失败不得误清当前项目 1 的新 pending
    terminalMountRecorder.deferredCreateResolversByProjectId.set(1, []);
    terminalMountRecorder.deferredCreateResolversByProjectId.set(3, []);

    await user.click(screen.getByRole("button", { name: "选择项目新建终端" }));
    await user.click(screen.getByRole("option", { name: "redwhisk" }));
    expect(screen.getByTestId("mock-terminals-activity:1")).toHaveAttribute(
      "data-visible",
      "true",
    );

    await user.click(screen.getByRole("button", { name: "选择项目新建终端" }));
    await user.click(screen.getByRole("option", { name: "web-ui" }));
    expect(screen.getByTestId("mock-terminals-activity:3")).toHaveAttribute(
      "data-visible",
      "true",
    );

    await user.click(screen.getByRole("button", { name: "选择项目新建终端" }));
    await user.click(screen.getByRole("option", { name: "redwhisk" }));
    expect(screen.getByTestId("mock-terminals-activity:1")).toHaveAttribute(
      "data-visible",
      "true",
    );

    const project1Resolvers =
      terminalMountRecorder.deferredCreateResolversByProjectId.get(1) ?? [];
    expect(project1Resolvers.length).toBeGreaterThanOrEqual(2);
    act(() => {
      project1Resolvers[0]?.(false);
    });
    expect(screen.getByTestId("mock-terminals-activity:1")).toHaveAttribute(
      "data-visible",
      "true",
    );

    // 再切至项目 3 挂起期间让项目 1 另一个旧请求失败（不同 projectId 隔离），项目 3 仍保持挂起
    await user.click(screen.getByRole("button", { name: "选择项目新建终端" }));
    await user.click(screen.getByRole("option", { name: "web-ui" }));
    expect(screen.getByTestId("mock-terminals-activity:3")).toHaveAttribute(
      "data-visible",
      "true",
    );
    act(() => {
      project1Resolvers[1]?.(false);
    });
    expect(screen.getByTestId("mock-terminals-activity:3")).toHaveAttribute(
      "data-visible",
      "true",
    );

    // 4) 空项目 3 仍挂起时，点击已有活跃终端的项目 2「... -> 添加终端」应清理残留 pending 并切至项目 2
    await clickGroupAdd(user, "acme-api");
    expect(screen.getByTestId("mock-terminals-activity:2")).toHaveAttribute(
      "data-visible",
      "true",
    );
    expect(screen.getByTestId("mock-terminals-activity:3")).toHaveAttribute(
      "data-visible",
      "false",
    );
  });
});
