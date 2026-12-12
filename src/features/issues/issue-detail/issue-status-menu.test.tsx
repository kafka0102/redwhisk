import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { DEFAULT_ISSUE_BOARD_STAGE_SETTINGS } from "../../../shared/issues/issue-stages";
import { makeIssueBoardRecord } from "../../../test/issue-fixture";
import { IssueStatusMenu } from "./issue-status-menu";

function renderMenu(
  overrides: Partial<Parameters<typeof makeIssueBoardRecord>[0]> = {},
  stageSettings?: Parameters<typeof IssueStatusMenu>[0]["stageSettings"],
) {
  const onAdvanceStatus = vi.fn();
  const rendered = render(
    <I18nProvider initialLocale="zh">
      <IssueStatusMenu
        isSaving={false}
        selectedIssue={makeIssueBoardRecord(overrides)}
        stageSettings={stageSettings}
        onAdvanceStatus={onAdvanceStatus}
      />
    </I18nProvider>,
  );
  return { ...rendered, onAdvanceStatus };
}

describe("IssueStatusMenu", () => {
  it("renders all 7 stages when enabled and trims disabled stages", async () => {
    const user = userEvent.setup();
    const { unmount } = renderMenu({ status: "backlog" });

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual([
      "待规划",
      "待办",
      "进行中",
      "待验收",
      "已阻塞",
      "已完成",
      "已取消",
    ]);

    unmount();

    renderMenu(
      { status: "backlog" },
      {
        ...DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
        enablePlanningStage: false,
        enableBlockedStage: false,
        enableCancelledStage: false,
      },
    );
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["待办", "进行中", "待验收", "已完成"]);
  });

  it("restricts completed transitions to backlog (and resumable running)", async () => {
    const user = userEvent.setup();
    renderMenu({ status: "completed", linkedSessionId: null });

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(screen.getByRole("menuitem", { name: "待规划" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "待办" })).toBeEnabled();
    expect(screen.getByRole("menuitem", { name: "进行中" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "待验收" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "已阻塞" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "已完成" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "已取消" })).toBeDisabled();
  });

  it("restricts cancelled transitions to backlog and enabled planning", async () => {
    const user = userEvent.setup();
    const { unmount } = renderMenu(
      { status: "cancelled" },
      DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
    );

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(screen.getByRole("menuitem", { name: "待规划" })).toBeEnabled();
    expect(screen.getByRole("menuitem", { name: "待办" })).toBeEnabled();
    expect(screen.getByRole("menuitem", { name: "进行中" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "待验收" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "已阻塞" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "已完成" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "已取消" })).toBeDisabled();

    unmount();

    renderMenu(
      { status: "cancelled" },
      { ...DEFAULT_ISSUE_BOARD_STAGE_SETTINGS, enablePlanningStage: false },
    );
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(screen.queryByRole("menuitem", { name: "待规划" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "待办" })).toBeEnabled();
    expect(screen.getByRole("menuitem", { name: "已取消" })).toBeDisabled();
  });

  it("allows blocked issues to transition to any other enabled stage", async () => {
    const user = userEvent.setup();
    const { onAdvanceStatus } = renderMenu({ status: "blocked" });

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    for (const label of [
      "待规划",
      "待办",
      "进行中",
      "待验收",
      "已完成",
      "已取消",
    ]) {
      expect(screen.getByRole("menuitem", { name: label })).toBeEnabled();
    }
    expect(screen.getByRole("menuitem", { name: "已阻塞" })).toBeDisabled();

    await user.click(screen.getByRole("menuitem", { name: "进行中" }));
    expect(onAdvanceStatus).toHaveBeenCalledWith("running");
  });

  it("defaults to all 7 stages when stageSettings is omitted and retains disabled current status", async () => {
    const user = userEvent.setup();
    const { unmount } = renderMenu({ status: "backlog" });
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(screen.getAllByRole("menuitem")).toHaveLength(7);
    unmount();

    // 当 cancelled 已关闭而当前 Issue 仍为 cancelled 时，菜单仍保留当前项并标禁用
    renderMenu(
      { status: "cancelled" },
      {
        ...DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
        enablePlanningStage: false,
        enableCancelledStage: false,
      },
    );
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["待办", "进行中", "待验收", "已阻塞", "已完成", "已取消"]);
    expect(screen.getByRole("menuitem", { name: "已取消" })).toBeDisabled();
  });

  it("shows resume unavailable hint when completed cannot resume running and unlocks running when resumable", async () => {
    const user = userEvent.setup();
    const { unmount } = renderMenu({
      status: "completed",
      linkedSessionId: 50,
      linkedSessionDisplayMode: "tui",
      linkedSessionProviderSessionId: "thread-50",
      linkedSessionAgentType: "deepseek",
    });
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    const blockedRunning = screen.getByRole("menuitem", { name: "进行中" });
    expect(blockedRunning).toBeDisabled();
    expect(blockedRunning).toHaveAttribute(
      "title",
      "当前 Agent 不能续接这个 Session",
    );
    unmount();

    renderMenu({
      status: "completed",
      linkedSessionId: 51,
      linkedSessionDisplayMode: "json",
      linkedSessionProviderSessionId: "thread-51",
      linkedSessionAgentType: "codex",
    });
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(screen.getByRole("menuitem", { name: "进行中" })).toBeEnabled();
  });
});
