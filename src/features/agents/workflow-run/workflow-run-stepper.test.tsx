import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { WorkflowRunNodeRecord } from "../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { WorkflowRunStepper } from "./workflow-run-stepper";

const mkStep = (
  nodeId: string,
  nodeOrder: number,
  name: string,
  nodeType: WorkflowRunNodeRecord["nodeType"],
  status: WorkflowRunNodeRecord["status"],
  sessionId: number | null = null,
) =>
  ({
    id: nodeOrder + 1,
    runId: 12,
    nodeId,
    nodeOrder,
    name,
    nodeType,
    status,
    sessionId,
  }) as WorkflowRunNodeRecord;

describe("WorkflowRunStepper", () => {
  it("按 nodeOrder 渲染 7 种节点状态点与语义样式，有 sessionId 触发回调、无 sessionId 禁用", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const nodes = [
      mkStep("n-skip", 4, "跳过阶段", "agent", "skipped"),
      mkStep("n-pass", 0, "需求分析", "interactive", "succeeded", 501),
      mkStep("n-run", 1, "编码实现", "agent", "running", 502),
      mkStep("n-wait", 2, "人工审批", "approval", "waiting_approval"),
      mkStep("n-fail", 3, "脚本检查", "script", "failed"),
      mkStep("n-stale", 5, "待重跑阶段", "agent", "stale"),
      mkStep("n-pend", 6, "收尾阶段", "agent", "pending"),
    ];
    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <WorkflowRunStepper
          activeNodeId="n-run"
          nodes={nodes}
          onOpenMemberTab={onOpen}
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".stepper-strip")).not.toBeNull();
    expect(screen.getAllByRole("button").map((b) => b.dataset.nodeId)).toEqual([
      "n-pass",
      "n-run",
      "n-wait",
      "n-fail",
      "n-skip",
      "n-stale",
      "n-pend",
    ]);
    for (const st of "succeeded,running,waiting_approval,failed,skipped,stale,pending".split(
      ",",
    )) {
      expect(container.querySelector(`.wf-step-dot--${st}`)).not.toBeNull();
    }
    const pill = (re: RegExp) => screen.getByRole("button", { name: re });
    expect(pill(/编码实现/)).toHaveClass("step-pill--active");
    expect(pill(/人工审批/)).toHaveClass("step-pill--wait");
    expect(pill(/脚本检查/)).toHaveClass("step-pill--failed");
    expect(pill(/跳过阶段/)).toHaveClass("step-pill--skip");
    expect(pill(/待重跑阶段/)).toHaveClass("step-pill--skip");
    for (const re of [/需求分析/, /编码实现/, /收尾阶段/]) {
      expect(pill(re).className).not.toMatch(/step-pill--(wait|failed|skip)/);
    }

    await user.click(pill(/需求分析/));
    expect(onOpen).toHaveBeenCalledWith(501, nodes[1]);
    for (const re of [/人工审批/, /脚本检查/, /收尾阶段/]) {
      expect(pill(re)).toBeDisabled();
      await user.click(pill(re));
    }
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("空节点列表返回 null；省略可选回调与 activeNodeId 时安全渲染不报错", async () => {
    const user = userEvent.setup();
    const { container, unmount } = render(
      <I18nProvider fixedLocale="zh">
        <WorkflowRunStepper nodes={[]} />
      </I18nProvider>,
    );
    expect(container.querySelector(".stepper-strip")).toBeNull();
    unmount();
    render(
      <I18nProvider fixedLocale="zh">
        <WorkflowRunStepper
          nodes={[mkStep("n0", 0, "节点A", "agent", "running", 601)]}
        />
      </I18nProvider>,
    );
    const btn = screen.getByRole("button", { name: /节点A/ });
    expect(btn).not.toHaveClass("step-pill--active");
    await user.click(btn);
  });
});
