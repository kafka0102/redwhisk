import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  decideWorkflowGate,
  type WorkflowRunDetail,
  type WorkflowRunNodeRecord,
} from "../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { IssueWorkflowRerunDialog } from "./issue-workflow-rerun-dialog";

vi.mock("../../../shared/commands/workflow-run-commands", async (o) => ({
  ...(await o<
    typeof import("../../../shared/commands/workflow-run-commands")
  >()),
  decideWorkflowGate: vi.fn(),
}));

const decideGateMock = vi.mocked(decideWorkflowGate);

const mkNode = (
  nodeId: string,
  nodeOrder: number,
  name: string,
  status: WorkflowRunNodeRecord["status"] = "succeeded",
) =>
  ({
    id: nodeOrder + 1,
    runId: 21,
    nodeId,
    nodeOrder,
    name,
    nodeType: "agent",
    status,
    attempt: 1,
    reworkCount: 0,
    maxReworks: 1,
    startedAt: 1000,
    finishedAt: 2000,
    updatedAt: 2000,
  }) as unknown as WorkflowRunNodeRecord;

const mkDetail = (
  nodes: WorkflowRunNodeRecord[],
  activeNodeId: string | null = null,
) =>
  ({
    run: {
      id: 21,
      projectId: 1,
      issueId: 9,
      status: "completed",
      revision: 1,
      activeNodeId,
      updatedAt: 2000,
    },
    nodes,
  }) as unknown as WorkflowRunDetail;

describe("IssueWorkflowRerunDialog 边界与禁用门控", () => {
  beforeEach(() => {
    decideGateMock.mockReset();
  });

  it("open=false 或 open=true + runDetail=null 时安全渲染且不挂载弹窗", () => {
    const detail = mkDetail([mkNode("n1", 0, "需求澄清", "succeeded")]);
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueWorkflowRerunDialog
          open={false}
          runDetail={detail}
          onOpenChange={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueWorkflowRerunDialog
          open={true}
          runDetail={null}
          onOpenChange={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("items 为空时禁用 SelectTrigger 与提交按钮并展示无候选节点提示", () => {
    render(
      <I18nProvider fixedLocale="zh">
        <IssueWorkflowRerunDialog
          open={true}
          runDetail={mkDetail([mkNode("n0", 0, "跳过节点", "skipped")])}
          onOpenChange={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("combobox", { name: "退回目标节点" }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "确认退回重跑" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "当前工作流没有可退回的节点。",
    );
  });

  it("busy 提交挂起态禁用 SelectTrigger/输入框/按钮，完成后触发 onConfirmed 与关闭", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onConfirmed = vi.fn();
    let resolveGate!: (v: WorkflowRunDetail) => void;
    decideGateMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveGate = resolve;
      }),
    );

    const detail = mkDetail([mkNode("n1", 0, "需求澄清", "succeeded")], null);
    render(
      <I18nProvider fixedLocale="zh">
        <IssueWorkflowRerunDialog
          open={true}
          runDetail={detail}
          onConfirmed={onConfirmed}
          onOpenChange={onOpenChange}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "确认退回重跑" }));
    expect(
      screen.getByRole("combobox", { name: "退回目标节点" }),
    ).toBeDisabled();
    expect(screen.getByLabelText("退回说明（可选）")).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "确认退回重跑" })).toBeDisabled();

    resolveGate(detail);
    await waitFor(() => expect(onConfirmed).toHaveBeenCalledWith(9));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(decideGateMock).toHaveBeenCalledWith({
      runId: 21,
      nodeId: "n1",
      action: "reject_to",
      targetNodeId: "n1",
      reason: null,
    });
  });
});
