import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearProjectTerminals,
  closeProjectTerminals,
  createProjectTerminal,
  deleteProjectTerminalConfig,
  ensureProjectTerminals,
  listProjectTerminals,
  resetProjectTerminals,
  updateProjectTerminalConfig,
} from "../../features/terminals/project-terminal-commands";
import {
  getDefaultProjectTerminalsActivityState,
  type ProjectTerminalCardState,
  type ProjectTerminalsActivityState,
} from "../../features/terminals/project-terminals-activity-state";
import { I18nProvider } from "../../shared/i18n/i18n";
import { toast } from "../../shared/toast";
import type { ProjectSummary } from "../app";
import { SingleWindowTerminalsHost } from "./single-window-terminals-host";
import type { SingleWindowProjectScope } from "./single-window-types";
import { useSingleWindowProjectMru } from "./use-single-window-project-mru";

vi.mock("../../features/terminals/project-terminal", () => ({
  ProjectTerminal: ({
    isActive,
    projectId,
    sessionId,
  }: {
    isActive: boolean;
    projectId: number;
    sessionId: number;
  }) => (
    <div
      data-active={String(isActive)}
      data-testid={`project-terminal:${projectId}:${sessionId}`}
    >
      terminal {projectId}:{sessionId}
    </div>
  ),
}));

vi.mock("../../features/terminals/project-terminal-commands", () => ({
  clearProjectTerminals: vi.fn(),
  closeProjectTerminals: vi.fn(),
  createProjectTerminal: vi.fn(),
  deleteProjectTerminalConfig: vi.fn(),
  ensureProjectTerminals: vi.fn(),
  listProjectTerminals: vi.fn(),
  resetProjectTerminals: vi.fn(),
  updateProjectTerminalConfig: vi.fn(),
}));

vi.mock("../../shared/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const clearProjectTerminalsMock = vi.mocked(clearProjectTerminals);
const closeProjectTerminalsMock = vi.mocked(closeProjectTerminals);
const createProjectTerminalMock = vi.mocked(createProjectTerminal);
const ensureProjectTerminalsMock = vi.mocked(ensureProjectTerminals);
const listProjectTerminalsMock = vi.mocked(listProjectTerminals);
const resetProjectTerminalsMock = vi.mocked(resetProjectTerminals);
const toastSuccessMock = vi.mocked(toast.success);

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

function expectVisibleTerminal(element: HTMLElement) {
  let cursor: HTMLElement | null = element;
  while (cursor !== null) {
    expect(cursor.hasAttribute("hidden")).toBe(false);
    expect(window.getComputedStyle(cursor).display).not.toBe("none");
    cursor = cursor.parentElement;
  }
}

function makeProject(id: number, name: string): ProjectSummary {
  return {
    id,
    name,
    path: `/tmp/${name}`,
    worktreeLocation: "repo_sibling",
    worktreeSetupCommand: "",
    recentOpenedAt: "2026-12-05T00:00:00Z",
    status: "available",
    codeWorkspaces: [
      { branch: "main", path: `/tmp/${name}`, isProjectRoot: true },
    ],
  };
}

function makeHydratedState(
  cards: ProjectTerminalCardState[],
): ProjectTerminalsActivityState {
  return {
    ...getDefaultProjectTerminalsActivityState(),
    hasHydrated: true,
    selectedConfigId: cards[0]?.configId ?? null,
    terminalCards: cards,
  };
}

function RealAllBatchActionsHarness({
  projects = PROJECTS,
  initialOpenedIds = [1, 2],
  initialMruIds = [1, 2],
  initialTerminalsState = {},
  allowScopeSwitch = false,
}: {
  projects?: ProjectSummary[];
  initialOpenedIds?: number[];
  initialMruIds?: number[];
  initialTerminalsState?: Record<number, ProjectTerminalsActivityState>;
  allowScopeSwitch?: boolean;
}) {
  const mru = useSingleWindowProjectMru();
  const [openedIds, setOpenedIds] = useState<number[]>(initialOpenedIds);
  const [projectScope, setProjectScope] =
    useState<SingleWindowProjectScope>("all");
  const [terminalsState, setTerminalsState] = useState<
    Record<number, ProjectTerminalsActivityState>
  >(initialTerminalsState);

  return (
    <I18nProvider initialLocale="zh">
      {allowScopeSwitch ? (
        <button
          type="button"
          onClick={() => {
            setProjectScope(1);
          }}
        >
          switch-to-single-1
        </button>
      ) : null}
      <SingleWindowTerminalsHost
        activeView="terminals"
        projectScope={projectScope}
        projects={projects}
        allSessions={[]}
        mruProjectIds={
          mru.mruProjectIds.length > 0 ? mru.mruProjectIds : initialMruIds
        }
        openedTerminalProjectIds={openedIds}
        projectTerminalsStateByProjectId={terminalsState}
        onTouchProjectMru={mru.touchProjectMru}
        onMarkTerminalProjectOpened={(pid) => {
          setOpenedIds((prev) => (prev.includes(pid) ? prev : [...prev, pid]));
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
                ? next(prev[pid] ?? getDefaultProjectTerminalsActivityState())
                : next,
          }))
        }
      />
    </I18nProvider>
  );
}

