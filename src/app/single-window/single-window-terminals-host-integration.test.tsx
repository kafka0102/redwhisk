import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createProjectTerminal,
  deleteProjectTerminalConfig,
  ensureProjectTerminals,
  listProjectTerminals,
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
  createProjectTerminal: vi.fn(),
  deleteProjectTerminalConfig: vi.fn(),
  ensureProjectTerminals: vi.fn(),
  listProjectTerminals: vi.fn(),
  updateProjectTerminalConfig: vi.fn(),
}));

vi.mock("../../shared/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const createProjectTerminalMock = vi.mocked(createProjectTerminal);
const deleteProjectTerminalConfigMock = vi.mocked(deleteProjectTerminalConfig);
const ensureProjectTerminalsMock = vi.mocked(ensureProjectTerminals);
const listProjectTerminalsMock = vi.mocked(listProjectTerminals);
const updateProjectTerminalConfigMock = vi.mocked(updateProjectTerminalConfig);
const toastErrorMock = vi.mocked(toast.error);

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

function expectNoHiddenOrDisplayNoneAncestor(element: HTMLElement) {
  let cursor: HTMLElement | null = element;
  while (cursor !== null) {
    expect(cursor.hasAttribute("hidden")).toBe(false);
    expect(window.getComputedStyle(cursor).display).not.toBe("none");
    cursor = cursor.parentElement;
  }
}

describe("SingleWindowTerminalsHost real integration", () => {
  let styleElement: HTMLStyleElement | null = null;

  beforeEach(() => {
    createProjectTerminalMock.mockReset();
    deleteProjectTerminalConfigMock.mockReset();
    ensureProjectTerminalsMock.mockReset();
    listProjectTerminalsMock.mockReset();
    updateProjectTerminalConfigMock.mockReset();
    toastErrorMock.mockReset();

    styleElement = document.createElement("style");
    styleElement.textContent =
      ".activity-keep-alive-host[hidden] { display: none; }";
    document.head.appendChild(styleElement);
  });

  afterEach(() => {
    styleElement?.remove();
    styleElement = null;
  });

  it("renders ProjectTerminalEditDialog via portal outside display:none keep-alive host when editing an inactive project in All mode and saves updated name", async () => {
    const user = userEvent.setup();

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
    updateProjectTerminalConfigMock.mockResolvedValue({
      terminal: {
        configId: 201,
        sessionId: -201,
        name: "Acme API Renamed",
        workingDir: "/tmp/acme-api",
        launchCommand: "/bin/zsh",
      },
    });

    function RealEditHarness() {
      const mru = useSingleWindowProjectMru();
      const [openedIds, setOpenedIds] = useState<number[]>([1, 2]);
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
            mruProjectIds={[1]}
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

    render(<RealEditHarness />);

    const activeTerm = await screen.findByTestId("project-terminal:1:-101");
    const hiddenTerm = await screen.findByTestId("project-terminal:2:-201");
    expectNoHiddenOrDisplayNoneAncestor(activeTerm);

    const hiddenHost = hiddenTerm.closest(
      ".activity-keep-alive-host",
    ) as HTMLElement;
    expect(hiddenHost).toHaveAttribute("hidden");
    expect(window.getComputedStyle(hiddenHost).display).toBe("none");

    await user.click(
      screen.getByRole("button", { name: "编辑终端「Acme Term」" }),
    );

    const dialog = await screen.findByRole("dialog", {
      name: "编辑终端「Acme Term」",
    });
    expectNoHiddenOrDisplayNoneAncestor(dialog);
    expect(dialog).toBeVisible();
    expect(dialog.closest(".activity-keep-alive-host")).toBeNull();

    const nameInput = within(dialog).getByLabelText("名称");
    await user.clear(nameInput);
    await user.type(nameInput, "Acme API Renamed");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(updateProjectTerminalConfigMock).toHaveBeenCalledWith({
        projectId: 2,
        configId: 201,
        name: "Acme API Renamed",
        workingDir: "/tmp/acme-api",
        launchCommand: "/bin/zsh",
      });
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(
      screen.getByRole("button", { name: "Acme API Renamed" }),
    ).toBeInTheDocument();
  });

  it("shows toast error and unblocks switching back to active project B when creating a terminal in empty project A fails in All mode", async () => {
    const user = userEvent.setup();

    listProjectTerminalsMock.mockImplementation(async ({ projectId }) => {
      if (projectId === 2) {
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
      }
      return { terminals: [] };
    });
    createProjectTerminalMock
      .mockRejectedValueOnce(new Error("spawn failed"))
      .mockResolvedValueOnce({
        configId: 101,
        sessionId: -101,
        name: "Red Term",
        workingDir: "/tmp/redwhisk",
        launchCommand: "/bin/zsh",
      });

    function RealFailureRecoveryHarness() {
      const mru = useSingleWindowProjectMru();
      const [openedIds, setOpenedIds] = useState<number[]>([2]);
      const [terminalsState, setTerminalsState] = useState<
        Record<number, ProjectTerminalsActivityState>
      >({});

      return (
        <I18nProvider initialLocale="zh">
          <div data-testid="opened-project-ids">{openedIds.join(",")}</div>
          <SingleWindowTerminalsHost
            activeView="terminals"
            projectScope="all"
            projects={PROJECTS}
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

    render(<RealFailureRecoveryHarness />);

    const acmeTerminal = await screen.findByTestId("project-terminal:2:-201");
    expectNoHiddenOrDisplayNoneAncestor(acmeTerminal);

    // 项目 2 活跃时向空项目 1 发起新建但失败
    await user.click(screen.getByRole("button", { name: "选择项目新建终端" }));
    await user.click(screen.getByRole("option", { name: "redwhisk" }));

    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledWith("spawn failed");
    });

    await waitFor(() => {
      expect(screen.getByTestId("opened-project-ids")).toHaveTextContent("2");
    });
    expectNoHiddenOrDisplayNoneAncestor(
      screen.getByTestId("project-terminal:2:-201"),
    );

    // 确认可以正常点击切回/保持项目 2 且不再锁死在项目 1，随后可重试新建项目 1 并成功
    await user.click(screen.getByRole("button", { name: "Acme Term" }));
    expectNoHiddenOrDisplayNoneAncestor(
      screen.getByTestId("project-terminal:2:-201"),
    );

    await user.click(screen.getByRole("button", { name: "选择项目新建终端" }));
    await user.click(screen.getByRole("option", { name: "redwhisk" }));

    const createdRedTerm = await screen.findByTestId("project-terminal:1:-101");
    expectNoHiddenOrDisplayNoneAncestor(createdRedTerm);
    expect(
      screen.getByRole("button", { name: "Red Term" }),
    ).toBeInTheDocument();
  });
});
