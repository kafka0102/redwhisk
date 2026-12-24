import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useCallback, useEffect, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { toast } from "../../shared/toast";
import {
  closeProjectTerminals,
  createProjectTerminal,
  deleteProjectTerminalConfig,
  ensureProjectTerminals,
  listProjectTerminals,
} from "./project-terminal-commands";
import {
  ProjectTerminalsActivity,
  type ProjectTerminalExternalAction,
} from "./project-terminals-activity";
import {
  getDefaultProjectTerminalsActivityState,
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
  }) => {
    useEffect(() => {
      return undefined;
    }, [sessionId]);
    return (
      <div
        data-testid={`project-terminal:${projectId}:${sessionId}`}
        data-active={String(Boolean(isActive))}
      >
        terminal {sessionId}
      </div>
    );
  },
}));

vi.mock("./project-terminal-commands", () => ({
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
  toast: { success: vi.fn(), error: vi.fn() },
}));

const closeMock = vi.mocked(closeProjectTerminals);
const createMock = vi.mocked(createProjectTerminal);
const deleteMock = vi.mocked(deleteProjectTerminalConfig);
const ensureMock = vi.mocked(ensureProjectTerminals);
const listMock = vi.mocked(listProjectTerminals);
const toastSuccessMock = vi.mocked(toast.success);
const toastErrorMock = vi.mocked(toast.error);

const makeCard = (
  configId: number,
  sessionId: number,
  name: string,
  launchCommand = "/bin/zsh",
) => ({
  configId,
  sessionId,
  name,
  workingDir: `/tmp/redwhisk/${name.toLowerCase()}`,
  launchCommand,
});

interface RenderOptions {
  hideSidebar?: boolean;
  locale?: "zh" | "en";
  onRemoveTerminalsCompleted?: () => void;
  onExternalCreateSettled?: (token: number, succeeded: boolean) => void;
  initialState?: Partial<ProjectTerminalsActivityState>;
}

function renderActivity(options: RenderOptions = {}) {
  let triggerExternalAction!: (action: ProjectTerminalExternalAction) => void;
  const latestStateRef = {
    current: {
      ...getDefaultProjectTerminalsActivityState(),
      ...options.initialState,
    },
  };
  const getState = () => latestStateRef.current;

  function Harness() {
    const [state, setState] = useState<ProjectTerminalsActivityState>(() => ({
      ...getDefaultProjectTerminalsActivityState(),
      ...options.initialState,
    }));
    const [action, setAction] = useState<ProjectTerminalExternalAction | null>(
      null,
    );
    triggerExternalAction = setAction;

    const handleStateChange = useCallback<typeof setState>((updater) => {
      setState((prev) => {
        const next = typeof updater === "function" ? updater(prev) : updater;
        latestStateRef.current = next;
        return next;
      });
    }, []);

    return (
      <I18nProvider initialLocale={options.locale ?? "zh"}>
        <ProjectTerminalsActivity
          externalTerminalAction={action}
          hideSidebar={options.hideSidebar}
          onExternalCreateSettled={options.onExternalCreateSettled}
          onRemoveTerminalsCompleted={options.onRemoveTerminalsCompleted}
          onStateChange={handleStateChange}
          projectId={1}
          projectName="RedWhisk"
          projectPath="/tmp/redwhisk"
          state={state}
        />
      </I18nProvider>
    );
  }

  return { ...render(<Harness />), triggerExternalAction, getState };
}

async function clickDialogBtn(
  user: ReturnType<typeof userEvent.setup>,
  title: string,
  buttonName: string,
) {
  const dialog = await screen.findByRole("dialog", { name: title });
  await user.click(within(dialog).getByRole("button", { name: buttonName }));
  return dialog;
}

