import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { switchAgentSessionDisplayMode } from "../agent-session-commands";
import {
  SessionTopbarActions,
  StandaloneSessionRenameDialog,
  type SessionTopbarActionsProps,
} from "./session-topbar-actions";

vi.mock("../agent-session-commands", () => ({
  switchAgentSessionDisplayMode: vi.fn(),
}));

const switchDisplayModeMock = vi.mocked(switchAgentSessionDisplayMode);

function renderTopbarActions(
  overrides: Partial<SessionTopbarActionsProps> = {},
) {
  const props: SessionTopbarActionsProps = {
    projectId: 1,
    sessionId: 10,
    agentType: "codex",
    displayMode: "json",
    sessionStatus: "stopped",
    canRenderTransitionButton: true,
    canRenderTransitionMenu: true,
    isTransitionPending: false,
    transitionButtonLabel: "移至 Review",
    transitionMenuOptions: [
      { action: "review", label: "待验收" },
      { action: "done", label: "已完成" },
    ],
    transitionPhase: "running",
    isStandaloneSession: false,
    isDeletingSession: false,
    isRenamingSessionTitle: false,
    isSidePanelOpen: false,
    onTransitionAction: vi.fn(),
    onTransitionMainAction: vi.fn(),
    onCompleteStandaloneSession: vi.fn(),
    onRequestRenameSession: vi.fn(),
    onDeleteSession: vi.fn(),
    onDeleteLinkedIssue: vi.fn(),
    onToggleSidePanel: vi.fn(),
    ...overrides,
  };

  return {
    ...render(
      <I18nProvider fixedLocale="zh">
        <SessionTopbarActions {...props} />
      </I18nProvider>,
    ),
    props,
  };
}

