import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import {
  getIssueBoardStageSettings,
  type IssueBoardStageSettingsRecord,
  updateIssueBoardStageSettings,
} from "../../shared/issues/issue-board-stage-commands";
import { SettingsIssueBoardPanel } from "./settings-issue-board-panel";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("../../shared/issues/issue-board-stage-commands", () => ({
  ISSUE_BOARD_STAGE_SETTINGS_CHANGED_EVENT:
    "issue-board-stage-settings-changed",
  getIssueBoardStageSettings: vi.fn(),
  updateIssueBoardStageSettings: vi.fn(),
}));

const getSettingsMock = vi.mocked(getIssueBoardStageSettings);
const updateSettingsMock = vi.mocked(updateIssueBoardStageSettings);

function renderBoardPanel() {
  return render(
    <I18nProvider fixedLocale="zh">
      <SettingsIssueBoardPanel />
    </I18nProvider>,
  );
}

describe("SettingsIssueBoardPanel", () => {
  beforeEach(() => {
    getSettingsMock.mockReset();
    updateSettingsMock.mockReset();
  });

  it("展示 7 列预览条与实时存量，存量为 0 时关闭阶段直接保存并刷新预览", async () => {
    const user = userEvent.setup();
    const initial: IssueBoardStageSettingsRecord = {
      enablePlanningStage: true,
      enableBlockedStage: true,
      enableCancelledStage: true,
      planningCount: 0,
      blockedCount: 2,
      cancelledCount: 1,
    };
    const updated: IssueBoardStageSettingsRecord = {
      ...initial,
      enablePlanningStage: false,
    };
    getSettingsMock.mockResolvedValueOnce(initial);
    updateSettingsMock.mockResolvedValueOnce(updated);

    renderBoardPanel();

    expect(await screen.findByText("7 列启用")).toBeInTheDocument();
    const preview = screen.getByRole("list", {
      name: "当前启用的看板阶段顺序",
    });
    expect(
      within(preview)
        .getAllByRole("listitem")
        .map((item) => item.textContent?.trim()),
    ).toEqual([
      "待规划",
      "→待办",
      "→进行中",
      "→待验收",
      "→已阻塞",
      "→已完成",
      "→已取消",
    ]);

    expect(
      screen.getByText(/当前存在 0 条「待规划」Issue/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/当前存在 2 条「已阻塞」Issue/),
    ).toBeInTheDocument();
    expect(screen.getByText(/历史记录（1 条）保留/)).toBeInTheDocument();

    const planningSwitch = screen.getByRole("switch", {
      name: "启用「待规划」阶段",
    });
    expect(planningSwitch).toHaveAttribute("aria-checked", "true");

    await user.click(planningSwitch);

    expect(await screen.findByText("6 列启用")).toBeInTheDocument();
    expect(updateSettingsMock).toHaveBeenCalledWith({
      enablePlanningStage: false,
      enableBlockedStage: true,
      enableCancelledStage: true,
      confirmMigrateToBacklog: false,
    });
    expect(
      within(preview)
        .getAllByRole("listitem")
        .map((item) => item.textContent?.trim()),
    ).toEqual(["待办", "→进行中", "→待验收", "→已阻塞", "→已完成", "→已取消"]);
  });

  it("关闭存在存量的「待规划」或「已阻塞」时弹出确认弹窗：取消保留开启，确认传 confirmMigrateToBacklog=true", async () => {
    const user = userEvent.setup();
    const initial: IssueBoardStageSettingsRecord = {
      enablePlanningStage: true,
      enableBlockedStage: true,
      enableCancelledStage: true,
      planningCount: 3,
      blockedCount: 2,
      cancelledCount: 0,
    };
    const afterPlanningDisabled: IssueBoardStageSettingsRecord = {
      ...initial,
      enablePlanningStage: false,
      planningCount: 0,
    };
    const afterBlockedDisabled: IssueBoardStageSettingsRecord = {
      ...afterPlanningDisabled,
      enableBlockedStage: false,
      blockedCount: 0,
    };
    getSettingsMock.mockResolvedValueOnce(initial);
    updateSettingsMock
      .mockResolvedValueOnce(afterPlanningDisabled)
      .mockResolvedValueOnce(afterBlockedDisabled);

    renderBoardPanel();

    const planningSwitch = screen.getByRole("switch", {
      name: "启用「待规划」阶段",
    });
    await screen.findByText(/当前存在 3 条「待规划」Issue/);

    // 1. 点取消：关闭弹窗、不调用保存、保持开关开启
    await user.click(planningSwitch);
    const planDialog = await screen.findByRole("dialog", {
      name: "关闭「待规划」阶段",
    });
    expect(
      within(planDialog).getByText(
        /当前有 3 条处于「待规划」的 Issue。关闭该阶段后，这些 Issue 将批量移入「待办」。/,
      ),
    ).toBeInTheDocument();

    await user.click(within(planDialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(planningSwitch).toHaveAttribute("aria-checked", "true");
    expect(updateSettingsMock).not.toHaveBeenCalled();

    // 通过 Escape 关闭确认弹窗同样取消操作
    await user.click(planningSwitch);
    await screen.findByRole("dialog", { name: "关闭「待规划」阶段" });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(planningSwitch).toHaveAttribute("aria-checked", "true");
    expect(updateSettingsMock).not.toHaveBeenCalled();

    // 2. 再次点击并确认迁移
    await user.click(planningSwitch);
    const planDialogAgain = await screen.findByRole("dialog", {
      name: "关闭「待规划」阶段",
    });
    await user.click(
      within(planDialogAgain).getByRole("button", { name: "迁移至待办并关闭" }),
    );

    expect(await screen.findByText("6 列启用")).toBeInTheDocument();
    expect(updateSettingsMock).toHaveBeenNthCalledWith(1, {
      enablePlanningStage: false,
      enableBlockedStage: true,
      enableCancelledStage: true,
      confirmMigrateToBacklog: true,
    });
    expect(planningSwitch).toHaveAttribute("aria-checked", "false");
    expect(
      screen.getByText(/当前存在 0 条「待规划」Issue/),
    ).toBeInTheDocument();

    // 3. 关闭带存量的「已阻塞」阶段同样走确认迁移
    const blockedSwitch = screen.getByRole("switch", {
      name: "启用「已阻塞」阶段",
    });
    await user.click(blockedSwitch);
    const blockedDialog = await screen.findByRole("dialog", {
      name: "关闭「已阻塞」阶段",
    });
    expect(
      within(blockedDialog).getByText(/当前有 2 条处于「已阻塞」的 Issue/),
    ).toBeInTheDocument();
    await user.click(
      within(blockedDialog).getByRole("button", { name: "迁移至待办并关闭" }),
    );

    expect(await screen.findByText("5 列启用")).toBeInTheDocument();
    expect(updateSettingsMock).toHaveBeenNthCalledWith(2, {
      enablePlanningStage: false,
      enableBlockedStage: false,
      enableCancelledStage: true,
      confirmMigrateToBacklog: true,
    });
  });

  it("关闭存在存量的「已取消」时不弹确认弹窗且直接保存保留历史计数", async () => {
    const user = userEvent.setup();
    const initial: IssueBoardStageSettingsRecord = {
      enablePlanningStage: true,
      enableBlockedStage: true,
      enableCancelledStage: true,
      planningCount: 0,
      blockedCount: 0,
      cancelledCount: 4,
    };
    const updated: IssueBoardStageSettingsRecord = {
      ...initial,
      enableCancelledStage: false,
    };
    getSettingsMock.mockResolvedValueOnce(initial);
    updateSettingsMock.mockResolvedValueOnce(updated);

    renderBoardPanel();
    await screen.findByText(/历史记录（4 条）保留/);

    const cancelledSwitch = screen.getByRole("switch", {
      name: "启用「已取消」阶段",
    });
    await user.click(cancelledSwitch);

    expect(await screen.findByText("6 列启用")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(updateSettingsMock).toHaveBeenCalledWith({
      enablePlanningStage: true,
      enableBlockedStage: true,
      enableCancelledStage: false,
      confirmMigrateToBacklog: false,
    });
    expect(cancelledSwitch).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText(/历史记录（4 条）保留/)).toBeInTheDocument();
  });

  it("更新失败时展示本地化错误提示并保持开关真实状态不变", async () => {
    const user = userEvent.setup();
    getSettingsMock.mockResolvedValueOnce({
      enablePlanningStage: true,
      enableBlockedStage: true,
      enableCancelledStage: true,
      planningCount: 0,
      blockedCount: 0,
      cancelledCount: 0,
    });
    updateSettingsMock.mockRejectedValueOnce({
      code: "SETTINGS_VALIDATION_FAILED",
      reason: "stageMigrationConfirmationRequired",
      message: "Backend rejected",
    });

    renderBoardPanel();
    await screen.findByText("7 列启用");

    const planningSwitch = screen.getByRole("switch", {
      name: "启用「待规划」阶段",
    });
    await user.click(planningSwitch);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "存在处于「待规划」或「已阻塞」的活跃 Issue，请确认迁入待办后再关闭该阶段。",
    );
    expect(planningSwitch).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText("7 列启用")).toBeInTheDocument();
  });

  it("重新开启已关闭的阶段直接保存并恢复 7 列预览", async () => {
    const user = userEvent.setup();
    getSettingsMock.mockResolvedValueOnce({
      enablePlanningStage: false,
      enableBlockedStage: true,
      enableCancelledStage: true,
      planningCount: 0,
      blockedCount: 0,
      cancelledCount: 0,
    });
    updateSettingsMock.mockResolvedValueOnce({
      enablePlanningStage: true,
      enableBlockedStage: true,
      enableCancelledStage: true,
      planningCount: 0,
      blockedCount: 0,
      cancelledCount: 0,
    });

    renderBoardPanel();
    expect(await screen.findByText("6 列启用")).toBeInTheDocument();

    const planningSwitch = screen.getByRole("switch", {
      name: "启用「待规划」阶段",
    });
    expect(planningSwitch).toHaveAttribute("aria-checked", "false");

    await user.click(planningSwitch);

    expect(await screen.findByText("7 列启用")).toBeInTheDocument();
    expect(updateSettingsMock).toHaveBeenCalledWith({
      enablePlanningStage: true,
      enableBlockedStage: true,
      enableCancelledStage: true,
      confirmMigrateToBacklog: false,
    });
    expect(planningSwitch).toHaveAttribute("aria-checked", "true");
  });

  it("提交迁移期间锁定弹窗，按 Escape 不会提前关闭直至请求落盘", async () => {
    const user = userEvent.setup();
    let resolveUpdate!: (value: IssueBoardStageSettingsRecord) => void;
    getSettingsMock.mockResolvedValueOnce({
      enablePlanningStage: true,
      enableBlockedStage: true,
      enableCancelledStage: true,
      planningCount: 1,
      blockedCount: 0,
      cancelledCount: 0,
    });
    updateSettingsMock.mockReturnValueOnce(
      new Promise<IssueBoardStageSettingsRecord>((resolve) => {
        resolveUpdate = resolve;
      }),
    );

    renderBoardPanel();
    await screen.findByText(/当前存在 1 条「待规划」Issue/);

    await user.click(
      screen.getByRole("switch", { name: "启用「待规划」阶段" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "关闭「待规划」阶段",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "迁移至待办并关闭" }),
    );

    expect(within(dialog).getByRole("button", { name: "取消" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(
      screen.getByRole("dialog", { name: "关闭「待规划」阶段" }),
    ).toBeInTheDocument();

    resolveUpdate({
      enablePlanningStage: false,
      enableBlockedStage: true,
      enableCancelledStage: true,
      planningCount: 0,
      blockedCount: 0,
      cancelledCount: 0,
    });
    expect(await screen.findByText("6 列启用")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
