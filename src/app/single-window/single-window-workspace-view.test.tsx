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
import { DEFAULT_ACTIVITY_SIDEBAR_WIDTH } from "../../shared/layout/sidebar-width";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import { makeAgentSession } from "../../test/agent-session-fixture";
import {
  openShadcnSelect,
  selectShadcnOption,
} from "../../test/select-helpers";
import { isTauriDragRegionTarget } from "../../test/tauri-drag-region";
import type { ProjectSummary } from "../app";
import { SingleWindowProjectGuide } from "./single-window-project-guide";
import { buildProjectSessionTerminalEntries } from "./single-window-session-terminals";
import { SingleWindowTerminalsHost } from "./single-window-terminals-host";
import type {
  SingleWindowPrimaryView,
  SingleWindowWorkspaceTab,
} from "./single-window-types";
import { SingleWindowWorkspaceView } from "./single-window-workspace-view";

const terminalMountRecorder = vi.hoisted(() => ({
  mountsByProjectId: new Map<number, number>(),
  unmountsByProjectId: new Map<number, number>(),
  latestSessionTerminalsByProjectId: new Map<
    number,
    ReadonlyArray<ProjectSessionTerminalEntry>
  >(),
}));

vi.mock("../../features/code/code-activity", () => ({
  CodeActivity: ({
    projectId,
    roots,
  }: {
    projectId: number;
    roots: Array<{ path: string }>;
  }) => (
    <div data-testid="mock-code-activity">
      Code:{projectId}:{roots.map((r) => r.path).join(",")}
    </div>
  ),
}));

