import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/i18n";
import { RemoteCloseRetryDialog } from "./remote-close-retry-dialog";
import type { RemoteCloseRetryDialogState } from "./use-remote-close-retry-prompt";

function createState(
  overrides: Partial<RemoteCloseRetryDialogState> = {},
): RemoteCloseRetryDialogState {
  return {
    attemptId: 1,
    reasonMessage: "远端平台暂时不可用。",
    detail: "owner/repo#42: unavailable",
    failedTargets: ["owner/repo#42", "owner/repo#43"],
    ...overrides,
  };
}

describe("RemoteCloseRetryDialog", () => {
  it("state 为 null 时不渲染弹窗", () => {
    render(
      <I18nProvider initialLocale="zh">
        <RemoteCloseRetryDialog state={null} onConfirm={vi.fn()} />
      </I18nProvider>,
    );

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("展示错误原因、详情与失败目标，默认勾选且仅渲染单个确认按钮", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();

    render(
      <I18nProvider initialLocale="zh">
        <RemoteCloseRetryDialog state={createState()} onConfirm={onConfirm} />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("远端 Issue 关闭失败");
    expect(dialog).toHaveTextContent("无法关闭关联的远端 Issue");
    expect(dialog).toHaveTextContent("远端平台暂时不可用。");
    expect(dialog).toHaveTextContent("owner/repo#42: unavailable");
    expect(dialog).toHaveTextContent("关闭失败的远端 Issue");
    expect(dialog).toHaveTextContent("owner/repo#42");
    expect(dialog).toHaveTextContent("owner/repo#43");

    const checkbox = within(dialog).getByRole("checkbox", {
      name: "重试关闭远端 Issue",
    });
    expect(checkbox).toBeChecked();

    const buttons = within(dialog).getAllByRole("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveTextContent("确认");

    await user.click(buttons[0]);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith("retry");
  });

  it("detail 与 reasonMessage 相同或为空时不重复渲染，failedTargets 为空时隐藏列表", async () => {
    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <RemoteCloseRetryDialog
          state={createState({
            detail: "远端平台暂时不可用。",
            failedTargets: [],
          })}
          onConfirm={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getAllByText("远端平台暂时不可用。")).toHaveLength(1);
    expect(dialog).not.toHaveTextContent("关闭失败的远端 Issue");
    expect(within(dialog).queryByRole("list")).not.toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <RemoteCloseRetryDialog
          state={createState({
            attemptId: 2,
            detail: "   ",
            failedTargets: [],
          })}
          onConfirm={vi.fn()}
        />
      </I18nProvider>,
    );

    const updatedDialog = await screen.findByRole("dialog");
    const reasonParagraph =
      within(updatedDialog).getByText("远端平台暂时不可用。");
    expect(reasonParagraph.parentElement?.querySelectorAll("p")).toHaveLength(
      1,
    );
    expect(
      within(updatedDialog).getAllByText("远端平台暂时不可用。"),
    ).toHaveLength(1);
    expect(updatedDialog).not.toHaveTextContent("关闭失败的远端 Issue");
  });

  it("取消勾选后点确认回传 skip，attemptId 变化后重置为勾选并回传 retry", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <RemoteCloseRetryDialog
          state={createState({ attemptId: 1 })}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog");
    const checkbox = within(dialog).getByRole("checkbox", {
      name: "重试关闭远端 Issue",
    });
    await user.click(checkbox);
    expect(checkbox).not.toBeChecked();

    await user.click(within(dialog).getByRole("button", { name: "确认" }));
    expect(onConfirm).toHaveBeenNthCalledWith(1, "skip");

    rerender(
      <I18nProvider initialLocale="zh">
        <RemoteCloseRetryDialog
          state={createState({ attemptId: 2 })}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    );

    const nextDialog = await screen.findByRole("dialog");
    const nextCheckbox = within(nextDialog).getByRole("checkbox", {
      name: "重试关闭远端 Issue",
    });
    expect(nextCheckbox).toBeChecked();

    await user.click(within(nextDialog).getByRole("button", { name: "确认" }));
    expect(onConfirm).toHaveBeenNthCalledWith(2, "retry");
  });

  it("按 Escape 或点击遮罩均不能关闭弹窗且不触发 onConfirm", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();

    render(
      <I18nProvider initialLocale="zh">
        <RemoteCloseRetryDialog state={createState()} onConfirm={onConfirm} />
      </I18nProvider>,
    );

    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");

    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    expect(overlay).not.toBeNull();
    if (overlay) {
      await user.click(overlay);
    }

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
