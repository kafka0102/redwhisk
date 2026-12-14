import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  WORKFLOW_RUN_UPDATED_EVENT,
  decideWorkflowGate,
  listWorkflowRuns,
  type WorkflowRunDetail,
  type WorkflowRunNodeRecord,
} from "../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { selectShadcnOption } from "../../../test/select-helpers";
import { IssueReadonlySessionPanel } from "./issue-readonly-session-panel";

const mocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: unknown }) => void;
  }>,
  listAgentSessions: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (eventName: string, callback: (event: { payload: unknown }) => void) => {
      mocks.listeners.push({ eventName, callback });
      return Promise.resolve(() => undefined);
    },
  ),
}));
vi.mock("../../agents/agent-session-commands", () => ({
  listAgentSessions: mocks.listAgentSessions,
}));
vi.mock(
  "../../../shared/commands/workflow-run-commands",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../shared/commands/workflow-run-commands")
    >()),
    listWorkflowRuns: vi.fn(),
    decideWorkflowGate: vi.fn(),
  }),
);

const listSessionsMock = mocks.listAgentSessions;
const listRunsMock = vi.mocked(listWorkflowRuns);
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
  }) as unknown as WorkflowRunNodeRecord;

const mkRun = (
  overrides: Partial<WorkflowRunDetail["run"]> = {},
  nodes: WorkflowRunNodeRecord[] = [
    mkNode("n0", 0, "跳过预检", "skipped"),
    mkNode("n1", 1, "需求澄清", "succeeded"),
    mkNode("n2", 2, "编码实现", "succeeded"),
  ],
) =>
  ({
    run: {
      id: 21,
      projectId: 1,
      issueId: 9,
      workflowNameSnapshot: "标准研发流",
      teamNameSnapshot: "架构小队",
      status: "completed",
      revision: 1,
      activeNodeId: "n2",
      anchorSessionId: 101,
      updatedAt: 2000,
      ...overrides,
    },
    nodes,
  }) as unknown as WorkflowRunDetail;

const emitRunUpdated = async (runId: number) => {
  await act(async () => {
    for (const l of mocks.listeners) {
      if (l.eventName === WORKFLOW_RUN_UPDATED_EVENT) {
        l.callback({ payload: { projectId: 1, issueId: 9, runId } });
      }
    }
  });
};

const renderPanel = (
  extra: Partial<Parameters<typeof IssueReadonlySessionPanel>[0]> = {},
) => (
  <I18nProvider fixedLocale="zh">
    <IssueReadonlySessionPanel
      canOpenSession
      linkedSessionId={101}
      projectId={1}
      onOpenSession={vi.fn()}
      {...extra}
    />
  </I18nProvider>
);

describe("IssueReadonlySessionPanel 工作流 review 态打回", () => {
  beforeEach(() => {
    mocks.listeners.length = 0;
    listSessionsMock.mockReset().mockResolvedValue({
      sessions: [
        makeAgentSession({
          sessionId: 101,
          projectId: 1,
          issueId: 9,
          issueStatus: "review",
          status: "closed",
        }),
      ],
    });
    listRunsMock.mockReset().mockResolvedValue({
      runs: [
        mkRun({ id: 20, updatedAt: 2000, activeNodeId: "n1" }),
        mkRun({ id: 21, updatedAt: 2000, activeNodeId: null }),
      ],
    });
    decideGateMock
      .mockReset()
      .mockResolvedValue(mkRun({ status: "running", revision: 2 }));
  });

  it("review 态且存在 completed Run 时展示工作流徽章与打回入口，选节点填原因确认调用 decideWorkflowGate(reject_to) 并刷新", async () => {
    const user = userEvent.setup();
    const onWorkflowRerun = vi.fn();
    render(renderPanel({ onWorkflowRerun }));

    expect(
      await screen.findByText("小队工作流 · 架构小队"),
    ).toBeInTheDocument();
    expect(screen.getByText("标准研发流")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "退回节点重跑…" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(document.querySelector("select")).toBeNull();

    await selectShadcnOption(user, screen, "退回目标节点", "#3 编码实现");
    await user.type(screen.getByLabelText("退回说明（可选）"), "补齐边界单测");
    await user.click(screen.getByRole("button", { name: "确认退回重跑" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(decideGateMock).toHaveBeenCalledWith({
      runId: 21,
      nodeId: "n2",
      action: "reject_to",
      targetNodeId: "n2",
      reason: "补齐边界单测",
    });
    expect(onWorkflowRerun).toHaveBeenCalledTimes(1);
    expect(listRunsMock.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("提交失败留在弹窗展示错误，全跳过节点禁用提交；completed 态不显示打回按钮", async () => {
    const user = userEvent.setup();
    decideGateMock.mockRejectedValueOnce(new Error("reject failed"));
    const wrap = (issueStatus: string) =>
      renderPanel({ issueId: 9, issueStatus });
    const { rerender } = render(wrap("review"));

    await user.click(
      await screen.findByRole("button", { name: "退回节点重跑…" }),
    );
    await user.click(screen.getByRole("button", { name: "确认退回重跑" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("reject failed");
    await user.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    rerender(wrap("completed"));
    expect(screen.queryByRole("button", { name: "退回节点重跑…" })).toBeNull();

    listRunsMock.mockResolvedValueOnce({
      runs: [mkRun({ id: 22 }, [mkNode("n0", 0, "跳过预检", "skipped")])],
    });
    rerender(wrap("review"));
    await emitRunUpdated(22);
    fireEvent.click(
      await screen.findByRole("button", { name: "退回节点重跑…" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "当前工作流没有可退回的节点。",
    );
    expect(screen.getByRole("button", { name: "确认退回重跑" })).toBeDisabled();
    fireEvent.submit(document.querySelector("form") as HTMLFormElement);

    // 非法空对象响应安全回落空数组，不报错且恢复单 Agent 徽章
    listRunsMock.mockResolvedValueOnce(
      {} as unknown as { runs: WorkflowRunDetail[] },
    );
    await emitRunUpdated(22);
    expect(await screen.findByText("单 Agent")).toBeInTheDocument();
  });

  it("id 更小但 updatedAt 更大的 Run 胜出（锁定 updatedAt 主排序）", async () => {
    listRunsMock.mockResolvedValueOnce({
      runs: [
        mkRun({ id: 2, updatedAt: 2000, workflowNameSnapshot: "旧工作流" }),
        mkRun({ id: 1, updatedAt: 5000, workflowNameSnapshot: "新更新工作流" }),
      ],
    });
    render(renderPanel({ issueId: 9, issueStatus: "review" }));
    expect(await screen.findByText("新更新工作流")).toBeInTheDocument();
    expect(screen.queryByText("旧工作流")).toBeNull();
  });
});
