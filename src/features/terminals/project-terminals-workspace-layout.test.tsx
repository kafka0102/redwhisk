import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { ProjectTerminalsActivity } from "./project-terminals-activity";
import {
  getDefaultProjectTerminalsActivityState,
  type ProjectSessionTerminalEntry,
} from "./project-terminals-activity-state";
import {
  createProjectTerminal,
  deleteProjectTerminalConfig,
  ensureProjectTerminals,
  listProjectTerminals,
  updateProjectTerminalConfig,
  type ListProjectTerminalsResult,
} from "./project-terminal-commands";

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
  createProjectTerminal: vi.fn(),
  deleteProjectTerminalConfig: vi.fn(),
  ensureProjectTerminals: vi.fn(),
  listProjectTerminals: vi.fn(),
  updateProjectTerminalConfig: vi.fn(),
}));

const createProjectTerminalMock = vi.mocked(createProjectTerminal);
const deleteProjectTerminalConfigMock = vi.mocked(deleteProjectTerminalConfig);
const ensureProjectTerminalsMock = vi.mocked(ensureProjectTerminals);
const listProjectTerminalsMock = vi.mocked(listProjectTerminals);
const updateProjectTerminalConfigMock = vi.mocked(updateProjectTerminalConfig);

function renderWorkspaceTerminals({
  initialSessionTerminals,
  omitSessionTerminals = false,
}: {
  initialSessionTerminals?: ReadonlyArray<ProjectSessionTerminalEntry>;
  omitSessionTerminals?: boolean;
}) {
  let setExternalSessionTerminals!: (
    next: ReadonlyArray<ProjectSessionTerminalEntry>,
  ) => void;

  function Harness() {
    const [state, setState] = useState(getDefaultProjectTerminalsActivityState);
    const [sessionTerminals, setSessionTerminals] = useState(
      initialSessionTerminals ?? [],
    );
    setExternalSessionTerminals = setSessionTerminals;

    return (
      <I18nProvider initialLocale="zh">
        <ProjectTerminalsActivity
          onStateChange={setState}
          projectId={1}
          projectName="RedWhisk"
          projectPath="/tmp/redwhisk"
          sessionTerminals={omitSessionTerminals ? undefined : sessionTerminals}
          state={state}
        />
      </I18nProvider>
    );
  }

  const utils = render(<Harness />);
  return {
    ...utils,
    updateSessionTerminals: (
      next: ReadonlyArray<ProjectSessionTerminalEntry>,
    ) => setExternalSessionTerminals(next),
  };
}

