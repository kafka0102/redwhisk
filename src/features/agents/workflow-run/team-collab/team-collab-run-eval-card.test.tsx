import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  applyRunEvalRecommendation,
  getWorkflowRunTelemetryAndEval,
  previewRunEvalRecommendation,
  type RunEvalRecommendationPreview,
  type WorkflowRunEvalRecord,
  type WorkflowRunNodeTelemetryRecord,
} from "../../../../shared/commands/workflow-eval-commands";
import {
  listWorkflowRunEvents,
  type WorkflowRunDetail,
} from "../../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import type { Locale } from "../../../../shared/i18n/i18n-constants";
import { TeamCollabOverviewPanel } from "../team-collab-overview-panel";
import { TeamCollabRunEvalCard } from "./team-collab-run-eval-card";
import { useWorkflowRunEval } from "./use-workflow-run-eval";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("../../../../shared/commands/workflow-run-commands", async (orig) => {
  const actual =
    await orig<
      typeof import("../../../../shared/commands/workflow-run-commands")
    >();
  return {
    ...actual,
    listWorkflowRunEvents: vi.fn(),
  };
});

vi.mock("../../../../shared/commands/workflow-eval-commands", async (orig) => {
  const actual =
    await orig<
      typeof import("../../../../shared/commands/workflow-eval-commands")
    >();
  return {
    ...actual,
    getWorkflowRunTelemetryAndEval: vi.fn(),
    previewRunEvalRecommendation: vi.fn(),
    applyRunEvalRecommendation: vi.fn(),
    launchRunManualRetro: vi.fn(),
  };
});

vi.mock("../../../../shared/commands/workflow-directive-commands", () => ({
  listWorkflowPlanRevisions: vi.fn().mockResolvedValue({ revisions: [] }),
  decideWorkflowPlanRevision: vi.fn(),
  listChildIssues: vi.fn().mockResolvedValue({ issues: [] }),
  dispatchWorkflowDirective: vi.fn(),
}));

const listWorkflowRunEventsMock = vi.mocked(listWorkflowRunEvents);
const getTelemetryAndEvalMock = vi.mocked(getWorkflowRunTelemetryAndEval);
const previewRecommendationMock = vi.mocked(previewRunEvalRecommendation);
const applyRecommendationMock = vi.mocked(applyRunEvalRecommendation);

function makeRecPreview(
  overrides: Partial<RunEvalRecommendationPreview> = {},
): RunEvalRecommendationPreview {
  return {
    evalId: 71,
    recommendationId: "rec-1",
    kind: "increase_max_reworks",
    workflowName: "标准交付流",
    targetNodeId: "nd-dev",
    targetNodeName: "代码实现",
    targetTeamId: null,
    targetTeamName: null,
    fieldKey: "max_reworks",
    fieldLabel: "Max reworks (maxReworks)",
    triggerReason: "rework=1",
    positionKey: "field_update",
    positionReason: "Updates maxReworks directly",
    impactKey: "workflow_template",
    impactNote: "Updates global workflow template only",
    beforeValue: "1",
    afterValue: "2",
    selectedAnchorId: null,
    anchorOptions: [],
    defaultSnippet: null,
    alreadySatisfied: false,
    applied: false,
    ...overrides,
  };
}

