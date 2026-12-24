import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { toast } from "../../shared/toast";
import { ProjectTerminalActionsMenu } from "./project-terminal-actions-menu";
import {
  clearProjectTerminals,
  createProjectTerminal,
  ensureProjectTerminals,
  listProjectTerminals,
  resetProjectTerminals,
} from "./project-terminal-commands";
import {
  ProjectTerminalsActivity,
  type ProjectTerminalExternalAction,
} from "./project-terminals-activity";
import { getDefaultProjectTerminalsActivityState } from "./project-terminals-activity-state";
import { ProjectTerminalsWorkspaceSidebar } from "./project-terminals-workspace-sidebar";

const terminalLifecycleMocks = vi.hoisted(() => ({
  mounted: vi.fn<(sessionId: number) => void>(),
  unmounted: vi.fn<(sessionId: number) => void>(),
}));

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
      terminalLifecycleMocks.mounted(sessionId);
      return () => terminalLifecycleMocks.unmounted(sessionId);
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

const clearMock = vi.mocked(clearProjectTerminals);
const createMock = vi.mocked(createProjectTerminal);
const ensureMock = vi.mocked(ensureProjectTerminals);
const listMock = vi.mocked(listProjectTerminals);
const resetMock = vi.mocked(resetProjectTerminals);
const toastSuccessMock = vi.mocked(toast.success);
const toastErrorMock = vi.mocked(toast.error);

const makeCard = (configId: number, sessionId: number, name: string) => ({
  configId,
  sessionId,
  name,
  workingDir: `/tmp/redwhisk/${name.toLowerCase()}`,
  launchCommand: "/bin/zsh",
});