describe("ProjectTerminalsActivity workspace layout", () => {
  beforeEach(() => {
    createProjectTerminalMock.mockReset();
    deleteProjectTerminalConfigMock.mockReset();
    ensureProjectTerminalsMock.mockReset();
    listProjectTerminalsMock.mockReset();
    updateProjectTerminalConfigMock.mockReset();
  });

  it("defaults isVisible to true when omitted so mounted terminal stays active", async () => {
    listProjectTerminalsMock.mockResolvedValue({
      terminals: [
        {
          configId: 101,
          sessionId: -1,
          name: "API",
          workingDir: "/tmp/redwhisk",
          launchCommand: "pnpm dev",
        },
      ],
    });

    renderWorkspaceTerminals({ initialSessionTerminals: [] });

    const terminal = await screen.findByTestId("project-terminal:1:-1");
    expect(terminal).toHaveAttribute("data-active", "true");
  });

  it("keeps legacy layout (h2 heading and no dual collapsible sections) when sessionTerminals is omitted", async () => {
    listProjectTerminalsMock.mockResolvedValue({
      terminals: [
        {
          configId: 101,
          sessionId: -1,
          name: "API",
          workingDir: "/tmp/redwhisk",
          launchCommand: "pnpm dev",
        },
      ],
    });

    renderWorkspaceTerminals({ omitSessionTerminals: true });

    const heading = await screen.findByRole("heading", {
      level: 2,
      name: "终端",
    });
    expect(heading).toBeInTheDocument();
    expect(screen.queryByText(/Session 终端/)).not.toBeInTheDocument();
  });

  it("renders dual collapsible sections without legacy h2 or full-page empty state when sessionTerminals is provided (even empty)", async () => {
    listProjectTerminalsMock.mockResolvedValue({ terminals: [] });

    renderWorkspaceTerminals({ initialSessionTerminals: [] });

    expect(
      await screen.findByRole("button", { name: "项目终端 (0)" }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByRole("button", { name: "Session 终端 (0)" }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByRole("heading", { level: 2 })).not.toBeInTheDocument();
    expect(screen.getByText("暂无活跃 Session 终端")).toBeInTheDocument();

    // Session 终端分区标题行没有 + 按钮（仅项目终端分区标题行和右侧空占位有新建按钮）
    const sessionToggle = screen.getByRole("button", {
      name: "Session 终端 (0)",
    });
    expect(
      within(sessionToggle.parentElement!).queryByRole("button", {
        name: "新建终端",
      }),
    ).not.toBeInTheDocument();
  });

  it("supports collapsing both sections independently, creating, editing, and deleting project terminals", async () => {
    const user = userEvent.setup();
    listProjectTerminalsMock.mockResolvedValue({
      terminals: [
        {
          configId: 101,
          sessionId: -1,
          name: "API",
          workingDir: "/tmp/redwhisk/api",
          launchCommand: "pnpm dev",
        },
      ],
    });
    createProjectTerminalMock.mockResolvedValue({
      configId: 102,
      sessionId: -2,
      name: "Worker",
      workingDir: "/tmp/redwhisk/worker",
      launchCommand: "pnpm worker",
    });
    updateProjectTerminalConfigMock.mockResolvedValue({
      terminal: {
        configId: 101,
        sessionId: -1,
        name: "API Updated",
        workingDir: "/tmp/redwhisk/api-v2",
        launchCommand: "pnpm start",
      },
    });
    deleteProjectTerminalConfigMock.mockResolvedValue({
      configId: 102,
      sessionId: -2,
    });

    renderWorkspaceTerminals({
      initialSessionTerminals: [
        {
          projectId: 1,
          terminalSessionId: 501,
          label: "#430 · 终端 1",
          workingDir: "/tmp/worktree-430",
        },
      ],
    });

    const projectToggle = await screen.findByRole("button", {
      name: "项目终端 (1)",
    });
    const sessionToggle = screen.getByRole("button", {
      name: "Session 终端 (1)",
    });

    // 折叠与展开项目终端
    await user.click(projectToggle);
    expect(projectToggle).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.queryByRole("button", { name: "API" }),
    ).not.toBeInTheDocument();
    await user.click(projectToggle);
    expect(projectToggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "API" })).toBeInTheDocument();

    // 折叠与展开 Session 终端
    await user.click(sessionToggle);
    expect(sessionToggle).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.queryByRole("button", { name: "#430 · 终端 1" }),
    ).not.toBeInTheDocument();
    await user.click(sessionToggle);
    expect(sessionToggle).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByRole("button", { name: "#430 · 终端 1" }),
    ).toBeInTheDocument();

    // + 新建项目终端
    await user.click(
      within(projectToggle.parentElement!).getByRole("button", {
        name: "新建终端",
      }),
    );
    expect(await screen.findByRole("button", { name: "Worker" })).toBeTruthy();

    // 编辑铅笔弹窗持久化并更新卡片
    await user.click(screen.getByRole("button", { name: "编辑终端「API」" }));
    const dialog = screen.getByRole("dialog", { name: "编辑终端「API」" });
    const nameInput = within(dialog).getByLabelText("名称");
    await user.clear(nameInput);
    await user.type(nameInput, "API Updated");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(
      await screen.findByRole("button", { name: "API Updated" }),
    ).toBeInTheDocument();

    // × 删除项目终端
    await user.click(
      screen.getByRole("button", { name: "删除终端「Worker」" }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Worker" }),
      ).not.toBeInTheDocument();
    });
  });

  it("mounts selected session terminal lazily, keeps it alive when switching to project terminal, and falls back on removal", async () => {
    const user = userEvent.setup();
    listProjectTerminalsMock.mockResolvedValue({
      terminals: [
        {
          configId: 101,
          sessionId: -1,
          name: "API",
          workingDir: "/tmp/redwhisk/api",
          launchCommand: "pnpm dev",
        },
      ],
    });

    const { updateSessionTerminals } = renderWorkspaceTerminals({
      initialSessionTerminals: [
        {
          projectId: 1,
          terminalSessionId: 501,
          label: "#430 · 终端 1",
          workingDir: "/tmp/worktree-430",
        },
      ],
    });

    await screen.findByTestId("project-terminal:1:-1");
    // 首次选中前不挂载 Session 终端
    expect(
      screen.queryByTestId("project-terminal:1:501"),
    ).not.toBeInTheDocument();

    // 选中 Session 终端：挂载并激活
    await user.click(screen.getByRole("button", { name: "#430 · 终端 1" }));
    const sessionPane = await screen.findByTestId("project-terminal:1:501");
    expect(sessionPane).toHaveAttribute("data-active", "true");
    expect(sessionPane.parentElement).not.toHaveAttribute("hidden");
    expect(screen.getByTestId("project-terminal:1:-1")).toHaveAttribute(
      "data-active",
      "false",
    );
    expect(
      screen.getByTestId("project-terminal:1:-1").parentElement,
    ).toHaveAttribute("hidden");

    // 选回项目终端：清空 session 选择，且 501 保活隐藏不卸载
    await user.click(screen.getByRole("button", { name: "API" }));
    expect(screen.getByTestId("project-terminal:1:-1")).toHaveAttribute(
      "data-active",
      "true",
    );
    expect(screen.getByTestId("project-terminal:1:501")).toHaveAttribute(
      "data-active",
      "false",
    );
    expect(
      screen.getByTestId("project-terminal:1:501").parentElement,
    ).toHaveAttribute("hidden");

    // 再次选中 Session 终端，然后从列表移除 -> 自动回落到项目终端
    await user.click(screen.getByRole("button", { name: "#430 · 终端 1" }));
    expect(screen.getByTestId("project-terminal:1:501")).toHaveAttribute(
      "data-active",
      "true",
    );

    updateSessionTerminals([]);

    await waitFor(() => {
      expect(
        screen.queryByTestId("project-terminal:1:501"),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId("project-terminal:1:-1")).toHaveAttribute(
        "data-active",
        "true",
      );
      expect(screen.getByRole("button", { name: "API" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    });
  });

  it("silently refreshes terminal state on visibility return without ensureProjectTerminals, drops stale in-flight responses on hide/unmount, and falls back when pruned", async () => {
    listProjectTerminalsMock
      .mockResolvedValueOnce({
        terminals: [
          {
            configId: 101,
            sessionId: -1,
            name: "API",
            workingDir: "/tmp/redwhisk/api",
            launchCommand: "pnpm dev",
          },
        ],
        activeTemporarySessionIds: [501],
      })
      .mockResolvedValueOnce({
        terminals: [
          {
            configId: 101,
            sessionId: -1,
            name: "API",
            workingDir: "/tmp/redwhisk/api",
            launchCommand: "pnpm dev",
          },
        ],
        activeTemporarySessionIds: [],
      });

    const syncedPayloads: Array<{
      activeTemporarySessionIds: number[];
      candidateSessionTerminalIds: number[];
    }> = [];

    function VisibilityHarness() {
      const [state, setState] = useState(
        getDefaultProjectTerminalsActivityState,
      );
      const [isVisible, setIsVisible] = useState(true);
      const [sessionTerminals, setSessionTerminals] = useState<
        ProjectSessionTerminalEntry[]
      >([
        {
          projectId: 1,
          terminalSessionId: 501,
          label: "#430 · 终端 1",
          workingDir: "/tmp/wt-430",
        },
      ]);

      return (
        <I18nProvider initialLocale="zh">
          <button type="button" onClick={() => setIsVisible((prev) => !prev)}>
            toggle-visible
          </button>
          <ProjectTerminalsActivity
            isVisible={isVisible}
            onStateChange={setState}
            onSyncActiveSessionTerminalIds={(payload) => {
              syncedPayloads.push(payload);
              const activeSet = new Set(payload.activeTemporarySessionIds);
              const candidateSet = new Set(payload.candidateSessionTerminalIds);
              setSessionTerminals((prev) =>
                prev.filter(
                  (entry) =>
                    !candidateSet.has(entry.terminalSessionId) ||
                    activeSet.has(entry.terminalSessionId),
                ),
              );
            }}
            projectId={1}
            projectName="RedWhisk"
            projectPath="/tmp/redwhisk"
            sessionTerminals={sessionTerminals}
            state={state}
          />
        </I18nProvider>
      );
    }

    const user = userEvent.setup();
    render(<VisibilityHarness />);

    await screen.findByTestId("project-terminal:1:-1");
    await user.click(screen.getByRole("button", { name: "#430 · 终端 1" }));
    expect(await screen.findByTestId("project-terminal:1:501")).toHaveAttribute(
      "data-active",
      "true",
    );

    // 隐藏时停掉 active，切回时静默刷新且不闪 loading、不调 ensureProjectTerminals
    await user.click(screen.getByRole("button", { name: "toggle-visible" }));
    expect(screen.getByTestId("project-terminal:1:501")).toHaveAttribute(
      "data-active",
      "false",
    );

    await user.click(screen.getByRole("button", { name: "toggle-visible" }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    await waitFor(() => {
      expect(listProjectTerminalsMock).toHaveBeenCalledTimes(2);
      expect(
        screen.queryByTestId("project-terminal:1:501"),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId("project-terminal:1:-1")).toHaveAttribute(
        "data-active",
        "true",
      );
    });
    expect(ensureProjectTerminalsMock).not.toHaveBeenCalled();
    expect(syncedPayloads).toEqual([
      {
        activeTemporarySessionIds: [501],
        candidateSessionTerminalIds: [501],
      },
      {
        activeTemporarySessionIds: [],
        candidateSessionTerminalIds: [501],
      },
    ]);

    // 请求在途切走隐藏 -> 丢弃旧响应；再次切回可见 -> 重新拉取并交付最新结果
    let resolveStale!: (value: ListProjectTerminalsResult) => void;
    const stalePromise = new Promise<ListProjectTerminalsResult>((resolve) => {
      resolveStale = resolve;
    });
    listProjectTerminalsMock
      .mockReturnValueOnce(stalePromise)
      .mockResolvedValueOnce({
        terminals: [
          {
            configId: 101,
            sessionId: -1,
            name: "API Fresh",
            workingDir: "/tmp/redwhisk/api",
            launchCommand: "pnpm dev",
          },
        ],
        activeTemporarySessionIds: [],
      });

    await user.click(screen.getByRole("button", { name: "toggle-visible" }));
    await user.click(screen.getByRole("button", { name: "toggle-visible" }));
    await waitFor(() => {
      expect(listProjectTerminalsMock).toHaveBeenCalledTimes(3);
    });

    // 在途期间隐藏
    await user.click(screen.getByRole("button", { name: "toggle-visible" }));
    await act(async () => {
      resolveStale({
        terminals: [
          {
            configId: 101,
            sessionId: -1,
            name: "API Stale",
            workingDir: "/tmp/redwhisk/api",
            launchCommand: "pnpm dev",
          },
        ],
        activeTemporarySessionIds: [],
      });
      await Promise.resolve();
    });
    expect(
      screen.queryByRole("button", { name: "API Stale" }),
    ).not.toBeInTheDocument();
    expect(syncedPayloads).toHaveLength(2);

    // 切回可见后重新拉取并交付最新结果
    await user.click(screen.getByRole("button", { name: "toggle-visible" }));
    expect(
      await screen.findByRole("button", { name: "API Fresh" }),
    ).toBeInTheDocument();
    expect(listProjectTerminalsMock).toHaveBeenCalledTimes(4);
    expect(syncedPayloads).toHaveLength(3);
  });

  it("ignores in-flight refresh response after unmount", async () => {
    let resolveAfterUnmount!: (value: ListProjectTerminalsResult) => void;
    const afterUnmountPromise = new Promise<ListProjectTerminalsResult>(
      (resolve) => {
        resolveAfterUnmount = resolve;
      },
    );
    const onSync = vi.fn();

    listProjectTerminalsMock
      .mockResolvedValueOnce({ terminals: [], activeTemporarySessionIds: [] })
      .mockReturnValueOnce(afterUnmountPromise);

    function UnmountHarness() {
      const [state, setState] = useState(
        getDefaultProjectTerminalsActivityState,
      );
      const [isVisible, setIsVisible] = useState(true);
      return (
        <I18nProvider initialLocale="zh">
          <button type="button" onClick={() => setIsVisible((prev) => !prev)}>
            toggle-visible
          </button>
          <ProjectTerminalsActivity
            isVisible={isVisible}
            onStateChange={setState}
            onSyncActiveSessionTerminalIds={onSync}
            projectId={1}
            projectName="RedWhisk"
            projectPath="/tmp/redwhisk"
            sessionTerminals={[]}
            state={state}
          />
        </I18nProvider>
      );
    }

    const user = userEvent.setup();
    const { unmount } = render(<UnmountHarness />);
    await waitFor(() => {
      expect(listProjectTerminalsMock).toHaveBeenCalledTimes(1);
    });
    expect(onSync).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "toggle-visible" }));
    await user.click(screen.getByRole("button", { name: "toggle-visible" }));
    await waitFor(() => {
      expect(listProjectTerminalsMock).toHaveBeenCalledTimes(2);
    });

    unmount();
    await act(async () => {
      resolveAfterUnmount({
        terminals: [],
        activeTemporarySessionIds: [],
      });
      await Promise.resolve();
    });
    expect(onSync).toHaveBeenCalledTimes(1);
  });
});
