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
  getWorkflowRunTelemetryAndEval,
  recalculateWorkflowRunEval,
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
    recalculateWorkflowRunEval: vi.fn(),
    applyRunEvalRecommendation: vi.fn(),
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
const recalculateEvalMock = vi.mocked(recalculateWorkflowRunEval);

function makeEvalRecord(
  overrides: Partial<WorkflowRunEvalRecord> = {},
): WorkflowRunEvalRecord {
  return {
    id: 88,
    runId: 12,
    workflowDefinitionId: 5,
    projectId: 1,
    totalScore: 80,
    passedThreshold: true,
    dimensions: [
      { key: "delivery_outcome", weight: 0.3, score: 100, detail: "正常通过" },
      { key: "control_flow", weight: 0.35, score: 80, detail: "1 次 CR" },
      { key: "error_recovery", weight: 0.15, score: 100, detail: "无崩溃" },
      { key: "tool_economy", weight: 0.15, score: 90, detail: "失败率低" },
      {
        key: "delivery_completeness",
        weight: 0.05,
        score: 100,
        detail: "交付完整",
      },
    ],
    recommendations: [],
    summary: "新 5 维校准结果",
    createdAt: 1_700_000_000_000,
    autoReworkCount: 2,
    humanRejectCount: 1,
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
      processingMs: 6_000,
      tokenInput: 1_000,
      tokenOutput: 500,
      tokenCache: 200,
      toolCallsTotal: 10,
      toolCallsFailed: 1,
      reworkTriggered: 3,
      reworkReason: "missing tests",
      outcome: "rework",
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_006_000,
    },
    {
      id: 2,
      runId: 12,
      nodeId: "nd-cr",
      attempt: 1,
      sessionId: 102,
      teamMemberId: 12,
      agentType: "claude",
      processingMs: 4_000,
      tokenInput: 500,
      tokenOutput: 200,
      tokenCache: 100,
      toolCallsTotal: 5,
      toolCallsFailed: 0,
      reworkTriggered: 1,
      reworkReason: "logic bug",
      outcome: "rework",
      startedAt: 1_700_000_006_000,
      finishedAt: 1_700_000_010_000,
    },
  ];
}

function makeRunDetail(
  status: WorkflowRunDetail["run"]["status"],
  runId = 12,
): WorkflowRunDetail {
  return {
    run: {
      id: runId,
      issueId: 40,
      projectId: 1,
      workflowDefinitionId: 5,
      teamId: 1,
      workflowNameSnapshot: "标准交付流",
      teamNameSnapshot: "后端小队",
      snapshot: { execution: { members: [] } },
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
      finishedAt: status === "running" ? null : 1_700_000_010_000,
      updatedAt: 1_700_000_010_000,
    },
    nodes: [],
  } as unknown as WorkflowRunDetail;
}

function renderCard(ui: React.ReactElement, locale: Locale = "zh") {
  return render(<I18nProvider fixedLocale={locale}>{ui}</I18nProvider>);
}

