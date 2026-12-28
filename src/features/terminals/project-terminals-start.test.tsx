import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { toast } from "../../shared/toast";
import {
  createProjectTerminal,
  ensureProjectTerminals,
  listProjectTerminals,
  startProjectTerminal,
  type ListProjectTerminalsResult,
  type StartProjectTerminalResult,
} from "./project-terminal-commands";
import {
  ProjectTerminalsActivity,
  type ProjectTerminalExternalAction,
} from "./project-terminals-activity";
import {
  getDefaultProjectTerminalsActivityState,
  type ProjectSessionTerminalEntry,
  type ProjectTerminalsActivityState,
} from "./project-terminals-activity-state";

vi.mock("./project-terminal", () => ({
  ProjectTerminal: ({
    projectId,
    sessionId,
    isActive,
  }: {
    projectId: number;
    sessionId: number;
    isActive?: boolean;
  }) => (
    <div
      data-testid={`project-terminal:${projectId}:${sessionId}`}
      data-active={String(Boolean(isActive))}
    >
      terminal {sessionId}
    </div>
  ),
}));

vi.mock("./project-terminal-commands", () => ({
  clearProjectTerminals: vi.fn(),
  closeProjectTerminals: vi.fn(),
  createProjectTerminal: vi.fn(),
  deleteProjectTerminalConfig: vi.fn(),
  ensureProjectTerminals: vi.fn(),
  listProjectTerminals: vi.fn(),
  resetProjectTerminals: vi.fn(),
  startProjectTerminal: vi.fn(),
  updateProjectTerminalConfig: vi.fn(),
}));

