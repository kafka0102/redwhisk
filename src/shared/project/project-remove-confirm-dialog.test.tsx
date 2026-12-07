import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/i18n";
import { ProjectRemoveConfirmDialog } from "./project-remove-confirm-dialog";

describe("ProjectRemoveConfirmDialog", () => {
  it("省略 defaultPurgeHistory 时默认未勾选，确认传入 false 且不展示危险警示", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onConfirm = vi.fn().mockResolvedValue(undefined);

    render(
      <I18nProvider initialLocale="zh">
        <ProjectRemoveConfirmDialog
          open
          projectName="RedWhisk"
          onOpenChange={onOpenChange}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("移除项目「RedWhisk」");
    expect(dialog).toHaveTextContent("默认仅将该仓库从项目列表中移除");
    expect(dialog).not.toHaveTextContent("彻底删除后不可恢复");

    const checkbox = within(dialog).getByRole("checkbox", {
      name: /同时彻底删除该项目的所有历史数据/,
    });
    expect(checkbox).not.toBeChecked();

    const confirmButton = within(dialog).getByRole("button", {
      name: "从列表移除",
    });
    expect(confirmButton).not.toHaveClass("text-destructive");

    await user.click(confirmButton);

    await waitFor(() => {
      expect(onConfirm).toHaveBeenCalledWith(false);
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("传入 defaultPurgeHistory=true 时默认勾选并呈现红底危险警示与破坏性确认按钮", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onConfirm = vi.fn().mockResolvedValue(undefined);

    render(
      <I18nProvider initialLocale="zh">
        <ProjectRemoveConfirmDialog
          open
          defaultPurgeHistory
          projectName="RedWhisk"
          onOpenChange={onOpenChange}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog");
    const checkbox = within(dialog).getByRole("checkbox", {
      name: /同时彻底删除该项目的所有历史数据/,
    });
    expect(checkbox).toBeChecked();
    expect(dialog).toHaveTextContent("彻底删除后不可恢复");

    const confirmButton = within(dialog).getByRole("button", {
      name: "彻底删除项目及数据",
    });
    expect(confirmButton).toHaveClass("text-destructive");

    await user.click(confirmButton);

    await waitFor(() => {
      expect(onConfirm).toHaveBeenCalledWith(true);
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("在弹窗内手动勾选与取消勾选复选框可切换两态警示、按钮与提交参数", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <ProjectRemoveConfirmDialog
          open
          projectName="RedWhisk"
          onOpenChange={vi.fn()}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog");
    const checkbox = within(dialog).getByRole("checkbox", {
      name: /同时彻底删除该项目的所有历史数据/,
    });
    await user.click(checkbox);
    expect(checkbox).toBeChecked();
    expect(dialog).toHaveTextContent("彻底删除后不可恢复");

    await user.click(
      within(dialog).getByRole("button", { name: "彻底删除项目及数据" }),
    );
    await waitFor(() => {
      expect(onConfirm).toHaveBeenLastCalledWith(true);
    });

    rerender(
      <I18nProvider initialLocale="zh">
        <ProjectRemoveConfirmDialog
          open
          defaultPurgeHistory
          projectName="RedWhisk"
          onOpenChange={vi.fn()}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    );

    const updatedCheckbox = within(screen.getByRole("dialog")).getByRole(
      "checkbox",
      { name: /同时彻底删除该项目的所有历史数据/ },
    );
    expect(updatedCheckbox).toBeChecked();
    await user.click(updatedCheckbox);
    expect(updatedCheckbox).not.toBeChecked();
    expect(screen.getByRole("dialog")).not.toHaveTextContent(
      "彻底删除后不可恢复",
    );

    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "从列表移除",
      }),
    );
    await waitFor(() => {
      expect(onConfirm).toHaveBeenLastCalledWith(false);
    });
  });

  it("取消后重新打开弹窗时重置复选框与错误提示，且支持空项目名回退标题", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn().mockRejectedValueOnce(new Error("boom"));

    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <I18nProvider initialLocale="zh">
          <button type="button" onClick={() => setOpen(true)}>
            重新打开
          </button>
          <ProjectRemoveConfirmDialog
            open={open}
            projectName=""
            onOpenChange={setOpen}
            onConfirm={onConfirm}
          />
        </I18nProvider>
      );
    }

    render(<Harness />);

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("移除项目");
    expect(dialog).not.toHaveTextContent("「」");

    const checkbox = within(dialog).getByRole("checkbox", {
      name: /同时彻底删除该项目的所有历史数据/,
    });
    await user.click(checkbox);
    expect(checkbox).toBeChecked();

    await user.click(
      within(dialog).getByRole("button", { name: "彻底删除项目及数据" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("boom");

    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "重新打开" }));
    const reopenedDialog = await screen.findByRole("dialog");
    expect(
      within(reopenedDialog).getByRole("checkbox", {
        name: /同时彻底删除该项目的所有历史数据/,
      }),
    ).not.toBeChecked();
    expect(within(reopenedDialog).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("提交期间禁用复选框、取消和确认按钮，并在抛错时保留弹窗展示 projectRunningTurnActive 本地化错误", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    let rejectConfirm!: (error: unknown) => void;
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectConfirm = reject;
        }),
    );

    render(
      <I18nProvider initialLocale="zh">
        <ProjectRemoveConfirmDialog
          open
          projectName="RedWhisk"
          onOpenChange={onOpenChange}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog");
    const checkbox = within(dialog).getByRole("checkbox", {
      name: /同时彻底删除该项目的所有历史数据/,
    });
    const cancelButton = within(dialog).getByRole("button", { name: "取消" });
    const confirmButton = within(dialog).getByRole("button", {
      name: "从列表移除",
    });

    await user.click(confirmButton);

    await waitFor(() => {
      expect(checkbox).toHaveAttribute("aria-disabled", "true");
      expect(cancelButton).toBeDisabled();
      expect(confirmButton).toBeDisabled();
    });

    rejectConfirm({
      code: "PROJECT_VALIDATION_FAILED",
      message: "fallback",
      reason: "projectRunningTurnActive",
    });

    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(
      "该项目存在正在运行的会话，请先停止后再移除或删除。",
    );
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(cancelButton).not.toBeDisabled();
    expect(confirmButton).not.toBeDisabled();
  });

  it("提交期间按 Escape 不关闭弹窗，且保持打开时 defaultPurgeHistory 变化也会重置勾选与错误", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    let rejectConfirm!: (error: unknown) => void;
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectConfirm = reject;
        }),
    );

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <ProjectRemoveConfirmDialog
          open
          projectName="RedWhisk"
          defaultPurgeHistory={false}
          onOpenChange={onOpenChange}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "从列表移除" }),
    );
    await user.keyboard("{Escape}");
    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    rejectConfirm(new Error("remove failed"));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "remove failed",
    );

    rerender(
      <I18nProvider initialLocale="zh">
        <ProjectRemoveConfirmDialog
          open
          projectName="RedWhisk"
          defaultPurgeHistory
          onOpenChange={onOpenChange}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    );

    expect(
      within(screen.getByRole("dialog")).getByRole("checkbox", {
        name: /同时彻底删除该项目的所有历史数据/,
      }),
    ).toBeChecked();
    expect(
      within(screen.getByRole("dialog")).queryByRole("alert"),
    ).not.toBeInTheDocument();
  });

  it("非提交态打开弹窗时按 Escape 会触发 onOpenChange(false)", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onConfirm = vi.fn().mockResolvedValue(undefined);

    render(
      <I18nProvider initialLocale="zh">
        <ProjectRemoveConfirmDialog
          open
          projectName="RedWhisk"
          onOpenChange={onOpenChange}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    );

    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");

    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