beforeEach(() => {
  listWorkflowRunEventsMock.mockReset().mockResolvedValue({ events: [] });
  getTelemetryAndEvalMock.mockReset().mockResolvedValue({
    runId: 12,
    telemetry: [],
    eval: null,
  });
  recalculateEvalMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("TeamCollabRunEvalCard — 重校准新视图 (AC-14)", () => {
  it("阈值徽标以 evalRecord.passedThreshold 为唯一事实源，不硬编码 totalScore >= 70，且英文文案不含 70", () => {
    const { unmount } = renderCard(
      <TeamCollabRunEvalCard
        evalRecord={makeEvalRecord({ totalScore: 75, passedThreshold: false })}
      />,
      "zh",
    );

    const warnBadge = screen.getByTestId("run-eval-threshold-badge");
    expect(warnBadge).toHaveAttribute("data-threshold-passed", "false");
    expect(warnBadge).toHaveAttribute("data-variant", "destructive");
    expect(warnBadge).toHaveTextContent("需关注");
    unmount();

    const { unmount: unmountEnWarn } = renderCard(
      <TeamCollabRunEvalCard
        evalRecord={makeEvalRecord({ totalScore: 75, passedThreshold: false })}
      />,
      "en",
    );
    const enWarnBadge = screen.getByTestId("run-eval-threshold-badge");
    expect(enWarnBadge).toHaveTextContent("Needs Attention");
    expect(enWarnBadge.textContent).not.toContain("70");
    unmountEnWarn();

    renderCard(
      <TeamCollabRunEvalCard
        evalRecord={makeEvalRecord({ totalScore: 80, passedThreshold: true })}
      />,
      "en",
    );
    const enPassBadge = screen.getByTestId("run-eval-threshold-badge");
    expect(enPassBadge).toHaveAttribute("data-threshold-passed", "true");
    expect(enPassBadge).toHaveAttribute("data-variant", "secondary");
    expect(enPassBadge).toHaveTextContent("Passed");
    expect(enPassBadge.textContent).not.toContain("70");
  });

  it("支持新 5 维（含 delivery_outcome）与历史 6 维（含 duration_efficiency / token_economy）无损展示", () => {
    const { rerender } = renderCard(
      <TeamCollabRunEvalCard evalRecord={makeEvalRecord()} />,
    );
    expect(screen.getByText("交付结果")).toBeInTheDocument();
    expect(screen.getByText("控制流")).toBeInTheDocument();
    expect(screen.getByText("错误恢复")).toBeInTheDocument();
    expect(screen.getByText("工具经济性")).toBeInTheDocument();
    expect(screen.getByText("交付完整性")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalCard
          evalRecord={makeEvalRecord({
            dimensions: [
              { key: "control_flow", weight: 0.25, score: 80, detail: "" },
              {
                key: "duration_efficiency",
                weight: 0.2,
                score: 70,
                detail: "历史耗时维",
              },
              {
                key: "token_economy",
                weight: 0.15,
                score: 65,
                detail: "历史 Token 维",
              },
            ],
          })}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("耗时效率")).toBeInTheDocument();
    expect(screen.getByText("Token 经济性")).toBeInTheDocument();
  });

  it("拆分展示 CR 自动打回与人工打回，历史记录缺字段时回退 telemetry 求和与 0", () => {
    const { rerender } = renderCard(
      <TeamCollabRunEvalCard
        evalRecord={makeEvalRecord({
          autoReworkCount: 2,
          humanRejectCount: 1,
        })}
        telemetry={makeTelemetry()}
      />,
    );
    expect(screen.getByText(/CR 自动打回\s*2\s*次/)).toBeInTheDocument();
    expect(screen.getByText(/人工打回\s*1\s*次/)).toBeInTheDocument();
    expect(screen.queryByText(/^打回\s*\d+\s*次$/)).not.toBeInTheDocument();

    const legacyEval = makeEvalRecord();
    delete (legacyEval as Partial<WorkflowRunEvalRecord>).autoReworkCount;
    delete (legacyEval as Partial<WorkflowRunEvalRecord>).humanRejectCount;
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalCard
          evalRecord={legacyEval}
          telemetry={makeTelemetry()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText(/CR 自动打回\s*4\s*次/)).toBeInTheDocument();
    expect(screen.getByText(/人工打回\s*0\s*次/)).toBeInTheDocument();
  });

  it("仅在 blockingByCategory 存在正数条目时渲染阻塞类别分布徽标", () => {
    const { rerender } = renderCard(
      <TeamCollabRunEvalCard
        evalRecord={makeEvalRecord({ blockingByCategory: {} })}
      />,
    );
    expect(
      screen.queryByTestId("run-eval-blocking-distribution"),
    ).not.toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalCard
          evalRecord={makeEvalRecord({
            blockingByCategory: {
              correctness: 2,
              test_quality: 1,
              docs: 0,
              custom_cat: 3,
            },
          })}
        />
      </I18nProvider>,
    );
    const dist = screen.getByTestId("run-eval-blocking-distribution");
    expect(within(dist).getByText(/正确性\s*·\s*2/)).toBeInTheDocument();
    expect(within(dist).getByText(/测试质量\s*·\s*1/)).toBeInTheDocument();
    expect(within(dist).getByText(/custom_cat\s*·\s*3/)).toBeInTheDocument();
    expect(within(dist).queryByText(/文档/)).not.toBeInTheDocument();
  });

  it("重新评估按钮按 onRecalculate 可选 prop 显隐，支持 loading 禁用与错误提示", async () => {
    const user = userEvent.setup();
    const onRecalculate = vi.fn();
    const { rerender } = renderCard(
      <TeamCollabRunEvalCard evalRecord={makeEvalRecord()} />,
    );
    expect(
      screen.queryByRole("button", { name: "重新评估" }),
    ).not.toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalCard
          evalRecord={makeEvalRecord()}
          onRecalculate={onRecalculate}
        />
      </I18nProvider>,
    );
    const btn = screen.getByRole("button", { name: "重新评估" });
    expect(btn).toBeEnabled();
    await user.click(btn);
    expect(onRecalculate).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalCard
          evalRecord={makeEvalRecord()}
          isRecalculating
          recalculateErrorMessage="非终态不支持重算"
          onRecalculate={onRecalculate}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("button", { name: "重新评估中..." }),
    ).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("非终态不支持重算");
  });
});

