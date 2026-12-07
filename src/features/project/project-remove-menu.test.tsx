import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { ProjectRemoveMenu } from "./project-remove-menu";
import { deleteProject, removeProjectFromList } from "./project-commands";

vi.mock("./project-commands", () => ({
  removeProjectFromList: vi.fn(),
  deleteProject: vi.fn(),
}));

const removeProjectFromListMock = vi.mocked(removeProjectFromList);
const deleteProjectMock = vi.mocked(deleteProject);

async function openMenuItem(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) {
  await user.click(screen.getByRole("button", { name: "更多操作" }));
  const menuItem = await screen.findByRole("menuitem", { name });
  // Base UI 弹层在定位完成前会把菜单项设为 pointer-events: none。
  // userEvent.click 在元素不可点时会抛错；真实点击会落在遮罩上，菜单关闭且动作不触发。
  await waitFor(() => {
    expect(window.getComputedStyle(menuItem).pointerEvents).not.toBe("none");
  });
  await user.click(menuItem);
}

function renderMenu(
  overrides: {
    projectName?: string;
    onOpenInCurrentWindow?: () => Promise<void>;
    onOpenInNewWindow?: () => Promise<void>;
    onRemoved?: () => Promise<void>;
    onError?: (message: string) => void;
  } = {},
) {
  const onOpenInCurrentWindow =
    overrides.onOpenInCurrentWindow ?? vi.fn().mockResolvedValue(undefined);
  const onOpenInNewWindow =
    overrides.onOpenInNewWindow ?? vi.fn().mockResolvedValue(undefined);
  const onRemoved = overrides.onRemoved ?? vi.fn().mockResolvedValue(undefined);

  const props = {
    messagesSource: "projectHome" as const,
    projectId: 7,
    onOpenInCurrentWindow,
    onOpenInNewWindow,
    onRemoved,
    onError: overrides.onError,
    ...(overrides.projectName !== undefined
      ? { projectName: overrides.projectName }
      : {}),
  };

  return {
    onOpenInCurrentWindow,
    onOpenInNewWindow,
    onRemoved,
    ...render(
      <I18nProvider initialLocale="zh">
        <ProjectRemoveMenu {...props} />
      </I18nProvider>,
    ),
  };
}