describe("SessionTopbarActions", () => {
  beforeEach(() => {
    switchDisplayModeMock.mockReset();
    switchDisplayModeMock.mockResolvedValue({
      sessionId: 10,
      displayMode: "tui",
      providerSessionId: "provider-10",
    });
  });

  it("renders linked issue running/review split buttons, supports controlled menu & disabled state, and switches to ⋯ when completed", () => {
    const onTransitionMainAction = vi.fn();
    const onTransitionAction = vi.fn();
    const onToggleTransitionMenu = vi.fn();
    const onCloseTransitionMenu = vi.fn();
    const onDeleteLinkedIssue = vi.fn();

    const { rerender, container } = renderTopbarActions({
      transitionPhase: "running",
      transitionButtonLabel: "移至 Review",
      isTransitionMenuOpen: true,
      onTransitionMainAction,
      onTransitionAction,
      onToggleTransitionMenu,
      onCloseTransitionMenu,
      onDeleteLinkedIssue,
    });

    // 省略 variant 默认使用 toolbar，不附加 single-row 类；省略 canRenderSidePanelToggle 默认展示抽屉开关
    expect(
      container.querySelector(".session-topbar-actions--single-row"),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "打开会话侧边栏" }),
    ).toHaveAttribute("aria-pressed", "false");

    const menuItems = screen.getAllByRole("menuitem");
    expect(menuItems.map((el) => el.textContent)).toEqual([
      "待验收",
      "已完成",
      "切换到 TUI",
      "删除",
    ]);
    expect(screen.getAllByRole("separator")).toHaveLength(2);
    expect(menuItems[3]).toHaveClass(
      "agents-session-toolbar__menu-item--danger",
    );

    fireEvent.click(screen.getByRole("button", { name: "移至 Review" }));
    expect(onTransitionMainAction).toHaveBeenCalledWith("review");
    expect(onCloseTransitionMenu).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(onToggleTransitionMenu).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("menuitem", { name: "已完成" }));
    expect(onTransitionAction).toHaveBeenCalledWith("done");

    fireEvent.click(screen.getByRole("menuitem", { name: "删除" }));
    expect(onDeleteLinkedIssue).toHaveBeenCalledTimes(1);

    // Review 态展示 标记完成 并支持 canRenderTransitionMenu=false 与禁用态
    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionTopbarActions
          projectId={1}
          sessionId={10}
          agentType="codex"
          displayMode="tui"
          sessionStatus="stopped"
          canRenderTransitionButton
          canRenderTransitionMenu={false}
          isTransitionMenuOpen={false}
          isTransitionPending
          transitionButtonLabel="标记完成"
          transitionMenuOptions={[]}
          transitionPhase="review"
          isStandaloneSession={false}
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen
          variant="single-row"
          onToggleTransitionMenu={onToggleTransitionMenu}
          onTransitionAction={onTransitionAction}
          onTransitionMainAction={onTransitionMainAction}
          onRequestRenameSession={vi.fn()}
          onDeleteSession={vi.fn()}
          onToggleSidePanel={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      container.querySelector(".session-topbar-actions--single-row"),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "标记完成" })).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "打开状态选项" }),
    ).not.toBeInTheDocument();

    // Completed 态隐藏流转按钮，收敛为单图标 ⋯ 且仅含红色 删除
    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionTopbarActions
          projectId={1}
          sessionId={10}
          agentType="codex"
          displayMode="tui"
          sessionStatus="closed"
          canRenderTransitionButton
          canRenderTransitionMenu={false}
          isTransitionPending={false}
          transitionButtonLabel="标记完成"
          transitionMenuOptions={[]}
          transitionPhase="completed"
          isStandaloneSession={false}
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen
          onTransitionAction={onTransitionAction}
          onTransitionMainAction={onTransitionMainAction}
          onRequestRenameSession={vi.fn()}
          onDeleteSession={vi.fn()}
          onDeleteLinkedIssue={onDeleteLinkedIssue}
          onToggleSidePanel={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.queryByRole("button", { name: "移至 Review" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "标记完成" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "打开会话侧边栏" }),
    ).toHaveAttribute("aria-pressed", "true");

    const overflowBtn = screen.getByRole("button", { name: "更多会话操作" });
    fireEvent.click(overflowBtn);
    const completedItems = screen.getAllByRole("menuitem");
    expect(completedItems.map((el) => el.textContent)).toEqual(["删除"]);
    expect(completedItems[0]).toHaveClass(
      "agents-session-toolbar__menu-item--danger",
    );
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
    fireEvent.click(completedItems[0]);
    expect(onDeleteLinkedIssue).toHaveBeenCalledTimes(2);
  });

  it("renders review split menu with switch option when switchable, and only danger delete for deepseek", () => {
    const { rerender } = renderTopbarActions({
      agentType: "claude",
      displayMode: "tui",
      transitionPhase: "review",
      transitionButtonLabel: "标记完成",
      transitionMenuOptions: [],
    });

    fireEvent.click(screen.getByRole("button", { name: "打开状态选项" }));
    const reviewSwitchItems = screen.getAllByRole("menuitem");
    expect(reviewSwitchItems.map((el) => el.textContent)).toEqual([
      "切换到消息",
      "删除",
    ]);
    expect(screen.getAllByRole("separator")).toHaveLength(1);
    expect(reviewSwitchItems[1]).toHaveClass(
      "agents-session-toolbar__menu-item--danger",
    );

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionTopbarActions
          projectId={1}
          sessionId={11}
          agentType="deepseek"
          displayMode="json"
          sessionStatus="running"
          canRenderTransitionButton
          transitionButtonLabel="标记完成"
          transitionMenuOptions={[]}
          transitionPhase="review"
          isStandaloneSession={false}
          isTransitionPending={false}
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen={false}
          onTransitionAction={vi.fn()}
          onTransitionMainAction={vi.fn()}
          onRequestRenameSession={vi.fn()}
          onDeleteSession={vi.fn()}
          onToggleSidePanel={vi.fn()}
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "打开状态选项" }));
    const deepseekReviewItems = screen.getAllByRole("menuitem");
    expect(deepseekReviewItems.map((el) => el.textContent)).toEqual(["删除"]);
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
  });

  it("renders [完成 | ▾] split button for active standalone sessions and ⋯ menu for completed standalone sessions", () => {
    const onCompleteStandaloneSession = vi.fn();
    const onRequestRenameSession = vi.fn();
    const onDeleteSession = vi.fn();

    const { rerender } = renderTopbarActions({
      canRenderTransitionButton: false,
      canRenderTransitionMenu: false,
      transitionButtonLabel: null,
      transitionMenuOptions: [],
      transitionPhase: null,
      isStandaloneSession: true,
      isSidePanelOpen: true,
      canRenderSidePanelToggle: false,
      onCompleteStandaloneSession,
      onRequestRenameSession,
      onDeleteSession,
    });

    expect(
      screen.queryByRole("button", { name: "打开会话侧边栏" }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "完成" }));
    expect(onCompleteStandaloneSession).toHaveBeenCalledTimes(1);

    const toggleBtn = screen.getByRole("button", { name: "打开状态选项" });
    fireEvent.click(toggleBtn);
    const activeItems = screen.getAllByRole("menuitem");
    expect(activeItems.map((el) => el.textContent)).toEqual([
      "完成",
      "修改会话名称",
      "切换到 TUI",
      "删除",
    ]);
    expect(screen.getAllByRole("separator")).toHaveLength(2);
    expect(activeItems[3]).toHaveClass(
      "agents-session-toolbar__menu-item--danger",
    );

    fireEvent.click(screen.getByRole("menuitem", { name: "完成" }));
    expect(onCompleteStandaloneSession).toHaveBeenCalledTimes(2);

    fireEvent.click(toggleBtn);
    fireEvent.click(screen.getByRole("menuitem", { name: "修改会话名称" }));
    expect(onRequestRenameSession).toHaveBeenCalledTimes(1);

    fireEvent.click(toggleBtn);
    fireEvent.click(screen.getByRole("menuitem", { name: "删除" }));
    expect(onDeleteSession).toHaveBeenCalledTimes(1);

    // 不支持切换的 DeepSeek 隐藏切模式项
    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionTopbarActions
          projectId={1}
          sessionId={10}
          agentType="deepseek"
          displayMode="json"
          sessionStatus="stopped"
          canRenderTransitionButton={false}
          isTransitionPending={false}
          transitionButtonLabel={null}
          transitionMenuOptions={[]}
          transitionPhase={null}
          isStandaloneSession={true}
          isCompletedStandalone={false}
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen={false}
          onCompleteStandaloneSession={onCompleteStandaloneSession}
          onTransitionAction={vi.fn()}
          onTransitionMainAction={vi.fn()}
          onRequestRenameSession={onRequestRenameSession}
          onDeleteSession={onDeleteSession}
          onToggleSidePanel={vi.fn()}
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(screen.getAllByRole("menuitem").map((el) => el.textContent)).toEqual(
      ["完成", "修改会话名称", "删除"],
    );
    expect(screen.getAllByRole("separator")).toHaveLength(1);

    // 已完成归档的独立 Session 收敛为 ⋯，仅保留 修改会话名称 + 红色 删除
    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionTopbarActions
          projectId={1}
          sessionId={10}
          agentType="codex"
          displayMode="json"
          sessionStatus="closed"
          canRenderTransitionButton={false}
          isTransitionPending={false}
          transitionButtonLabel={null}
          transitionMenuOptions={[]}
          transitionPhase={null}
          isStandaloneSession={true}
          isCompletedStandalone={true}
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen={false}
          onCompleteStandaloneSession={onCompleteStandaloneSession}
          onTransitionAction={vi.fn()}
          onTransitionMainAction={vi.fn()}
          onRequestRenameSession={onRequestRenameSession}
          onDeleteSession={onDeleteSession}
          onToggleSidePanel={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.queryByRole("button", { name: "完成" }),
    ).not.toBeInTheDocument();
    const moreBtn = screen.getByRole("button", { name: "更多会话操作" });
    fireEvent.click(moreBtn);
    const archivedItems = screen.getAllByRole("menuitem");
    expect(archivedItems.map((el) => el.textContent)).toEqual([
      "修改会话名称",
      "删除",
    ]);
    expect(screen.getAllByRole("separator")).toHaveLength(1);
    expect(archivedItems[1]).toHaveClass(
      "agents-session-toolbar__menu-item--danger",
    );
  });

  it("omits projectId/sessionId/agentType/displayMode/sessionStatus/onDeleteLinkedIssue/isCompletedStandalone/isCompletingStandalone safely", () => {
    const onDeleteSession = vi.fn();

    // 1. 省略 projectId -> 隐藏切换展示形式
    const view1 = renderTopbarActions({
      projectId: undefined,
      isStandaloneSession: true,
      onDeleteSession,
    });
    fireEvent.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(
      screen.queryByRole("menuitem", { name: "切换到 TUI" }),
    ).not.toBeInTheDocument();
    view1.unmount();

    // 2. 省略 sessionId -> 隐藏切换展示形式，默认使用 standalone 分体按钮
    const view2 = renderTopbarActions({
      sessionId: undefined,
      isStandaloneSession: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(
      screen.queryByRole("menuitem", { name: "切换到 TUI" }),
    ).not.toBeInTheDocument();
    view2.unmount();

    // 3. 省略 agentType -> 隐藏切换展示形式
    const view3 = renderTopbarActions({
      agentType: undefined,
      isStandaloneSession: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(
      screen.queryByRole("menuitem", { name: "切换到 TUI" }),
    ).not.toBeInTheDocument();
    view3.unmount();

    // 4. 省略 displayMode 与 sessionStatus -> 默认 json (切换到 TUI) 与 stopped (直切不弹窗)
    const view4 = renderTopbarActions({
      displayMode: undefined,
      sessionStatus: undefined,
      isStandaloneSession: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "打开状态选项" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "切换到 TUI" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(switchDisplayModeMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
    });
    view4.unmount();

    // 5. 关联 Issue 省略 onDeleteLinkedIssue -> 回退调用 onDeleteSession
    renderTopbarActions({
      isStandaloneSession: false,
      transitionPhase: "completed",
      onDeleteLinkedIssue: undefined,
      onDeleteSession,
    });
    fireEvent.click(screen.getByRole("button", { name: "更多会话操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "删除" }));
    expect(onDeleteSession).toHaveBeenCalledTimes(1);
  });

  it("closes menu on outside mousedown, Escape key, and sessionId switch while keeping open on inside mousedown and non-Escape keys", () => {
    const { rerender } = renderTopbarActions({
      sessionId: 10,
      isStandaloneSession: true,
    });

    const toggleBtn = screen.getByRole("button", { name: "打开状态选项" });
    fireEvent.click(toggleBtn);
    expect(screen.getByRole("menu")).toBeInTheDocument();

    // 菜单内部 mousedown 与非 Escape 按键不得关闭
    fireEvent.mouseDown(screen.getByRole("menu"));
    fireEvent.keyDown(window, { key: "Enter" });
    expect(screen.getByRole("menu")).toBeInTheDocument();

    // 外部 mousedown 关闭
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // 非 Node 目标事件（如直接派发到 window）忽略不关闭也不报错
    fireEvent.click(toggleBtn);
    expect(screen.getByRole("menu")).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(new MouseEvent("mousedown"));
    });
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // Escape 关闭
    fireEvent.click(toggleBtn);
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // 切换 sessionId 重置开合态，切回原 sessionId 仍保持关闭
    fireEvent.click(toggleBtn);
    expect(screen.getByRole("menu")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionTopbarActions
          projectId={1}
          sessionId={20}
          agentType="codex"
          canRenderTransitionButton={false}
          isTransitionPending={false}
          transitionButtonLabel={null}
          transitionMenuOptions={[]}
          transitionPhase={null}
          isStandaloneSession={true}
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen={false}
          onTransitionAction={vi.fn()}
          onTransitionMainAction={vi.fn()}
          onRequestRenameSession={vi.fn()}
          onDeleteSession={vi.fn()}
          onToggleSidePanel={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionTopbarActions
          projectId={1}
          sessionId={10}
          agentType="codex"
          canRenderTransitionButton={false}
          isTransitionPending={false}
          transitionButtonLabel={null}
          transitionMenuOptions={[]}
          transitionPhase={null}
          isStandaloneSession={true}
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen={false}
          onTransitionAction={vi.fn()}
          onTransitionMainAction={vi.fn()}
          onRequestRenameSession={vi.fn()}
          onDeleteSession={vi.fn()}
          onToggleSidePanel={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // 同 sessionId 在非受控模式下从进行中变为已完成归档时自动重置内部菜单态
    fireEvent.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionTopbarActions
          projectId={1}
          sessionId={10}
          agentType="codex"
          canRenderTransitionButton={false}
          isTransitionPending={false}
          transitionButtonLabel={null}
          transitionMenuOptions={[]}
          transitionPhase={null}
          isStandaloneSession={true}
          isCompletedStandalone={true}
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen={false}
          onTransitionAction={vi.fn()}
          onTransitionMainAction={vi.fn()}
          onRequestRenameSession={vi.fn()}
          onDeleteSession={vi.fn()}
          onToggleSidePanel={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "更多会话操作" }),
    ).toBeInTheDocument();
  });

  it("confirms before switching running session display mode, prevents re-entry while pending, and surfaces errors via callback or fallback AlertDialog", async () => {
    const user = userEvent.setup();
    const onDisplayModeSwitchError = vi.fn();

    let resolveSwitch: (() => void) | null = null;
    switchDisplayModeMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSwitch = () =>
            resolve({
              sessionId: 10,
              displayMode: "tui",
              providerSessionId: "p1",
            });
        }),
    );

    const { rerender } = renderTopbarActions({
      sessionStatus: "running",
      isStandaloneSession: true,
      onDisplayModeSwitchError,
    });

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "切换到 TUI" }));

    const dialog = screen.getByRole("dialog", { name: "切换展示形式" });
    expect(dialog).toHaveTextContent("同一会话不能同时跑两个任务");

    // 取消不发请求
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(switchDisplayModeMock).not.toHaveBeenCalled();

    // 按 Escape 经 Dialog onOpenChange(false) 关闭弹窗同样不发请求
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "切换到 TUI" }));
    expect(
      screen.getByRole("dialog", { name: "切换展示形式" }),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(switchDisplayModeMock).not.toHaveBeenCalled();

    // 确认后调用并进入 in-flight 禁用态
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "切换到 TUI" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "终止并切换",
      }),
    );

    expect(switchDisplayModeMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "完成" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "打开状态选项" })).toBeDisabled();

    await act(async () => {
      resolveSwitch?.();
    });
    expect(screen.getByRole("button", { name: "完成" })).not.toBeDisabled();

    // 失败时调用 onDisplayModeSwitchError
    switchDisplayModeMock.mockRejectedValueOnce(new Error("切换失败回调"));
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "切换到 TUI" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "终止并切换",
      }),
    );
    await waitFor(() => {
      expect(onDisplayModeSwitchError).toHaveBeenCalledTimes(1);
    });

    // 省略 onDisplayModeSwitchError 时内置 AlertDialog 兜底弹窗
    switchDisplayModeMock.mockRejectedValueOnce(new Error("内置切模式报错"));
    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionTopbarActions
          projectId={1}
          sessionId={10}
          agentType="codex"
          displayMode="json"
          sessionStatus="crashed"
          canRenderTransitionButton={false}
          isTransitionPending={false}
          transitionButtonLabel={null}
          transitionMenuOptions={[]}
          transitionPhase={null}
          isStandaloneSession={true}
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen={false}
          onTransitionAction={vi.fn()}
          onTransitionMainAction={vi.fn()}
          onRequestRenameSession={vi.fn()}
          onDeleteSession={vi.fn()}
          onToggleSidePanel={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "切换到 TUI" }));
    expect(await screen.findByText("内置切模式报错")).toBeInTheDocument();
  });

  it("disables controls and danger item during isDeletingSession, isCompletingStandalone, and isRenamingSessionTitle", () => {
    const { rerender } = renderTopbarActions({
      isStandaloneSession: true,
      isTransitionMenuOpen: true,
      isDeletingSession: true,
    });

    expect(screen.getByRole("button", { name: "完成" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "删除" })).toBeDisabled();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionTopbarActions
          projectId={1}
          sessionId={10}
          agentType="codex"
          canRenderTransitionButton={false}
          isTransitionMenuOpen={true}
          isTransitionPending={false}
          isCompletingStandalone={true}
          transitionButtonLabel={null}
          transitionMenuOptions={[]}
          transitionPhase={null}
          isStandaloneSession={true}
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen={false}
          onTransitionAction={vi.fn()}
          onTransitionMainAction={vi.fn()}
          onRequestRenameSession={vi.fn()}
          onDeleteSession={vi.fn()}
          onToggleSidePanel={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "完成" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "完成" })).toBeDisabled();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionTopbarActions
          projectId={1}
          sessionId={10}
          agentType="codex"
          canRenderTransitionButton={false}
          isTransitionMenuOpen={true}
          isTransitionPending={false}
          transitionButtonLabel={null}
          transitionMenuOptions={[]}
          transitionPhase={null}
          isStandaloneSession={true}
          isCompletedStandalone={true}
          isDeletingSession={false}
          isRenamingSessionTitle={true}
          isSidePanelOpen={false}
          onTransitionAction={vi.fn()}
          onTransitionMainAction={vi.fn()}
          onRequestRenameSession={vi.fn()}
          onDeleteSession={vi.fn()}
          onToggleSidePanel={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "更多会话操作" })).toBeDisabled();
    expect(
      screen.getByRole("menuitem", { name: "修改会话名称" }),
    ).toBeDisabled();
  });

  it("does not disable controls or menu items when isStandaloneSession is false and isRenamingSessionTitle is true", () => {
    const { rerender } = renderTopbarActions({
      isStandaloneSession: false,
      transitionPhase: "completed",
      canRenderTransitionButton: false,
      canRenderTransitionMenu: false,
      transitionButtonLabel: null,
      transitionMenuOptions: [],
      isTransitionMenuOpen: true,
      isRenamingSessionTitle: true,
    });

    expect(
      screen.getByRole("button", { name: "更多会话操作" }),
    ).not.toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "删除" })).not.toBeDisabled();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionTopbarActions
          projectId={1}
          sessionId={10}
          agentType="codex"
          canRenderTransitionButton
          canRenderTransitionMenu
          isTransitionMenuOpen={true}
          isTransitionPending={false}
          transitionButtonLabel="移至 Review"
          transitionMenuOptions={[
            { action: "review", label: "待验收" },
            { action: "done", label: "已完成" },
          ]}
          transitionPhase="running"
          isStandaloneSession={false}
          isDeletingSession={false}
          isRenamingSessionTitle={true}
          isSidePanelOpen={false}
          onTransitionAction={vi.fn()}
          onTransitionMainAction={vi.fn()}
          onRequestRenameSession={vi.fn()}
          onDeleteSession={vi.fn()}
          onToggleSidePanel={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByRole("button", { name: "移至 Review" }),
    ).not.toBeDisabled();
    expect(
      screen.getByRole("button", { name: "打开状态选项" }),
    ).not.toBeDisabled();
    for (const item of screen.getAllByRole("menuitem")) {
      expect(item).not.toBeDisabled();
    }
  });

  it("disables only rename-standalone item when active standalone menu is open during isRenamingSessionTitle while keeping complete and delete clickable", () => {
    const onCompleteStandaloneSession = vi.fn();
    const onDeleteSession = vi.fn();
    const onRequestRenameSession = vi.fn();

    renderTopbarActions({
      isStandaloneSession: true,
      isCompletedStandalone: false,
      isTransitionMenuOpen: true,
      isRenamingSessionTitle: true,
      canRenderTransitionButton: false,
      canRenderTransitionMenu: false,
      transitionButtonLabel: null,
      transitionMenuOptions: [],
      transitionPhase: null,
      onCompleteStandaloneSession,
      onDeleteSession,
      onRequestRenameSession,
    });

    expect(screen.getByRole("button", { name: "完成" })).not.toBeDisabled();
    expect(
      screen.getByRole("button", { name: "打开状态选项" }),
    ).not.toBeDisabled();
    expect(
      screen.getByRole("menuitem", { name: "修改会话名称" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("menuitem", { name: "切换到 TUI" }),
    ).not.toBeDisabled();

    const completeItem = screen.getByRole("menuitem", { name: "完成" });
    const deleteItem = screen.getByRole("menuitem", { name: "删除" });
    expect(completeItem).not.toBeDisabled();
    expect(deleteItem).not.toBeDisabled();

    fireEvent.click(completeItem);
    expect(onCompleteStandaloneSession).toHaveBeenCalledTimes(1);

    fireEvent.click(deleteItem);
    expect(onDeleteSession).toHaveBeenCalledTimes(1);
    expect(onRequestRenameSession).not.toHaveBeenCalled();
  });
});

