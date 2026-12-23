import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import {
  StepProgressDialog,
  type StepProgressItem,
} from "./step-progress-dialog";

const sampleSteps: StepProgressItem[] = [
  {
    key: "creating_worktree",
    label: "创建工作树",
    detail: "git worktree add -B feat/1 /tmp/wt main",
    fullDetail: "git worktree add -B feat/1 /tmp/wt main",
    status: "done",
  },
  {
    key: "copying_worktree_includes",
    label: "复制包含清单",
    detail: ".worktreeinclude",
    status: "active",
  },
  {
    key: "running_setup_command",
    label: "执行初始化命令",
    detail: "pnpm install ; pnpm build",
    fullDetail: "pnpm install\npnpm build",
    status: "pending",
  },
  {
    key: "starting_session",
    label: "启动会话",
    status: "pending",
  },
];

describe("StepProgressDialog", () => {
  it("打开时焦点落在对话框容器，无关闭按钮，Escape 与遮罩点击不关闭", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(
      <StepProgressDialog
        onOpenChange={onOpenChange}
        open
        steps={sampleSteps}
        title="正在启动会话"
      />,
    );

    const dialog = await screen.findByRole("dialog");
    await waitFor(() => {
      expect(dialog).toHaveFocus();
    });
    expect(within(dialog).queryByRole("button")).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();

    await user.keyboard("{Escape}");
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    expect(overlay).not.toBeNull();
    if (overlay) {
      await user.click(overlay);
    }
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("显式传入 dismissible={false} 且同时传入 closeLabel 与 onOpenChange 时仍拦截关闭且不渲染关闭按钮", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(
      <StepProgressDialog
        closeLabel="关闭提交进度"
        dismissible={false}
        onOpenChange={onOpenChange}
        open
        steps={sampleSteps}
        title="正在提交"
      />,
    );

    const dialog = await screen.findByRole("dialog");
    await waitFor(() => {
      expect(dialog).toHaveFocus();
    });
    expect(
      within(dialog).queryByRole("button", { name: "关闭提交进度" }),
    ).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();

    await user.keyboard("{Escape}");
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    expect(overlay).not.toBeNull();
    if (overlay) {
      await user.click(overlay);
    }
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("dismissible={true} 且提供 closeLabel 时在头部计数旁渲染关闭按钮，初始焦点仍在容器，且三路关闭均触发 onOpenChange(false)", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(
      <StepProgressDialog
        closeLabel="关闭提交进度"
        dismissible
        onOpenChange={onOpenChange}
        open
        steps={sampleSteps}
        title="正在等待自动提交"
      />,
    );

    const dialog = await screen.findByRole("dialog");
    const closeButton = within(dialog).getByRole("button", {
      name: "关闭提交进度",
    });
    const counter = within(dialog).getByText("2 / 4");
    expect(closeButton.parentElement).toBe(counter.parentElement);

    await waitFor(() => {
      expect(dialog).toHaveFocus();
    });
    expect(closeButton).not.toHaveFocus();

    await user.click(closeButton);
    expect(onOpenChange).toHaveBeenNthCalledWith(1, false);

    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenNthCalledWith(2, false);

    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    expect(overlay).not.toBeNull();
    if (overlay) {
      await user.click(overlay);
    }
    expect(onOpenChange).toHaveBeenNthCalledWith(3, false);
    expect(onOpenChange).toHaveBeenCalledTimes(3);
  });

  it("dismissible={true} 且省略 onOpenChange 时触发关闭不抛异常", async () => {
    const user = userEvent.setup();
    render(
      <StepProgressDialog
        closeLabel="关闭提交进度"
        dismissible
        open
        steps={sampleSteps}
        title="正在等待自动提交"
      />,
    );

    const dialog = await screen.findByRole("dialog");
    const closeButton = within(dialog).getByRole("button", {
      name: "关闭提交进度",
    });
    await expect(user.click(closeButton)).resolves.toBeUndefined();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("遵循设计系统容器圆角、边框、表面色与宽度样式且 open=false 时不渲染", () => {
    const { rerender } = render(
      <StepProgressDialog
        open={false}
        steps={sampleSteps}
        title="正在启动会话"
      />,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    rerender(
      <StepProgressDialog open steps={sampleSteps} title="正在启动会话" />,
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog.className).toContain("rounded-[var(--radius-dialog)]");
    expect(dialog.className).toContain("border-[var(--color-border)]");
    expect(dialog.className).toContain("bg-[var(--color-surface)]");
    expect(dialog.className).toContain("max-w-[min(calc(100%-2rem),28.75rem)]");
    expect(dialog).toHaveClass("grid-cols-1", "min-w-0", "overflow-hidden");

    const heading = screen.getByRole("heading", { name: "正在启动会话" });
    expect(heading).toHaveClass("min-w-0", "truncate");
    expect(heading.parentElement).toHaveClass("min-w-0");

    expect(screen.getByRole("list")).toHaveClass("min-w-0");
  });

  it("省略 counterText 时自动推导 1/4、2/4、1/1、全完成 4/4 与空步不渲染计数", () => {
    const firstActive: StepProgressItem[] = sampleSteps.map((step, index) => ({
      ...step,
      status: index === 0 ? "active" : "pending",
    }));
    const { rerender } = render(
      <StepProgressDialog open steps={firstActive} title="正在启动会话" />,
    );
    expect(screen.getByText("1 / 4")).toBeInTheDocument();

    rerender(
      <StepProgressDialog open steps={sampleSteps} title="正在启动会话" />,
    );
    expect(screen.getByText("2 / 4")).toBeInTheDocument();

    rerender(
      <StepProgressDialog
        open
        steps={[
          {
            key: "starting_session",
            label: "启动会话",
            status: "active",
          },
        ]}
        title="正在启动会话"
      />,
    );
    expect(screen.getByText("1 / 1")).toBeInTheDocument();

    const allDone: StepProgressItem[] = sampleSteps.map((step) => ({
      ...step,
      status: "done",
    }));
    rerender(<StepProgressDialog open steps={allDone} title="正在启动会话" />);
    expect(screen.getByText("4 / 4")).toBeInTheDocument();

    const allPending: StepProgressItem[] = sampleSteps.map((step) => ({
      ...step,
      status: "pending",
    }));
    rerender(
      <StepProgressDialog open steps={allPending} title="正在启动会话" />,
    );
    expect(screen.getByText("1 / 4")).toBeInTheDocument();

    rerender(<StepProgressDialog open steps={[]} title="正在启动会话" />);
    expect(screen.queryByText(/^\d+\s*\/\s*\d+$/)).not.toBeInTheDocument();
  });

  it("显式传入 counterText 时覆盖自动推导计数，传入空串时隐藏计数", () => {
    const { rerender } = render(
      <StepProgressDialog
        counterText="3 / 5"
        open
        steps={sampleSteps}
        title="正在启动会话"
      />,
    );

    expect(screen.getByText("3 / 5")).toBeInTheDocument();
    expect(screen.queryByText("2 / 4")).not.toBeInTheDocument();

    rerender(
      <StepProgressDialog
        counterText=""
        open
        steps={sampleSteps}
        title="正在启动会话"
      />,
    );

    expect(screen.queryByText(/^\d+\s*\/\s*\d+$/)).not.toBeInTheDocument();
  });

  it("省略 activeStepIndex 时仅对活动步设 aria-current='step'，全 done 时无 aria-current", () => {
    const { rerender } = render(
      <StepProgressDialog open steps={sampleSteps} title="正在启动会话" />,
    );

    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(4);
    expect(items[0]).toHaveAttribute("data-step-key", "creating_worktree");
    expect(items[0]).toHaveAttribute("data-step-status", "done");
    expect(items[0]).not.toHaveAttribute("aria-current");

    expect(items[1]).toHaveAttribute(
      "data-step-key",
      "copying_worktree_includes",
    );
    expect(items[1]).toHaveAttribute("data-step-status", "active");
    expect(items[1]).toHaveAttribute("aria-current", "step");

    expect(items[2]).toHaveAttribute("data-step-status", "pending");
    expect(items[2]).not.toHaveAttribute("aria-current");

    const allDone = sampleSteps.map((step) => ({
      ...step,
      status: "done" as const,
    }));
    rerender(<StepProgressDialog open steps={allDone} title="正在启动会话" />);
    for (const item of screen.getAllByRole("listitem")) {
      expect(item).not.toHaveAttribute("aria-current");
    }
  });

  it("显式传入 activeStepIndex 时覆盖自动推导的活动步与计数", () => {
    render(
      <StepProgressDialog
        activeStepIndex={2}
        open
        steps={sampleSteps}
        title="正在启动会话"
      />,
    );

    expect(screen.getByText("3 / 4")).toBeInTheDocument();
    const items = screen.getAllByRole("listitem");
    expect(items[1]).not.toHaveAttribute("aria-current");
    expect(items[2]).toHaveAttribute("aria-current", "step");
  });

  it("显式传入 activeStepIndex={0} 时覆盖下标 1 的 active 状态并正确渲染标题与步骤文案", () => {
    render(
      <StepProgressDialog
        activeStepIndex={0}
        open
        steps={sampleSteps}
        title="正在启动会话"
      />,
    );

    expect(
      screen.getByRole("heading", { name: "正在启动会话" }),
    ).toBeInTheDocument();
    expect(screen.getByText("1 / 4")).toBeInTheDocument();

    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(sampleSteps.length);
    sampleSteps.forEach((step, index) => {
      expect(within(items[index]).getByText(step.label)).toBeInTheDocument();
    });
    expect(items[0]).toHaveAttribute("aria-current", "step");
    expect(items[1]).toHaveAttribute("data-step-status", "active");
    expect(items[1]).not.toHaveAttribute("aria-current");
  });

  it("明细使用 truncate 类且 title 精确处理 fullDetail、仅 detail 与无明细三种情况", () => {
    render(
      <StepProgressDialog
        open
        steps={[
          ...sampleSteps,
          {
            key: "blank_detail",
            label: "空白明细",
            detail: "   ",
            status: "pending",
          },
          {
            key: "blank_full_detail",
            label: "空白完整明细",
            detail: "回退明细",
            fullDetail: "   ",
            status: "pending",
          },
        ]}
        title="正在启动会话"
      />,
    );

    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(6);
    for (const item of items) {
      expect(item).toHaveClass("min-w-0");
    }

    const firstDetail = screen.getByText(
      "git worktree add -B feat/1 /tmp/wt main",
    );
    expect(firstDetail).toHaveClass("min-w-0", "truncate");

    const withFullDetail = screen.getByText("pnpm install ; pnpm build");
    expect(withFullDetail).toHaveClass("min-w-0", "truncate");
    expect(withFullDetail).toHaveAttribute("title", "pnpm install\npnpm build");

    const withOnlyDetail = screen.getByText(".worktreeinclude");
    expect(withOnlyDetail).toHaveClass("min-w-0", "truncate");
    expect(withOnlyDetail).toHaveAttribute("title", ".worktreeinclude");

    const withBlankFullDetail = screen.getByText("回退明细");
    expect(withBlankFullDetail).toHaveAttribute("title", "回退明细");

    expect(items[3].querySelector("[title]")).toBeNull();
    expect(items[4].querySelector("[title]")).toBeNull();
  });
});
