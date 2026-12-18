import { Profiler } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  resetMockWindowFocus,
  setMockWindowFocused,
  useMockWindowFocus,
} from "../../test/window-focus-mock";

import "../../shared/styles/terminals.css";
import { ProjectTerminalStatusBar } from "./project-terminal-status-bar";
import {
  deleteProjectTerminalShortcutCommand,
  listProjectTerminalShortcutCommands,
  readProjectTerminalCwd,
  saveProjectTerminalShortcutCommand,
  writeProjectTerminal,
} from "./project-terminal-commands";
import { clearProjectTerminalShortcutCommandCacheForTests } from "./project-terminal-shortcut-command-cache";

vi.mock("../../shared/window/use-window-focus", () => ({
  useWindowFocus: useMockWindowFocus,
}));

vi.mock("./project-terminal-commands", () => ({
  deleteProjectTerminalShortcutCommand: vi.fn(),
  listProjectTerminalShortcutCommands: vi.fn(),
  readProjectTerminalCwd: vi.fn(),
  saveProjectTerminalShortcutCommand: vi.fn(),
  writeProjectTerminal: vi.fn(),
}));

vi.mock("./terminal-shortcut-commands-dialog", () => ({
  TerminalShortcutCommandsDialog: ({
    commands,
    onClose,
    onSave,
    onDelete,
  }: {
    commands: Array<{ id: number; command: string }>;
    onClose: () => void;
    onSave?: (input: {
      id?: number;
      command: string;
      sortOrder: number;
    }) => Promise<void>;
    onDelete?: (id: number) => Promise<void>;
  }) => (
    <div data-testid="shortcut-commands-dialog">
      <span data-testid="dialog-command-count">{commands.length}</span>
      <button type="button" onClick={onClose}>
        close dialog
      </button>
      <button
        type="button"
        onClick={() => {
          void onSave?.({
            command: "pnpm test",
            sortOrder: commands.length,
          });
        }}
      >
        save shortcut command
      </button>
      <button
        type="button"
        onClick={() => {
          const commandId = commands[0]?.id;
          if (commandId !== undefined) {
            void onDelete?.(commandId);
          }
        }}
      >
        delete shortcut command
      </button>
    </div>
  ),
}));

const listCommandsMock = vi.mocked(listProjectTerminalShortcutCommands);
const readCwdMock = vi.mocked(readProjectTerminalCwd);
const writeProjectTerminalMock = vi.mocked(writeProjectTerminal);
const saveCommandMock = vi.mocked(saveProjectTerminalShortcutCommand);
const deleteCommandMock = vi.mocked(deleteProjectTerminalShortcutCommand);