describe("ProjectTerminalsActivity remove & activate actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("handles remove cancel, non-destructive confirm, editing dialog close, state reset without unhydrating, callback, and toast", async () => {
    const user = userEvent.setup();
    const onRemoveCompleted = vi.fn();
    listMock.mockResolvedValue({
      terminals: [makeCard(10, -10, "API")],
    });

    const { triggerExternalAction, getState } = renderActivity({
      initialState: { selectedSessionTerminalId: 999 },
      onRemoveTerminalsCompleted: onRemoveCompleted,
    });

    expect(
      await screen.findByTestId("project-terminal:1:-10"),
    ).toBeInTheDocument();

    act(() => {
      triggerExternalAction({ kind: "edit", configId: 10, token: 1 });
    });
    expect(
      await screen.findByRole("dialog", { name: "编辑终端「API」" }),
    ).toBeInTheDocument();

    act(() => {
      triggerExternalAction({ kind: "remove", token: 2 });
    });
    const cancelDialog = await screen.findByRole("dialog", {
      name: "移除终端",
    });
    expect(cancelDialog).toHaveTextContent(/保留终端配置/);
    const confirmButton = within(cancelDialog).getByRole("button", {
      name: "确认移除",
    });
    expect(confirmButton.className).not.toContain("text-destructive");

    await user.click(
      within(cancelDialog).getByRole("button", { name: "取消" }),
    );
    expect(closeMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("project-terminal:1:-10")).toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: "编辑终端「API」" }),
    ).toBeInTheDocument();

    let resolveClose!: (value: { closedConfigIds: number[] }) => void;
    closeMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveClose = resolve;
        }),
    );

    act(() => {
      triggerExternalAction({ kind: "remove", token: 3 });
    });
    await clickDialogBtn(user, "移除终端", "确认移除");
    expect(closeMock).toHaveBeenCalledTimes(1);
    expect(closeMock).toHaveBeenCalledWith({ projectId: 1 });
    expect(
      screen.getByRole("button", { name: "项目终端更多操作" }),
    ).toBeDisabled();

    // 互斥锁拦截在途重入
    act(() => {
      triggerExternalAction({ kind: "remove", token: 4 });
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
    expect(
      screen.queryByRole("dialog", { name: "移除终端" }),
    ).not.toBeInTheDocument();

    await act(async () => {
      resolveClose({ closedConfigIds: [10] });
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(
      screen.queryByTestId("project-terminal:1:-10"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "新建终端" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("正在加载终端...")).not.toBeInTheDocument();
    expect(getState()).toMatchObject({
      hasHydrated: true,
      selectedConfigId: null,
      selectedSessionTerminalId: null,
      terminalCards: [],
    });
    expect(onRemoveCompleted).toHaveBeenCalledTimes(1);
    expect(toastSuccessMock).toHaveBeenCalledWith("已移除项目终端");
  });

  it("supports omitting onRemoveTerminalsCompleted and reports remove errors without clearing cards", async () => {
    const user = userEvent.setup();
    listMock.mockResolvedValue({
      terminals: [makeCard(20, -20, "Worker")],
    });

    const { triggerExternalAction } = renderActivity({ hideSidebar: true });
    expect(
      await screen.findByTestId("project-terminal:1:-20"),
    ).toBeInTheDocument();

    closeMock.mockRejectedValueOnce(new Error("remove boom"));
    act(() => {
      triggerExternalAction({ kind: "remove", token: 1 });
    });
    await clickDialogBtn(user, "移除终端", "确认移除");
    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalled();
    });
    expect(screen.getByTestId("project-terminal:1:-20")).toBeInTheDocument();

    closeMock.mockResolvedValueOnce({ closedConfigIds: [20] });
    act(() => {
      triggerExternalAction({ kind: "remove", token: 2 });
    });
    await clickDialogBtn(user, "移除终端", "确认移除");
    await waitFor(() => {
      expect(
        screen.queryByTestId("project-terminal:1:-20"),
      ).not.toBeInTheDocument();
    });
    expect(toastSuccessMock).toHaveBeenCalledWith("已移除项目终端");
  });

  it("renders English locale strings for remove confirmation dialog and success toast", async () => {
    const user = userEvent.setup();
    listMock.mockResolvedValue({
      terminals: [makeCard(30, -30, "Shell")],
    });
    closeMock.mockResolvedValueOnce({ closedConfigIds: [30] });

    const { triggerExternalAction } = renderActivity({ locale: "en" });
    expect(
      await screen.findByTestId("project-terminal:1:-30"),
    ).toBeInTheDocument();

    act(() => {
      triggerExternalAction({ kind: "remove", token: 1 });
    });
    const dialog = await screen.findByRole("dialog", {
      name: "Remove terminals",
    });
    expect(dialog).toHaveTextContent(/keeping terminal configurations/);
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => {
      expect(toastSuccessMock).toHaveBeenCalledWith(
        "Project terminals removed",
      );
    });
  });

  it("does not call create or ensure when activate finds an active terminal", async () => {
    const onSettled = vi.fn();
    listMock.mockResolvedValue({
      terminals: [makeCard(40, -40, "Active")],
    });

    const { triggerExternalAction } = renderActivity({
      onExternalCreateSettled: onSettled,
    });
    expect(
      await screen.findByTestId("project-terminal:1:-40"),
    ).toBeInTheDocument();

    act(() => {
      triggerExternalAction({ kind: "activate", token: 1 });
    });
    await waitFor(() => {
      expect(onSettled).toHaveBeenCalledWith(1, true);
    });
    expect(createMock).not.toHaveBeenCalled();
    expect(ensureMock).not.toHaveBeenCalled();
  });

  it("delegates activate to handleCreateTerminal when there are no saved terminal cards", async () => {
    const onSettled = vi.fn();
    listMock.mockResolvedValue({ terminals: [] });
    createMock.mockResolvedValueOnce(makeCard(50, -50, "terminal-1"));

    const { triggerExternalAction } = renderActivity({
      onExternalCreateSettled: onSettled,
    });
    await screen.findByRole("button", { name: "新建终端" });

    act(() => {
      triggerExternalAction({ kind: "activate", token: 1 });
    });
    await waitFor(() => {
      expect(onSettled).toHaveBeenCalledWith(1, true);
    });
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(createMock).toHaveBeenCalledWith({ projectId: 1 });
    expect(ensureMock).not.toHaveBeenCalled();
  });

  it("consumes one-shot hydrate ensure attempt before allowing retry on subsequent activate", async () => {
    const onSettled = vi.fn();
    listMock.mockResolvedValue({
      terminals: [makeCard(60, 0, "Zsh", "/bin/zsh")],
    });
    ensureMock
      .mockResolvedValueOnce({
        terminals: [makeCard(60, 0, "Zsh", "/bin/zsh")],
        shellFailures: [{ configId: 60, name: "Zsh", message: "init fail 1" }],
      })
      .mockResolvedValueOnce({
        terminals: [makeCard(60, 0, "Zsh", "/bin/zsh")],
        shellFailures: [{ configId: 60, name: "Zsh", message: "init fail 2" }],
      })
      .mockResolvedValueOnce({
        terminals: [makeCard(60, 0, "Zsh", "/bin/zsh")],
        shellFailures: [{ configId: 60, name: "Zsh", message: "init fail 3" }],
      })
      .mockResolvedValueOnce({
        terminals: [makeCard(60, -60, "Zsh", "/bin/zsh")],
        shellFailures: [],
      });

    const { triggerExternalAction } = renderActivity({
      onExternalCreateSettled: onSettled,
    });
    await screen.findByRole("heading", { name: "Zsh" });
    expect(ensureMock).toHaveBeenCalledTimes(3);

    // 首次 activate 消费水合期 ensure 标记，直接结算 false，不重复调用 ensure 或弹窗
    act(() => {
      triggerExternalAction({ kind: "activate", token: 1 });
    });
    await waitFor(() => {
      expect(onSettled).toHaveBeenCalledWith(1, false);
    });
    expect(ensureMock).toHaveBeenCalledTimes(3);
    expect(toastErrorMock).toHaveBeenCalledTimes(3);

    // 再次 activate 允许重新调用 ensureProjectTerminals
    act(() => {
      triggerExternalAction({ kind: "activate", token: 2 });
    });
    await waitFor(() => {
      expect(onSettled).toHaveBeenCalledWith(2, true);
    });
    expect(ensureMock).toHaveBeenCalledTimes(4);
    expect(
      await screen.findByTestId("project-terminal:1:-60"),
    ).toBeInTheDocument();
  });

  it("handles custom command activate mutex, first-active selection, fallbacks, shellFailures, and error reporting", async () => {
    const onSettled = vi.fn();
    listMock.mockResolvedValue({
      terminals: [makeCard(70, 0, "Dev", "pnpm dev")],
    });

    const { triggerExternalAction, getState } = renderActivity({
      initialState: { selectedSessionTerminalId: 777 },
      onExternalCreateSettled: onSettled,
    });
    await screen.findByRole("heading", { name: "Dev" });
    expect(ensureMock).not.toHaveBeenCalled();

    let resolveEnsure!: (value: {
      terminals: ReturnType<typeof makeCard>[];
      shellFailures: { configId: number; name: string; message: string }[];
    }) => void;
    ensureMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveEnsure = resolve;
        }),
    );

    act(() => {
      triggerExternalAction({ kind: "activate", token: 1 });
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "新建终端" })).toBeDisabled();
    });
    expect(ensureMock).toHaveBeenCalledTimes(1);

    // 在途互斥：第二个 activate 返回 null，不重复请求也不结算 token 2
    act(() => {
      triggerExternalAction({ kind: "activate", token: 2 });
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
    expect(ensureMock).toHaveBeenCalledTimes(1);
    expect(onSettled).not.toHaveBeenCalledWith(2, expect.anything());

    // 返回首项未激活、第二项激活，且携带 shellFailures
    await act(async () => {
      resolveEnsure({
        terminals: [
          makeCard(70, 0, "Dev", "pnpm dev"),
          makeCard(71, -71, "API", "pnpm api"),
        ],
        shellFailures: [{ configId: 70, name: "Dev", message: "port busy" }],
      });
    });

    expect(
      await screen.findByTestId("project-terminal:1:-71"),
    ).toBeInTheDocument();
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Dev: port busy",
    );
    expect(getState().selectedConfigId).toBe(71);
    expect(getState().selectedSessionTerminalId).toBeNull();
    expect(toastErrorMock).toHaveBeenCalledWith("Dev: port busy");
    await waitFor(() => {
      expect(onSettled).toHaveBeenCalledWith(1, true);
    });

    // 已有活跃终端 71 时再次 activate 直接命中活跃分支返回 true
    act(() => {
      triggerExternalAction({ kind: "activate", token: 3 });
    });
    await waitFor(() => {
      expect(onSettled).toHaveBeenCalledWith(3, true);
    });
    expect(ensureMock).toHaveBeenCalledTimes(1);
  });

  it("falls back selectedConfigId to first inactive config or null", async () => {
    const onSettled = vi.fn();
    listMock.mockResolvedValue({
      terminals: [makeCard(80, 0, "Dev", "pnpm dev")],
    });

    const { triggerExternalAction, getState } = renderActivity({
      initialState: { selectedSessionTerminalId: 777 },
      onExternalCreateSettled: onSettled,
    });
    await screen.findByRole("heading", { name: "Dev" });

    ensureMock.mockResolvedValueOnce({
      terminals: [makeCard(81, 0, "FirstInactive", "pnpm api")],
      shellFailures: [],
    });
    act(() => {
      triggerExternalAction({ kind: "activate", token: 1 });
    });
    await screen.findByRole("heading", { name: "FirstInactive" });
    expect(getState().selectedConfigId).toBe(81);
    await waitFor(() => {
      expect(onSettled).toHaveBeenCalledWith(1, false);
    });

    ensureMock.mockResolvedValueOnce({
      terminals: [],
      shellFailures: [],
    });
    act(() => {
      triggerExternalAction({ kind: "activate", token: 2 });
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("heading", { name: "FirstInactive" }),
      ).not.toBeInTheDocument();
    });
    expect(getState().selectedConfigId).toBeNull();
    await waitFor(() => {
      expect(onSettled).toHaveBeenCalledWith(2, false);
    });
  });

  it("reports error and settles false when ensureProjectTerminals rejects during activate", async () => {
    const onSettled = vi.fn();
    listMock.mockResolvedValue({
      terminals: [makeCard(90, 0, "Dev", "pnpm dev")],
    });
    ensureMock.mockRejectedValueOnce(new Error("ensure boom"));

    const { triggerExternalAction } = renderActivity({
      hideSidebar: true,
      onExternalCreateSettled: onSettled,
    });
    await screen.findByRole("heading", { name: "Dev" });

    act(() => {
      triggerExternalAction({ kind: "activate", token: 1 });
    });
    await waitFor(() => {
      expect(onSettled).toHaveBeenCalledWith(1, false);
    });
    expect(toastErrorMock).toHaveBeenCalled();
  });

  it("skips onExternalCreateSettled safely when omitted during activate", async () => {
    listMock.mockResolvedValue({
      terminals: [makeCard(95, 0, "Dev", "pnpm dev")],
    });
    ensureMock.mockResolvedValueOnce({
      terminals: [makeCard(95, -95, "Dev", "pnpm dev")],
      shellFailures: [],
    });

    const { triggerExternalAction } = renderActivity();
    await screen.findByRole("heading", { name: "Dev" });

    act(() => {
      triggerExternalAction({ kind: "activate", token: 1 });
    });
    expect(
      await screen.findByTestId("project-terminal:1:-95"),
    ).toBeInTheDocument();
    expect(ensureMock).toHaveBeenCalledTimes(1);
    expect(createMock).not.toHaveBeenCalled();
  });

  it("settles external create and dispatches external delete via shared switch", async () => {
    const onSettled = vi.fn();
    listMock.mockResolvedValue({
      terminals: [makeCard(100, -100, "Base")],
    });
    createMock.mockResolvedValueOnce(makeCard(101, -101, "Extra"));
    deleteMock.mockResolvedValueOnce({ configId: 100, sessionId: -100 });

    const { triggerExternalAction } = renderActivity({
      onExternalCreateSettled: onSettled,
    });
    expect(
      await screen.findByTestId("project-terminal:1:-100"),
    ).toBeInTheDocument();

    act(() => {
      triggerExternalAction({ kind: "create", token: 1 });
    });
    await waitFor(() => {
      expect(onSettled).toHaveBeenCalledWith(1, true);
    });
    expect(createMock).toHaveBeenCalledWith({ projectId: 1 });

    act(() => {
      triggerExternalAction({ kind: "delete", configId: 100, token: 2 });
    });
    await waitFor(() => {
      expect(deleteMock).toHaveBeenCalledWith({ projectId: 1, configId: 100 });
    });
  });
});