describe("ProjectRemoveMenu", () => {
  beforeEach(() => {
    removeProjectFromListMock.mockReset();
    removeProjectFromListMock.mockResolvedValue(undefined);
    deleteProjectMock.mockReset();
    deleteProjectMock.mockResolvedValue(undefined);
  });

  it("calls open in current window without opening the project row", async () => {
    const user = userEvent.setup();
    const { onOpenInCurrentWindow, onOpenInNewWindow } = renderMenu();

    await openMenuItem(user, "在当前窗口打开");

    await waitFor(() => {
      expect(onOpenInCurrentWindow).toHaveBeenCalledTimes(1);
    });
    expect(onOpenInNewWindow).not.toHaveBeenCalled();
  });

  it("calls open in new window", async () => {
    const user = userEvent.setup();
    const { onOpenInCurrentWindow, onOpenInNewWindow } = renderMenu();

    await openMenuItem(user, "在新窗口打开");

    await waitFor(() => {
      expect(onOpenInNewWindow).toHaveBeenCalledTimes(1);
    });
    expect(onOpenInCurrentWindow).not.toHaveBeenCalled();
  });

  it("does not call remove when confirmation is cancelled", async () => {
    const user = userEvent.setup();
    const { onRemoved } = renderMenu();

    await openMenuItem(user, "从列表中移除");
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("移除项目");
    expect(dialog).not.toHaveTextContent("「」");
    expect(
      within(dialog).getByRole("checkbox", {
        name: /同时彻底删除该项目的所有历史数据/,
      }),
    ).not.toBeChecked();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));

    expect(removeProjectFromListMock).not.toHaveBeenCalled();
    expect(onRemoved).not.toHaveBeenCalled();
  });

  it("calls remove and refreshes after confirmation", async () => {
    const user = userEvent.setup();
    const { onRemoved } = renderMenu({ projectName: "RedWhisk" });

    await openMenuItem(user, "从列表中移除");
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("移除项目「RedWhisk」");
    await user.click(
      within(dialog).getByRole("button", { name: "从列表移除" }),
    );

    await waitFor(() => {
      expect(removeProjectFromListMock).toHaveBeenCalledWith({ projectId: 7 });
    });
    await waitFor(() => {
      expect(onRemoved).toHaveBeenCalledTimes(1);
    });
  });

  it("does not call delete when confirmation is cancelled", async () => {
    const user = userEvent.setup();
    const { onRemoved } = renderMenu({ projectName: "RedWhisk" });

    await openMenuItem(user, "删除项目");
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("checkbox", {
        name: /同时彻底删除该项目的所有历史数据/,
      }),
    ).toBeChecked();
    expect(dialog).toHaveTextContent("彻底删除后不可恢复");
    await user.click(within(dialog).getByRole("button", { name: "取消" }));

    expect(deleteProjectMock).not.toHaveBeenCalled();
    expect(onRemoved).not.toHaveBeenCalled();
  });

  it("calls delete and refreshes after confirmation", async () => {
    const user = userEvent.setup();
    const { onRemoved } = renderMenu({ projectName: "RedWhisk" });

    await openMenuItem(user, "删除项目");
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "彻底删除项目及数据" }),
    );

    await waitFor(() => {
      expect(deleteProjectMock).toHaveBeenCalledWith({ projectId: 7 });
    });
    await waitFor(() => {
      expect(onRemoved).toHaveBeenCalledTimes(1);
    });
    expect(removeProjectFromListMock).not.toHaveBeenCalled();
  });

  it("allows toggling purge checkbox inside dialog to switch between remove and delete", async () => {
    const user = userEvent.setup();
    const { onRemoved } = renderMenu({ projectName: "RedWhisk" });

    await openMenuItem(user, "从列表中移除");
    const removeDialog = await screen.findByRole("dialog");
    await user.click(
      within(removeDialog).getByRole("checkbox", {
        name: /同时彻底删除该项目的所有历史数据/,
      }),
    );
    await user.click(
      within(removeDialog).getByRole("button", { name: "彻底删除项目及数据" }),
    );
    await waitFor(() => {
      expect(deleteProjectMock).toHaveBeenCalledWith({ projectId: 7 });
    });
    expect(removeProjectFromListMock).not.toHaveBeenCalled();

    deleteProjectMock.mockClear();

    await openMenuItem(user, "删除项目");
    const deleteDialog = await screen.findByRole("dialog");
    await user.click(
      within(deleteDialog).getByRole("checkbox", {
        name: /同时彻底删除该项目的所有历史数据/,
      }),
    );
    await user.click(
      within(deleteDialog).getByRole("button", { name: "从列表移除" }),
    );
    await waitFor(() => {
      expect(removeProjectFromListMock).toHaveBeenCalledWith({ projectId: 7 });
    });
    expect(deleteProjectMock).not.toHaveBeenCalled();
    expect(onRemoved).toHaveBeenCalledTimes(2);
  });

  it("keeps dialog open and forwards error when remove or delete fails", async () => {
    const user = userEvent.setup();
    const onError = vi.fn();
    const onRemoved = vi.fn().mockResolvedValue(undefined);
    removeProjectFromListMock.mockRejectedValueOnce({
      code: "PROJECT_VALIDATION_FAILED",
      message: "fallback",
      reason: "projectRunningTurnActive",
    });

    renderMenu({ projectName: "RedWhisk", onError, onRemoved });

    await openMenuItem(user, "从列表中移除");
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "从列表移除" }),
    );

    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(
      "该项目存在正在运行的会话，请先停止后再移除或删除。",
    );
    expect(onError).toHaveBeenCalledWith(
      "该项目存在正在运行的会话，请先停止后再移除或删除。",
    );
    expect(onRemoved).not.toHaveBeenCalled();
  });
});