describe("StandaloneSessionRenameDialog", () => {
  it("opens with initial title, disables submit when blank/unchanged/submitting, and submits on Enter or closes on Escape/Cancel", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <StandaloneSessionRenameDialog
          open={true}
          initialTitle="旧会话标题"
          isSubmitting={false}
          onOpenChange={onOpenChange}
          onSubmit={onSubmit}
        />
      </I18nProvider>,
    );

    const input = screen.getByRole("textbox", {
      name: "会话标题",
    }) as HTMLInputElement;
    expect(input.value).toBe("旧会话标题");

    const saveBtn = screen.getByRole("button", { name: "保存" });
    expect(saveBtn).toBeDisabled();

    await user.clear(input);
    await user.type(input, "   ");
    expect(saveBtn).toBeDisabled();

    await user.clear(input);
    await user.type(input, "新会话标题{Enter}");
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith("新会话标题");
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);

    const cancelBtn = screen.getByRole("button", { name: "取消" });
    await user.click(cancelBtn);
    expect(onOpenChange).toHaveBeenCalledWith(false);

    rerender(
      <I18nProvider fixedLocale="zh">
        <StandaloneSessionRenameDialog
          open={true}
          initialTitle="旧会话标题"
          isSubmitting={true}
          onOpenChange={onOpenChange}
          onSubmit={onSubmit}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
  });
});

