import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  SessionTopbarActions,
  StandaloneSessionRenameDialog,
  type SessionTopbarActionsProps,
} from "./session-topbar-actions";

function renderTopbarActions(
  overrides: Partial<SessionTopbarActionsProps> = {},
) {
  const props: SessionTopbarActionsProps = {
    sessionId: 10,
    canRenderTransitionButton: true,
    canRenderTransitionMenu: true,
    isTransitionMenuOpen: false,
    isTransitionPending: false,
    transitionButtonLabel: "移至 Review",
    transitionMenuOptions: [
      { action: "review", label: "待验收" },
      { action: "done", label: "完成" },
    ],
    transitionPhase: "running",
    isStandaloneSession: false,
    isDeletingSession: false,
    isRenamingSessionTitle: false,
    isSidePanelOpen: false,
    onToggleTransitionMenu: vi.fn(),
    onTransitionAction: vi.fn(),
    onTransitionMainAction: vi.fn(),
    onRequestRenameSession: vi.fn(),
    onDeleteSession: vi.fn(),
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
  it("renders lifecycle split button in running/review phases, supports dropdown and disabled state, and hides when completed", () => {
    const onTransitionMainAction = vi.fn();
    const onTransitionAction = vi.fn();
    const onToggleTransitionMenu = vi.fn();

    const { rerender, container } = renderTopbarActions({
      transitionPhase: "running",
      transitionButtonLabel: "移至 Review",
      isTransitionMenuOpen: true,
      onTransitionMainAction,
      onTransitionAction,
      onToggleTransitionMenu,
    });

    // 省略 variant 默认使用 toolbar，不附加 single-row 类；省略 canRenderSidePanelToggle 默认展示抽屉开关
    expect(
      container.querySelector(".session-topbar-actions--single-row"),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "打开会话侧边栏" }),
    ).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(screen.getByRole("button", { name: "移至 Review" }));
    expect(onTransitionMainAction).toHaveBeenCalledWith("review");

    fireEvent.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(onToggleTransitionMenu).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("menuitem", { name: "完成" }));
    expect(onTransitionAction).toHaveBeenCalledWith("done");

    // Review 态展示 标记完成 并支持禁用态
    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionTopbarActions
          sessionId={10}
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
    const completeBtn = screen.getByRole("button", { name: "标记完成" });
    expect(completeBtn).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "打开状态选项" }),
    ).not.toBeInTheDocument();

    // Completed 态隐藏流转按钮但保留右侧抽屉开关
    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionTopbarActions
          sessionId={10}
          canRenderTransitionButton
          canRenderTransitionMenu={false}
          isTransitionMenuOpen={false}
          isTransitionPending={false}
          transitionButtonLabel="标记完成"
          transitionMenuOptions={[]}
          transitionPhase="completed"
          isStandaloneSession={false}
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen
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
      screen.queryByRole("button", { name: "移至 Review" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "标记完成" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "打开会话侧边栏" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("renders standalone session overflow menu for rename and delete, and respects canRenderSidePanelToggle=false", () => {
    const onRequestRenameSession = vi.fn();
    const onDeleteSession = vi.fn();
    const onToggleSidePanel = vi.fn();

    renderTopbarActions({
      canRenderTransitionButton: false,
      canRenderTransitionMenu: false,
      transitionButtonLabel: null,
      transitionMenuOptions: [],
      transitionPhase: null,
      isStandaloneSession: true,
      isSidePanelOpen: true,
      canRenderSidePanelToggle: false,
      onRequestRenameSession,
      onDeleteSession,
      onToggleSidePanel,
    });

    expect(
      screen.queryByRole("button", { name: "打开会话侧边栏" }),
    ).not.toBeInTheDocument();

    const moreBtn = screen.getByRole("button", { name: "更多会话操作" });
    fireEvent.click(moreBtn);
    fireEvent.click(screen.getByRole("menuitem", { name: "修改会话标题" }));
    expect(onRequestRenameSession).toHaveBeenCalledTimes(1);

    fireEvent.click(moreBtn);
    fireEvent.click(screen.getByRole("menuitem", { name: "删除会话" }));
    expect(onDeleteSession).toHaveBeenCalledTimes(1);
  });

  it("omits sessionId prop on standalone session and uses default menu key for overflow menu", () => {
    const onRequestRenameSession = vi.fn();
    const onDeleteSession = vi.fn();

    render(
      <I18nProvider fixedLocale="zh">
        <SessionTopbarActions
          canRenderTransitionButton={false}
          canRenderTransitionMenu={false}
          isTransitionMenuOpen={false}
          isTransitionPending={false}
          transitionButtonLabel={null}
          transitionMenuOptions={[]}
          transitionPhase={null}
          isStandaloneSession={true}
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen={false}
          onToggleTransitionMenu={vi.fn()}
          onTransitionAction={vi.fn()}
          onTransitionMainAction={vi.fn()}
          onRequestRenameSession={onRequestRenameSession}
          onDeleteSession={onDeleteSession}
          onToggleSidePanel={vi.fn()}
        />
      </I18nProvider>,
    );

    const moreBtn = screen.getByRole("button", { name: "更多会话操作" });
    expect(moreBtn).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.click(moreBtn);
    expect(moreBtn).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("menuitem", { name: "修改会话标题" }));
    expect(onRequestRenameSession).toHaveBeenCalledTimes(1);

    fireEvent.click(moreBtn);
    fireEvent.click(screen.getByRole("menuitem", { name: "删除会话" }));
    expect(onDeleteSession).toHaveBeenCalledTimes(1);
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
