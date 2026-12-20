import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ProjectTerminalsActivity,
  type ProjectTerminalExternalAction,
} from "./project-terminals-activity";
import { getDefaultProjectTerminalsActivityState } from "./project-terminals-activity-state";
import {
  createProjectTerminal,
  deleteProjectTerminalConfig,
  ensureProjectTerminals,
  listProjectTerminals,
  updateProjectTerminalConfig,
} from "./project-terminal-commands";
import { toast } from "../../shared/toast";

vi.mock("./project-terminal", () => ({
  ProjectTerminal: ({
    projectId,
    sessionId,
  }: {
    projectId: number;
    sessionId: number;
  }) => (
    <div data-testid={`project-terminal:${projectId}:${sessionId}`}>
      terminal {sessionId}
    </div>
  ),
}));

vi.mock("./project-terminal-commands", () => ({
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
const toastSuccessMock = vi.mocked(toast.success);
const toastErrorMock = vi.mocked(toast.error);

function renderProjectTerminalsActivity() {
  function Harness() {
    const [state, setState] = useState(getDefaultProjectTerminalsActivityState);

    return (
      <ProjectTerminalsActivity
        onStateChange={setState}
        projectId={1}
        projectName="RedWhisk"
        projectPath="/tmp/redwhisk"
        state={state}
      />
    );
  }

  return render(<Harness />);
}

describe("ProjectTerminalsActivity", () => {
  beforeEach(() => {
    createProjectTerminalMock.mockReset();
    deleteProjectTerminalConfigMock.mockReset();
    ensureProjectTerminalsMock.mockReset();
    listProjectTerminalsMock.mockReset();
    updateProjectTerminalConfigMock.mockReset();
    toastSuccessMock.mockReset();
    toastErrorMock.mockReset();
    deleteProjectTerminalConfigMock.mockResolvedValue({
      configId: 102,
      sessionId: -2,
    });
  });

  it("loads persisted terminals on mount and renders the active workspace", async () => {
    listProjectTerminalsMock.mockResolvedValue({
      terminals: [
        {
          configId: 101,
          sessionId: -1,
          name: "API",
          workingDir: "/tmp/redwhisk/apps/api",
          launchCommand: "pnpm dev",
        },
        {
          configId: 102,
          sessionId: 0,
          name: "Worker",
          workingDir: "/tmp/redwhisk/apps/worker",
          launchCommand: "pnpm worker",
        },
      ],
    });

    renderProjectTerminalsActivity();

    const loadingStatus = screen.getByRole("status", {
      name: "Loading terminals...",
    });
    expect(loadingStatus).toHaveClass("centered-loading");
    expect(
      loadingStatus.querySelector(".centered-loading__spinner"),
    ).not.toBeNull();
    expect(screen.queryByText("Loading terminals...")).not.toBeInTheDocument();

    await waitFor(() => {
      expect(listProjectTerminalsMock).toHaveBeenCalledWith({ projectId: 1 });
    });

    const sidebar = screen.getByLabelText("Project terminals");
    const apiButton = within(sidebar).getByRole("button", { name: "API" });
    expect(apiButton).toHaveAttribute("aria-pressed", "true");
    expect(apiButton.querySelector("svg")).toBeNull();
    expect(screen.getByTestId("project-terminal:1:-1")).toBeInTheDocument();
    expect(
      within(sidebar).getByText("/tmp/redwhisk/apps/api"),
    ).toBeInTheDocument();
    expect(
      document.querySelector(".activity-surface--terminals--no-sidebar"),
    ).toBeNull();
    expect(
      document.querySelector(".project-terminals-splitter"),
    ).not.toBeNull();
  });

  it("renders the working directory with a home shorthand and truncation styles", async () => {
    listProjectTerminalsMock.mockResolvedValue({
      terminals: [
        {
          configId: 101,
          sessionId: -1,
          name: "API",
          workingDir: "/Users/yujianjia/workspace/kafka/redwhisk/apps/api",
          launchCommand: "pnpm dev",
        },
      ],
    });

    renderProjectTerminalsActivity();

    const sidebar = await screen.findByLabelText("Project terminals");
    const path = within(sidebar).getByText(
      "~/workspace/kafka/redwhisk/apps/api",
    );

    expect(path).toHaveClass("project-terminals-card__meta");
    expect(path).toHaveTextContent("~/workspace/kafka/redwhisk/apps/api");
  });

  it("creates terminals, selects by config id without inline card color variables", async () => {
    const user = userEvent.setup();
    listProjectTerminalsMock.mockResolvedValue({ terminals: [] });
    createProjectTerminalMock.mockResolvedValue({
      configId: 101,
      sessionId: -1,
      name: "API",
      workingDir: "/tmp/redwhisk/apps/api",
      launchCommand: "pnpm dev",
    });

    renderProjectTerminalsActivity();

    await waitFor(() => {
      expect(listProjectTerminalsMock).toHaveBeenCalledTimes(1);
    });

    const sidebar = screen.getByLabelText("Project terminals");
    await user.click(
      within(sidebar).getByRole("button", {
        name: "More project terminal actions",
      }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Add terminal" }),
    );

    await waitFor(() => {
      expect(createProjectTerminalMock).toHaveBeenCalledWith({ projectId: 1 });
    });

    const terminalButton = within(sidebar).getByRole("button", { name: "API" });
    expect(terminalButton).toHaveAttribute("aria-pressed", "true");
    expect(
      terminalButton.parentElement?.getAttribute("style") ?? "",
    ).not.toContain("--project-terminal-card-background");
    expect(
      terminalButton.parentElement?.getAttribute("style") ?? "",
    ).not.toContain("color-mix(");
    expect(screen.getByTestId("project-terminal:1:-1")).toBeInTheDocument();
  });

  it("hydrates an empty terminal list only once", async () => {
    listProjectTerminalsMock.mockResolvedValue({ terminals: [] });

    renderProjectTerminalsActivity();

    await waitFor(() => {
      expect(listProjectTerminalsMock).toHaveBeenCalledTimes(1);
    });

    const sidebar = screen.getByLabelText("Project terminals");
    expect(
      within(sidebar).getByRole("button", { name: "Project terminals (0)" }),
    ).toBeInTheDocument();
    expect(
      within(sidebar).getByRole("button", {
        name: "More project terminal actions",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Loading terminals...")).not.toBeInTheDocument();
  });

  it("shows unavailable state when persisted terminal has no running session", async () => {
    const user = userEvent.setup();
    listProjectTerminalsMock.mockResolvedValue({
      terminals: [
        {
          configId: 101,
          sessionId: -1,
          name: "API",
          workingDir: "/tmp/redwhisk/apps/api",
          launchCommand: "pnpm dev",
        },
        {
          configId: 102,
          sessionId: 0,
          name: "Worker",
          workingDir: "/tmp/redwhisk/apps/worker",
          launchCommand: "pnpm worker",
        },
      ],
    });

    renderProjectTerminalsActivity();

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Worker" }),
      ).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Worker" }));

    expect(
      screen.getByText("This terminal is not running right now."),
    ).toBeInTheDocument();
    // 其它仍在跑的 terminal 常驻挂载（surface hidden），避免切回时 catch-up 花屏。
    const kept = screen.getByTestId("project-terminal:1:-1");
    expect(kept).toBeInTheDocument();
    expect(
      kept.closest(".project-terminals-workspace__surface"),
    ).toHaveAttribute("hidden");
    expect(ensureProjectTerminalsMock).not.toHaveBeenCalled();
  });

  it("ensures inactive shell-like terminals on hydrate and mounts the session", async () => {
    listProjectTerminalsMock.mockResolvedValue({
      terminals: [
        {
          configId: 105,
          sessionId: 0,
          name: "terminal-5",
          workingDir: "/tmp/redwhisk",
          launchCommand: "/bin/zsh",
        },
      ],
    });
    ensureProjectTerminalsMock.mockResolvedValue({
      terminals: [
        {
          configId: 105,
          sessionId: -5,
          name: "terminal-5",
          workingDir: "/tmp/redwhisk",
          launchCommand: "/bin/zsh",
        },
      ],
      shellFailures: [],
    });

    renderProjectTerminalsActivity();

    await waitFor(() => {
      expect(ensureProjectTerminalsMock).toHaveBeenCalledWith({ projectId: 1 });
    });
    expect(
      await screen.findByTestId("project-terminal:1:-5"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("This terminal is not running right now."),
    ).not.toBeInTheDocument();
  });

  it("shows status and toast when shell ensure reports failures", async () => {
    listProjectTerminalsMock.mockResolvedValue({
      terminals: [
        {
          configId: 106,
          sessionId: 0,
          name: "terminal-6",
          workingDir: "/tmp/redwhisk",
          launchCommand: "",
        },
      ],
    });
    ensureProjectTerminalsMock.mockResolvedValue({
      terminals: [
        {
          configId: 106,
          sessionId: 0,
          name: "terminal-6",
          workingDir: "/tmp/redwhisk",
          launchCommand: "",
        },
      ],
      shellFailures: [
        {
          configId: 106,
          name: "terminal-6",
          message: "spawn failed",
          reason: "startFailed",
        },
      ],
    });

    renderProjectTerminalsActivity();

    await waitFor(() => {
      expect(ensureProjectTerminalsMock).toHaveBeenCalled();
    });
    expect(
      await screen.findByText("This terminal is not running right now."),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledWith("terminal-6: spawn failed");
    });
    expect(screen.getByText("terminal-6: spawn failed")).toBeInTheDocument();
  });

  it("opens the edit dialog and saves terminal config updates", async () => {
    const user = userEvent.setup();
    listProjectTerminalsMock.mockResolvedValue({
      terminals: [
        {
          configId: 101,
          sessionId: -1,
          name: "API",
          workingDir: "/tmp/redwhisk/apps/api",
          launchCommand: "pnpm dev",
        },
      ],
    });
    updateProjectTerminalConfigMock.mockResolvedValue({
      terminal: {
        configId: 101,
        sessionId: -1,
        name: "API Dev",
        workingDir: "/tmp/redwhisk/services/api",
        launchCommand: "pnpm start:dev",
      },
    });

    renderProjectTerminalsActivity();

    const editButton = await screen.findByRole("button", {
      name: 'Edit terminal "API"',
    });
    await user.click(editButton);

    const dialog = screen.getByRole("dialog", { name: 'Edit terminal "API"' });
    const nameInput = within(dialog).getByLabelText("Name");
    const pathInput = within(dialog).getByLabelText("Terminal path");
    const commandInput = within(dialog).getByLabelText("Command");

    await user.clear(nameInput);
    await user.type(nameInput, "API Dev");
    await user.clear(pathInput);
    await user.type(pathInput, "/tmp/redwhisk/services/api");
    await user.clear(commandInput);
    await user.type(commandInput, "pnpm start:dev");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(updateProjectTerminalConfigMock).toHaveBeenCalledWith({
        projectId: 1,
        configId: 101,
        name: "API Dev",
        workingDir: "/tmp/redwhisk/services/api",
        launchCommand: "pnpm start:dev",
      });
    });

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "API Dev" })).toBeInTheDocument();
    expect(screen.getByText("/tmp/redwhisk/services/api")).toBeInTheDocument();
  });

  it("deletes terminal configs through the config delete command and falls back to the next terminal", async () => {
    const user = userEvent.setup();
    listProjectTerminalsMock.mockResolvedValue({
      terminals: [
        {
          configId: 101,
          sessionId: -1,
          name: "API",
          workingDir: "/tmp/redwhisk/apps/api",
          launchCommand: "pnpm dev",
        },
        {
          configId: 102,
          sessionId: -2,
          name: "Worker",
          workingDir: "/tmp/redwhisk/apps/worker",
          launchCommand: "pnpm worker",
        },
      ],
    });

    renderProjectTerminalsActivity();

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Worker" }),
      ).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Worker" }));
    await user.click(
      screen.getByRole("button", { name: 'Delete terminal "Worker"' }),
    );

    await waitFor(() => {
      expect(deleteProjectTerminalConfigMock).toHaveBeenCalledWith({
        projectId: 1,
        configId: 102,
      });
    });

    expect(screen.getByRole("button", { name: "API" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("project-terminal:1:-1")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Worker" }),
    ).not.toBeInTheDocument();
    expect(toastSuccessMock).toHaveBeenCalledWith("Deleted successfully");
  });

  it("keeps inactive terminal surfaces mounted while switching cards", async () => {
    const user = userEvent.setup();
    listProjectTerminalsMock.mockResolvedValue({
      terminals: [
        {
          configId: 101,
          sessionId: -1,
          name: "API",
          workingDir: "/tmp/redwhisk/apps/api",
          launchCommand: "pnpm dev",
        },
        {
          configId: 102,
          sessionId: -2,
          name: "Worker",
          workingDir: "/tmp/redwhisk/apps/worker",
          launchCommand: "pnpm worker",
        },
      ],
    });

    renderProjectTerminalsActivity();

    await waitFor(() => {
      expect(screen.getByTestId("project-terminal:1:-1")).toBeInTheDocument();
    });
    expect(screen.getByTestId("project-terminal:1:-2")).toBeInTheDocument();
    expect(
      screen.getByTestId("project-terminal:1:-2").parentElement,
    ).toHaveAttribute("hidden");

    await user.click(
      within(screen.getByLabelText("Project terminals")).getByRole("button", {
        name: "Worker",
      }),
    );

    expect(screen.getByTestId("project-terminal:1:-1")).toBeInTheDocument();
    expect(screen.getByTestId("project-terminal:1:-2")).toBeInTheDocument();
    expect(
      screen.getByTestId("project-terminal:1:-1").parentElement,
    ).toHaveAttribute("hidden");
    expect(
      screen.getByTestId("project-terminal:1:-2").parentElement,
    ).not.toHaveAttribute("hidden");
  });

  it("resizes sidebar via mouse drag and keyboard arrows and handles omitted projectPath fallback", async () => {
    listProjectTerminalsMock.mockResolvedValue({
      terminals: [
        {
          configId: 101,
          sessionId: -1,
          name: "API",
          workingDir: "",
          launchCommand: "pnpm dev",
        },
      ],
    });

    function ResizeHarness() {
      const [state, setState] = useState(
        getDefaultProjectTerminalsActivityState,
      );
      return (
        <ProjectTerminalsActivity
          onStateChange={setState}
          projectId={1}
          projectName="RedWhisk"
          state={state}
        />
      );
    }

    const { container } = render(<ResizeHarness />);

    const splitter = await screen.findByRole("separator", {
      name: "Resize settings menu",
    });
    expect(
      container.querySelector(".project-terminals-card__meta"),
    ).toHaveTextContent("");

    const initialWidth = Number(splitter.getAttribute("aria-valuenow"));
    // 非左键点击忽略拖拽
    fireEvent.mouseDown(splitter, { button: 2, clientX: 200 });
    fireEvent.mouseMove(window, { clientX: 260 });
    expect(Number(splitter.getAttribute("aria-valuenow"))).toBe(initialWidth);

    // 左键拖拽调整宽度
    fireEvent.mouseDown(splitter, { button: 0, clientX: 200 });
    fireEvent.mouseMove(window, { clientX: 250 });
    fireEvent.mouseUp(window);
    expect(Number(splitter.getAttribute("aria-valuenow"))).toBe(
      initialWidth + 50,
    );

    // 键盘调整与 Home / End
    fireEvent.keyDown(splitter, { key: "ArrowRight" });
    expect(Number(splitter.getAttribute("aria-valuenow"))).toBeGreaterThan(
      initialWidth + 50,
    );
    fireEvent.keyDown(splitter, { key: "ArrowLeft" });
    expect(Number(splitter.getAttribute("aria-valuenow"))).toBe(
      initialWidth + 50,
    );
    fireEvent.keyDown(splitter, { key: "End" });
    expect(Number(splitter.getAttribute("aria-valuenow"))).toBe(420);
    fireEvent.keyDown(splitter, { key: "Home" });
    expect(Number(splitter.getAttribute("aria-valuenow"))).toBe(initialWidth);
  });

  it("shows toast error on create/delete failure when hideSidebar is true and only uses sidebar status when hideSidebar is omitted", async () => {
    const user = userEvent.setup();
    listProjectTerminalsMock.mockResolvedValue({
      terminals: [
        {
          configId: 101,
          sessionId: -1,
          name: "API",
          workingDir: "/tmp/redwhisk/apps/api",
          launchCommand: "pnpm dev",
        },
      ],
    });
    createProjectTerminalMock.mockRejectedValue(new Error("create pty failed"));
    deleteProjectTerminalConfigMock.mockRejectedValue(
      new Error("delete pty failed"),
    );

    function DualModeErrorHarness({ hideSidebar }: { hideSidebar?: boolean }) {
      const [state, setState] = useState(
        getDefaultProjectTerminalsActivityState,
      );
      const [externalAction, setExternalAction] =
        useState<ProjectTerminalExternalAction | null>(null);
      return (
        <div>
          <button
            type="button"
            onClick={() => setExternalAction({ kind: "create", token: 1 })}
          >
            触发外部新建
          </button>
          <button
            type="button"
            onClick={() =>
              setExternalAction({ kind: "delete", configId: 101, token: 2 })
            }
          >
            触发外部删除
          </button>
          <ProjectTerminalsActivity
            externalTerminalAction={externalAction}
            hideSidebar={hideSidebar}
            onStateChange={setState}
            projectId={1}
            projectName="RedWhisk"
            projectPath="/tmp/redwhisk"
            state={state}
          />
        </div>
      );
    }

    // 1) 省略 hideSidebar（默认 false）：创建/删除失败显示侧栏 status，不弹出 toast.error
    const { unmount } = render(<DualModeErrorHarness />);
    await screen.findByTestId("project-terminal:1:-1");

    await user.click(screen.getByRole("button", { name: "触发外部新建" }));
    expect(
      await screen.findByRole("status", { name: "Terminals status" }),
    ).toHaveTextContent("create pty failed");
    expect(toastErrorMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "触发外部删除" }));
    expect(
      await screen.findByRole("status", { name: "Terminals status" }),
    ).toHaveTextContent("delete pty failed");
    expect(toastErrorMock).not.toHaveBeenCalled();

    unmount();
    toastErrorMock.mockReset();

    // 2) hideSidebar=true：创建失败与删除失败均通过 toast.error 向用户提示
    render(<DualModeErrorHarness hideSidebar={true} />);
    await screen.findByTestId("project-terminal:1:-1");

    await user.click(screen.getByRole("button", { name: "触发外部新建" }));
    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledWith("create pty failed");
    });

    await user.click(screen.getByRole("button", { name: "触发外部删除" }));
    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledWith("delete pty failed");
    });
  });

  it("reports external create settled outcome for success, failure, zero-session, and skips concurrent duplicate create", async () => {
    const user = userEvent.setup();
    const settledCalls: Array<[number, boolean]> = [];
    listProjectTerminalsMock.mockResolvedValue({ terminals: [] });

    let resolveSlowCreate!: (value: {
      configId: number;
      sessionId: number;
      name: string;
      workingDir: string;
      launchCommand: string;
    }) => void;
    createProjectTerminalMock
      .mockRejectedValueOnce(new Error("spawn failed"))
      .mockResolvedValueOnce({
        configId: 101,
        sessionId: 0,
        name: "Inactive",
        workingDir: "/tmp/redwhisk",
        launchCommand: "pnpm dev",
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSlowCreate = resolve;
          }),
      );

    function ExternalSettledHarness() {
      const [state, setState] = useState(
        getDefaultProjectTerminalsActivityState,
      );
      const [action, setAction] =
        useState<ProjectTerminalExternalAction | null>(null);
      return (
        <div>
          <button
            type="button"
            onClick={() => setAction({ kind: "create", token: 10 })}
          >
            action-10-fail
          </button>
          <button
            type="button"
            onClick={() => setAction({ kind: "create", token: 11 })}
          >
            action-11-zero
          </button>
          <button
            type="button"
            onClick={() => setAction({ kind: "create", token: 12 })}
          >
            action-12-slow
          </button>
          <button
            type="button"
            onClick={() => setAction({ kind: "create", token: 13 })}
          >
            action-13-concurrent
          </button>
          <ProjectTerminalsActivity
            externalTerminalAction={action}
            hideSidebar={true}
            onExternalCreateSettled={(token, succeeded) => {
              settledCalls.push([token, succeeded]);
            }}
            onStateChange={setState}
            projectId={1}
            projectName="RedWhisk"
            projectPath="/tmp/redwhisk"
            state={state}
          />
        </div>
      );
    }

    render(<ExternalSettledHarness />);
    await screen.findByRole("button", { name: "New terminal" });

    await user.click(screen.getByRole("button", { name: "action-10-fail" }));
    await waitFor(() => {
      expect(settledCalls).toEqual([[10, false]]);
    });

    await user.click(screen.getByRole("button", { name: "action-11-zero" }));
    await waitFor(() => {
      expect(settledCalls).toEqual([
        [10, false],
        [11, false],
      ]);
    });

    await user.click(screen.getByRole("button", { name: "action-12-slow" }));
    await waitFor(() => {
      expect(createProjectTerminalMock).toHaveBeenCalledTimes(3);
    });

    // 进行中并发触发 token=13 时忽略，不得提前回调 false
    await user.click(
      screen.getByRole("button", { name: "action-13-concurrent" }),
    );
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 10));
    });
    expect(settledCalls).toEqual([
      [10, false],
      [11, false],
    ]);

    await act(async () => {
      resolveSlowCreate({
        configId: 102,
        sessionId: -102,
        name: "Live Term",
        workingDir: "/tmp/redwhisk",
        launchCommand: "/bin/zsh",
      });
    });
    await waitFor(() => {
      expect(settledCalls).toEqual([
        [10, false],
        [11, false],
        [12, true],
      ]);
    });
  });

  it("renders the workspace dual-collapsible sidebar instead of flat card list when sessionTerminals is omitted", async () => {
    listProjectTerminalsMock.mockResolvedValue({
      terminals: [
        {
          configId: 101,
          sessionId: -1,
          name: "API",
          workingDir: "/tmp/redwhisk/apps/api",
          launchCommand: "pnpm dev",
        },
      ],
    });

    const { container } = renderProjectTerminalsActivity();

    await waitFor(() => {
      expect(listProjectTerminalsMock).toHaveBeenCalledWith({ projectId: 1 });
    });

    expect(
      container.querySelector(".project-terminals-sidebar--workspace"),
    ).not.toBeNull();
    expect(container.querySelector(".project-terminals-card-list")).toBeNull();
    expect(
      screen.queryByRole("heading", { level: 2, name: "Terminals" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Project terminals (1)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Session terminals (0)" }),
    ).toBeInTheDocument();
  });

  it("caps mounted session terminals at 4 and refreshes LRU order on reselect", async () => {
    const user = userEvent.setup();
    listProjectTerminalsMock.mockResolvedValue({ terminals: [] });
    const sessionTerminals = Array.from({ length: 6 }, (_, idx) => ({
      projectId: 1,
      terminalSessionId: 500 + idx,
      label: `Session-${idx + 1}`,
      workingDir: `/tmp/redwhisk/wt-${idx + 1}`,
    }));

    function SessionLruHarness() {
      const [state, setState] = useState(
        getDefaultProjectTerminalsActivityState,
      );
      return (
        <ProjectTerminalsActivity
          projectId={1}
          projectName="RedWhisk"
          projectPath="/tmp/redwhisk"
          sessionTerminals={sessionTerminals}
          state={state}
          onStateChange={setState}
        />
      );
    }

    render(<SessionLruHarness />);
    await waitFor(() => {
      expect(listProjectTerminalsMock).toHaveBeenCalledWith({ projectId: 1 });
    });

    for (let idx = 0; idx < 6; idx += 1) {
      await user.click(
        screen.getByRole("button", { name: new RegExp(`Session-${idx + 1}`) }),
      );
    }

    expect(screen.getAllByTestId(/^project-terminal:1:50/)).toHaveLength(4);
    expect(screen.queryByTestId("project-terminal:1:500")).toBeNull();
    expect(screen.queryByTestId("project-terminal:1:501")).toBeNull();
    expect(screen.getByTestId("project-terminal:1:505")).toBeInTheDocument();

    // 重新点击已挂载的 502（最旧项），刷新其 LRU 顺序后再切回 500，应淘汰 503 而保留 502。
    await user.click(screen.getByRole("button", { name: /Session-3/ }));
    await user.click(screen.getByRole("button", { name: /Session-1/ }));

    expect(screen.getAllByTestId(/^project-terminal:1:50/)).toHaveLength(4);
    expect(screen.getByTestId("project-terminal:1:502")).toBeInTheDocument();
    expect(screen.getByTestId("project-terminal:1:500")).toBeInTheDocument();
    expect(screen.queryByTestId("project-terminal:1:503")).toBeNull();
  });
});