describe("SessionTopbarActions unified menu (v2)", () => {
  it("renders switch-to-TUI option and danger delete item at the bottom of linked issue split menu, and renders [完成 | ▾] split button for active standalone sessions", () => {
    const { rerender } = renderTopbarActions({
      projectId: 1,
      agentType: "claude",
      displayMode: "json",
      sessionStatus: "stopped",
      isStandaloneSession: false,
      transitionPhase: "running",
      isTransitionMenuOpen: true,
      transitionButtonLabel: "移至 Review",
      transitionMenuOptions: [
        { action: "review", label: "待验收" },
        { action: "done", label: "已完成" },
      ],
      onDeleteLinkedIssue: vi.fn(),
    });

    const linkedMenuItems = screen.getAllByRole("menuitem");
    expect(
      screen.getByRole("menuitem", { name: "切换到 TUI" }),
    ).toBeInTheDocument();
    const lastLinkedItem = linkedMenuItems[linkedMenuItems.length - 1];
    expect(lastLinkedItem).toHaveTextContent("删除");
    expect(lastLinkedItem).toHaveClass(
      "agents-session-toolbar__menu-item--danger",
    );

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionTopbarActions
          projectId={1}
          sessionId={20}
          agentType="claude"
          displayMode="json"
          sessionStatus="stopped"
          canRenderTransitionButton={false}
          canRenderTransitionMenu={false}
          isTransitionPending={false}
          transitionButtonLabel={null}
          transitionMenuOptions={[]}
          transitionPhase={null}
          isStandaloneSession={true}
          isCompletedStandalone={false}
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen={false}
          onTransitionAction={vi.fn()}
          onTransitionMainAction={vi.fn()}
          onCompleteStandaloneSession={vi.fn()}
          onRequestRenameSession={vi.fn()}
          onDeleteSession={vi.fn()}
          onToggleSidePanel={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole("button", { name: "完成" })).toBeInTheDocument();
  });

  it("renders 待办 above 待验收/已完成 in running and above bottom items in review while keeping default main actions", () => {
    const onTransitionAction = vi.fn();
    const onTransitionMainAction = vi.fn();

    const { rerender } = renderTopbarActions({
      transitionPhase: "running",
      transitionButtonLabel: "移至 Review",
      isTransitionMenuOpen: true,
      transitionMenuOptions: [
        { action: "backlog", label: "待办" },
        { action: "review", label: "待验收" },
        { action: "done", label: "已完成" },
      ],
      onTransitionAction,
      onTransitionMainAction,
    });

    expect(screen.getAllByRole("menuitem").map((el) => el.textContent)).toEqual(
      ["待办", "待验收", "已完成", "切换到 TUI", "删除"],
    );

    fireEvent.click(screen.getByRole("button", { name: "移至 Review" }));
    expect(onTransitionMainAction).toHaveBeenCalledWith("review");

    fireEvent.click(screen.getByRole("menuitem", { name: "待办" }));
    expect(onTransitionAction).toHaveBeenCalledWith("backlog");

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionTopbarActions
          projectId={1}
          sessionId={10}
          agentType="codex"
          displayMode="json"
          sessionStatus="stopped"
          canRenderTransitionButton
          canRenderTransitionMenu
          isTransitionMenuOpen={true}
          isTransitionPending={false}
          transitionButtonLabel="标记完成"
          transitionMenuOptions={[{ action: "backlog", label: "待办" }]}
          transitionPhase="review"
          isStandaloneSession={false}
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen={false}
          onTransitionAction={onTransitionAction}
          onTransitionMainAction={onTransitionMainAction}
          onRequestRenameSession={vi.fn()}
          onDeleteSession={vi.fn()}
          onToggleSidePanel={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getAllByRole("menuitem").map((el) => el.textContent)).toEqual(
      ["待办", "切换到 TUI", "删除"],
    );

    fireEvent.click(screen.getByRole("button", { name: "标记完成" }));
    expect(onTransitionMainAction).toHaveBeenCalledWith("done");

    fireEvent.click(screen.getByRole("menuitem", { name: "待办" }));
    expect(onTransitionAction).toHaveBeenCalledTimes(2);
    expect(onTransitionAction).toHaveBeenLastCalledWith("backlog");
  });

  it("transitionPhase=review 下四组合隔离退回节点重跑菜单项：仅 (true, fn) 渲染并触发回调", () => {
    const onRerunReviewWorkflow = vi.fn();
    const baseProps = (extra: Partial<SessionTopbarActionsProps> = {}) => (
      <I18nProvider fixedLocale="zh">
        <SessionTopbarActions
          projectId={1}
          sessionId={10}
          agentType="codex"
          displayMode="json"
          sessionStatus="stopped"
          canRenderTransitionButton
          canRenderTransitionMenu
          isTransitionMenuOpen={true}
          isTransitionPending={false}
          transitionButtonLabel="标记完成"
          transitionMenuOptions={[{ action: "backlog", label: "待办" }]}
          transitionPhase="review"
          isStandaloneSession={false}
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen={false}
          onTransitionAction={vi.fn()}
          onTransitionMainAction={vi.fn()}
          onRequestRenameSession={vi.fn()}
          onDeleteSession={vi.fn()}
          onToggleSidePanel={vi.fn()}
          {...extra}
        />
      </I18nProvider>
    );

    // (true, undefined) -> 不渲染
    const { rerender } = render(baseProps({ canRerunReviewWorkflow: true }));
    expect(
      screen.queryByRole("menuitem", { name: "退回节点重跑…" }),
    ).toBeNull();

    // (省略默认 false, fn) -> 不渲染
    rerender(baseProps({ onRerunReviewWorkflow }));
    expect(
      screen.queryByRole("menuitem", { name: "退回节点重跑…" }),
    ).toBeNull();

    // (false, fn) -> 不渲染
    rerender(
      baseProps({ canRerunReviewWorkflow: false, onRerunReviewWorkflow }),
    );
    expect(
      screen.queryByRole("menuitem", { name: "退回节点重跑…" }),
    ).toBeNull();

    // (true, fn) -> 渲染并点击触发 1 次
    rerender(
      baseProps({ canRerunReviewWorkflow: true, onRerunReviewWorkflow }),
    );
    const rerunItem = screen.getByRole("menuitem", { name: "退回节点重跑…" });
    expect(rerunItem).toBeInTheDocument();
    fireEvent.click(rerunItem);
    expect(onRerunReviewWorkflow).toHaveBeenCalledTimes(1);
  });
});