function setVisibility(visible: boolean) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (visible ? "visible" : "hidden"),
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("ProjectTerminalStatusBar", () => {
  beforeEach(() => {
    clearProjectTerminalShortcutCommandCacheForTests();
    resetMockWindowFocus(true);
    setVisibility(true);
    listCommandsMock.mockReset();
    readCwdMock.mockReset();
    writeProjectTerminalMock.mockReset();
    saveCommandMock.mockReset();
    deleteCommandMock.mockReset();
  });

  afterEach(() => {
    resetMockWindowFocus(true);
    setVisibility(true);
  });

  it("loads shortcut commands and current cwd on mount", async () => {
    listCommandsMock.mockResolvedValue({
      commands: [
        { id: 1, projectId: 1, command: "git status", sortOrder: 0 },
        { id: 2, projectId: 1, command: "git diff", sortOrder: 1 },
      ],
    });
    readCwdMock.mockResolvedValue({
      sessionId: 10,
      cwd: "/Users/test/project",
    });

    render(<ProjectTerminalStatusBar projectId={1} sessionId={10} />);

    await waitFor(() => {
      expect(listCommandsMock).toHaveBeenCalledWith({ projectId: 1 });
    });
    await waitFor(() => {
      expect(readCwdMock).toHaveBeenCalledWith({ projectId: 1, sessionId: 10 });
    });

    // 路径以 ~ 缩写显示。
    await waitFor(() => {
      expect(screen.getByText("~/project")).toBeInTheDocument();
    });
  });

  it("runs a command by writing it to the terminal when clicked in the menu", async () => {
    listCommandsMock.mockResolvedValue({
      commands: [{ id: 1, projectId: 1, command: "git status", sortOrder: 0 }],
    });
    readCwdMock.mockResolvedValue({ sessionId: 10, cwd: null });
    writeProjectTerminalMock.mockResolvedValue(undefined);

    const user = userEvent.setup();
    render(<ProjectTerminalStatusBar projectId={1} sessionId={10} />);

    const trigger = await screen.findByRole("button", {
      name: "Quick commands",
    });
    await user.click(trigger);

    const commandItem = await screen.findByText("git status");
    await user.click(commandItem);

    await waitFor(() => {
      expect(writeProjectTerminalMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 10,
        data: "git status",
      });
    });
  });

  it("moves focus to the terminal after inserting a shortcut command", async () => {
    listCommandsMock.mockResolvedValue({
      commands: [{ id: 1, projectId: 1, command: "git status", sortOrder: 0 }],
    });
    readCwdMock.mockResolvedValue({ sessionId: 10, cwd: null });
    writeProjectTerminalMock.mockResolvedValue(undefined);

    const terminalFocusTarget = document.createElement("textarea");
    terminalFocusTarget.setAttribute("data-testid", "terminal-focus-target");
    document.body.appendChild(terminalFocusTarget);
    const focusTerminal = vi.fn(() => {
      terminalFocusTarget.focus();
    });

    const user = userEvent.setup();
    try {
      render(
        <ProjectTerminalStatusBar
          projectId={1}
          sessionId={10}
          focusTerminal={focusTerminal}
        />,
      );

      const trigger = await screen.findByRole("button", {
        name: "Quick commands",
      });
      await user.click(trigger);

      const commandItem = await screen.findByText("git status");
      await user.click(commandItem);

      await waitFor(() => {
        expect(writeProjectTerminalMock).toHaveBeenCalledWith({
          projectId: 1,
          sessionId: 10,
          data: "git status",
        });
      });

      await waitFor(() => {
        expect(focusTerminal).toHaveBeenCalledTimes(1);
        expect(document.activeElement).toBe(terminalFocusTarget);
      });
    } finally {
      terminalFocusTarget.remove();
    }
  });

  it("opens the manage dialog when clicking the manage entry", async () => {
    listCommandsMock.mockResolvedValue({ commands: [] });
    readCwdMock.mockResolvedValue({ sessionId: 10, cwd: null });

    const user = userEvent.setup();
    render(<ProjectTerminalStatusBar projectId={1} sessionId={10} />);

    const trigger = await screen.findByRole("button", {
      name: "Quick commands",
    });
    await user.click(trigger);

    const manageItem = await screen.findByText("Manage quick commands");
    await user.click(manageItem);

    await waitFor(() => {
      expect(
        screen.getByTestId("shortcut-commands-dialog"),
      ).toBeInTheDocument();
    });
  });

  it("shows empty hint when there are no shortcut commands", async () => {
    listCommandsMock.mockResolvedValue({ commands: [] });
    readCwdMock.mockResolvedValue({ sessionId: 10, cwd: null });

    const user = userEvent.setup();
    render(<ProjectTerminalStatusBar projectId={1} sessionId={10} />);

    const trigger = await screen.findByRole("button", {
      name: "Quick commands",
    });
    await user.click(trigger);

    expect(
      await screen.findByRole("menuitem", { name: "No quick commands yet." }),
    ).toBeInTheDocument();
  });

  it("uses a 400px min-width for the shortcut commands menu", async () => {
    listCommandsMock.mockResolvedValue({
      commands: [{ id: 1, projectId: 1, command: "git status", sortOrder: 0 }],
    });
    readCwdMock.mockResolvedValue({ sessionId: 10, cwd: null });

    const user = userEvent.setup();
    render(<ProjectTerminalStatusBar projectId={1} sessionId={10} />);

    const trigger = await screen.findByRole("button", {
      name: "Quick commands",
    });
    await user.click(trigger);

    const menu = await screen.findByText("git status");
    const menuRoot = menu.closest(".project-terminal-status-bar__menu");
    expect(menuRoot).toBeTruthy();
    expect(window.getComputedStyle(menuRoot!).minWidth).toBe("400px");
  });

  it("caps shortcut menu height and keeps manage item sticky", async () => {
    listCommandsMock.mockResolvedValue({
      commands: Array.from({ length: 12 }, (_, index) => ({
        id: index + 1,
        projectId: 1,
        command: `cmd-${index + 1}`,
        sortOrder: index,
      })),
    });
    readCwdMock.mockResolvedValue({ sessionId: 10, cwd: null });

    const user = userEvent.setup();
    render(<ProjectTerminalStatusBar projectId={1} sessionId={10} />);

    const trigger = await screen.findByRole("button", {
      name: "Quick commands",
    });
    await user.click(trigger);

    const manageItem = await screen.findByRole("menuitem", {
      name: /Manage quick commands/i,
    });
    expect(manageItem).toHaveClass("project-terminal-status-bar__menu-manage");

    const menuRoot = manageItem.closest(".project-terminal-status-bar__menu");
    expect(menuRoot).toBeTruthy();

    const menuStyle = window.getComputedStyle(menuRoot!);
    expect(menuStyle.maxHeight).toMatch(/min\(500px/);
    expect(menuStyle.overflowY).toBe("auto");

    const manageStyle = window.getComputedStyle(manageItem);
    expect(manageStyle.position).toBe("sticky");
    expect(manageStyle.top).toBe("0px");
  });

  it("shows another open terminal the edited shortcut commands without refetching an unchanged menu", async () => {
    const commands = [
      { id: 1, projectId: 1, command: "git status", sortOrder: 0 },
    ];
    listCommandsMock.mockImplementation(async () => ({
      commands: commands.map((command) => ({ ...command })),
    }));
    readCwdMock.mockResolvedValue({ sessionId: 10, cwd: null });
    saveCommandMock.mockImplementation(async (input) => {
      const saved = {
        id: input.id ?? 2,
        projectId: input.projectId,
        command: input.command,
        sortOrder: input.sortOrder,
      };
      const existingIndex = commands.findIndex(
        (command) => command.id === saved.id,
      );
      if (existingIndex >= 0) {
        commands[existingIndex] = saved;
      } else {
        commands.push(saved);
      }
      return saved;
    });

    const user = userEvent.setup();
    render(
      <>
        <ProjectTerminalStatusBar projectId={1} sessionId={10} />
        <ProjectTerminalStatusBar projectId={1} sessionId={11} />
      </>,
    );

    await waitFor(() => {
      expect(listCommandsMock).toHaveBeenCalledTimes(2);
    });

    const triggers = screen.getAllByRole("button", { name: "Quick commands" });
    await user.click(triggers[1]);
    expect(
      await screen.findByRole("menuitem", { name: "git status" }),
    ).toBeInTheDocument();
    expect(listCommandsMock).toHaveBeenCalledTimes(2);

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(
        screen.queryByRole("menuitem", { name: "git status" }),
      ).not.toBeInTheDocument();
    });
    await user.click(triggers[1]);
    expect(
      await screen.findByRole("menuitem", { name: "git status" }),
    ).toBeInTheDocument();
    expect(listCommandsMock).toHaveBeenCalledTimes(2);
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(
        screen.queryByRole("menuitem", { name: "git status" }),
      ).not.toBeInTheDocument();
    });

    await user.click(triggers[0]);
    await user.click(await screen.findByText("Manage quick commands"));
    await user.click(
      await screen.findByRole("button", { name: "save shortcut command" }),
    );
    await waitFor(() => {
      expect(saveCommandMock).toHaveBeenCalledWith({
        projectId: 1,
        command: "pnpm test",
        sortOrder: 1,
      });
    });
    await waitFor(() => {
      expect(listCommandsMock.mock.calls.length).toBeGreaterThanOrEqual(3);
    });

    await user.click(triggers[1]);
    expect(
      await screen.findByRole("menuitem", { name: "pnpm test" }),
    ).toBeInTheDocument();

    const callsAfterChangedMenuOpen = listCommandsMock.mock.calls.length;
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(
        screen.queryByRole("menuitem", { name: "pnpm test" }),
      ).not.toBeInTheDocument();
    });
    await user.click(triggers[1]);
    expect(
      await screen.findByRole("menuitem", { name: "pnpm test" }),
    ).toBeInTheDocument();
    expect(listCommandsMock).toHaveBeenCalledTimes(callsAfterChangedMenuOpen);
  });

  it("drops a shortcut command from another open terminal after it is deleted", async () => {
    const commands = [
      { id: 1, projectId: 1, command: "git status", sortOrder: 0 },
      { id: 2, projectId: 1, command: "git diff", sortOrder: 1 },
    ];
    listCommandsMock.mockImplementation(async () => ({
      commands: commands.map((command) => ({ ...command })),
    }));
    readCwdMock.mockResolvedValue({ sessionId: 10, cwd: null });
    deleteCommandMock.mockImplementation(async ({ id }) => {
      const nextCommands = commands.filter((command) => command.id !== id);
      commands.splice(0, commands.length, ...nextCommands);
    });

    const user = userEvent.setup();
    render(
      <>
        <ProjectTerminalStatusBar projectId={1} sessionId={10} />
        <ProjectTerminalStatusBar projectId={1} sessionId={11} />
      </>,
    );

    await waitFor(() => {
      expect(listCommandsMock).toHaveBeenCalledTimes(2);
    });

    const triggers = screen.getAllByRole("button", { name: "Quick commands" });
    await user.click(triggers[0]);
    await user.click(await screen.findByText("Manage quick commands"));
    await user.click(
      await screen.findByRole("button", { name: "delete shortcut command" }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("dialog-command-count")).toHaveTextContent("1");
    });
    const callsAfterDelete = listCommandsMock.mock.calls.length;

    await user.click(triggers[1]);
    expect(
      await screen.findByRole("menuitem", { name: "git diff" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "git status" }),
    ).not.toBeInTheDocument();
    expect(listCommandsMock).toHaveBeenCalledTimes(callsAfterDelete);

    await user.keyboard("{Escape}");
    await user.click(triggers[1]);
    expect(
      await screen.findByRole("menuitem", { name: "git diff" }),
    ).toBeInTheDocument();
    expect(listCommandsMock).toHaveBeenCalledTimes(callsAfterDelete);
  });

  it("keeps another project's shortcut menu unchanged", async () => {
    const commandsByProject = new Map<
      number,
      Array<{
        id: number;
        projectId: number;
        command: string;
        sortOrder: number;
      }>
    >([
      [1, [{ id: 1, projectId: 1, command: "git status", sortOrder: 0 }]],
      [2, [{ id: 3, projectId: 2, command: "pwd", sortOrder: 0 }]],
    ]);
    listCommandsMock.mockImplementation(async ({ projectId }) => ({
      commands: (commandsByProject.get(projectId) ?? []).map((command) => ({
        ...command,
      })),
    }));
    readCwdMock.mockResolvedValue({ sessionId: 10, cwd: null });
    saveCommandMock.mockImplementation(async (input) => {
      const saved = {
        id: 2,
        projectId: input.projectId,
        command: input.command,
        sortOrder: input.sortOrder,
      };
      const current = commandsByProject.get(input.projectId) ?? [];
      commandsByProject.set(input.projectId, [...current, saved]);
      return saved;
    });

    const user = userEvent.setup();
    render(
      <>
        <ProjectTerminalStatusBar projectId={1} sessionId={10} />
        <ProjectTerminalStatusBar projectId={2} sessionId={20} />
      </>,
    );

    await waitFor(() => {
      expect(listCommandsMock).toHaveBeenCalledTimes(2);
    });

    const triggers = screen.getAllByRole("button", { name: "Quick commands" });
    await user.click(triggers[0]);
    await user.click(await screen.findByText("Manage quick commands"));
    await user.click(
      await screen.findByRole("button", { name: "save shortcut command" }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("dialog-command-count")).toHaveTextContent("2");
    });
    const callsAfterEdit = listCommandsMock.mock.calls.length;

    await user.click(triggers[1]);
    expect(
      await screen.findByRole("menuitem", { name: "pwd" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "pnpm test" }),
    ).not.toBeInTheDocument();
    expect(listCommandsMock).toHaveBeenCalledTimes(callsAfterEdit);
  });

  it("ignores a slower shortcut command response that finishes after an edit", async () => {
    const staleResolvers: Array<
      (value: {
        commands: Array<{
          id: number;
          projectId: number;
          command: string;
          sortOrder: number;
        }>;
      }) => void
    > = [];
    let callCount = 0;
    listCommandsMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          callCount += 1;
          if (callCount <= 2) {
            staleResolvers.push(resolve);
            return;
          }
          resolve({
            commands: [
              { id: 2, projectId: 1, command: "pnpm test", sortOrder: 0 },
            ],
          });
        }),
    );
    readCwdMock.mockResolvedValue({ sessionId: 10, cwd: null });
    saveCommandMock.mockResolvedValue({
      id: 2,
      projectId: 1,
      command: "pnpm test",
      sortOrder: 1,
    });

    const user = userEvent.setup();
    render(
      <>
        <ProjectTerminalStatusBar projectId={1} sessionId={10} />
        <ProjectTerminalStatusBar projectId={1} sessionId={11} />
      </>,
    );

    await waitFor(() => {
      expect(staleResolvers).toHaveLength(2);
    });

    const triggers = screen.getAllByRole("button", { name: "Quick commands" });
    await user.click(triggers[0]);
    await user.click(await screen.findByText("Manage quick commands"));
    await user.click(
      await screen.findByRole("button", { name: "save shortcut command" }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("dialog-command-count")).toHaveTextContent("1");
    });

    await act(async () => {
      for (const resolveStale of staleResolvers) {
        resolveStale({
          commands: [
            { id: 1, projectId: 1, command: "git status", sortOrder: 0 },
          ],
        });
      }
    });

    expect(screen.getByTestId("dialog-command-count")).toHaveTextContent("1");
    const callsAfterEdit = listCommandsMock.mock.calls.length;
    await user.click(triggers[1]);
    expect(
      await screen.findByRole("menuitem", { name: "pnpm test" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "git status" }),
    ).not.toBeInTheDocument();
    expect(listCommandsMock).toHaveBeenCalledTimes(callsAfterEdit);
  });

  it("surfaces refreshCommands error when isActive toggles false while pending and returns to true", async () => {
    let rejectCommands!: (error: Error) => void;
    listCommandsMock.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectCommands = reject;
        }),
    );
    readCwdMock.mockResolvedValue({ sessionId: 10, cwd: null });

    const { rerender } = render(
      <ProjectTerminalStatusBar projectId={1} sessionId={10} isActive={true} />,
    );

    await waitFor(() => {
      expect(listCommandsMock).toHaveBeenCalledTimes(1);
    });

    rerender(
      <ProjectTerminalStatusBar
        projectId={1}
        sessionId={10}
        isActive={false}
      />,
    );

    await act(async () => {
      rejectCommands(new Error("Refresh commands failed"));
      await Promise.resolve();
      await Promise.resolve();
    });

    rerender(
      <ProjectTerminalStatusBar projectId={1} sessionId={10} isActive={true} />,
    );

    expect(
      await screen.findByText("Refresh commands failed"),
    ).toBeInTheDocument();
  });

  describe("cwd polling focus, visibility, and in-flight gating", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      listCommandsMock.mockResolvedValue({ commands: [] });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("pauses 2s cwd polling when the window loses focus and resumes immediately on focus", async () => {
      readCwdMock.mockResolvedValue({
        sessionId: 10,
        cwd: "/Users/test/project",
      });

      render(
        <ProjectTerminalStatusBar
          projectId={1}
          sessionId={10}
          isActive={true}
        />,
      );
      await flushMicrotasks();
      expect(readCwdMock).toHaveBeenCalledTimes(1);

      readCwdMock.mockClear();
      act(() => {
        setMockWindowFocused(false);
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });
      await flushMicrotasks();
      expect(readCwdMock).not.toHaveBeenCalled();

      act(() => {
        setMockWindowFocused(true);
      });
      await flushMicrotasks();
      expect(readCwdMock).toHaveBeenCalledTimes(1);
    });

    it("pauses 2s cwd polling when document visibility is hidden and resumes immediately on visible", async () => {
      readCwdMock.mockResolvedValue({
        sessionId: 10,
        cwd: "/Users/test/project",
      });

      render(
        <ProjectTerminalStatusBar
          projectId={1}
          sessionId={10}
          isActive={true}
        />,
      );
      await flushMicrotasks();
      expect(readCwdMock).toHaveBeenCalledTimes(1);

      readCwdMock.mockClear();
      act(() => {
        setVisibility(false);
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });
      await flushMicrotasks();
      expect(readCwdMock).not.toHaveBeenCalled();

      act(() => {
        setVisibility(true);
      });
      await flushMicrotasks();
      expect(readCwdMock).toHaveBeenCalledTimes(1);
    });

    it("skips overlapping 2s cwd polling ticks while a request is still in flight", async () => {
      let resolvePending:
        | ((value: { sessionId: number; cwd: string | null }) => void)
        | undefined;
      readCwdMock.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePending = resolve;
          }),
      );

      render(
        <ProjectTerminalStatusBar
          projectId={1}
          sessionId={10}
          isActive={true}
        />,
      );
      await flushMicrotasks();
      expect(readCwdMock).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });
      await flushMicrotasks();
      expect(readCwdMock).toHaveBeenCalledTimes(1);

      readCwdMock.mockResolvedValue({
        sessionId: 10,
        cwd: "/Users/test/next",
      });
      await act(async () => {
        resolvePending?.({ sessionId: 10, cwd: "/Users/test/initial" });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(screen.getByText("~/initial")).toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      await flushMicrotasks();
      expect(readCwdMock).toHaveBeenCalledTimes(2);
      expect(screen.getByText("~/next")).toBeInTheDocument();
    });

    it("pauses 2s cwd polling when isActive is false and refreshes immediately when returning active", async () => {
      readCwdMock.mockResolvedValue({
        sessionId: 10,
        cwd: "/Users/test/project",
      });

      const { rerender } = render(
        <ProjectTerminalStatusBar
          projectId={1}
          sessionId={10}
          isActive={true}
        />,
      );
      await flushMicrotasks();
      expect(readCwdMock).toHaveBeenCalledTimes(1);

      readCwdMock.mockClear();
      rerender(
        <ProjectTerminalStatusBar
          projectId={1}
          sessionId={10}
          isActive={false}
        />,
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });
      await flushMicrotasks();
      expect(readCwdMock).not.toHaveBeenCalled();

      rerender(
        <ProjectTerminalStatusBar
          projectId={1}
          sessionId={10}
          isActive={true}
        />,
      );
      await flushMicrotasks();
      expect(readCwdMock).toHaveBeenCalledTimes(1);
    });

    it("skips extra re-render when polled cwd stays identical and keeps previous cwd on read error", async () => {
      readCwdMock.mockResolvedValue({
        sessionId: 10,
        cwd: "/Users/test/same",
      });
      const onRender = vi.fn();

      render(
        <Profiler id="status-bar" onRender={onRender}>
          <ProjectTerminalStatusBar projectId={1} sessionId={10} />
        </Profiler>,
      );
      // 先推进 2s 让初次 setTimeout(refreshCommands, 0) 与首轮 pollCwd 均已收敛。
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      await flushMicrotasks();
      expect(screen.getByText("~/same")).toBeInTheDocument();
      const rendersAfterStable = onRender.mock.calls.length;
      const callsBeforeSameCwdPoll = readCwdMock.mock.calls.length;

      // 下一 2s 轮询返回相同 cwd，不应触发额外的组件重渲染。
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      await flushMicrotasks();
      expect(readCwdMock).toHaveBeenCalledTimes(callsBeforeSameCwdPoll + 1);
      expect(onRender).toHaveBeenCalledTimes(rendersAfterStable);

      // 查询失败保持上次路径不闪烁清空。
      readCwdMock.mockRejectedValueOnce(new Error("pty closed"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      await flushMicrotasks();
      expect(screen.getByText("~/same")).toBeInTheDocument();
    });

    it("discards stale cwd responses after switching projectId or sessionId and handles unmount", async () => {
      let resolveFirst:
        | ((value: { sessionId: number; cwd: string | null }) => void)
        | undefined;
      let resolveSecond:
        | ((value: { sessionId: number; cwd: string | null }) => void)
        | undefined;
      readCwdMock
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveFirst = resolve;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveSecond = resolve;
            }),
        );

      const { rerender, unmount } = render(
        <ProjectTerminalStatusBar projectId={1} sessionId={10} />,
      );
      await flushMicrotasks();

      // 切换 projectId 后，旧项目的迟到响应不得覆盖新项目路径。
      rerender(<ProjectTerminalStatusBar projectId={2} sessionId={10} />);
      await flushMicrotasks();

      await act(async () => {
        resolveFirst?.({ sessionId: 10, cwd: "/Users/test/project-1" });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(screen.queryByText("~/project-1")).not.toBeInTheDocument();

      // 切换 sessionId 后，旧 session 的迟到响应不得覆盖新 session 路径。
      readCwdMock.mockResolvedValueOnce({
        sessionId: 11,
        cwd: "/Users/test/session-11",
      });
      rerender(<ProjectTerminalStatusBar projectId={2} sessionId={11} />);
      await flushMicrotasks();
      expect(screen.getByText("~/session-11")).toBeInTheDocument();

      await act(async () => {
        resolveSecond?.({ sessionId: 10, cwd: "/Users/test/project-2-old" });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(screen.getByText("~/session-11")).toBeInTheDocument();
      expect(screen.queryByText("~/project-2-old")).not.toBeInTheDocument();

      // 卸载期间有请求在途时结算不报错。
      let resolveOnUnmount:
        | ((value: { sessionId: number; cwd: string | null }) => void)
        | undefined;
      readCwdMock.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOnUnmount = resolve;
          }),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      unmount();
      await act(async () => {
        resolveOnUnmount?.({ sessionId: 11, cwd: "/Users/test/after-unmount" });
        await Promise.resolve();
      });
    });
  });
});