function makeEvalRecord(
  overrides: Partial<WorkflowRunEvalRecord> = {},
): WorkflowRunEvalRecord {
  return {
    id: 71,
    runId: 12,
    workflowDefinitionId: 5,
    projectId: 1,
    totalScore: 84,
    passedThreshold: true,
    dimensions: [
      {
        key: "control_flow",
        weight: 0.25,
        score: 90,
        detail: "无多余打回",
      },
      {
        key: "duration_efficiency",
        weight: 0.2,
        score: 80,
        detail: "节点耗时均衡",
      },
      {
        key: "tool_economy",
        weight: 0.2,
        score: 85,
        detail: "工具失败率低",
      },
      {
        key: "token_economy",
        weight: 0.15,
        score: 78,
        detail: "Token 消耗合理",
      },
      {
        key: "error_recovery",
        weight: 0.1,
        score: 88,
        detail: "错误快速收敛",
      },
      {
        key: "delivery_completeness",
        weight: 0.1,
        score: 82,
        detail: "交付产物齐全",
      },
    ],
    recommendations: [
      {
        id: "rec-1",
        kind: "increase_max_reworks",
        title: "将代码实现节点最大返工次数提升至 2",
        description: "近期该节点在边界检查阶段出现过一次返工收敛。",
        targetNodeId: "nd-dev",
        targetTeamId: null,
        payload: { maxReworks: 2 },
        applied: false,
        appliedAt: null,
      },
      {
        id: "rec-2",
        kind: "append_node_instruction",
        title: "在测试节点补充失败日志提取说明",
        description: "减少复现阶段多余工具调用。",
        targetNodeId: "nd-test",
        targetTeamId: null,
        payload: { appendText: "附带失败栈" },
        applied: true,
        appliedAt: 1_700_000_050_000,
      },
    ],
    summary: "整体执行稳定，建议小幅优化返工阈值。",
    createdAt: 1_700_000_000_000,
    autoReworkCount: 0,
    humanRejectCount: 0,
    blockingByCategory: {},
    retroAdvice: null,
    ...overrides,
  };
}

function makeTelemetry(): WorkflowRunNodeTelemetryRecord[] {
  return [
    {
      id: 1,
      runId: 12,
      nodeId: "nd-dev",
      attempt: 1,
      sessionId: 101,
      teamMemberId: 11,
      agentType: "codex",
      processingMs: 12_500,
      tokenInput: 1_200,
      tokenOutput: 450,
      tokenCache: 300,
      toolCallsTotal: 8,
      toolCallsFailed: 1,
      reworkTriggered: 1,
      reworkReason: "lint failed",
      outcome: "rework",
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_012_500,
    },
    {
      id: 2,
      runId: 12,
      nodeId: "nd-test",
      attempt: 1,
      sessionId: 102,
      teamMemberId: 12,
      agentType: "claude",
      processingMs: 5_000,
      tokenInput: 800,
      tokenOutput: 250,
      tokenCache: 100,
      toolCallsTotal: 4,
      toolCallsFailed: 0,
      reworkTriggered: 0,
      reworkReason: null,
      outcome: "succeeded",
      startedAt: 1_700_000_013_000,
      finishedAt: 1_700_000_018_000,
    },
  ];
}

function makeRunDetail(
  status: WorkflowRunDetail["run"]["status"],
): WorkflowRunDetail {
  return {
    run: {
      id: 12,
      issueId: 40,
      projectId: 1,
      workflowDefinitionId: 5,
      teamId: 1,
      workflowNameSnapshot: "标准交付流",
      teamNameSnapshot: "后端小队",
      snapshot: {
        execution: {
          members: [],
        },
      },
      status,
      revision: 1,
      activeNodeId: null,
      sourceSessionId: null,
      anchorSessionId: null,
      targetBranch: null,
      workspaceMode: null,
      workspacePath: null,
      directiveRoundsUsed: 0,
      consecutivePairRounds: 0,
      lastDirectivePair: null,
      parentRunId: null,
      parentNodeId: null,
      nestingDepth: 0,
      startedAt: 1_700_000_000_000,
      finishedAt: status === "running" ? null : 1_700_000_018_000,
      updatedAt: 1_700_000_018_000,
    },
    nodes: [],
  } as unknown as WorkflowRunDetail;
}

function wrapI18n(ui: React.ReactElement, locale: Locale = "zh") {
  return render(<I18nProvider fixedLocale={locale}>{ui}</I18nProvider>);
}

