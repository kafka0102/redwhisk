import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearProjectTerminals,
  createProjectTerminal,
  deleteProjectTerminalConfig,
  ensureProjectTerminals,
  listProjectTerminals,
  resetProjectTerminals,
  updateProjectTerminalConfig,
} from "../../features/terminals/project-terminal-commands";
import {
  getDefaultProjectTerminalsActivityState,
  type ProjectTerminalsActivityState,
} from "../../features/terminals/project-terminals-activity-state";
import { I18nProvider } from "../../shared/i18n/i18n";
import { toast } from "../../shared/toast";
import type { ProjectSummary } from "../app";
import { SingleWindowTerminalsHost } from "./single-window-terminals-host";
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

function RealAllBatchActionsHarness({
  initialOpenedIds = [1, 2],
  initialMruIds = [1, 2],
}: {
  initialOpenedIds?: number[];
  initialMruIds?: number[];
}) {
  const mru = useSingleWindowProjectMru();
  const [openedIds, setOpenedIds] = useState<number[]>(initialOpenedIds);
  const [terminalsState, setTerminalsState] = useState<
    Record<number, ProjectTerminalsActivityState>
  >({});

  return (
    <I18nProvider initialLocale="zh">
      <SingleWindowTerminalsHost
        activeView="terminals"
        projectScope="all"
        projects={PROJECTS}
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
    vi.mocked(createProjectTerminal).mockReset();
    vi.mocked(deleteProjectTerminalConfig).mockReset();
    vi.mocked(ensureProjectTerminals).mockReset();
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
});
