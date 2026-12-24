import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import type { EditRemoteSyncRetryDialogState } from "../use-issue-edit-remote-sync-retry";
import { IssueEditRemoteSyncRetryDialog } from "./issue-edit-remote-sync-retry-dialog";

function createState(
  overrides: Partial<EditRemoteSyncRetryDialogState> = {},
): EditRemoteSyncRetryDialogState {
  return {
    attemptId: 1,
    reasonMessage: "远端平台暂时不可用。",
    detail: "GH #42: unavailable",
    failedTargets: ["GH #42", "GL #43"],
    ...overrides,
  };
}

describe("IssueEditRemoteSyncRetryDialog", () => {
  it("state 为 null 时不渲染弹窗", () => {
    render(
      <I18nProvider initialLocale="zh">
        <IssueEditRemoteSyncRetryDialog state={null} onDecision={vi.fn()} />
      </I18nProvider>,
    );

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("展示标题、说明、原因、详情与失败目标，默认勾选并渲染取消与确认按钮", async () => {
    const user = userEvent.setup();
    const onDecision = vi.fn();

    render(
      <I18nProvider initialLocale="zh">
        <IssueEditRemoteSyncRetryDialog
          state={createState()}
          onDecision={onDecision}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("远端 Issue 同步失败");
    expect(dialog).toHaveTextContent(
      "保存前无法同步更新关联的远端 Issue。你可以重试同步，或取消勾选以跳过远端同步并直接保存到本地。",
    );
    expect(dialog).toHaveTextContent("远端平台暂时不可用。");
    expect(dialog).toHaveTextContent("GH #42: unavailable");
    expect(dialog).toHaveTextContent("同步失败的远端 Issue");
    expect(dialog).toHaveTextContent("GH #42");
    expect(dialog).toHaveTextContent("GL #43");

    const checkbox = within(dialog).getByRole("checkbox", {
      name: "重试同步到远端 Issue",
    });
    expect(checkbox).toBeChecked();

    const cancelButton = within(dialog).getByRole("button", { name: "取消" });
    const confirmButton = within(dialog).getByRole("button", { name: "确认" });
    expect(cancelButton).toBeInTheDocument();

    await user.click(confirmButton);
    expect(onDecision).toHaveBeenCalledTimes(1);
    expect(onDecision).toHaveBeenCalledWith("retry");
  });

  it("detail 与 reasonMessage 相同或为空白时不重复渲染，failedTargets 为空时隐藏目标区", async () => {
    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <IssueEditRemoteSyncRetryDialog
          state={createState({
            detail: "  远端平台暂时不可用。  ",
            failedTargets: [],
          })}
          onDecision={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getAllByText("远端平台暂时不可用。")).toHaveLength(1);
    expect(dialog).not.toHaveTextContent("同步失败的远端 Issue");
    expect(within(dialog).queryByRole("list")).not.toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <IssueEditRemoteSyncRetryDialog
          state={createState({
            attemptId: 2,
            detail: "   ",
            failedTargets: [],
          })}
          onDecision={vi.fn()}
        />
      </I18nProvider>,
    );

    const updatedDialog = await screen.findByRole("dialog");
    const reasonParagraph =
      within(updatedDialog).getByText("远端平台暂时不可用。");
    expect(reasonParagraph.parentElement?.querySelectorAll("p")).toHaveLength(
      1,
    );
    expect(updatedDialog).not.toHaveTextContent("同步失败的远端 Issue");
  });

  it("取消勾选点确认回传 skip，attemptId 变更后重置勾选并回传 retry", async () => {
    const user = userEvent.setup();
    const onDecision = vi.fn();

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <IssueEditRemoteSyncRetryDialog
          state={createState({ attemptId: 1 })}
          onDecision={onDecision}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog");
    const checkbox = within(dialog).getByRole("checkbox", {
      name: "重试同步到远端 Issue",
    });
    await user.click(checkbox);
    expect(checkbox).not.toBeChecked();

    await user.click(within(dialog).getByRole("button", { name: "确认" }));
    expect(onDecision).toHaveBeenNthCalledWith(1, "skip");

    rerender(
      <I18nProvider initialLocale="zh">
        <IssueEditRemoteSyncRetryDialog
          state={createState({ attemptId: 2 })}
          onDecision={onDecision}
        />
      </I18nProvider>,
    );

    const nextDialog = await screen.findByRole("dialog");
    const nextCheckbox = within(nextDialog).getByRole("checkbox", {
      name: "重试同步到远端 Issue",
    });
    expect(nextCheckbox).toBeChecked();

    await user.click(within(nextDialog).getByRole("button", { name: "确认" }));
    expect(onDecision).toHaveBeenNthCalledWith(2, "retry");
  });

  it("点击取消、按 Escape 或点击遮罩均触发 onDecision(cancel)", async () => {
    const user = userEvent.setup();
    const onDecision = vi.fn();

    render(
      <I18nProvider initialLocale="zh">
        <IssueEditRemoteSyncRetryDialog
          state={createState()}
          onDecision={onDecision}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(onDecision).toHaveBeenNthCalledWith(1, "cancel");

    await user.keyboard("{Escape}");
    expect(onDecision).toHaveBeenNthCalledWith(2, "cancel");

    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    expect(overlay).not.toBeNull();
    if (overlay) {
      await user.click(overlay);
    }
    expect(onDecision).toHaveBeenNthCalledWith(3, "cancel");
  });
});