async function openProjectMoreMenuAndClick(
  user: ReturnType<typeof userEvent.setup>,
  projectName: string,
  actionName: string,
) {
  await user.click(
    screen.getByRole("button", { name: `${projectName} 终端更多操作` }),
  );
  await user.click(await screen.findByRole("menuitem", { name: actionName }));
}

describe("SingleWindowTerminalsHost batch actions in All mode", () => {
  let styleElement: HTMLStyleElement | null = null;

  beforeEach(() => {
    clearProjectTerminalsMock.mockReset();
    closeProjectTerminalsMock.mockReset();
    createProjectTerminalMock.mockReset();
    vi.mocked(deleteProjectTerminalConfig).mockReset();
    ensureProjectTerminalsMock.mockReset();
    listProjectTerminalsMock.mockReset();
    resetProjectTerminalsMock.mockReset();
    vi.mocked(updateProjectTerminalConfig).mockReset();
    toastSuccessMock.mockReset();
    vi.mocked(toast.error).mockReset();

    styleElement = document.createElement("style");
    styleElement.textContent =
      ".activity-keep-alive-host[hidden] { display: none; }";
    document.head.appendChild(styleElement);

    listProjectTerminalsMock.mockImplementation(async ({ projectId }) => {
      if (projectId === 1) {
        return {
          terminals: [
            {
              configId: 101,
              sessionId: -101,
              name: "Red Term",
              workingDir: "/tmp/redwhisk",
              launchCommand: "/bin/zsh",
            },
          ],
        };
      }
      return {
        terminals: [
          {
            configId: 201,
            sessionId: -201,
            name: "Acme Term",
            workingDir: "/tmp/acme-api",
            launchCommand: "/bin/zsh",
          },
        ],
      };
    });
  });

  afterEach(() => {
    styleElement?.remove();
    styleElement = null;
  });

  it("resets project terminals in All mode, keeps the project group, and mounts the new sessionId", async () => {
    const user = userEvent.setup();
    resetProjectTerminalsMock.mockResolvedValue({
      terminals: [
        {
          configId: 101,
          sessionId: -111,
          name: "Red Term",
          workingDir: "/tmp/redwhisk",
          launchCommand: "/bin/zsh",
        },
      ],
      shellFailures: [],
    });

    render(<RealAllBatchActionsHarness />);

    const initialTerm = await screen.findByTestId("project-terminal:1:-101");
    expectVisibleTerminal(initialTerm);

    await openProjectMoreMenuAndClick(user, "redwhisk", "重置终端");
    const dialog = await screen.findByRole("dialog", { name: "重置终端" });
    await user.click(within(dialog).getByRole("button", { name: "确认重置" }));

    await waitFor(() => {
      expect(resetProjectTerminalsMock).toHaveBeenCalledWith({ projectId: 1 });
    });

    const resetTerm = await screen.findByTestId("project-terminal:1:-111");
    expectVisibleTerminal(resetTerm);
    expect(screen.queryByTestId("project-terminal:1:-101")).toBeNull();
    expect(
      screen.getByRole("button", { name: /^redwhisk\(/ }),
    ).toHaveTextContent("(1)");
  });

  it("clears one project in All mode, hides its sidebar group, and switches to the next active project", async () => {
    const user = userEvent.setup();
    clearProjectTerminalsMock.mockResolvedValue({ deletedConfigIds: [101] });

    render(<RealAllBatchActionsHarness />);

    expectVisibleTerminal(await screen.findByTestId("project-terminal:1:-101"));
    await screen.findByTestId("project-terminal:2:-201");

    await openProjectMoreMenuAndClick(user, "redwhisk", "清空终端");
    const dialog = await screen.findByRole("dialog", { name: "清空终端" });
    await user.click(within(dialog).getByRole("button", { name: "确认清空" }));

    await waitFor(() => {
      expect(clearProjectTerminalsMock).toHaveBeenCalledWith({ projectId: 1 });
    });

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /^redwhisk\(/ })).toBeNull();
    });
    expect(
      screen.queryByRole("button", { name: "redwhisk 终端更多操作" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: /^acme-api\(/ }),
    ).toBeInTheDocument();
    expectVisibleTerminal(screen.getByTestId("project-terminal:2:-201"));
  });

  it("clears the last active project in All mode and shows the centered large empty create button without copy", async () => {
    const user = userEvent.setup();
    clearProjectTerminalsMock.mockResolvedValue({ deletedConfigIds: [101] });

    render(
      <RealAllBatchActionsHarness initialOpenedIds={[1]} initialMruIds={[1]} />,
    );

    expectVisibleTerminal(await screen.findByTestId("project-terminal:1:-101"));

    await openProjectMoreMenuAndClick(user, "redwhisk", "清空终端");
    const dialog = await screen.findByRole("dialog", { name: "清空终端" });
    await user.click(within(dialog).getByRole("button", { name: "确认清空" }));

    await waitFor(() => {
      expect(clearProjectTerminalsMock).toHaveBeenCalledWith({ projectId: 1 });
    });

    await waitFor(() => {
      expect(screen.getByText("当前无已激活终端")).toBeInTheDocument();
    });
    expect(screen.queryByText("暂无已打开的终端")).toBeNull();
    expect(
      screen.queryByText("选择项目新建终端以激活 PTY"),
    ).not.toBeInTheDocument();

    const sidebar = screen.getByRole("complementary", { name: "所有项目终端" });
    const emptyEl = sidebar.querySelector(".project-terminals-all-empty");
    expect(emptyEl).not.toBeNull();
    expect(emptyEl?.children).toHaveLength(1);
    expect(emptyEl?.firstElementChild).toHaveTextContent("当前无已激活终端");
    expect(
      sidebar.querySelector(".project-terminals-all-empty__hint"),
    ).toBeNull();
    expect(
      sidebar.querySelector(".project-terminals-all-empty__action"),
    ).toBeNull();
    expect(
      within(sidebar).queryByRole("button", { name: "选择项目新建" }),
    ).toBeNull();
    expect(
      within(sidebar).getByRole("button", { name: "选择项目新建终端" }),
    ).toBeInTheDocument();

    const emptyCreateButton = screen.getByRole("button", { name: "新建终端" });
    expect(emptyCreateButton).toHaveClass(
      "project-terminals-workspace__empty-create-button",
    );
  });

  it("keeps project group and terminal unchanged when clearing terminals is canceled", async () => {
    const user = userEvent.setup();

    render(<RealAllBatchActionsHarness />);

    const initialTerm = await screen.findByTestId("project-terminal:1:-101");
    expectVisibleTerminal(initialTerm);

    await openProjectMoreMenuAndClick(user, "redwhisk", "清空终端");
    const dialog = await screen.findByRole("dialog", { name: "清空终端" });
    await user.click(within(dialog).getByRole("button", { name: "取消" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(clearProjectTerminalsMock).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: /^redwhisk\(/ }),
    ).toBeInTheDocument();
    expectVisibleTerminal(screen.getByTestId("project-terminal:1:-101"));
  });

  it("removes active project terminals after cancel/confirm, unmounts pane, switches to next project, and shows toast", async () => {
    const user = userEvent.setup();
    closeProjectTerminalsMock.mockResolvedValue({ closedConfigIds: [101] });

    render(<RealAllBatchActionsHarness />);

    expectVisibleTerminal(await screen.findByTestId("project-terminal:1:-101"));
    await screen.findByTestId("project-terminal:2:-201");

    await openProjectMoreMenuAndClick(user, "redwhisk", "移除终端");
    const cancelDialog = await screen.findByRole("dialog", {
      name: "移除终端",
    });
    await user.click(
      within(cancelDialog).getByRole("button", { name: "取消" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(closeProjectTerminalsMock).not.toHaveBeenCalled();
    expectVisibleTerminal(screen.getByTestId("project-terminal:1:-101"));

    await openProjectMoreMenuAndClick(user, "redwhisk", "移除终端");
    const confirmDialog = await screen.findByRole("dialog", {
      name: "移除终端",
    });
    await user.click(
      within(confirmDialog).getByRole("button", { name: "确认移除" }),
    );

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /^redwhisk\(/ })).toBeNull();
    });
    expect(closeProjectTerminalsMock).toHaveBeenCalledWith({ projectId: 1 });
    expect(screen.queryByTestId("project-terminal:1:-101")).toBeNull();
    expect(
      screen.getByRole("button", { name: /^acme-api\(/ }),
    ).toBeInTheDocument();
    expectVisibleTerminal(screen.getByTestId("project-terminal:2:-201"));
    expect(toastSuccessMock).toHaveBeenCalledWith("已移除项目终端");
  });

  it("renders confirmation dialog outside hidden keep-alive host when removing an inactive project and keeps selected project active", async () => {
    const user = userEvent.setup();
    const threeProjects = [...PROJECTS, makeProject(3, "gamma-web")];
    listProjectTerminalsMock.mockImplementation(async ({ projectId }) => ({
      terminals: [
        {
          configId: projectId * 100 + 1,
          sessionId: -(projectId * 100 + 1),
          name: `Proj ${projectId} Term`,
          workingDir: `/tmp/proj-${projectId}`,
          launchCommand: "/bin/zsh",
        },
      ],
    }));
    closeProjectTerminalsMock.mockResolvedValue({ closedConfigIds: [101] });

    render(
      <RealAllBatchActionsHarness
        projects={threeProjects}
        initialOpenedIds={[1, 2, 3]}
        initialMruIds={[3, 2, 1]}
      />,
    );

    expectVisibleTerminal(await screen.findByTestId("project-terminal:3:-301"));
    await screen.findByTestId("project-terminal:2:-201");
    await screen.findByTestId("project-terminal:1:-101");

    await user.click(screen.getByRole("button", { name: "Proj 2 Term" }));
    expectVisibleTerminal(screen.getByTestId("project-terminal:2:-201"));

    await openProjectMoreMenuAndClick(user, "redwhisk", "移除终端");
    const dialog = await screen.findByRole("dialog", { name: "移除终端" });
    expect(dialog.closest(".activity-keep-alive-host")).toBeNull();
    expectVisibleTerminal(dialog);

    await user.click(within(dialog).getByRole("button", { name: "确认移除" }));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /^redwhisk\(/ })).toBeNull();
    });
    expect(closeProjectTerminalsMock).toHaveBeenCalledWith({ projectId: 1 });
    expect(screen.queryByTestId("project-terminal:1:-101")).toBeNull();
    expectVisibleTerminal(screen.getByTestId("project-terminal:2:-201"));
    expect(screen.getByRole("button", { name: "Proj 2 Term" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("returns to empty state when removing the last project and restores multiple saved configs via empty button and top + without creating new terminals", async () => {
    const user = userEvent.setup();
    const savedConfigs = [
      {
        configId: 101,
        sessionId: -101,
        name: "Custom Shell",
        workingDir: "/tmp/redwhisk/web",
        launchCommand: "/bin/zsh",
      },
      {
        configId: 102,
        sessionId: -102,
        name: "Dev Server",
        workingDir: "/tmp/redwhisk/api",
        launchCommand: "pnpm dev",
      },
    ];
    let removed = false;
    let restoreRound = 0;
    listProjectTerminalsMock.mockImplementation(async () => ({
      terminals: savedConfigs.map((item) => ({
        ...item,
        sessionId: removed ? 0 : item.sessionId,
      })),
    }));
    closeProjectTerminalsMock.mockImplementation(async () => {
      removed = true;
      return { closedConfigIds: [101, 102] };
    });
    ensureProjectTerminalsMock.mockImplementation(async () => {
      removed = false;
      restoreRound += 1;
      return {
        terminals: savedConfigs.map((item, idx) => ({
          ...item,
          sessionId: -(100 * restoreRound + 10 + idx),
        })),
        shellFailures: [],
      };
    });

    render(
      <RealAllBatchActionsHarness initialOpenedIds={[1]} initialMruIds={[1]} />,
    );

    expectVisibleTerminal(await screen.findByTestId("project-terminal:1:-101"));

    await openProjectMoreMenuAndClick(user, "redwhisk", "移除终端");
    let dialog = await screen.findByRole("dialog", { name: "移除终端" });
    await user.click(within(dialog).getByRole("button", { name: "确认移除" }));

    await waitFor(() => {
      expect(screen.getByText("当前无已激活终端")).toBeInTheDocument();
    });
    expect(
      screen.getByRole("button", { name: "新建终端" }),
    ).toBeInTheDocument();

    // 经居中空态「新建终端」恢复多条保存配置，绝不调用 createProjectTerminal
    await user.click(screen.getByRole("button", { name: "新建终端" }));
    await user.click(screen.getByRole("option", { name: "redwhisk" }));

    expectVisibleTerminal(await screen.findByTestId("project-terminal:1:-110"));
    expect(
      screen.getByRole("button", { name: "Custom Shell" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Dev Server" }),
    ).toBeInTheDocument();
    expect(ensureProjectTerminalsMock).toHaveBeenCalledTimes(1);
    expect(ensureProjectTerminalsMock).toHaveBeenCalledWith({ projectId: 1 });
    expect(createProjectTerminalMock).not.toHaveBeenCalled();

    // 再次移除并经顶部 + 恢复
    await openProjectMoreMenuAndClick(user, "redwhisk", "移除终端");
    dialog = await screen.findByRole("dialog", { name: "移除终端" });
    await user.click(within(dialog).getByRole("button", { name: "确认移除" }));
    await waitFor(() => {
      expect(screen.getByText("当前无已激活终端")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "选择项目新建终端" }));
    await user.click(screen.getByRole("option", { name: "redwhisk" }));

    expectVisibleTerminal(await screen.findByTestId("project-terminal:1:-210"));
    expect(ensureProjectTerminalsMock).toHaveBeenCalledTimes(2);
    expect(createProjectTerminalMock).not.toHaveBeenCalled();
  });

  it("restores a removed custom-command-only project via top + using ensureProjectTerminals without creating a new terminal", async () => {
    const user = userEvent.setup();
    const customConfig = {
      configId: 105,
      sessionId: -105,
      name: "Dev Server",
      workingDir: "/tmp/redwhisk/app",
      launchCommand: "pnpm dev",
    };
    let removed = false;
    listProjectTerminalsMock.mockImplementation(async () => ({
      terminals: [{ ...customConfig, sessionId: removed ? 0 : -105 }],
    }));
    closeProjectTerminalsMock.mockImplementation(async () => {
      removed = true;
      return { closedConfigIds: [105] };
    });
    ensureProjectTerminalsMock.mockImplementation(async () => {
      removed = false;
      return {
        terminals: [{ ...customConfig, sessionId: -155 }],
        shellFailures: [],
      };
    });

    render(
      <RealAllBatchActionsHarness initialOpenedIds={[1]} initialMruIds={[1]} />,
    );

    expectVisibleTerminal(await screen.findByTestId("project-terminal:1:-105"));
    await openProjectMoreMenuAndClick(user, "redwhisk", "移除终端");
    const dialog = await screen.findByRole("dialog", { name: "移除终端" });
    await user.click(within(dialog).getByRole("button", { name: "确认移除" }));
    await waitFor(() => {
      expect(screen.getByText("当前无已激活终端")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "选择项目新建终端" }));
    await user.click(screen.getByRole("option", { name: "redwhisk" }));

    expectVisibleTerminal(await screen.findByTestId("project-terminal:1:-155"));
    expect(ensureProjectTerminalsMock).toHaveBeenCalledWith({ projectId: 1 });
    expect(createProjectTerminalMock).not.toHaveBeenCalled();
  });

  it("creates a terminal via top + for a zero-config project and for an already active project", async () => {
    const user = userEvent.setup();
    listProjectTerminalsMock.mockImplementation(async ({ projectId }) =>
      projectId === 2
        ? { terminals: [] }
        : {
            terminals: [
              {
                configId: 101,
                sessionId: -101,
                name: "Red Term",
                workingDir: "/tmp/redwhisk",
                launchCommand: "/bin/zsh",
              },
            ],
          },
    );
    createProjectTerminalMock.mockImplementation(async ({ projectId }) => ({
      configId: projectId === 2 ? 202 : 102,
      sessionId: projectId === 2 ? -202 : -102,
      name: `Created ${projectId}`,
      workingDir: `/tmp/proj-${projectId}`,
      launchCommand: "/bin/zsh",
    }));

    render(
      <RealAllBatchActionsHarness initialOpenedIds={[1]} initialMruIds={[1]} />,
    );

    expectVisibleTerminal(await screen.findByTestId("project-terminal:1:-101"));

    // 0 配置项目 -> 调用 createProjectTerminal
    await user.click(screen.getByRole("button", { name: "选择项目新建终端" }));
    await user.click(screen.getByRole("option", { name: "acme-api" }));
    expectVisibleTerminal(await screen.findByTestId("project-terminal:2:-202"));
    expect(createProjectTerminalMock).toHaveBeenCalledWith({ projectId: 2 });

    // 已活跃项目 -> 派发 create 调用 createProjectTerminal 新增终端
    await user.click(screen.getByRole("button", { name: "选择项目新建终端" }));
    await user.click(screen.getByRole("option", { name: "redwhisk" }));
    expectVisibleTerminal(await screen.findByTestId("project-terminal:1:-102"));
    expect(createProjectTerminalMock).toHaveBeenCalledWith({ projectId: 1 });
    expect(ensureProjectTerminalsMock).not.toHaveBeenCalled();
  });

  it("does not clear another project's actionTargetProjectId when an in-flight removal finishes", async () => {
    const user = userEvent.setup();
    const sixProjects = [
      ...PROJECTS,
      makeProject(3, "gamma"),
      makeProject(4, "delta"),
      makeProject(5, "epsilon"),
      makeProject(6, "zeta"),
    ];
    const initialTerminalsState = Object.fromEntries(
      sixProjects.map((project) => [
        project.id,
        makeHydratedState([
          {
            configId: project.id * 100 + 1,
            sessionId: -(project.id * 100 + 1),
            name: `Proj ${project.id} Term`,
            workingDir: project.path,
            launchCommand: "/bin/zsh",
          },
        ]),
      ]),
    );
    listProjectTerminalsMock.mockImplementation(async ({ projectId }) => ({
      terminals: initialTerminalsState[projectId]!.terminalCards,
    }));

    let resolveClose!: (value: { closedConfigIds: number[] }) => void;
    closeProjectTerminalsMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveClose = resolve;
        }),
    );

    render(
      <RealAllBatchActionsHarness
        projects={sixProjects}
        initialOpenedIds={[2, 3, 4, 5, 6, 1]}
        initialMruIds={[3, 4, 5, 6, 2, 1]}
        initialTerminalsState={initialTerminalsState}
      />,
    );

    expectVisibleTerminal(await screen.findByTestId("project-terminal:3:-301"));

    await openProjectMoreMenuAndClick(user, "redwhisk", "移除终端");
    const removeDialog = await screen.findByRole("dialog", {
      name: "移除终端",
    });
    await user.click(
      within(removeDialog).getByRole("button", { name: "确认移除" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "移除终端" })).toBeNull();
    });

    // 移除在途期间对项目 2 触发编辑动作，使其成为 actionTargetProjectId
    await user.click(
      screen.getByRole("button", { name: "编辑终端「Proj 2 Term」" }),
    );
    const editDialog = await screen.findByRole("dialog", {
      name: "编辑终端「Proj 2 Term」",
    });
    expect(editDialog).toBeInTheDocument();

    resolveClose({ closedConfigIds: [101] });

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /^redwhisk\(/ })).toBeNull();
    });
    expect(screen.queryByTestId("project-terminal:1:-101")).toBeNull();
    expect(screen.getByTestId("project-terminal:2:-201")).toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: "编辑终端「Proj 2 Term」" }),
    ).toBeInTheDocument();
  });

  it("does not replay stale remove action when switching to single-project mode after removal", async () => {
    const user = userEvent.setup();
    let removed = false;
    listProjectTerminalsMock.mockImplementation(async () => ({
      terminals: [
        {
          configId: 101,
          sessionId: removed ? 0 : -101,
          name: "Red Term",
          workingDir: "/tmp/redwhisk",
          launchCommand: "/bin/zsh",
        },
      ],
    }));
    closeProjectTerminalsMock.mockImplementation(async () => {
      removed = true;
      return { closedConfigIds: [101] };
    });
    ensureProjectTerminalsMock.mockImplementation(async () => {
      removed = false;
      return {
        terminals: [
          {
            configId: 101,
            sessionId: -181,
            name: "Red Term",
            workingDir: "/tmp/redwhisk",
            launchCommand: "/bin/zsh",
          },
        ],
        shellFailures: [],
      };
    });

    render(<RealAllBatchActionsHarness allowScopeSwitch={true} />);

    expectVisibleTerminal(await screen.findByTestId("project-terminal:1:-101"));
    await openProjectMoreMenuAndClick(user, "redwhisk", "移除终端");
    const dialog = await screen.findByRole("dialog", { name: "移除终端" });
    await user.click(within(dialog).getByRole("button", { name: "确认移除" }));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /^redwhisk\(/ })).toBeNull();
    });

    await user.click(
      screen.getByRole("button", { name: "switch-to-single-1" }),
    );
    expectVisibleTerminal(await screen.findByTestId("project-terminal:1:-181"));
    expect(screen.queryByRole("dialog", { name: "移除终端" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "项目终端更多操作" }));
    const singleMenu = await screen.findByRole("menu");
    expect(
      within(singleMenu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent?.trim()),
    ).toEqual(["添加终端", "重置终端", "清空终端"]);
  });
});