describe("TeamCollabOverviewPanel & useWorkflowRunEval — 一键重算 (AC-14)", () => {
  it("点击重新评估调用 recalculateWorkflowRunEval，失败显示告警，重试成功后更新评分卡", async () => {
    const user = userEvent.setup();
    getTelemetryAndEvalMock.mockResolvedValueOnce({
      runId: 12,
      telemetry: makeTelemetry(),
      eval: makeEvalRecord({ totalScore: 74, passedThreshold: false }),
    });
    recalculateEvalMock.mockRejectedValueOnce(new Error("recalc boom"));

    renderCard(<TeamCollabOverviewPanel detail={makeRunDetail("completed")} />);
    expect(await screen.findByTestId("run-eval-total-score")).toHaveTextContent(
      "74",
    );

    await user.click(screen.getByRole("button", { name: "重新评估" }));
    expect(recalculateEvalMock).toHaveBeenCalledWith({ runId: 12 });
    expect(await screen.findByRole("alert")).toHaveTextContent("recalc boom");

    const deferredRetry: { resolve?: (val: WorkflowRunEvalRecord) => void } =
      {};
    recalculateEvalMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deferredRetry.resolve = resolve;
        }),
    );
    await user.click(screen.getByRole("button", { name: "重新评估" }));
    expect(
      screen.getByRole("button", { name: "重新评估中..." }),
    ).toBeDisabled();

    deferredRetry.resolve?.(
      makeEvalRecord({
        totalScore: 96,
        passedThreshold: true,
        autoReworkCount: 1,
        humanRejectCount: 0,
      }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("run-eval-total-score")).toHaveTextContent(
        "96",
      );
    });
    expect(screen.getByTestId("run-eval-threshold-badge")).toHaveAttribute(
      "data-threshold-passed",
      "true",
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("useWorkflowRunEval 拦截非终态、并发重入，并丢弃切换 runId 后的晚到响应与错误", async () => {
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
      await result.current.recalculate();
    });
    expect(recalculateEvalMock).not.toHaveBeenCalled();

    getTelemetryAndEvalMock.mockResolvedValueOnce({
      runId: 12,
      telemetry: [],
      eval: makeEvalRecord({ id: 71, runId: 12, totalScore: 72 }),
    });
    rerender({ runId: 12, status: "completed" });
    await waitFor(() => {
      expect(result.current.evalRecord?.id).toBe(71);
    });

    const firstDeferred: { resolve?: (val: WorkflowRunEvalRecord) => void } =
      {};
    recalculateEvalMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          firstDeferred.resolve = resolve;
        }),
    );
    let p1: Promise<void> | undefined;
    act(() => {
      p1 = result.current.recalculate();
    });
    await act(async () => {
      await result.current.recalculate();
    });
    expect(recalculateEvalMock).toHaveBeenCalledTimes(1);
    expect(result.current.isRecalculating).toBe(true);

    getTelemetryAndEvalMock.mockResolvedValueOnce({
      runId: 13,
      telemetry: [],
      eval: makeEvalRecord({ id: 90, runId: 13, totalScore: 60 }),
    });
    rerender({ runId: 13, status: "completed" });
    await waitFor(() => {
      expect(result.current.evalRecord?.id).toBe(90);
    });
    expect(result.current.isRecalculating).toBe(false);

    await act(async () => {
      firstDeferred.resolve?.(
        makeEvalRecord({ id: 71, runId: 12, totalScore: 99 }),
      );
      await p1;
    });
    expect(result.current.evalRecord?.id).toBe(90);
    expect(result.current.evalRecord?.totalScore).toBe(60);

    const rejectDeferred: { reject?: (err: Error) => void } = {};
    recalculateEvalMock.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectDeferred.reject = reject;
        }),
    );
    let p2: Promise<void> | undefined;
    act(() => {
      p2 = result.current.recalculate();
    });
    getTelemetryAndEvalMock.mockResolvedValueOnce({
      runId: 14,
      telemetry: [],
      eval: makeEvalRecord({ id: 91, runId: 14, totalScore: 81 }),
    });
    rerender({ runId: 14, status: "completed" });
    await waitFor(() => {
      expect(result.current.evalRecord?.id).toBe(91);
    });
    const newRunDeferred: { resolve?: (val: WorkflowRunEvalRecord) => void } =
      {};
    recalculateEvalMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          newRunDeferred.resolve = resolve;
        }),
    );
    let p3: Promise<void> | undefined;
    act(() => {
      p3 = result.current.recalculate();
    });
    expect(result.current.isRecalculating).toBe(true);

    await act(async () => {
      rejectDeferred.reject?.(new Error("stale recalc err"));
      await p2;
    });
    expect(result.current.recalculateErrorMessage).toBeNull();
    expect(result.current.evalRecord?.id).toBe(91);
    expect(result.current.isRecalculating).toBe(true);

    await act(async () => {
      newRunDeferred.resolve?.(
        makeEvalRecord({ id: 91, runId: 14, totalScore: 95 }),
      );
      await p3;
    });
    expect(result.current.isRecalculating).toBe(false);
    expect(result.current.evalRecord?.totalScore).toBe(95);
  });

  it("A -> B -> A 快速切换后，旧 A 的晚到 resolve 与 reject 不覆写新态且不提前清除 isRecalculating", async () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );
    const runAEval = makeEvalRecord({ id: 120, runId: 12, totalScore: 70 });
    const runBEval = makeEvalRecord({ id: 130, runId: 13, totalScore: 60 });
    getTelemetryAndEvalMock.mockImplementation(async ({ runId }) => ({
      runId,
      telemetry: [],
      eval: runId === 12 ? runAEval : runBEval,
    }));

    const { result, rerender } = renderHook(
      ({ runId }: { runId: number }) =>
        useWorkflowRunEval({ runId, status: "completed" }),
      { wrapper, initialProps: { runId: 12 } },
    );

    await waitFor(() => {
      expect(result.current.evalRecord?.id).toBe(120);
    });

    // Case 1: 旧 A 晚到 resolve
    const staleResolveDeferred: {
      resolve?: (val: WorkflowRunEvalRecord) => void;
    } = {};
    recalculateEvalMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          staleResolveDeferred.resolve = resolve;
        }),
    );
    let staleResolvePromise: Promise<void> | undefined;
    act(() => {
      staleResolvePromise = result.current.recalculate();
    });
    expect(result.current.isRecalculating).toBe(true);

    // 12 -> 13 -> 12
    rerender({ runId: 13 });
    await waitFor(() => {
      expect(result.current.evalRecord?.id).toBe(130);
    });
    rerender({ runId: 12 });
    await waitFor(() => {
      expect(result.current.evalRecord?.id).toBe(120);
    });
    expect(result.current.isRecalculating).toBe(false);

    // 在新代际的 A 上发起重算
    const freshADeferred1: { resolve?: (val: WorkflowRunEvalRecord) => void } =
      {};
    recalculateEvalMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          freshADeferred1.resolve = resolve;
        }),
    );
    let freshAPromise1: Promise<void> | undefined;
    act(() => {
      freshAPromise1 = result.current.recalculate();
    });
    expect(recalculateEvalMock).toHaveBeenCalledTimes(2);
    expect(result.current.isRecalculating).toBe(true);

    // 旧 A 晚到 resolve：不得覆写新态，也不得清掉 isRecalculating 或 ref 守卫
    await act(async () => {
      staleResolveDeferred.resolve?.(
        makeEvalRecord({ id: 120, runId: 12, totalScore: 99 }),
      );
      await staleResolvePromise;
    });
    expect(result.current.evalRecord?.totalScore).toBe(70);
    expect(result.current.isRecalculating).toBe(true);
    await act(async () => {
      await result.current.recalculate();
    });
    expect(recalculateEvalMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      freshADeferred1.resolve?.(
        makeEvalRecord({ id: 120, runId: 12, totalScore: 88 }),
      );
      await freshAPromise1;
    });
    expect(result.current.evalRecord?.totalScore).toBe(88);
    expect(result.current.isRecalculating).toBe(false);

    // Case 2: 旧 A 晚到 reject
    const staleRejectDeferred: { reject?: (err: Error) => void } = {};
    recalculateEvalMock.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          staleRejectDeferred.reject = reject;
        }),
    );
    let staleRejectPromise: Promise<void> | undefined;
    act(() => {
      staleRejectPromise = result.current.recalculate();
    });
    expect(result.current.isRecalculating).toBe(true);

    // 12 -> 13 -> 12
    rerender({ runId: 13 });
    await waitFor(() => {
      expect(result.current.evalRecord?.id).toBe(130);
    });
    rerender({ runId: 12 });
    await waitFor(() => {
      expect(result.current.evalRecord?.id).toBe(120);
    });

    const freshADeferred2: { resolve?: (val: WorkflowRunEvalRecord) => void } =
      {};
    recalculateEvalMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          freshADeferred2.resolve = resolve;
        }),
    );
    let freshAPromise2: Promise<void> | undefined;
    act(() => {
      freshAPromise2 = result.current.recalculate();
    });
    expect(recalculateEvalMock).toHaveBeenCalledTimes(4);
    expect(result.current.isRecalculating).toBe(true);

    // 旧 A 晚到 reject：不得写入错误态，也不得清掉 isRecalculating 或 ref 守卫
    await act(async () => {
      staleRejectDeferred.reject?.(new Error("stale A recalc err"));
      await staleRejectPromise;
    });
    expect(result.current.recalculateErrorMessage).toBeNull();
    expect(result.current.evalRecord?.totalScore).toBe(70);
    expect(result.current.isRecalculating).toBe(true);
    await act(async () => {
      await result.current.recalculate();
    });
    expect(recalculateEvalMock).toHaveBeenCalledTimes(4);

    await act(async () => {
      freshADeferred2.resolve?.(
        makeEvalRecord({ id: 120, runId: 12, totalScore: 92 }),
      );
      await freshAPromise2;
    });
    expect(result.current.evalRecord?.totalScore).toBe(92);
    expect(result.current.isRecalculating).toBe(false);
    expect(result.current.recalculateErrorMessage).toBeNull();
  });

  it("同 runId 下 reload() 使旧 recalculate 请求失效，晚到 resolve 与 reject 不污染新代际状态", async () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );
    const initialEval = makeEvalRecord({ id: 121, runId: 12, totalScore: 65 });
    getTelemetryAndEvalMock.mockImplementation(async ({ runId }) => ({
      runId,
      telemetry: [],
      eval: initialEval,
    }));

    const { result } = renderHook(
      () => useWorkflowRunEval({ runId: 12, status: "completed" }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.evalRecord?.id).toBe(121);
    });

    // reload 后旧请求晚到 resolve
    const staleDeferred1: { resolve?: (val: WorkflowRunEvalRecord) => void } =
      {};
    recalculateEvalMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          staleDeferred1.resolve = resolve;
        }),
    );
    let stalePromise1: Promise<void> | undefined;
    act(() => {
      stalePromise1 = result.current.recalculate();
    });
    expect(result.current.isRecalculating).toBe(true);

    act(() => {
      result.current.reload();
    });
    await waitFor(() => {
      expect(getTelemetryAndEvalMock).toHaveBeenCalledTimes(2);
    });
    expect(result.current.isRecalculating).toBe(false);

    const freshDeferred1: { resolve?: (val: WorkflowRunEvalRecord) => void } =
      {};
    recalculateEvalMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          freshDeferred1.resolve = resolve;
        }),
    );
    let freshPromise1: Promise<void> | undefined;
    act(() => {
      freshPromise1 = result.current.recalculate();
    });
    expect(recalculateEvalMock).toHaveBeenCalledTimes(2);
    expect(result.current.isRecalculating).toBe(true);

    await act(async () => {
      staleDeferred1.resolve?.(
        makeEvalRecord({ id: 121, runId: 12, totalScore: 100 }),
      );
      await stalePromise1;
    });
    expect(result.current.evalRecord?.totalScore).toBe(65);
    expect(result.current.isRecalculating).toBe(true);
    await act(async () => {
      await result.current.recalculate();
    });
    expect(recalculateEvalMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      freshDeferred1.resolve?.(
        makeEvalRecord({ id: 121, runId: 12, totalScore: 84 }),
      );
      await freshPromise1;
    });
    expect(result.current.evalRecord?.totalScore).toBe(84);
    expect(result.current.isRecalculating).toBe(false);

    // reload 后旧请求晚到 reject
    const staleDeferred2: { reject?: (err: Error) => void } = {};
    recalculateEvalMock.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          staleDeferred2.reject = reject;
        }),
    );
    let stalePromise2: Promise<void> | undefined;
    act(() => {
      stalePromise2 = result.current.recalculate();
    });
    expect(result.current.isRecalculating).toBe(true);

    act(() => {
      result.current.reload();
    });
    await waitFor(() => {
      expect(getTelemetryAndEvalMock).toHaveBeenCalledTimes(3);
    });
    expect(result.current.isRecalculating).toBe(false);

    const freshDeferred2: { resolve?: (val: WorkflowRunEvalRecord) => void } =
      {};
    recalculateEvalMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          freshDeferred2.resolve = resolve;
        }),
    );
    let freshPromise2: Promise<void> | undefined;
    act(() => {
      freshPromise2 = result.current.recalculate();
    });
    expect(recalculateEvalMock).toHaveBeenCalledTimes(4);
    expect(result.current.isRecalculating).toBe(true);

    await act(async () => {
      staleDeferred2.reject?.(new Error("stale reload err"));
      await stalePromise2;
    });
    expect(result.current.recalculateErrorMessage).toBeNull();
    expect(result.current.isRecalculating).toBe(true);
    await act(async () => {
      await result.current.recalculate();
    });
    expect(recalculateEvalMock).toHaveBeenCalledTimes(4);

    await act(async () => {
      freshDeferred2.resolve?.(
        makeEvalRecord({ id: 121, runId: 12, totalScore: 91 }),
      );
      await freshPromise2;
    });
    expect(result.current.evalRecord?.totalScore).toBe(91);
    expect(result.current.isRecalculating).toBe(false);
    expect(result.current.recalculateErrorMessage).toBeNull();
  });
});
