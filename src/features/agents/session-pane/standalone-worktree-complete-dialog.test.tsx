import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { StandaloneWorktreeCompleteDialog } from "./standalone-worktree-complete-dialog";

describe("StandaloneWorktreeCompleteDialog", () => {
  it("展示工作分支、目标分支、合并清理说明及取消/合并到 base 并完成按钮", () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();

    render(
      <I18nProvider fixedLocale="zh">
        <StandaloneWorktreeCompleteDialog
          open
          workspaceBranch="session/standalone-12"
          targetBranch="main"
          onCancel={onCancel}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("完成独立会话")).toBeInTheDocument();
    expect(
      screen.getByText(
        "将当前工作分支的提交合并到目标分支，并清理 Worktree 后关闭此会话。",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("工作分支")).toBeInTheDocument();
    expect(screen.getByText("session/standalone-12")).toBeInTheDocument();
    expect(screen.getByText("目标分支")).toBeInTheDocument();
    expect(screen.getByText("main")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onCancel).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "合并到 base 并完成" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("分支缺失时回退显示短横线，且 open=false 时不渲染弹窗", () => {
    const onCancel = vi.fn();
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <StandaloneWorktreeCompleteDialog
          open
          workspaceBranch={null}
          targetBranch="   "
          onCancel={onCancel}
          onConfirm={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getAllByText("-")).toHaveLength(2);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider fixedLocale="zh">
        <StandaloneWorktreeCompleteDialog
          open={false}
          workspaceBranch="feat/x"
          targetBranch="main"
          onCancel={onCancel}
          onConfirm={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