vi.mock("../../features/changes/changes-activity", () => ({
  ChangesActivity: ({
    projectId,
    roots,
    onOpenAgentSession,
  }: {
    projectId: number;
    roots: Array<{ path: string }>;
    onOpenAgentSession?: (sessionId: number, projectId: number) => void;
  }) => (
    <div data-testid="mock-changes-activity">
      <span>
        Changes:{projectId}:{roots.map((r) => r.path).join(",")}
      </span>
      <button
        type="button"
        onClick={() => onOpenAgentSession?.(888, projectId)}
      >
        打开 AI 解决冲突会话
      </button>
    </div>
  ),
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

describe("SingleWindowWorkspaceView and SingleWindowTerminalsHost", () => {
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

  it("renders workspace topbar with project color dots, icon segmented buttons, and remounts Code/Changes with new roots on project switch", async () => {
    const user = userEvent.setup();

    function Harness() {
      const [anchoredId, setAnchoredId] = useState<number>(1);
      const [tab, setTab] = useState<SingleWindowWorkspaceTab>("code");
      const anchoredProject = PROJECTS.find((p) => p.id === anchoredId) ?? null;

      return (
        <I18nProvider initialLocale="zh">
          <SingleWindowWorkspaceView
            projects={PROJECTS}
            anchoredProject={anchoredProject}
            workspaceTab={tab}
            onAnchorProject={setAnchoredId}
            onRequestAddProject={() => {}}
            onWorkspaceTabChange={setTab}
          />
        </I18nProvider>
      );
    }

    render(<Harness />);

    // 顶栏 Select Trigger 含色点 + 项目名
    const trigger = screen.getByRole("combobox", {
      name: "切换工作区项目",
    });
    expect(trigger).toHaveTextContent("redwhisk");
    const triggerDot = trigger.querySelector(".sw-project-dot");
    expect(triggerDot).toHaveStyle({
      backgroundColor: getProjectIconColor(PROJECTS[0]),
    });

    // 右侧三态分段按钮含图标与「代码 / 分支 / 终端」文案
    const codeBtn = screen.getByRole("button", { name: "代码" });
    const branchesBtn = screen.getByRole("button", { name: "分支" });
    const terminalsBtn = screen.getByRole("button", { name: "终端" });
    expect(codeBtn.querySelector("svg")).not.toBeNull();
    expect(branchesBtn.querySelector("svg")).not.toBeNull();
    expect(terminalsBtn.querySelector("svg")).not.toBeNull();

    expect(await screen.findByTestId("mock-code-activity")).toHaveTextContent(
      "Code:1:/tmp/redwhisk",
    );

    // 选项列表包含色点 + 项目名，切到 acme-api 后 CodeActivity 以新 roots 重新挂载
    await openShadcnSelect(user, screen, "切换工作区项目");
    const option2 = await screen.findByRole("option", { name: "acme-api" });
    const optionDot = option2.querySelector(".sw-project-dot");
    expect(optionDot).toHaveStyle({
      backgroundColor: getProjectIconColor(PROJECTS[1]),
    });
    await user.click(option2);

    expect(await screen.findByTestId("mock-code-activity")).toHaveTextContent(
      "Code:2:/tmp/acme-api",
    );

    // 切到 分支 -> 再切回 redwhisk，ChangesActivity 以新 projectId 与 roots 挂载
    await user.click(branchesBtn);
    expect(
      await screen.findByTestId("mock-changes-activity"),
    ).toHaveTextContent("Changes:2:/tmp/acme-api");

    await selectShadcnOption(user, screen, "切换工作区项目", "redwhisk");
    expect(
      await screen.findByTestId("mock-changes-activity"),
    ).toHaveTextContent("Changes:1:/tmp/redwhisk");
  });

  it("defers terminal loading until entering terminals tab, keeps visited terminals alive across tab/view switches, and evicts removed projects", async () => {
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
        useState<SingleWindowPrimaryView>("workspace");
      const [anchoredId, setAnchoredId] = useState<number | null>(null);
      const [workspaceTab, setWorkspaceTab] =
        useState<SingleWindowWorkspaceTab>("code");
      const [terminalsState, setTerminalsState] = useState<
        Record<number, ProjectTerminalsActivityState>
      >({});

      const anchoredProject = projects.find((p) => p.id === anchoredId) ?? null;

      return (
        <I18nProvider initialLocale="zh">
          <div>
            <button type="button" onClick={() => setActiveView("sessions")}>
              去 Sessions
            </button>
            <button type="button" onClick={() => setActiveView("workspace")}>
              回 Workspace
            </button>
            <button
              type="button"
              onClick={() =>
                setProjects((prev) => prev.filter((p) => p.id !== 1))
              }
            >
              移除项目 1
            </button>

            <div className="sw-main-content">
              {activeView === "workspace" ? (
                <SingleWindowWorkspaceView
                  projects={projects}
                  anchoredProject={anchoredProject}
                  workspaceTab={workspaceTab}
                  onAnchorProject={(id) => setAnchoredId(id)}
                  onRequestAddProject={() => {}}
                  onWorkspaceTabChange={setWorkspaceTab}
                />
              ) : null}

              <SingleWindowTerminalsHost
                activeView={activeView}
                workspaceTab={workspaceTab}
                anchoredProject={anchoredProject}
                projects={projects}
                allSessions={[
                  makeAgentSession({
                    sessionId: 91,
                    projectId: 1,
                    issueNumber: 430,
                  }),
                ]}
                projectTerminalsStateByProjectId={terminalsState}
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
          </div>
        </I18nProvider>
      );
    }

    render(<Harness />);

    // 1. 冷启动未选项目进 workspace，不调用 listProjectTerminals / ensureProjectTerminals
    expect(listProjectTerminalsMock).not.toHaveBeenCalled();
    expect(ensureProjectTerminalsMock).not.toHaveBeenCalled();

    // 2. 选定项目 1 但停留在 code / changes，不调用终端加载
    await user.click(screen.getByRole("button", { name: /redwhisk/ }));
    expect(await screen.findByTestId("mock-code-activity")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "分支" }));
    expect(
      await screen.findByTestId("mock-changes-activity"),
    ).toBeInTheDocument();
    expect(listProjectTerminalsMock).not.toHaveBeenCalled();
    expect(ensureProjectTerminalsMock).not.toHaveBeenCalled();

    // 3. 点到 终端 tab 后才调用且仅针对项目 1，且传入 sessionTerminals
    await user.click(screen.getByRole("button", { name: "终端" }));
    const termHostNode = await screen.findByTestId("mock-terminals-activity:1");
    expect(termHostNode).toHaveTextContent("Terminals:1:1");
    expect(listProjectTerminalsMock).toHaveBeenCalledTimes(1);
    expect(listProjectTerminalsMock).toHaveBeenCalledWith({ projectId: 1 });
    expect(ensureProjectTerminalsMock).toHaveBeenCalledWith({ projectId: 1 });
    expect(terminalMountRecorder.mountsByProjectId.get(1)).toBe(1);

    // 4. 切去 代码 / 分支 / sessions 再切回 终端，不卸载，挂载计数保持 1
    await user.click(screen.getByRole("button", { name: "代码" }));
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

    await user.click(screen.getByRole("button", { name: "回 Workspace" }));
    await user.click(screen.getByRole("button", { name: "终端" }));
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

  it("prunes stale session terminals from store when returning to Terminals tab and backend reports them inactive", async () => {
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
        useState<SingleWindowPrimaryView>("workspace");
      const [workspaceTab, setWorkspaceTab] =
        useState<SingleWindowWorkspaceTab>("terminals");
      const [terminalsState, setTerminalsState] = useState<
        Record<number, ProjectTerminalsActivityState>
      >({});

      return (
        <I18nProvider initialLocale="zh">
          <button type="button" onClick={() => setActiveView("sessions")}>
            去 Sessions
          </button>
          <button type="button" onClick={() => setActiveView("workspace")}>
            回 Terminals
          </button>
          <SingleWindowTerminalsHost
            activeView={activeView}
            workspaceTab={workspaceTab}
            anchoredProject={PROJECTS[0]}
            projects={PROJECTS}
            allSessions={[
              makeAgentSession({
                sessionId: 91,
                projectId: 1,
                issueNumber: 430,
              }),
            ]}
            projectTerminalsStateByProjectId={terminalsState}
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
          <button type="button" onClick={() => setWorkspaceTab("code")}>
            切代码
          </button>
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

  it("工作区顶栏 .sw-workspace-bar 具备 data-tauri-drag-region='deep' 且下拉与分段控件阻断拖拽，ProjectGuide 顶条可拖", () => {
    const { container, rerender } = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowWorkspaceView
          projects={PROJECTS}
          anchoredProject={PROJECTS[0]}
          workspaceTab="code"
          onAnchorProject={vi.fn()}
          onRequestAddProject={vi.fn()}
          onWorkspaceTabChange={vi.fn()}
        />
      </I18nProvider>,
    );

    const bar = container.querySelector(".sw-workspace-bar")!;
    expect(bar).not.toBeNull();
    expect(bar).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(isTauriDragRegionTarget(bar)).toBe(true);

    const selectTrigger = screen.getByRole("combobox", {
      name: "切换工作区项目",
    });
    expect(selectTrigger).toHaveAttribute("data-tauri-drag-region", "false");
    expect(isTauriDragRegionTarget(selectTrigger)).toBe(false);

    const segmented = container.querySelector(".sw-workspace-segmented")!;
    expect(segmented).toHaveAttribute("data-tauri-drag-region", "false");
    expect(isTauriDragRegionTarget(segmented)).toBe(false);
    expect(
      isTauriDragRegionTarget(
        segmented.querySelector(".sw-workspace-seg-btn")!,
      ),
    ).toBe(false);

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowProjectGuide
          projects={PROJECTS}
          onAnchorProject={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );
    const guideStrip = container.querySelector(".sw-window-drag-strip")!;
    expect(guideStrip).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(isTauriDragRegionTarget(guideStrip)).toBe(true);
    expect(
      isTauriDragRegionTarget(
        container.querySelector(".sw-anchor-guide__item")!,
      ),
    ).toBe(false);
  });

  it("SingleWindowProjectGuide 在 projects 非空时不渲染副标题且支持默认与自定义 title，projects 为空时渲染空引导提示", () => {
    const { container, rerender } = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowProjectGuide
          projects={PROJECTS}
          onAnchorProject={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByRole("region", { name: "选择一个项目以继续" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "选择一个项目以继续" }),
    ).toBeInTheDocument();
    expect(
      container.querySelector(".sw-anchor-guide__hint"),
    ).not.toBeInTheDocument();
    expect(container.querySelectorAll(".sw-anchor-guide__item")).toHaveLength(
      2,
    );

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowProjectGuide
          projects={PROJECTS}
          onAnchorProject={vi.fn()}
          onRequestAddProject={vi.fn()}
          title="选择项目以查看代码"
        />
      </I18nProvider>,
    );

    expect(
      screen.getByRole("region", { name: "选择项目以查看代码" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "选择项目以查看代码" }),
    ).toBeInTheDocument();
    expect(
      container.querySelector(".sw-anchor-guide__hint"),
    ).not.toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowProjectGuide
          projects={[]}
          onAnchorProject={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    const hint = container.querySelector(".sw-anchor-guide__hint");
    expect(hint).toBeInTheDocument();
    expect(hint).toHaveTextContent(
      "当前尚未添加任何项目，请先添加一个本地 Git 仓库。",
    );
    expect(container.querySelectorAll(".sw-anchor-guide__item")).toHaveLength(
      0,
    );
  });

  it("顶栏注入 230px 下拉宽度变量、为长项目名触发器与弹层绑定省略类，且分段按钮紧跟项目选择之后", async () => {
    const user = userEvent.setup();
    const longProjects: ProjectSummary[] = [
      {
        ...PROJECTS[0],
        name: "very-long-enterprise-workspace-repository-name-for-ellipsis-rendering-check",
      },
      {
        ...PROJECTS[1],
        name: "another-very-long-enterprise-workspace-repository-name-with-check-icon-clearance",
      },
    ];

    const { container } = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowWorkspaceView
          projects={longProjects}
          anchoredProject={longProjects[0]}
          workspaceTab="code"
          onAnchorProject={vi.fn()}
          onRequestAddProject={vi.fn()}
          onWorkspaceTabChange={vi.fn()}
        />
      </I18nProvider>,
    );

    const bar = container.querySelector(".sw-workspace-bar");
    expect(bar).toBeInstanceOf(HTMLElement);
    expect(
      (bar as HTMLElement).style.getPropertyValue(
        "--sw-workspace-project-select-width",
      ),
    ).toBe(`${DEFAULT_ACTIVITY_SIDEBAR_WIDTH}px`);

    const trigger = screen.getByRole("combobox", {
      name: "切换工作区项目",
    });
    expect(trigger).toHaveClass("sw-workspace-project-select");
    expect(trigger.firstElementChild).toHaveClass(
      "inline-flex",
      "min-w-0",
      "flex-1",
      "items-center",
      "gap-1.5",
    );
    const selectValue = trigger.querySelector('[data-slot="select-value"]');
    expect(selectValue).toHaveClass("block", "min-w-0", "flex-1", "truncate");
    expect(selectValue).toHaveTextContent(longProjects[0].name);

    const segmented = bar?.querySelector(".sw-workspace-segmented") ?? null;
    expect(segmented).not.toBeNull();
    expect(
      trigger.compareDocumentPosition(segmented!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const barChildren = Array.from(bar!.children);
    expect(barChildren.indexOf(trigger)).toBeGreaterThanOrEqual(0);
    expect(barChildren.indexOf(segmented!)).toBeGreaterThan(
      barChildren.indexOf(trigger),
    );
    expect(segmented?.querySelectorAll(".sw-workspace-seg-btn")).toHaveLength(
      3,
    );

    await openShadcnSelect(user, screen, "切换工作区项目");
    const content = document.body.querySelector('[data-slot="select-content"]');
    expect(content).toBeInstanceOf(HTMLElement);
    expect(bar?.contains(content)).toBe(false);
    expect(content).toHaveClass("sw-workspace-project-select-content");
    expect(
      (content as HTMLElement).style.getPropertyValue(
        "--sw-workspace-project-select-width",
      ),
    ).toBe(`${DEFAULT_ACTIVITY_SIDEBAR_WIDTH}px`);

    for (const project of longProjects) {
      const option = await screen.findByRole("option", { name: project.name });
      expect(option.firstElementChild?.tagName).toBe("DIV");
      const itemWrapper = option.querySelector("span.inline-flex");
      expect(itemWrapper).toHaveClass(
        "inline-flex",
        "min-w-0",
        "flex-1",
        "items-center",
        "gap-1.5",
      );
      const labelSpan = itemWrapper?.querySelector("span.truncate");
      expect(labelSpan).toHaveTextContent(project.name);
      expect(labelSpan).toHaveClass("truncate");
    }
  });

  it("透传 ChangesActivity 的 onOpenAgentSession 至父级回调", async () => {
    const user = userEvent.setup();
    const onOpenAgentSession = vi.fn();

    render(
      <I18nProvider initialLocale="zh">
        <SingleWindowWorkspaceView
          projects={PROJECTS}
          anchoredProject={PROJECTS[0]}
          workspaceTab="changes"
          onAnchorProject={vi.fn()}
          onRequestAddProject={vi.fn()}
          onWorkspaceTabChange={vi.fn()}
          onOpenAgentSession={onOpenAgentSession}
        />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "打开 AI 解决冲突会话" }),
    );
    expect(onOpenAgentSession).toHaveBeenCalledTimes(1);
    expect(onOpenAgentSession).toHaveBeenCalledWith(888, 1);
  });

  it("省略可选 onOpenAgentSession prop 时在变更 Tab 下渲染并点击不报错", async () => {
    const user = userEvent.setup();

    render(
      <I18nProvider initialLocale="zh">
        <SingleWindowWorkspaceView
          projects={PROJECTS}
          anchoredProject={PROJECTS[0]}
          workspaceTab="changes"
          onAnchorProject={vi.fn()}
          onRequestAddProject={vi.fn()}
          onWorkspaceTabChange={vi.fn()}
        />
      </I18nProvider>,
    );

    const openBtn = await screen.findByRole("button", {
      name: "打开 AI 解决冲突会话",
    });
    await user.click(openBtn);
    expect(screen.getByTestId("mock-changes-activity")).toHaveTextContent(
      "Changes:1:/tmp/redwhisk",
    );
  });
});
