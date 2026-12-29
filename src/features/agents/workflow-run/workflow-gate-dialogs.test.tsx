import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import type { WorkflowRunNodeRecord } from "../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  openShadcnSelect,
  selectShadcnOption,
} from "../../../test/select-helpers";
import {
  WorkflowGateDialogs,
  type WorkflowGateDialogsProps,
} from "./workflow-gate-dialogs";

const mk = (
  nodeId: string,
  nodeOrder: number,
  name: string,
  nodeType: WorkflowRunNodeRecord["nodeType"] = "agent",
  status: WorkflowRunNodeRecord["status"] = "pending",
  rest: Partial<WorkflowRunNodeRecord> = {},
): WorkflowRunNodeRecord =>
  ({
    id: nodeOrder + 1,
    runId: 12,
    nodeId,
    nodeOrder,
    name,
    nodeType,
    status,
    attempt: 1,
    reworkCount: 0,
    maxReworks: 1,
    rejectToNodeId: null,
    requireConfirmAfter: false,
    reportMode: "card",
    teamMemberId: 10 + nodeOrder,
    memberNameSnapshot: `成员 ${nodeOrder + 1}`,
    agentTypeSnapshot: "claude",
    sessionId: null,
    ...rest,
  }) as WorkflowRunNodeRecord;

const makeNodes = (): WorkflowRunNodeRecord[] => [
  mk("n0", 0, "跳过预检", "script", "skipped"),
  mk("n1", 1, "需求澄清", "interactive", "succeeded"),
  mk("n2", 2, "代码实现", "agent", "succeeded"),
  mk("n3", 3, "人工终审", "approval", "waiting_approval", {
    rejectToNodeId: "n2",
  }),
  mk("n4", 4, "发布脚本", "script", "pending"),
];

const wrap = (p: Partial<WorkflowGateDialogsProps> = {}) => {
  const nodes = p.nodes ?? makeNodes();
  return (
    <I18nProvider fixedLocale="zh">
      <WorkflowGateDialogs
        kind="rerun"
        nodes={nodes}
        open
        targetNode={nodes[2]}
        onConfirmRejectTo={vi.fn()}
        onConfirmRerun={vi.fn()}
        onOpenChange={vi.fn()}
        {...p}
      />
    </I18nProvider>
  );
};

const btn = (name: string) => screen.getByRole("button", { name });
const combo = () => screen.getByRole("combobox", { name: "目标阶段" });
const hasText = (s: string) => expect(screen.getByText(s)).toBeInTheDocument();