function renderActivity(hideSidebar?: boolean) {
  let triggerExternalAction!: (action: ProjectTerminalExternalAction) => void;
  function Harness() {
    const [state, setState] = useState(getDefaultProjectTerminalsActivityState);
    const [action, setAction] = useState<ProjectTerminalExternalAction | null>(
      null,
    );
    triggerExternalAction = setAction;
    return (
      <I18nProvider initialLocale="zh">
        <ProjectTerminalsActivity
          externalTerminalAction={action}
          hideSidebar={hideSidebar}
          onStateChange={setState}
          projectId={1}
          projectName="RedWhisk"
          projectPath="/tmp/redwhisk"
          state={state}
        />
      </I18nProvider>
    );
  }
  return { ...render(<Harness />), triggerExternalAction };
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

describe("ProjectTerminalActionsMenu & batch actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders menu defaults, item order, separator, destructive clear, and disables clear when hasTerminals is false", async () => {
    const user = userEvent.setup();
    const handlers = { onAdd: vi.fn(), onReset: vi.fn(), onClear: vi.fn() };
    const menuEl = (extra?: { disabled?: boolean; hasTerminals?: boolean }) => (
      <I18nProvider initialLocale="zh">
        <ProjectTerminalActionsMenu
          ariaLabel="项目终端更多操作"
          hasTerminals={extra?.hasTerminals ?? true}
          {...(extra?.disabled !== undefined
            ? { disabled: extra.disabled }
            : {})}
          {...handlers}
        />
      </I18nProvider>
    );
    const { rerender } = render(menuEl());

    const trigger = screen.getByRole("button", { name: "项目终端更多操作" });
    expect(trigger).toBeEnabled();
    await user.click(trigger);

    const menu = await screen.findByRole("menu");
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "添加终端",
      "重置终端",
      "清空终端",
    ]);
    expect(within(menu).getByRole("separator")).toBeInTheDocument();
    expect(items[2]).toHaveAttribute("data-variant", "destructive");

    await user.click(items[0]!);
    expect(handlers.onAdd).toHaveBeenCalledTimes(1);
    await user.click(trigger);
    await user.click(await screen.findByRole("menuitem", { name: "重置终端" }));
    expect(handlers.onReset).toHaveBeenCalledTimes(1);
    await user.click(trigger);
    await user.click(await screen.findByRole("menuitem", { name: "清空终端" }));
    expect(handlers.onClear).toHaveBeenCalledTimes(1);

    rerender(menuEl({ disabled: false, hasTerminals: false }));
    await user.click(trigger);
    const disabledClear = await screen.findByRole("menuitem", {
      name: "清空终端",
    });
    expect(disabledClear).toHaveAttribute("aria-disabled", "true");
    await user.click(disabledClear);
    expect(handlers.onClear).toHaveBeenCalledTimes(1);

    rerender(menuEl({ disabled: true, hasTerminals: true }));
    expect(
      screen.getByRole("button", { name: "项目终端更多操作" }),
    ).toBeDisabled();
  });

  it("enforces sidebar mutatingTerminals default and composite creatingTerminal || mutatingTerminals disabling", async () => {
    const user = userEvent.setup();
    const sidebarEl = (
      creatingTerminal: boolean,
      mutatingTerminals?: boolean,
    ) => (
      <I18nProvider initialLocale="zh">
        <ProjectTerminalsWorkspaceSidebar
          activeConfigId={null}
          activeSessionTerminalId={null}
          closingConfigId={null}
          creatingTerminal={creatingTerminal}
          {...(mutatingTerminals !== undefined ? { mutatingTerminals } : {})}
          projectPath="/tmp/redwhisk"
          sessionTerminals={[]}
          terminalCards={[makeCard(1, 1, "T1")]}
          terminalStatusMessage={null}
          onCreateTerminal={vi.fn()}
          onDeleteTerminal={vi.fn()}
          onEditTerminal={vi.fn()}
          onSelectProjectTerminal={vi.fn()}
          onSelectSessionTerminal={vi.fn()}
        />
      </I18nProvider>
    );

    const { rerender } = render(sidebarEl(false));
    const trigger = screen.getByRole("button", { name: "项目终端更多操作" });
    expect(trigger).toBeEnabled();
    await user.click(trigger);
    await user.click(await screen.findByRole("menuitem", { name: "重置终端" }));
    await user.click(trigger);
    await user.click(await screen.findByRole("menuitem", { name: "清空终端" }));

    rerender(sidebarEl(true, false));
    expect(
      screen.getByRole("button", { name: "项目终端更多操作" }),
    ).toBeDisabled();

    rerender(sidebarEl(false, true));
    expect(
      screen.getByRole("button", { name: "项目终端更多操作" }),
    ).toBeDisabled();
  });

  it("renders centered large create button without empty copy when 0 terminals, and keeps terminalUnavailable when sessionId is 0", async () => {
    const user = userEvent.setup();
    listMock.mockResolvedValueOnce({ terminals: [] });
    createMock.mockResolvedValueOnce(makeCard(11, 111, "terminal-1"));

    const first = renderActivity();
    const createBtn = await screen.findByRole("button", { name: "新建终端" });
    expect(createBtn).toHaveClass(
      "project-terminals-workspace__empty-create-button",
    );
    expect(screen.queryByText("暂无终端。")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "终端" }),
    ).not.toBeInTheDocument();

    await user.click(createBtn);
    expect(createMock).toHaveBeenCalledWith({ projectId: 1 });
    expect(
      await screen.findByTestId("project-terminal:1:111"),
    ).toBeInTheDocument();
    first.unmount();

    listMock.mockResolvedValueOnce({ terminals: [makeCard(21, 0, "Broken")] });
    ensureMock.mockResolvedValue({
      terminals: [makeCard(21, 0, "Broken")],
      shellFailures: [],
    });

    renderActivity();
    expect(
      await screen.findByRole("heading", { name: "Broken" }),
    ).toBeInTheDocument();
    expect(screen.getByText("该终端当前未运行。")).toBeInTheDocument();
  });

  it("handles reset confirmation cancel, non-empty confirm, pane key rebuild, selection retention/fallback, shellFailures, and mutex guard", async () => {
    const user = userEvent.setup();
    listMock.mockResolvedValue({
      terminals: [makeCard(101, -1, "API"), makeCard(102, -2, "Worker")],
    });

    const { triggerExternalAction } = renderActivity();
    await user.click(await screen.findByRole("button", { name: "Worker" }));
    expect(screen.getByTestId("project-terminal:1:-2")).toHaveAttribute(
      "data-active",
      "true",
    );

    await user.click(screen.getByRole("button", { name: "项目终端更多操作" }));
    await user.click(await screen.findByRole("menuitem", { name: "重置终端" }));
    const cancelDialog = await screen.findByRole("dialog", {
      name: "重置终端",
    });
    expect(cancelDialog).toHaveTextContent(/保留当前项目下的终端配置/);
    await user.click(
      within(cancelDialog).getByRole("button", { name: "取消" }),
    );
    expect(resetMock).not.toHaveBeenCalled();

    let resolvePendingReset!: (value: {
      terminals: ReturnType<typeof makeCard>[];
      shellFailures: { configId: number; name: string; message: string }[];
    }) => void;
    resetMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePendingReset = resolve;
        }),
    );

    await user.click(screen.getByRole("button", { name: "项目终端更多操作" }));
    await user.click(await screen.findByRole("menuitem", { name: "重置终端" }));
    await clickDialogBtn(user, "重置终端", "确认重置");
    expect(resetMock).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("button", { name: "项目终端更多操作" }),
    ).toBeDisabled();
    act(() => {
      triggerExternalAction({ kind: "reset", token: 91 });
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await act(async () => {
      resolvePendingReset({
        terminals: [makeCard(101, 0, "API"), makeCard(102, 202, "Worker")],
        shellFailures: [
          { configId: 101, name: "API", message: "spawn failed" },
        ],
      });
    });

    expect(await screen.findByTestId("project-terminal:1:202")).toHaveAttribute(
      "data-active",
      "true",
    );
    expect(terminalLifecycleMocks.unmounted).toHaveBeenCalledWith(-2);
    expect(terminalLifecycleMocks.mounted).toHaveBeenCalledWith(202);
    expect(screen.getByRole("status")).toHaveTextContent("API: spawn failed");
    expect(toastErrorMock).toHaveBeenCalledWith("API: spawn failed");

    resetMock.mockResolvedValueOnce({
      terminals: [makeCard(301, 301, "terminal-1")],
      shellFailures: [],
    });
    act(() => {
      triggerExternalAction({ kind: "reset", token: 1 });
    });
    await clickDialogBtn(user, "重置终端", "确认重置");
    expect(await screen.findByTestId("project-terminal:1:301")).toHaveAttribute(
      "data-active",
      "true",
    );
    expect(toastSuccessMock).toHaveBeenCalledWith("已重置项目终端");

    resetMock.mockResolvedValueOnce({ terminals: [], shellFailures: [] });
    act(() => {
      triggerExternalAction({ kind: "reset", token: 2 });
    });
    await clickDialogBtn(user, "重置终端", "确认重置");
    await waitFor(() => {
      expect(
        screen.queryByTestId("project-terminal:1:301"),
      ).not.toBeInTheDocument();
    });
  });

  it("handles 0-terminal reset copy, error reporting, and clear confirmation closing editing dialog", async () => {
    const user = userEvent.setup();
    listMock.mockResolvedValue({ terminals: [] });

    const { triggerExternalAction } = renderActivity(true);
    await screen.findByRole("button", { name: "新建终端" });

    resetMock.mockRejectedValueOnce(new Error("boom reset"));
    act(() => {
      triggerExternalAction({ kind: "reset", token: 1 });
    });
    const emptyResetDialog = await screen.findByRole("dialog", {
      name: "重置终端",
    });
    expect(emptyResetDialog).toHaveTextContent(/terminal-1/);
    await user.click(
      within(emptyResetDialog).getByRole("button", { name: "确认重置" }),
    );
    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalled();
    });

    createMock.mockResolvedValueOnce(makeCard(501, 501, "Dev"));
    await user.click(screen.getByRole("button", { name: "新建终端" }));
    expect(
      await screen.findByTestId("project-terminal:1:501"),
    ).toBeInTheDocument();

    act(() => {
      triggerExternalAction({ kind: "edit", configId: 501, token: 2 });
    });
    expect(
      await screen.findByRole("dialog", { name: "编辑终端「Dev」" }),
    ).toBeInTheDocument();

    act(() => {
      triggerExternalAction({ kind: "clear", token: 3 });
    });
    const clearCancelDialog = await screen.findByRole("dialog", {
      name: "清空终端",
    });
    expect(
      within(clearCancelDialog).getByRole("button", { name: "确认清空" })
        .className,
    ).toContain("text-destructive");
    await user.click(
      within(clearCancelDialog).getByRole("button", { name: "取消" }),
    );
    expect(clearMock).not.toHaveBeenCalled();

    clearMock.mockRejectedValueOnce(new Error("clear failed"));
    act(() => {
      triggerExternalAction({ kind: "clear", token: 4 });
    });
    await clickDialogBtn(user, "清空终端", "确认清空");
    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalled();
    });

    clearMock.mockResolvedValueOnce({ deletedConfigIds: [501] });
    act(() => {
      triggerExternalAction({ kind: "clear", token: 5 });
    });
    await clickDialogBtn(user, "清空终端", "确认清空");

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(
      screen.queryByTestId("project-terminal:1:501"),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新建终端" })).toHaveClass(
      "project-terminals-workspace__empty-create-button",
    );
    expect(toastSuccessMock).toHaveBeenCalledWith("已清空项目终端");
  });

  it("renders optional non-destructive onRemove before separator, disables when empty, and isolates single-project sidebar", async () => {
    const user = userEvent.setup();
    const handlers = {
      onAdd: vi.fn(),
      onReset: vi.fn(),
      onRemove: vi.fn(),
      onClear: vi.fn(),
    };
    const menuEl = (hasTerminals: boolean) => (
      <I18nProvider initialLocale="zh">
        <ProjectTerminalActionsMenu
          ariaLabel="项目终端更多操作"
          hasTerminals={hasTerminals}
          {...handlers}
        />
      </I18nProvider>
    );

    const { rerender, unmount } = render(menuEl(true));
    const trigger = screen.getByRole("button", { name: "项目终端更多操作" });
    await user.click(trigger);

    const menu = await screen.findByRole("menu");
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "添加终端",
      "重置终端",
      "移除终端",
      "清空终端",
    ]);
    const separator = within(menu).getByRole("separator");
    const removeItem = items[2]!;
    expect(removeItem).not.toHaveAttribute("data-variant", "destructive");
    expect(
      removeItem.compareDocumentPosition(separator) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await user.click(removeItem);
    expect(handlers.onRemove).toHaveBeenCalledTimes(1);

    rerender(menuEl(false));
    await user.click(trigger);
    const disabledRemove = await screen.findByRole("menuitem", {
      name: "移除终端",
    });
    expect(disabledRemove).toHaveAttribute("aria-disabled", "true");
    await user.click(disabledRemove);
    expect(handlers.onRemove).toHaveBeenCalledTimes(1);
    unmount();

    // 单项目模式侧栏保持 3 项，不渲染「移除终端」
    render(
      <I18nProvider initialLocale="zh">
        <ProjectTerminalsWorkspaceSidebar
          activeConfigId={null}
          activeSessionTerminalId={null}
          closingConfigId={null}
          creatingTerminal={false}
          projectPath="/tmp/redwhisk"
          sessionTerminals={[]}
          terminalCards={[makeCard(1, 1, "T1")]}
          terminalStatusMessage={null}
          onCreateTerminal={vi.fn()}
          onDeleteTerminal={vi.fn()}
          onEditTerminal={vi.fn()}
          onSelectProjectTerminal={vi.fn()}
          onSelectSessionTerminal={vi.fn()}
        />
      </I18nProvider>,
    );
    await user.click(screen.getByRole("button", { name: "项目终端更多操作" }));
    const sidebarMenu = await screen.findByRole("menu");
    const sidebarItems = within(sidebarMenu).getAllByRole("menuitem");
    expect(sidebarItems.map((item) => item.textContent)).toEqual([
      "添加终端",
      "重置终端",
      "清空终端",
    ]);
    expect(
      within(sidebarMenu).queryByRole("menuitem", { name: "移除终端" }),
    ).not.toBeInTheDocument();
  });
});