vi.mock("../../shared/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const createMock = vi.mocked(createProjectTerminal);
const ensureMock = vi.mocked(ensureProjectTerminals);
const listMock = vi.mocked(listProjectTerminals);
const startMock = vi.mocked(startProjectTerminal);
const toastErrorMock = vi.mocked(toast.error);

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const makeCard = (
  configId: number,
  sessionId: number,
  name: string,
  launchCommand = "/bin/zsh",
  workingDir = `/tmp/redwhisk/${name.toLowerCase()}`,
) => ({
  configId,
  sessionId,
  name,
  workingDir,
  launchCommand,
});

interface RenderOptions {
  hideSidebar?: boolean;
  isVisible?: boolean;
  initialState?: Partial<ProjectTerminalsActivityState>;
  sessionTerminals?: ReadonlyArray<ProjectSessionTerminalEntry>;
}

function renderActivity(options: RenderOptions = {}) {
  let latestState: ProjectTerminalsActivityState = {
    ...getDefaultProjectTerminalsActivityState(),
    ...options.initialState,
  };
  let setExternalAction!: (
    action: ProjectTerminalExternalAction | null,
  ) => void;

  function Harness({ isVisible }: { isVisible: boolean }) {
    const [state, setState] = useState<ProjectTerminalsActivityState>(() => ({
      ...getDefaultProjectTerminalsActivityState(),
      ...options.initialState,
    }));
    const [externalAction, setAction] =
      useState<ProjectTerminalExternalAction | null>(null);
    latestState = state;
    setExternalAction = setAction;

    return (
      <I18nProvider initialLocale="zh">
        <ProjectTerminalsActivity
          externalTerminalAction={externalAction}
          hideSidebar={options.hideSidebar}
          isVisible={isVisible}
          onStateChange={setState}
          projectId={1}
          projectName="RedWhisk"
          projectPath="/tmp/redwhisk"
          sessionTerminals={options.sessionTerminals}
          state={state}
        />
      </I18nProvider>
    );
  }

  const view = render(<Harness isVisible={options.isVisible ?? true} />);

  return {
    ...view,
    getState: () => latestState,
    setVisible: (nextVisible: boolean) => {
      view.rerender(<Harness isVisible={nextVisible} />);
    },
    triggerExternalAction: (action: ProjectTerminalExternalAction) => {
      setExternalAction(action);
    },
  };
}

describe("ProjectTerminalsActivity single terminal start", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows start button instead of create button for inactive command terminal and mounts after starting", async () => {
    const user = userEvent.setup();
    const startDeferred = createDeferred<StartProjectTerminalResult>();
    listMock.mockResolvedValueOnce({
      terminals: [makeCard(10, 0, "Web", "pnpm web:dev")],
    });
    startMock.mockReturnValueOnce(startDeferred.promise);

    renderActivity();

    await screen.findByRole("heading", { name: "Web" });
    expect(screen.getByText("该终端当前未运行。")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "新建终端" }),
    ).not.toBeInTheDocument();
    expect(startMock).not.toHaveBeenCalled();

    const startButton = screen.getByRole("button", { name: "启动终端" });
    expect(startButton).toBeEnabled();

    await user.click(startButton);

    expect(startMock).toHaveBeenCalledTimes(1);
    expect(startMock).toHaveBeenCalledWith({ projectId: 1, configId: 10 });
    expect(createMock).not.toHaveBeenCalled();

    const startingButton = await screen.findByRole("button", {
      name: "启动中...",
    });
    expect(startingButton).toBeDisabled();

    await act(async () => {
      startDeferred.resolve({
        terminal: makeCard(10, -41, "Web", "pnpm web:dev"),
      });
      await startDeferred.promise;
    });

    expect(
      await screen.findByTestId("project-terminal:1:-41"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "启动终端" }),
    ).not.toBeInTheDocument();
  });

  it("auto-starts inactive shell terminal on sidebar click including re-clicking the selected card and empty launchCommand", async () => {
    const user = userEvent.setup();
    listMock.mockResolvedValueOnce({
      terminals: [
        makeCard(1, 0, "terminal-1", "/bin/zsh"),
        makeCard(2, 0, "terminal-2", ""),
      ],
    });
    ensureMock.mockResolvedValue({
      terminals: [
        makeCard(1, 0, "terminal-1", "/bin/zsh"),
        makeCard(2, 0, "terminal-2", ""),
      ],
      shellFailures: [],
    });
    startMock
      .mockResolvedValueOnce({
        terminal: makeCard(1, -11, "terminal-1", "/bin/zsh"),
      })
      .mockResolvedValueOnce({
        terminal: makeCard(2, -12, "terminal-2", ""),
      });

    renderActivity({ initialState: { selectedConfigId: 1 } });

    await screen.findByRole("heading", { name: "terminal-1" });
    expect(startMock).not.toHaveBeenCalled();

    // 再次点击当前已选中的未运行 Shell 卡片也应自动原地拉起
    await user.click(screen.getByRole("button", { name: "terminal-1" }));

    await waitFor(() => {
      expect(startMock).toHaveBeenCalledTimes(1);
      expect(startMock).toHaveBeenCalledWith({ projectId: 1, configId: 1 });
    });
    expect(
      await screen.findByTestId("project-terminal:1:-11"),
    ).toBeInTheDocument();

    // launchCommand 为空的未运行 Shell 卡片点击也自动原地拉起
    await user.click(screen.getByRole("button", { name: "terminal-2" }));

    await waitFor(() => {
      expect(startMock).toHaveBeenCalledTimes(2);
      expect(startMock).toHaveBeenLastCalledWith({ projectId: 1, configId: 2 });
    });
    expect(
      await screen.findByTestId("project-terminal:1:-12"),
    ).toBeInTheDocument();
  });

  it("only selects active shell terminal and inactive command terminal on sidebar click without calling startProjectTerminal", async () => {
    const user = userEvent.setup();
    listMock.mockResolvedValueOnce({
      terminals: [
        makeCard(1, 0, "Web", "pnpm web:dev"),
        makeCard(2, -3, "Shell", "/bin/zsh"),
      ],
    });

    const { getState } = renderActivity({
      initialState: { selectedConfigId: 1 },
    });

    await screen.findByRole("heading", { name: "Web" });
    await user.click(screen.getByRole("button", { name: "Shell" }));

    await waitFor(() => {
      expect(getState().selectedConfigId).toBe(2);
      expect(getState().selectedSessionTerminalId).toBeNull();
    });
    expect(startMock).not.toHaveBeenCalled();
    expect(
      await screen.findByTestId("project-terminal:1:-3"),
    ).toBeInTheDocument();

    // 点击未运行命令型卡片也仅切换选中，不自动调用 startProjectTerminal
    await user.click(screen.getByRole("button", { name: "Web" }));

    await waitFor(() => {
      expect(getState().selectedConfigId).toBe(1);
      expect(getState().selectedSessionTerminalId).toBeNull();
    });
    expect(startMock).not.toHaveBeenCalled();
    expect(
      await screen.findByRole("button", { name: "启动终端" }),
    ).toBeEnabled();
  });

  it("deduplicates concurrent starts for the same configId while allowing different configIds in parallel", async () => {
    const user = userEvent.setup();
    const firstDeferred = createDeferred<StartProjectTerminalResult>();
    const secondDeferred = createDeferred<StartProjectTerminalResult>();
    listMock.mockResolvedValueOnce({
      terminals: [
        makeCard(10, 0, "Shell A", "/bin/zsh"),
        makeCard(20, 0, "Shell B", "/bin/zsh"),
        makeCard(30, 0, "Web C", "pnpm web:dev"),
      ],
    });
    ensureMock.mockResolvedValue({
      terminals: [
        makeCard(10, 0, "Shell A", "/bin/zsh"),
        makeCard(20, 0, "Shell B", "/bin/zsh"),
        makeCard(30, 0, "Web C", "pnpm web:dev"),
      ],
      shellFailures: [],
    });
    startMock
      .mockReturnValueOnce(firstDeferred.promise)
      .mockReturnValueOnce(secondDeferred.promise);

    renderActivity({ initialState: { selectedConfigId: 10 } });
    await screen.findByRole("heading", { name: "Shell A" });

    // 连续点击同一未运行 Shell 卡片，仅发送一次 IPC
    await user.click(screen.getByRole("button", { name: "Shell A" }));
    await user.click(screen.getByRole("button", { name: "Shell A" }));
    expect(startMock).toHaveBeenCalledTimes(1);
    expect(startMock).toHaveBeenCalledWith({ projectId: 1, configId: 10 });
    expect(screen.getByRole("button", { name: "启动中..." })).toBeDisabled();

    // 切到未启动的命令型卡片 Web C：不继承 Shell A 的启动中禁用态
    await user.click(screen.getByRole("button", { name: "Web C" }));
    expect(screen.getByRole("button", { name: "启动终端" })).toBeEnabled();
    expect(startMock).toHaveBeenCalledTimes(1);

    // 切换并点击另一个未运行 Shell 卡片，按钮态独立且并发发送第二次 IPC
    await user.click(screen.getByRole("button", { name: "Shell B" }));
    expect(startMock).toHaveBeenCalledTimes(2);
    expect(startMock).toHaveBeenLastCalledWith({ projectId: 1, configId: 20 });
    expect(screen.getByRole("button", { name: "启动中..." })).toBeDisabled();

    // 先完成 Shell A，Shell B 仍处于启动中
    await act(async () => {
      firstDeferred.resolve({
        terminal: makeCard(10, -101, "Shell A", "/bin/zsh"),
      });
      await firstDeferred.promise;
    });

    expect(
      await screen.findByTestId("project-terminal:1:-101"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "启动中..." })).toBeDisabled();

    // 完成 Shell B
    await act(async () => {
      secondDeferred.resolve({
        terminal: makeCard(20, -202, "Shell B", "/bin/zsh"),
      });
      await secondDeferred.promise;
    });

    expect(
      await screen.findByTestId("project-terminal:1:-202"),
    ).toBeInTheDocument();
  });

  it("updates only the started card metadata without hijacking current project or session selection", async () => {
    const user = userEvent.setup();
    const startDeferred = createDeferred<StartProjectTerminalResult>();
    const sessionTerminal: ProjectSessionTerminalEntry = {
      projectId: 1,
      terminalSessionId: 901,
      label: "Session 901",
      workingDir: "/tmp/redwhisk/session",
    };
    listMock.mockResolvedValueOnce({
      terminals: [
        makeCard(10, 0, "Web", "pnpm web:dev", "/tmp/old-web"),
        makeCard(20, -20, "Shell", "/bin/zsh", "/tmp/shell"),
      ],
      activeTemporarySessionIds: [901],
    });
    startMock.mockReturnValueOnce(startDeferred.promise);

    const { getState } = renderActivity({
      initialState: { selectedConfigId: 10 },
      sessionTerminals: [sessionTerminal],
    });

    await screen.findByRole("heading", { name: "Web" });
    await user.click(screen.getByRole("button", { name: "启动终端" }));

    // 启动在途期间用户切到 Session 终端
    await user.click(screen.getByRole("button", { name: "Session 901" }));
    await waitFor(() => {
      expect(getState().selectedSessionTerminalId).toBe(901);
    });

    await act(async () => {
      startDeferred.resolve({
        terminal: makeCard(
          10,
          -105,
          "Web Renamed",
          "pnpm dev:web",
          "/tmp/new-web",
        ),
      });
      await startDeferred.promise;
    });

    await waitFor(() => {
      expect(getState().terminalCards).toEqual([
        makeCard(10, -105, "Web Renamed", "pnpm dev:web", "/tmp/new-web"),
        makeCard(20, -20, "Shell", "/bin/zsh", "/tmp/shell"),
      ]);
    });
    expect(getState().selectedConfigId).toBe(10);
    expect(getState().selectedSessionTerminalId).toBe(901);
    expect(screen.getByTestId("project-terminal:1:901")).toHaveAttribute(
      "data-active",
      "true",
    );
  });

  it("discards stale in-flight visible refresh resolved after single terminal start succeeds", async () => {
    const user = userEvent.setup();
    const staleRefreshDeferred = createDeferred<ListProjectTerminalsResult>();
    listMock
      .mockResolvedValueOnce({
        terminals: [makeCard(10, 0, "Web", "pnpm web:dev")],
      })
      .mockReturnValueOnce(staleRefreshDeferred.promise);
    startMock.mockResolvedValueOnce({
      terminal: makeCard(10, -55, "Web", "pnpm web:dev"),
    });

    const { setVisible, getState } = renderActivity({
      isVisible: false,
      initialState: { hasHydrated: true, selectedConfigId: 10 },
    });

    await screen.findByRole("heading", { name: "Web" });
    expect(listMock).toHaveBeenCalledTimes(1);

    // 切换为可见，触发一条在途 listProjectTerminals
    setVisible(true);
    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(2);
    });

    // 在刷新返回前启动终端成功
    await user.click(screen.getByRole("button", { name: "启动终端" }));
    expect(
      await screen.findByTestId("project-terminal:1:-55"),
    ).toBeInTheDocument();

    // 陈旧可见刷新晚到返回 sessionId: 0，不应覆盖刚启动成功的 -55
    await act(async () => {
      staleRefreshDeferred.resolve({
        terminals: [makeCard(10, 0, "Web", "pnpm web:dev")],
      });
      await staleRefreshDeferred.promise;
    });

    expect(getState().terminalCards[0]?.sessionId).toBe(-55);
    expect(screen.getByTestId("project-terminal:1:-55")).toBeInTheDocument();
  });

  it("reports start error with toast when hideSidebar is true, clears status on retry, and allows retry", async () => {
    const user = userEvent.setup();
    const retryDeferred = createDeferred<StartProjectTerminalResult>();
    listMock.mockResolvedValueOnce({
      terminals: [makeCard(10, 0, "Web", "pnpm web:dev")],
    });
    startMock
      .mockRejectedValueOnce(new Error("start boom"))
      .mockReturnValueOnce(retryDeferred.promise);

    renderActivity({ hideSidebar: true });
    await screen.findByRole("heading", { name: "Web" });

    await user.click(screen.getByRole("button", { name: "启动终端" }));

    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledWith("start boom");
    });
    const retryButton = screen.getByRole("button", { name: "启动终端" });
    expect(retryButton).toBeEnabled();

    await user.click(retryButton);
    expect(screen.getByRole("button", { name: "启动中..." })).toBeDisabled();

    await act(async () => {
      retryDeferred.resolve({
        terminal: makeCard(10, -77, "Web", "pnpm web:dev"),
      });
      await retryDeferred.promise;
    });
    expect(
      await screen.findByTestId("project-terminal:1:-77"),
    ).toBeInTheDocument();
  });

  it("shows status message in sidebar on start failure and clears it when retrying", async () => {
    const user = userEvent.setup();
    const retryDeferred = createDeferred<StartProjectTerminalResult>();
    listMock.mockResolvedValueOnce({
      terminals: [makeCard(10, 0, "Web", "pnpm web:dev")],
    });
    startMock
      .mockRejectedValueOnce(new Error("cwd missing"))
      .mockReturnValueOnce(retryDeferred.promise);

    renderActivity({ hideSidebar: false });
    await screen.findByRole("heading", { name: "Web" });

    await user.click(screen.getByRole("button", { name: "启动终端" }));
    expect(
      await screen.findByRole("status", { name: "终端状态" }),
    ).toHaveTextContent("cwd missing");
    expect(toastErrorMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "启动终端" }));
    await waitFor(() => {
      expect(
        screen.queryByRole("status", { name: "终端状态" }),
      ).not.toBeInTheDocument();
    });

    await act(async () => {
      retryDeferred.resolve({
        terminal: makeCard(10, -88, "Web", "pnpm web:dev"),
      });
      await retryDeferred.promise;
    });
    expect(
      await screen.findByTestId("project-terminal:1:-88"),
    ).toBeInTheDocument();
  });

  it("keeps empty state with only create button when there are no terminals", async () => {
    const user = userEvent.setup();
    listMock.mockResolvedValueOnce({ terminals: [] });
    createMock.mockResolvedValueOnce(makeCard(30, -30, "terminal-1"));

    renderActivity();

    const createButton = await screen.findByRole("button", {
      name: "新建终端",
    });
    expect(
      screen.queryByRole("button", { name: "启动终端" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("该终端当前未运行。")).not.toBeInTheDocument();

    await user.click(createButton);

    await waitFor(() => {
      expect(createMock).toHaveBeenCalledTimes(1);
      expect(createMock).toHaveBeenCalledWith({ projectId: 1 });
    });
    expect(startMock).not.toHaveBeenCalled();
    expect(
      await screen.findByTestId("project-terminal:1:-30"),
    ).toBeInTheDocument();
  });

  it("disables start button independently when creatingTerminal (activate in flight) is true", async () => {
    const ensureDeferred = createDeferred<{
      terminals: ReturnType<typeof makeCard>[];
      shellFailures: { configId: number; name: string; message: string }[];
    }>();
    listMock.mockResolvedValueOnce({
      terminals: [makeCard(70, 0, "Dev", "pnpm dev")],
    });
    ensureMock.mockReturnValueOnce(ensureDeferred.promise);

    const { triggerExternalAction } = renderActivity();
    await screen.findByRole("heading", { name: "Dev" });
    expect(screen.getByRole("button", { name: "启动终端" })).toBeEnabled();

    act(() => {
      triggerExternalAction({ kind: "activate", token: 1 });
    });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "启动终端" })).toBeDisabled();
    });
    expect(startMock).not.toHaveBeenCalled();

    await act(async () => {
      ensureDeferred.resolve({
        terminals: [makeCard(70, -70, "Dev", "pnpm dev")],
        shellFailures: [],
      });
      await ensureDeferred.promise;
    });
    expect(
      await screen.findByTestId("project-terminal:1:-70"),
    ).toBeInTheDocument();
  });
});