describe("WorkflowGateDialogs", () => {
  it("在 .activity-keep-alive-host[hidden] 下通过 Portal 挂载，非 approval 节点展示通用提示且取消恢复焦点", async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      const nodes = makeNodes();
      return (
        <I18nProvider fixedLocale="zh">
          <style>
            {".activity-keep-alive-host[hidden] { display: none; }"}
          </style>
          <button type="button" onClick={() => setOpen(true)}>
            触发弹窗
          </button>
          <div className="activity-keep-alive-host" hidden>
            <WorkflowGateDialogs
              kind="rerun"
              nodes={nodes}
              open={open}
              targetNode={nodes[2]}
              onConfirmRejectTo={vi.fn()}
              onConfirmRerun={vi.fn()}
              onOpenChange={setOpen}
            />
          </div>
        </I18nProvider>
      );
    }

    render(<Harness />);
    const trigger = btn("触发弹窗");
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = await screen.findByRole("dialog");
    expect(dialog.closest(".activity-keep-alive-host")).toBeNull();
    expect(window.getComputedStyle(dialog).display).not.toBe("none");
    expect(document.querySelector("select")).toBeNull();
    hasText(
      "当前节点：代码实现。可填写补充说明或修改要求（可选），留空将直接重新派发执行。",
    );

    const textarea = screen.getByLabelText("补充重跑原因（可选）");
    await waitFor(() => expect(document.activeElement).toBe(textarea));

    fireEvent.click(btn("取消"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("rerun 原因选填（空值提交 null）、支持越过 skipped/approval 回溯前序，且前序无可执行节点时禁用", async () => {
    const nodes = makeNodes();
    const onConfirmRerun = vi
      .fn()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(undefined);
    const onOpenChange = vi.fn();
    const { rerender } = render(
      wrap({ nodes, targetNode: nodes[3], onConfirmRerun, onOpenChange }),
    );
    const re = (p: Partial<WorkflowGateDialogsProps>) => rerender(wrap(p));

    hasText("当前审批节点：人工终审。将回溯重跑前序节点 代码实现。");
    const confirmBtn = btn("确认重跑");
    fireEvent.click(confirmBtn);
    await waitFor(() =>
      expect(onConfirmRerun).toHaveBeenCalledWith(nodes[3], null),
    );
    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    fireEvent.change(screen.getByLabelText("补充重跑原因（可选）"), {
      target: { value: "  请补充集成测试  " },
    });
    fireEvent.click(confirmBtn);
    await waitFor(() =>
      expect(onConfirmRerun).toHaveBeenCalledWith(nodes[3], "请补充集成测试"),
    );
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));

    const skipAndApproval = [
      mk("k1", 0, "需求澄清", "interactive", "succeeded"),
      mk("k2", 1, "跳过检查", "script", "skipped"),
      mk("k3", 2, "初审门禁", "approval", "succeeded"),
      mk("k4", 3, "终审门禁", "approval", "waiting_approval"),
    ];
    re({
      nodes: skipAndApproval,
      targetNode: skipAndApproval[3],
      onConfirmRerun,
      onOpenChange,
    });
    hasText("当前审批节点：终审门禁。将回溯重跑前序节点 需求澄清。");

    const noExec = [
      mk("a0", 0, "跳过预检", "script", "skipped"),
      mk("a1", 1, "初审", "approval", "succeeded"),
      mk("a2", 2, "终审", "approval", "waiting_approval"),
    ];
    re({
      nodes: noExec,
      targetNode: noExec[2],
      errorMessage: "后端驳回原因",
      onConfirmRerun,
      onOpenChange,
    });
    hasText(
      "当前节点：终审。可填写补充说明或修改要求（可选），留空将直接重新派发执行。",
    );
    hasText("第 1 个审批节点之前没有可重跑的执行节点。");
    hasText("后端驳回原因");
    expect(btn("确认重跑")).toBeDisabled();
    fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
  });

  it("reject_to 弹窗按在途/review 模式过滤候选、默认 rejectToNodeId 或回退首项，并支持 Select 切换", async () => {
    const user = userEvent.setup();
    const nodes = makeNodes();
    const onConfirmRejectTo = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("reject failed"));
    const onOpenChange = vi.fn();
    const { rerender } = render(
      wrap({
        kind: "reject_to",
        nodes,
        targetNode: nodes[3],
        onConfirmRejectTo,
        onOpenChange,
      }),
    );
    expect(
      screen.getByRole("heading", { name: "退回阶段重跑" }),
    ).toBeInTheDocument();
    expect(combo()).toHaveTextContent("#3 代码实现 (智能体)");

    await openShadcnSelect(user, screen, "目标阶段");
    for (const excluded of [/跳过预检/, /发布脚本/]) {
      expect(screen.queryByRole("option", { name: excluded })).toBeNull();
    }
    expect(
      screen.getByRole("option", { name: "#4 人工终审 (人工审批)" }),
    ).toBeInTheDocument();
    await user.click(
      await screen.findByRole("option", { name: "#2 需求澄清 (交互协作)" }),
    );
    await user.click(btn("确认退回"));
    await waitFor(() =>
      expect(onConfirmRejectTo).toHaveBeenCalledWith(nodes[3], "n1", null),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);

    const noPref = { ...nodes[3], rejectToNodeId: "n0" };
    rerender(
      wrap({
        kind: "reject_to",
        nodes,
        reviewMode: true,
        targetNode: noPref,
        onConfirmRejectTo,
        onOpenChange,
      }),
    );
    expect(
      screen.getByRole("heading", { name: "退回节点重跑" }),
    ).toBeInTheDocument();
    expect(combo()).toHaveTextContent("#2 需求澄清 (交互协作)");
    await selectShadcnOption(
      user,
      screen,
      "目标阶段",
      "#5 发布脚本 (脚本校验)",
    );
    fireEvent.change(screen.getByLabelText("退回说明（可选）"), {
      target: { value: "重新跑脚本" },
    });
    await user.click(btn("确认退回"));
    await waitFor(() =>
      expect(onConfirmRejectTo).toHaveBeenCalledWith(
        noPref,
        "n4",
        "重新跑脚本",
      ),
    );
    expect(onOpenChange).toHaveBeenCalledTimes(1);
  });

  it("reject_to 无候选/提交中均禁用控件，kind 或 targetNode 为 null 时不挂载 dialog", () => {
    const onlySkipped = [mk("s0", 0, "跳过", "agent", "skipped")];
    const onConfirmRejectTo = vi.fn();
    const { rerender } = render(
      wrap({
        kind: "reject_to",
        nodes: onlySkipped,
        targetNode: onlySkipped[0],
        onConfirmRejectTo,
      }),
    );
    const re = (p: Partial<WorkflowGateDialogsProps>) => rerender(wrap(p));
    hasText("没有可退回的合法非跳过节点。");
    expect(combo()).toBeDisabled();
    expect(btn("确认退回")).toBeDisabled();
    fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
    expect(onConfirmRejectTo).not.toHaveBeenCalled();

    const validNodes = makeNodes();
    re({
      isSubmitting: true,
      kind: "reject_to",
      nodes: validNodes,
      targetNode: validNodes[3],
    });
    expect(combo()).toBeDisabled();
    expect(btn("确认退回")).toBeDisabled();
    expect(btn("取消")).toBeDisabled();
    expect(screen.getByLabelText("退回说明（可选）")).toBeDisabled();

    re({
      isSubmitting: true,
      kind: "rerun",
      nodes: validNodes,
      targetNode: validNodes[2],
    });
    expect(btn("取消")).toBeDisabled();
    expect(btn("确认重跑")).toBeDisabled();
    expect(screen.getByLabelText("补充重跑原因（可选）")).toBeDisabled();
    fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);

    re({
      open: true,
      kind: null,
      nodes: validNodes,
      targetNode: validNodes[2],
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    re({ open: true, kind: "rerun", nodes: validNodes, targetNode: null });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