beforeEach(() => {
  listWorkflowRunEventsMock.mockReset().mockResolvedValue({ events: [] });
  getTelemetryAndEvalMock.mockReset().mockResolvedValue({
    runId: 12,
    telemetry: [],
    eval: null,
  });
  applyRecommendationMock.mockReset();
  previewRecommendationMock.mockReset().mockResolvedValue(makeRecPreview());
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("TeamCollabRunEvalCard", () => {
  it("totalScore >= 70 展示通过徽标、6 维本地化分数条与 Telemetry 汇总，且无裸英文枚举", () => {
    wrapI18n(
      <TeamCollabRunEvalCard
        evalRecord={makeEvalRecord({ totalScore: 84, passedThreshold: true })}
        telemetry={makeTelemetry()}
      />,
    );

    expect(screen.getByTestId("run-eval-total-score")).toHaveTextContent("84");
    const badge = screen.getByTestId("run-eval-threshold-badge");
    expect(badge).toHaveAttribute("data-threshold-passed", "true");
    expect(badge).toHaveTextContent("通过准入线");

    expect(screen.getByText("控制流")).toBeInTheDocument();
    expect(screen.getByText("耗时效率")).toBeInTheDocument();
    expect(screen.getByText("工具经济性")).toBeInTheDocument();
    expect(screen.getByText("Token 经济性")).toBeInTheDocument();
    expect(screen.getByText("错误恢复")).toBeInTheDocument();
    expect(screen.getByText("交付完整性")).toBeInTheDocument();

    expect(screen.queryByText("duration_efficiency")).not.toBeInTheDocument();
    expect(screen.queryByText("control_flow")).not.toBeInTheDocument();
    expect(screen.queryByText("increase_max_reworks")).not.toBeInTheDocument();

    expect(screen.getByText(/17\.5s/)).toBeInTheDocument();
    expect(screen.getByText(/2,000/)).toBeInTheDocument();
    expect(screen.getByText(/700/)).toBeInTheDocument();
    expect(
      screen.getByText(/工具调用\s*12\s*\/\s*失败\s*1/),
    ).toBeInTheDocument();
  });

  it("totalScore < 70 展示需关注徽标", () => {
    wrapI18n(
      <TeamCollabRunEvalCard
        evalRecord={makeEvalRecord({ totalScore: 62, passedThreshold: false })}
      />,
    );

    const badge = screen.getByTestId("run-eval-threshold-badge");
    expect(badge).toHaveAttribute("data-threshold-passed", "false");
    expect(badge).toHaveTextContent("需关注");
  });

  it("totalScore === 70 精确边界展示通过准入线，且 119_900ms 进位渲染为 2m 0s 而非 1m 60s", () => {
    const boundaryTelemetry = [
      { ...makeTelemetry()[0], processingMs: 119_900 },
    ];
    wrapI18n(
      <TeamCollabRunEvalCard
        evalRecord={makeEvalRecord({ totalScore: 70, passedThreshold: true })}
        telemetry={boundaryTelemetry}
      />,
    );

    const badge = screen.getByTestId("run-eval-threshold-badge");
    expect(badge).toHaveAttribute("data-threshold-passed", "true");
    expect(badge).toHaveTextContent("通过准入线");
    expect(screen.getByText(/2m 0s/)).toBeInTheDocument();
    expect(screen.queryByText(/1m 60s/)).not.toBeInTheDocument();
  });

  it("evalRecord 非空时即使 isLoading=true 或 errorMessage 非空仍展示已加载评分卡", () => {
    const { rerender } = wrapI18n(
      <TeamCollabRunEvalCard evalRecord={makeEvalRecord()} isLoading />,
    );

    expect(screen.getByTestId("run-eval-total-score")).toHaveTextContent("84");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalCard
          evalRecord={makeEvalRecord()}
          errorMessage="加载失败"
        />
      </I18nProvider>,
    );

    expect(screen.getByTestId("run-eval-total-score")).toHaveTextContent("84");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("未采纳建议可点击「查看 Diff 并采纳」弹窗确认写入，已采纳建议展示「已写入全局模板」与「查看已采纳 Diff」", async () => {
    const user = userEvent.setup();
    const onApply = vi.fn().mockResolvedValue(true);

    const { rerender } = wrapI18n(
      <TeamCollabRunEvalCard
        evalRecord={makeEvalRecord()}
        workflowName="标准交付流"
        onApplyRecommendation={onApply}
      />,
    );

    const rec1 = document.querySelector(
      "[data-recommendation-id='rec-1']",
    ) as HTMLElement;
    expect(rec1).toHaveTextContent("标准交付流 → nd-dev");
    const inspectBtn = within(rec1).getByRole("button", {
      name: "查看 Diff 并采纳",
    });
    expect(inspectBtn).toBeEnabled();
    await user.click(inspectBtn);

    const dialog = await screen.findByRole("dialog");
    await user.click(
      await within(dialog).findByRole("button", { name: "确认写入模板" }),
    );
    expect(onApply).toHaveBeenCalledWith({ recommendationId: "rec-1" });

    // 重新打开弹窗后 evalRecord 刷新移除了该建议，弹窗自动安全收起
    await user.click(inspectBtn);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalCard
          evalRecord={makeEvalRecord({
            recommendations: [
              {
                ...makeEvalRecord().recommendations[1],
                payload: { nodeName: "测试节点", appendText: "附带失败栈" },
              },
            ],
          })}
          onApplyRecommendation={onApply}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    const rec2 = document.querySelector(
      "[data-recommendation-id='rec-2']",
    ) as HTMLElement;
    expect(rec2).toHaveTextContent("测试节点 (nd-test)");
    expect(rec2).toHaveTextContent("在「测试节点」补充提交前检查指令");
    expect(within(rec2).getByText("已写入全局模板")).toBeInTheDocument();
    expect(
      within(rec2).getByRole("button", { name: "查看已采纳 Diff" }),
    ).toBeEnabled();
    expect(rec2).toHaveTextContent("不影响历史冻结快照");
  });

  it("applyingRecommendationId 锁定并发点击并展示采纳中状态，applyErrorById 展示行内告警", () => {
    wrapI18n(
      <TeamCollabRunEvalCard
        evalRecord={makeEvalRecord()}
        applyingRecommendationId="rec-1"
        applyErrorById={{ "rec-1": "模板已被删除" }}
      />,
    );

    const rec1 = document.querySelector(
      "[data-recommendation-id='rec-1']",
    ) as HTMLElement;
    const busyBtn = within(rec1).getByRole("button", { name: "更新模板中..." });
    expect(busyBtn).toBeDisabled();
    expect(within(rec1).getByRole("alert")).toHaveTextContent("模板已被删除");
  });

  it("无 Eval 数据时安全返回空，loading 与 error 状态（含无 onRetryLoad 兜底）及重试回调正常工作", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();

    const { rerender } = wrapI18n(<TeamCollabRunEvalCard evalRecord={null} />);
    expect(
      screen.queryByTestId("run-eval-total-score"),
    ).not.toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalCard evalRecord={null} isLoading />
      </I18nProvider>,
    );
    expect(screen.getByRole("status")).toHaveTextContent("正在加载运行评分");

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalCard
          evalRecord={null}
          errorMessage="无重试按钮错误"
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("无重试按钮错误");
    expect(
      screen.queryByRole("button", { name: "重试" }),
    ).not.toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalCard
          evalRecord={null}
          errorMessage="读取评分失败"
          onRetryLoad={onRetry}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("读取评分失败");
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("覆盖分钟/毫秒耗时格式、空 summary/recommendations/detail 与全量建议类型、未传 onApplyRecommendation 安全点击", async () => {
    const user = userEvent.setup();
    const longTelemetry = makeTelemetry().map((item, idx) =>
      idx === 0
        ? { ...item, processingMs: 65_000 }
        : { ...item, processingMs: 500 },
    );
    const shortTelemetry = [{ ...makeTelemetry()[0], processingMs: 400 }];

    const { rerender } = wrapI18n(
      <TeamCollabRunEvalCard
        telemetry={longTelemetry}
        evalRecord={makeEvalRecord({
          summary: "",
          dimensions: [
            {
              key: "control_flow",
              weight: 0.25,
              score: 90,
              detail: "",
            },
          ],
          recommendations: [],
        })}
      />,
    );
    expect(screen.getByText(/1m 6s/)).toBeInTheDocument();
    expect(screen.getByText("暂无模板改进建议")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalCard
          telemetry={shortTelemetry}
          evalRecord={makeEvalRecord({
            recommendations: [
              {
                id: "rec-confirm",
                kind: "enable_require_confirm_after",
                title: "开启确认",
                description: "",
                targetNodeId: null,
                targetTeamId: null,
                payload: {},
                applied: false,
                appliedAt: null,
              },
              {
                id: "rec-dispatch",
                kind: "adjust_team_max_dispatch_rounds",
                title: "调整调度",
                description: "减少乒乓",
                targetNodeId: null,
                targetTeamId: 2,
                payload: {},
                applied: false,
                appliedAt: null,
              },
            ],
          })}
        />
      </I18nProvider>,
    );
    expect(screen.getByText(/400ms/)).toBeInTheDocument();
    expect(screen.getByText("开启完成后人工确认")).toBeInTheDocument();
    expect(screen.getByText("调整小队调度轮次")).toBeInTheDocument();

    await user.click(
      screen.getAllByRole("button", { name: "查看 Diff 并采纳" })[0],
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(
      await within(dialog).findByRole("button", { name: "确认写入模板" }),
    );
    expect(screen.getByTestId("run-eval-total-score")).toHaveTextContent("84");
  });
});

describe("TeamCollabOverviewPanel — RunEval 终态集成", () => {
  it("运行中 Run 不加载也不渲染 RunEval 评分卡", async () => {
    wrapI18n(<TeamCollabOverviewPanel detail={makeRunDetail("running")} />);

    await waitFor(() => {
      expect(screen.getByText("暂无协作流动态")).toBeInTheDocument();
    });
    expect(getTelemetryAndEvalMock).not.toHaveBeenCalled();
    expect(
      screen.queryByTestId("run-eval-total-score"),
    ).not.toBeInTheDocument();
  });

  it("终态 Run 加载失败后支持重试恢复，采纳失败展示行内告警并可重试成功；failed 不加载，cancelled 正常加载", async () => {
    const user = userEvent.setup();
    getTelemetryAndEvalMock.mockRejectedValueOnce(
      new Error("eval load failed"),
    );
    const initialEval = makeEvalRecord();
    const updatedEval = makeEvalRecord({
      recommendations: initialEval.recommendations.map((rec) =>
        rec.id === "rec-1"
          ? { ...rec, applied: true, appliedAt: 1_700_000_100_000 }
          : rec,
      ),
    });

    const { rerender } = wrapI18n(
      <TeamCollabOverviewPanel detail={makeRunDetail("failed")} />,
    );
    expect(getTelemetryAndEvalMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId("run-eval-total-score")).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel detail={makeRunDetail("completed")} />
      </I18nProvider>,
    );

    const loadAlert = await screen.findByRole("alert");
    expect(loadAlert).toHaveTextContent("eval load failed");

    getTelemetryAndEvalMock.mockResolvedValueOnce({
      runId: 12,
      telemetry: makeTelemetry(),
      eval: initialEval,
    });
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByTestId("run-eval-total-score")).toHaveTextContent(
      "84",
    );

    applyRecommendationMock.mockRejectedValueOnce(new Error("apply failed"));
    await user.click(screen.getByRole("button", { name: "查看 Diff 并采纳" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(
      await within(dialog).findByRole("button", { name: "确认写入模板" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "apply failed",
    );

    applyRecommendationMock.mockResolvedValueOnce(updatedEval);
    await user.click(
      within(dialog).getByRole("button", { name: "确认写入模板" }),
    );
    await waitFor(() => {
      expect(screen.getAllByText("已写入全局模板")).toHaveLength(2);
    });

    getTelemetryAndEvalMock.mockResolvedValueOnce({
      runId: 13,
      telemetry: [],
      eval: makeEvalRecord({ runId: 13, totalScore: 73 }),
    });
    const cancelledDetail = makeRunDetail("cancelled");
    cancelledDetail.run.id = 13;
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel detail={cancelledDetail} />
      </I18nProvider>,
    );
    expect(await screen.findByTestId("run-eval-total-score")).toHaveTextContent(
      "73",
    );
    expect(getTelemetryAndEvalMock).toHaveBeenCalledWith({ runId: 13 });
  });

  it("终态 Run 加载 RunEval 并在协作流尾渲染，点击采纳后更新为已采纳态", async () => {
    const user = userEvent.setup();
    const initialEval = makeEvalRecord();
    const updatedEval = makeEvalRecord({
      recommendations: initialEval.recommendations.map((rec) =>
        rec.id === "rec-1"
          ? { ...rec, applied: true, appliedAt: 1_700_000_100_000 }
          : rec,
      ),
    });

    getTelemetryAndEvalMock.mockResolvedValue({
      runId: 12,
      telemetry: makeTelemetry(),
      eval: initialEval,
    });
    applyRecommendationMock.mockResolvedValue(updatedEval);

    wrapI18n(<TeamCollabOverviewPanel detail={makeRunDetail("completed")} />);

    const scoreEl = await screen.findByTestId("run-eval-total-score");
    expect(scoreEl).toHaveTextContent("84");
    expect(screen.getByText("标准交付流 → nd-dev")).toBeInTheDocument();
    expect(getTelemetryAndEvalMock).toHaveBeenCalledWith({ runId: 12 });

    await user.click(screen.getByRole("button", { name: "查看 Diff 并采纳" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(
      await within(dialog).findByRole("button", { name: "确认写入模板" }),
    );

    await waitFor(() => {
      expect(screen.getAllByText("已写入全局模板")).toHaveLength(2);
    });
    expect(applyRecommendationMock).toHaveBeenCalledWith({
      evalId: 71,
      recommendationId: "rec-1",
    });
  });

  it("卸载后丢弃晚到的 getWorkflowRunTelemetryAndEval 与 applyRunEvalRecommendation 响应和错误", async () => {
    const user = userEvent.setup();
    const deferredLoad: {
      resolve?: (val: {
        runId: number;
        telemetry: WorkflowRunNodeTelemetryRecord[];
        eval: WorkflowRunEvalRecord | null;
      }) => void;
    } = {};
    getTelemetryAndEvalMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deferredLoad.resolve = resolve;
        }),
    );
    const { unmount: unmountLoad } = wrapI18n(
      <TeamCollabOverviewPanel detail={makeRunDetail("completed")} />,
    );
    expect(await screen.findByText("正在加载运行评分...")).toBeInTheDocument();
    unmountLoad();
    deferredLoad.resolve?.({ runId: 12, telemetry: [], eval: null });

    const deferredReject: { reject?: (err: Error) => void } = {};
    getTelemetryAndEvalMock.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          deferredReject.reject = reject;
        }),
    );
    const { unmount: unmountErr } = wrapI18n(
      <TeamCollabOverviewPanel detail={makeRunDetail("completed")} />,
    );
    expect(await screen.findByText("正在加载运行评分...")).toBeInTheDocument();
    unmountErr();
    deferredReject.reject?.(new Error("late fail"));

    getTelemetryAndEvalMock.mockResolvedValueOnce({
      runId: 12,
      telemetry: [],
      eval: makeEvalRecord(),
    });
    const deferredApply: {
      resolve?: (val: WorkflowRunEvalRecord) => void;
    } = {};
    applyRecommendationMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deferredApply.resolve = resolve;
        }),
    );
    const { unmount: unmountApply } = wrapI18n(
      <TeamCollabOverviewPanel detail={makeRunDetail("completed")} />,
    );
    expect(await screen.findByTestId("run-eval-total-score")).toHaveTextContent(
      "84",
    );
    await user.click(screen.getByRole("button", { name: "查看 Diff 并采纳" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(
      await within(dialog).findByRole("button", { name: "确认写入模板" }),
    );
    unmountApply();
    deferredApply.resolve?.(makeEvalRecord());
  });

  it("useWorkflowRunEval 防御性守卫拦截无 eval、已采纳、未知 ID 与并发采纳请求", async () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );
    const { result, rerender } = renderHook(
      ({ runId, status }: { runId: number; status: "running" | "completed" }) =>
        useWorkflowRunEval({ runId, status }),
      {
        wrapper,
        initialProps: {
          runId: 12,
          status: "running" as "running" | "completed",
        },
      },
    );

    await act(async () => {
      await result.current.applyRecommendation("rec-1");
    });
    expect(applyRecommendationMock).not.toHaveBeenCalled();

    const deferredApply: { resolve?: (val: WorkflowRunEvalRecord) => void } =
      {};
    getTelemetryAndEvalMock.mockResolvedValueOnce({
      runId: 12,
      telemetry: [],
      eval: makeEvalRecord(),
    });
    applyRecommendationMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deferredApply.resolve = resolve;
        }),
    );

    rerender({ runId: 12, status: "completed" });
    await waitFor(() => {
      expect(result.current.evalRecord?.id).toBe(71);
    });

    await act(async () => {
      await result.current.applyRecommendation("rec-2");
      await result.current.applyRecommendation("unknown-id");
    });
    expect(applyRecommendationMock).not.toHaveBeenCalled();

    let firstPromise: Promise<boolean> | undefined;
    act(() => {
      firstPromise = result.current.applyRecommendation("rec-1");
    });
    await act(async () => {
      await result.current.applyRecommendation("rec-1");
    });
    expect(applyRecommendationMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      deferredApply.resolve?.(makeEvalRecord());
      await firstPromise;
    });
  });

  it("useWorkflowRunEval 在 applyRunEvalRecommendation 在途期间切换 runId 丢弃旧响应与旧错误状态", async () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );

    getTelemetryAndEvalMock.mockResolvedValueOnce({
      runId: 12,
      telemetry: [],
      eval: makeEvalRecord({ id: 71, runId: 12, totalScore: 84 }),
    });

    const { result, rerender } = renderHook(
      ({ runId, status }: { runId: number; status: "running" | "completed" }) =>
        useWorkflowRunEval({ runId, status }),
      {
        wrapper,
        initialProps: { runId: 12, status: "completed" as const },
      },
    );

    await waitFor(() => {
      expect(result.current.evalRecord?.id).toBe(71);
    });

    const staleResolve: { resolve?: (val: WorkflowRunEvalRecord) => void } = {};
    applyRecommendationMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          staleResolve.resolve = resolve;
        }),
    );

    let firstReq: Promise<boolean> | undefined;
    act(() => {
      firstReq = result.current.applyRecommendation("rec-1");
    });

    getTelemetryAndEvalMock.mockResolvedValueOnce({
      runId: 13,
      telemetry: [],
      eval: makeEvalRecord({ id: 99, runId: 13, totalScore: 60 }),
    });
    rerender({ runId: 13, status: "completed" });

    await waitFor(() => {
      expect(result.current.evalRecord?.id).toBe(99);
    });

    await act(async () => {
      staleResolve.resolve?.(
        makeEvalRecord({ id: 71, runId: 12, totalScore: 98 }),
      );
      await firstReq;
    });

    expect(result.current.evalRecord?.id).toBe(99);
    expect(result.current.evalRecord?.totalScore).toBe(60);

    const staleReject: { reject?: (err: Error) => void } = {};
    applyRecommendationMock.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          staleReject.reject = reject;
        }),
    );

    let secondReq: Promise<boolean> | undefined;
    act(() => {
      secondReq = result.current.applyRecommendation("rec-1");
    });

    getTelemetryAndEvalMock.mockResolvedValueOnce({
      runId: 14,
      telemetry: [],
      eval: makeEvalRecord({ id: 100, runId: 14, totalScore: 75 }),
    });
    rerender({ runId: 14, status: "completed" });

    await waitFor(() => {
      expect(result.current.evalRecord?.id).toBe(100);
    });

    const newRunPending: { resolve?: (val: WorkflowRunEvalRecord) => void } =
      {};
    applyRecommendationMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          newRunPending.resolve = resolve;
        }),
    );
    let thirdReq: Promise<boolean> | undefined;
    act(() => {
      thirdReq = result.current.applyRecommendation("rec-1");
    });
    expect(result.current.applyingRecommendationId).toBe("rec-1");

    await act(async () => {
      staleReject.reject?.(new Error("stale apply failed"));
      await secondReq;
    });

    expect(result.current.applyErrorById).toEqual({});
    expect(result.current.evalRecord?.id).toBe(100);
    expect(result.current.applyingRecommendationId).toBe("rec-1");

    await act(async () => {
      newRunPending.resolve?.(
        makeEvalRecord({ id: 100, runId: 14, totalScore: 88 }),
      );
      await thirdReq;
    });
    expect(result.current.applyingRecommendationId).toBeNull();
    expect(result.current.evalRecord?.totalScore).toBe(88);
  });
});
