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

  it("defaults to workspace dual collapsible sidebar when sessionTerminals is omitted", async () => {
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

    const { container } = renderWorkspaceTerminals({
      omitSessionTerminals: true,
    });

    expect(
      await screen.findByRole("button", { name: "项目终端 (1)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Session 终端 (0)" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { level: 2, name: "终端" }),
    ).not.toBeInTheDocument();
    expect(
      container.querySelector(".project-terminals-sidebar--workspace"),
    ).not.toBeNull();
    expect(container.querySelector(".project-terminals-card-list")).toBeNull();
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

    // Session 终端分区标题行没有更多菜单或新建按钮
    const sessionToggle = screen.getByRole("button", {
      name: "Session 终端 (0)",
    });
    expect(
      within(sessionToggle.parentElement!).queryByRole("button", {
        name: "项目终端更多操作",
      }),
    ).not.toBeInTheDocument();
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

    // ... 更多操作菜单新建项目终端
    await user.click(
      within(projectToggle.parentElement!).getByRole("button", {
        name: "项目终端更多操作",
      }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "添加终端" }));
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

  it("falls back to empty display path when both workingDir and projectPath are omitted", async () => {
    listProjectTerminalsMock.mockResolvedValue({
      terminals: [
        {
          configId: 101,
          sessionId: -1,
          name: "Fallback Term",
          workingDir: "",
          launchCommand: "/bin/zsh",
        },
      ],
    });

    function NoProjectPathHarness() {
      const [state, setState] = useState(
        getDefaultProjectTerminalsActivityState,
      );
      return (
        <I18nProvider initialLocale="zh">
          <ProjectTerminalsActivity
            onStateChange={setState}
            projectId={1}
            projectName="RedWhisk"
            sessionTerminals={[]}
            state={state}
          />
        </I18nProvider>
      );
    }

    const { container } = render(<NoProjectPathHarness />);
    expect(
      await screen.findByRole("button", { name: "Fallback Term" }),
    ).toBeInTheDocument();
    expect(
      container.querySelector(".project-terminals-card__meta"),
    ).toHaveTextContent("");
  });

  it("applies --open class on expanded collapse panels and renders two-line ProjectTerminalCard without left icons or session actions", async () => {
    const user = userEvent.setup();
    listProjectTerminalsMock.mockResolvedValue({
      terminals: [
        {
          configId: 101,
          sessionId: -1,
          name: "API",
          workingDir: "/Users/yujianjia/workspace/redwhisk/api",
          launchCommand: "pnpm dev",
        },
      ],
    });

    renderWorkspaceTerminals({
      initialSessionTerminals: [
        {
          projectId: 1,
          terminalSessionId: 501,
          label: "#430 · 终端 1",
          workingDir: "/Users/yujianjia/workspace/redwhisk-wt",
        },
      ],
    });

    const projectToggle = await screen.findByRole("button", {
      name: "项目终端 (1)",
    });
    const sessionToggle = screen.getByRole("button", {
      name: "Session 终端 (1)",
    });

    const projectSection = projectToggle.closest(
      ".project-terminals-collapse-section",
    );
    const sessionSection = sessionToggle.closest(
      ".project-terminals-collapse-section",
    );
    expect(projectSection).toHaveClass(
      "project-terminals-collapse-section--open",
    );
    expect(sessionSection).toHaveClass(
      "project-terminals-collapse-section--open",
    );

    const projectCard = screen.getByRole("button", { name: "API" });
    const sessionCard = screen.getByRole("button", { name: "#430 · 终端 1" });
    expect(projectCard.querySelector("svg")).toBeNull();
    expect(sessionCard.querySelector("svg")).toBeNull();
    expect(
      within(projectSection as HTMLElement).getByText(
        "~/workspace/redwhisk/api",
      ),
    ).toBeInTheDocument();
    expect(
      within(sessionSection as HTMLElement).getByText(
        "~/workspace/redwhisk-wt",
      ),
    ).toBeInTheDocument();
    expect(
      within(
        sessionCard.closest(".project-terminals-card-shell") as HTMLElement,
      ).queryByRole("button", { name: /编辑终端|删除终端/ }),
    ).toBeNull();

    await user.click(projectToggle);
    expect(projectSection).not.toHaveClass(
      "project-terminals-collapse-section--open",
    );
    await user.click(sessionToggle);
    expect(sessionSection).not.toHaveClass(
      "project-terminals-collapse-section--open",
    );
  });

  it("hides sidebar and splitter when hideSidebar is true while executing externalTerminalAction create, edit, and delete", async () => {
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
        name: "API Renamed",
        workingDir: "/tmp/redwhisk/api",
        launchCommand: "pnpm dev",
      },
    });
    deleteProjectTerminalConfigMock.mockResolvedValue({
      configId: 102,
      sessionId: -2,
    });

    type Action =
      | { kind: "create"; token: number }
      | { kind: "edit" | "delete"; configId: number; token: number }
      | null;

    let triggerAction!: (action: Action) => void;

    function NoSidebarHarness() {
      const [state, setState] = useState(
        getDefaultProjectTerminalsActivityState,
      );
      const [externalAction, setExternalAction] = useState<Action>({
        kind: "create",
        token: 1,
      });
      triggerAction = setExternalAction;

      return (
        <I18nProvider initialLocale="zh">
          <ProjectTerminalsActivity
            hideSidebar={true}
            externalTerminalAction={externalAction}
            onStateChange={setState}
            projectId={1}
            projectName="RedWhisk"
            projectPath="/tmp/redwhisk"
            state={state}
          />
        </I18nProvider>
      );
    }

    const { container } = render(<NoSidebarHarness />);

    expect(await screen.findByTestId("project-terminal:1:-2")).toHaveAttribute(
      "data-active",
      "true",
    );
    expect(createProjectTerminalMock).toHaveBeenCalledWith({ projectId: 1 });

    const surface = container.querySelector(".activity-surface--terminals");
    expect(surface).toHaveClass("activity-surface--terminals--no-sidebar");
    expect(container.querySelector(".project-terminals-sidebar")).toBeNull();
    expect(container.querySelector(".project-terminals-splitter")).toBeNull();

    // 外部触发 edit
    act(() => {
      triggerAction({ kind: "edit", configId: 101, token: 2 });
    });
    const dialog = await screen.findByRole("dialog", {
      name: "编辑终端「API」",
    });
    const nameInput = within(dialog).getByLabelText("名称");
    await user.clear(nameInput);
    await user.type(nameInput, "API Renamed");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(updateProjectTerminalConfigMock).toHaveBeenCalled();

    // 外部在已挂载态触发 create（token=3）
    createProjectTerminalMock.mockResolvedValueOnce({
      configId: 103,
      sessionId: -3,
      name: "Queue",
      workingDir: "/tmp/redwhisk/queue",
      launchCommand: "pnpm queue",
    });
    act(() => {
      triggerAction({ kind: "create", token: 3 });
    });
    expect(await screen.findByTestId("project-terminal:1:-3")).toHaveAttribute(
      "data-active",
      "true",
    );

    // 重复相同 token 不应再次触发 create
    act(() => {
      triggerAction({ kind: "create", token: 3 });
    });
    await act(async () => {
      await new Promise((resolve) => {
        window.setTimeout(resolve, 20);
      });
    });
    expect(createProjectTerminalMock).toHaveBeenCalledTimes(2);

    // 外部触发不存在 configId 的 edit 应安全忽略
    act(() => {
      triggerAction({ kind: "edit", configId: 99999, token: 4 });
    });
    await act(async () => {
      await new Promise((resolve) => {
        window.setTimeout(resolve, 20);
      });
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // 打开 101 的编辑弹窗时删除不同终端 102：保持 101 弹窗打开
    act(() => {
      triggerAction({ kind: "edit", configId: 101, token: 5 });
    });
    expect(
      await screen.findByRole("dialog", { name: "编辑终端「API Renamed」" }),
    ).toBeInTheDocument();

    act(() => {
      triggerAction({ kind: "delete", configId: 102, token: 6 });
    });
    await waitFor(() => {
      expect(
        screen.queryByTestId("project-terminal:1:-2"),
      ).not.toBeInTheDocument();
    });
    expect(deleteProjectTerminalConfigMock).toHaveBeenCalledWith({
      projectId: 1,
      configId: 102,
    });
    expect(
      screen.getByRole("dialog", { name: "编辑终端「API Renamed」" }),
    ).toBeInTheDocument();

    // 删除正在编辑的 101 并逐个删光剩余终端：关闭编辑弹窗并把 selectedConfigId 清空回 null
    deleteProjectTerminalConfigMock.mockResolvedValueOnce({
      configId: 101,
      sessionId: -1,
    });
    act(() => {
      triggerAction({ kind: "delete", configId: 101, token: 7 });
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    deleteProjectTerminalConfigMock.mockResolvedValueOnce({
      configId: 103,
      sessionId: -3,
    });
    act(() => {
      triggerAction({ kind: "delete", configId: 103, token: 8 });
    });
    await waitFor(() => {
      expect(
        screen.queryByTestId("project-terminal:1:-3"),
      ).not.toBeInTheDocument();
    });
    expect(screen.queryByText("暂无终端。")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新建终端" })).toHaveClass(
      "project-terminals-workspace__empty-create-button",
    );
  });

  it("renders workspace sidebar and empty pane when hideSidebar is omitted, and omits sidebar when hideSidebar is true", async () => {
    listProjectTerminalsMock.mockResolvedValue({ terminals: [] });

    function EmptyModeHarness({ hideSidebar }: { hideSidebar?: boolean }) {
      const [state, setState] = useState(
        getDefaultProjectTerminalsActivityState,
      );
      return (
        <I18nProvider initialLocale="zh">
          <ProjectTerminalsActivity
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

    const { container, unmount } = render(<EmptyModeHarness />);
    expect(
      await screen.findByRole("button", { name: "项目终端 (0)" }),
    ).toBeInTheDocument();
    expect(
      container.querySelector(".project-terminals-sidebar--workspace"),
    ).not.toBeNull();
    expect(
      container.querySelector(".activity-surface--terminals--no-sidebar"),
    ).toBeNull();
    expect(
      container.querySelector(".activity-surface--terminals-empty"),
    ).toBeNull();
    expect(screen.queryByText("暂无终端。")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新建终端" })).toHaveClass(
      "project-terminals-workspace__empty-create-button",
    );
    unmount();

    const hiddenRes = render(<EmptyModeHarness hideSidebar={true} />);
    expect(
      await within(hiddenRes.container).findByRole("button", {
        name: "新建终端",
      }),
    ).toHaveClass("project-terminals-workspace__empty-create-button");
    expect(
      within(hiddenRes.container).queryByText("暂无终端。"),
    ).not.toBeInTheDocument();
    expect(
      hiddenRes.container.querySelector(
        ".activity-surface--terminals--no-sidebar",
      ),
    ).not.toBeNull();
    expect(
      hiddenRes.container.querySelector(".project-terminals-sidebar"),
    ).toBeNull();
    expect(
      hiddenRes.container.querySelector(".activity-surface--terminals-empty"),
    ).toBeNull();
  });
});
