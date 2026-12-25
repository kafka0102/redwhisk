import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  applyRunEvalRecommendation,
  getWorkflowRunTelemetryAndEval,
  launchRunManualRetro,
  previewRunEvalRecommendation,
  type RunEvalAnchorOption,
  type RunEvalRecommendation,
  type RunEvalRecommendationPreview,
  type WorkflowRunEvalRecord,
} from "../../../../shared/commands/workflow-eval-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import {
  getAnchorDesc,
  getAnchorLabel,
  getFieldLabelByKey,
  getImpactNote,
  getPositionReason,
  getRecChangePreview,
  getRecDescription,
  getRecFieldLabel,
  getRecTitle,
  getRecTriggerReason,
} from "./team-collab-run-eval-copy";
import {
  getCannotResumeReason,
  getFallbackReasonLabel,
} from "./team-collab-run-eval-retro-copy";
import { computeInstructionDiff } from "./team-collab-run-eval-diff";
import { useWorkflowRunEval } from "./use-workflow-run-eval";

vi.mock("../../../../shared/commands/workflow-eval-commands", async (orig) => {
  const actual =
    await orig<
      typeof import("../../../../shared/commands/workflow-eval-commands")
    >();
  return {
    ...actual,
    getWorkflowRunTelemetryAndEval: vi.fn(),
    applyRunEvalRecommendation: vi.fn(),
    previewRunEvalRecommendation: vi.fn(),
    launchRunManualRetro: vi.fn(),
  };
});

const getEvalMock = vi.mocked(getWorkflowRunTelemetryAndEval);
const applyMock = vi.mocked(applyRunEvalRecommendation);
const previewMock = vi.mocked(previewRunEvalRecommendation);
const launchMock = vi.mocked(launchRunManualRetro);

const tMock = (key: string, params?: Record<string, string | number>) =>
  params ? `${key}:${JSON.stringify(params)}` : key;

function makeEvalRecord(
  overrides: Partial<WorkflowRunEvalRecord> = {},
): WorkflowRunEvalRecord {
  return {
    id: 71,
    runId: 12,
    workflowDefinitionId: 5,
    projectId: 1,
    totalScore: 80,
    passedThreshold: true,
    dimensions: [],
    recommendations: [
      {
        id: "rec-1",
        kind: "append_node_instruction",
        title: "t",
        description: "d",
        targetNodeId: "nd-dev",
        targetTeamId: null,
        payload: {},
        applied: false,
        appliedAt: null,
      },
    ],
    summary: "",
    createdAt: 1,
    autoReworkCount: 0,
    humanRejectCount: 0,
    blockingByCategory: {},
    retroAdvice: null,
    ...overrides,
  };
}

beforeEach(() => {
  getEvalMock.mockReset();
  applyMock.mockReset();
  previewMock.mockReset();
  launchMock.mockReset();
});

describe("team-collab-run-eval-copy 边界与回退", () => {
  it("覆盖未知 fieldKey、null payload、全量 recommendation kind 的标题/描述/触发/预览/锚点/影响回退", () => {
    expect(getFieldLabelByKey("unknown_key", "Custom Field", tMock)).toBe(
      "Custom Field",
    );
    expect(getCannotResumeReason(null, tMock)).toBe("");
    expect(getFallbackReasonLabel(null, tMock)).toBe("");

    const nullPayloadRec: RunEvalRecommendation = {
      id: "r-null",
      kind: "increase_max_reworks",
      title: "Legacy title",
      description: "Legacy desc",
      targetNodeId: null,
      targetTeamId: null,
      payload: null,
      applied: false,
      appliedAt: null,
    };
    expect(getRecTitle({ ...nullPayloadRec, payload: "bad" }, tMock)).toBe(
      "Legacy title",
    );
    expect(
      getRecTitle(
        {
          ...nullPayloadRec,
          payload: { nodeName: "   ", maxReworks: "2" },
        },
        tMock,
      ),
    ).toBe("Legacy title");
    expect(
      getRecDescription(
        {
          ...nullPayloadRec,
          payload: { currentMaxReworks: Number.NaN },
        },
        tMock,
      ),
    ).toBe("Legacy desc");
    expect(
      getRecTriggerReason(
        {
          ...nullPayloadRec,
          payload: { waitingReason: "rework_limit_exceeded" },
        },
        tMock,
      ),
    ).toContain("runEvalTriggerDefault");
    expect(
      getRecTriggerReason(
        {
          ...nullPayloadRec,
          payload: { waitingReason: "other", currentMaxReworks: 1 },
        },
        tMock,
      ),
    ).toBe(
      'agentsFeature.workflowRun.runEvalTriggerRework:{"count":1,"current":1}',
    );
    expect(
      getRecTriggerReason(
        {
          ...nullPayloadRec,
          kind: "append_node_instruction",
          payload: { failedCalls: 0, reworkCount: 0 },
        },
        tMock,
      ),
    ).toContain("runEvalTriggerDefault");
    expect(
      getRecTriggerReason(
        {
          ...nullPayloadRec,
          kind: "append_node_instruction",
          payload: { failedCalls: "3", reworkCount: "2" },
        },
        tMock,
      ),
    ).toContain("runEvalTriggerDefault");
    expect(
      getRecTriggerReason(
        {
          ...nullPayloadRec,
          kind: "append_node_instruction",
          payload: { reworkCount: 2 },
        },
        tMock,
      ),
    ).toContain("runEvalSignalReworkCount");
    expect(
      getRecChangePreview({
        ...nullPayloadRec,
        kind: "append_node_instruction",
        payload: { instructionSuffix: "suf", appendText: "legacy" },
      }),
    ).toEqual({ kind: "add", text: "suf" });
    expect(
      getRecChangePreview({
        ...nullPayloadRec,
        kind: "append_node_instruction",
        payload: { appendText: "legacy" },
      }),
    ).toEqual({ kind: "add", text: "legacy" });
    expect(
      computeInstructionDiff({
        baseText: "L1",
        snippet: "   ",
        insertLine: 2,
        alreadySatisfied: false,
      }).addedLineCount,
    ).toBe(0);
    expect(
      computeInstructionDiff({
        baseText: "L1",
        snippet: "NEW",
        insertLine: 1,
        alreadySatisfied: false,
      }).unifiedLines.every((line) => line.kind !== "anchor"),
    ).toBe(true);
    expect(
      computeInstructionDiff({
        baseText: "L1",
        snippet: "   ",
        insertLine: 2,
        alreadySatisfied: false,
      }).unifiedLines.every((line) => line.kind !== "anchor"),
    ).toBe(true);
    expect(getRecTitle(nullPayloadRec, tMock)).toBe("Legacy title");
    expect(getRecDescription(nullPayloadRec, tMock)).toBe("Legacy desc");
    expect(getRecFieldLabel(nullPayloadRec, tMock)).toContain(
      "runEvalFieldMaxReworks",
    );
    expect(getRecChangePreview(nullPayloadRec)).toEqual({
      kind: "update",
      oldValue: "—",
      newValue: "2",
    });

    const nodeNoMax: RunEvalRecommendation = {
      ...nullPayloadRec,
      targetNodeId: "nd-1",
      payload: { nodeName: "节点", currentMaxReworks: 1 },
    };
    expect(getRecTitle(nodeNoMax, tMock)).toContain('"value":2');
    expect(getRecDescription(nodeNoMax, tMock)).toContain('"next":2');
    expect(getRecTriggerReason(nodeNoMax, tMock)).toContain(
      "runEvalTriggerRework",
    );

    const confirmRec: RunEvalRecommendation = {
      ...nullPayloadRec,
      kind: "enable_require_confirm_after",
      targetNodeId: "nd-1",
      payload: {
        nodeName: "开发",
        hasFailure: true,
        waitingReason: "rework_limit_exceeded",
      },
    };
    expect(getRecTitle(confirmRec, tMock)).toContain(
      "runEvalRecTitleConfirmAfter",
    );
    expect(getRecDescription(confirmRec, tMock)).toContain(
      "runEvalRecDescConfirmAfter",
    );
    expect(getRecTriggerReason(confirmRec, tMock)).toContain(
      "runEvalSignalNodeFailed",
    );
    expect(getRecTriggerReason(confirmRec, tMock)).toContain(
      "runEvalSignalReworkLimit",
    );

    const teamRec: RunEvalRecommendation = {
      ...nullPayloadRec,
      kind: "adjust_team_max_dispatch_rounds",
      payload: { currentRounds: 4, maxDispatchRounds: 6 },
    };
    expect(getRecTitle(teamRec, tMock)).toContain(
      "runEvalRecTitleMaxDispatchRounds",
    );
    expect(getRecDescription(teamRec, tMock)).toContain(
      "runEvalRecDescMaxDispatchRounds",
    );
    expect(
      getRecDescription({ ...teamRec, payload: { currentRounds: 4 } }, tMock),
    ).toContain('"next":4');
    expect(getRecTriggerReason(teamRec, tMock)).toContain(
      "runEvalTriggerCircuitBreaker",
    );
    expect(getRecChangePreview(teamRec)).toEqual({
      kind: "update",
      oldValue: "4",
      newValue: "6",
    });

    const teamNoRounds: RunEvalRecommendation = {
      ...teamRec,
      payload: {},
    };
    expect(getRecDescription(teamNoRounds, tMock)).toBe("Legacy desc");
    expect(getRecChangePreview(teamNoRounds)).toEqual({
      kind: "update",
      oldValue: "—",
      newValue: "—",
    });

    const appendEmpty: RunEvalRecommendation = {
      ...nullPayloadRec,
      kind: "append_node_instruction",
      payload: { triggerReason: "custom raw trigger" },
    };
    expect(
      getRecDescription(
        { ...appendEmpty, payload: { nodeName: "开发" } },
        tMock,
      ),
    ).toContain("runEvalRecDescAppendInstruction");
    expect(getRecChangePreview(appendEmpty)).toEqual({ kind: "add", text: "" });
    expect(getRecTriggerReason(appendEmpty, tMock)).toBe("custom raw trigger");
    expect(
      getRecTriggerReason({ ...appendEmpty, payload: {} }, tMock),
    ).toContain("runEvalTriggerDefault");

    const rawAnchor: RunEvalAnchorOption = {
      id: "raw",
      label: "Raw Label",
      desc: "Raw Desc",
      insertLine: 3,
      recommended: false,
      anchorKind: "custom",
      sectionHeader: null,
    };
    expect(getAnchorLabel(rawAnchor, tMock)).toBe("Raw Label");
    expect(getAnchorDesc(rawAnchor, tMock)).toBe("Raw Desc");

    const rawPreview: RunEvalRecommendationPreview = {
      evalId: 1,
      recommendationId: "r",
      kind: "append_node_instruction",
      workflowName: "wf",
      targetNodeId: "nd",
      targetNodeName: "n",
      targetTeamId: null,
      targetTeamName: null,
      fieldKey: "instruction",
      fieldLabel: "Instruction",
      triggerReason: "",
      positionKey: "custom_pos",
      positionReason: "Raw pos",
      impactKey: "custom_impact",
      impactNote: "Raw impact",
      beforeValue: "",
      afterValue: "",
      selectedAnchorId: null,
      anchorOptions: [],
      defaultSnippet: null,
      alreadySatisfied: false,
      applied: false,
    };
    expect(getPositionReason(rawPreview, null, tMock)).toBe("Raw pos");
    expect(
      getPositionReason(
        { ...rawPreview, positionKey: "anchor_selected" },
        rawAnchor,
        tMock,
      ),
    ).toBe("Raw pos");
    expect(
      getPositionReason(
        { ...rawPreview, positionKey: "custom_pos" },
        { ...rawAnchor, sectionHeader: "【收口】" },
        tMock,
      ),
    ).toBe("Raw pos");
    expect(
      getPositionReason(
        { ...rawPreview, positionKey: "anchor_selected" },
        { ...rawAnchor, sectionHeader: "【收口】" },
        tMock,
      ),
    ).toContain("runEvalPosSelected");
    expect(getImpactNote(rawPreview, tMock)).toBe("Raw impact");
  });
});

describe("useWorkflowRunEval — 对象参数采纳、预览透传与定向 Retro 竞态保护", () => {
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <I18nProvider fixedLocale="zh">{children}</I18nProvider>
  );

  it("支持对象传参透传 anchorId/instructionText（并省略未传字段）与 previewRecommendation", async () => {
    getEvalMock.mockResolvedValueOnce({
      runId: 12,
      telemetry: [],
      eval: makeEvalRecord(),
    });
    applyMock.mockResolvedValue(makeEvalRecord());
    previewMock.mockResolvedValueOnce({} as RunEvalRecommendationPreview);

    const { result } = renderHook(
      () => useWorkflowRunEval({ runId: 12, status: "completed" }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.evalRecord?.id).toBe(71));

    await act(async () => {
      await result.current.previewRecommendation({
        evalId: 71,
        recommendationId: "rec-1",
      });
    });
    expect(previewMock).toHaveBeenCalledWith({
      evalId: 71,
      recommendationId: "rec-1",
    });

    await act(async () => {
      const ok = await result.current.applyRecommendation({
        recommendationId: "rec-1",
        anchorId: "anchor:handoff",
        instructionText: "check git status",
      });
      expect(ok).toBe(true);
    });
    expect(applyMock).toHaveBeenLastCalledWith({
      evalId: 71,
      recommendationId: "rec-1",
      anchorId: "anchor:handoff",
      instructionText: "check git status",
    });

    await act(async () => {
      await result.current.applyRecommendation({ recommendationId: "rec-1" });
    });
    expect(applyMock).toHaveBeenLastCalledWith({
      evalId: 71,
      recommendationId: "rec-1",
    });
  });

  it("launchManualRetro 拦截非终态与并发重入，失败记录错误，切 runId 丢弃过期 resolve 与 reject", async () => {
    const onManualRetroLaunched = vi.fn();
    const { result, rerender } = renderHook(
      ({ runId, status }: { runId: number; status: "running" | "completed" }) =>
        useWorkflowRunEval({ runId, status, onManualRetroLaunched }),
      {
        wrapper,
        initialProps: {
          runId: 12,
          status: "running" as "running" | "completed",
        },
      },
    );

    await act(async () => {
      const res = await result.current.launchManualRetro({
        targetNodeId: "nd-dev",
      });
      expect(res).toBeNull();
    });
    expect(launchMock).not.toHaveBeenCalled();

    getEvalMock.mockResolvedValue({
      runId: 12,
      telemetry: [],
      eval: makeEvalRecord(),
    });
    rerender({ runId: 12, status: "completed" });
    await waitFor(() => expect(result.current.evalRecord?.id).toBe(71));

    // 失败记录错误
    launchMock.mockRejectedValueOnce(new Error("retro boom"));
    await act(async () => {
      const res = await result.current.launchManualRetro({
        targetNodeId: "nd-dev",
      });
      expect(res).toBeNull();
    });
    expect(result.current.manualRetroErrorMessage).toBe("retro boom");

    // 并发重入拦截 + 切 runId 丢弃晚到 resolve
    let resolveStale!: (val: {
      runId: number;
      sessionId: number;
      targetNodeId: string;
      targetMemberName: string;
      mode: "resumed_dev_session";
      fallbackReason: null;
    }) => void;
    launchMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStale = resolve;
        }),
    );

    let p1!: Promise<unknown>;
    act(() => {
      p1 = result.current.launchManualRetro({ targetNodeId: "nd-dev" });
    });
    await act(async () => {
      const dup = await result.current.launchManualRetro({
        targetNodeId: "nd-dev",
      });
      expect(dup).toBeNull();
    });
    expect(launchMock).toHaveBeenCalledTimes(2);

    rerender({ runId: 13, status: "completed" });
    // 在 runId: 13 发起并保持挂起后，过期 runId: 12 的 finally 不得释放新请求的并发锁
    let resolveRun13!: (val: {
      runId: number;
      sessionId: number;
      targetNodeId: string;
      targetMemberName: string;
      mode: "resumed_dev_session";
      fallbackReason: null;
    }) => void;
    launchMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRun13 = resolve;
        }),
    );
    let pRun13!: Promise<unknown>;
    act(() => {
      pRun13 = result.current.launchManualRetro({ targetNodeId: "nd-dev" });
    });
    expect(result.current.isLaunchingManualRetro).toBe(true);
    expect(launchMock).toHaveBeenCalledTimes(3);

    await act(async () => {
      resolveStale({
        runId: 12,
        sessionId: 999,
        targetNodeId: "nd-dev",
        targetMemberName: "dev",
        mode: "resumed_dev_session",
        fallbackReason: null,
      });
      expect(await p1).toBeNull();
    });
    expect(onManualRetroLaunched).not.toHaveBeenCalled();
    expect(result.current.isLaunchingManualRetro).toBe(true);
    await act(async () => {
      const blocked = await result.current.launchManualRetro({
        targetNodeId: "nd-dev",
      });
      expect(blocked).toBeNull();
    });
    expect(launchMock).toHaveBeenCalledTimes(3);

    await act(async () => {
      resolveRun13({
        runId: 13,
        sessionId: 1001,
        targetNodeId: "nd-dev",
        targetMemberName: "dev",
        mode: "resumed_dev_session",
        fallbackReason: null,
      });
      await pRun13;
    });
    expect(result.current.isLaunchingManualRetro).toBe(false);
    expect(onManualRetroLaunched).toHaveBeenCalledTimes(1);
    expect(onManualRetroLaunched).toHaveBeenCalledWith(1001);

    // 切 runId 丢弃晚到 reject
    let rejectStale!: (err: Error) => void;
    launchMock.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectStale = reject;
        }),
    );
    let p2!: Promise<unknown>;
    act(() => {
      p2 = result.current.launchManualRetro({ targetNodeId: "nd-dev" });
    });
    rerender({ runId: 14, status: "completed" });
    await act(async () => {
      rejectStale(new Error("late retro error"));
      expect(await p2).toBeNull();
    });
    expect(result.current.manualRetroErrorMessage).toBeNull();

    // 不传 onManualRetroLaunched 成功不报错，且卸载后晚到 resolve/reject 均丢弃
    const { result: resNoCb, unmount: unmountNoCb } = renderHook(
      () => useWorkflowRunEval({ runId: 15, status: "completed" }),
      { wrapper },
    );
    await waitFor(() => expect(resNoCb.current.evalRecord?.id).toBe(71));
    launchMock.mockResolvedValueOnce({
      runId: 15,
      sessionId: 500,
      targetNodeId: "nd-dev",
      targetMemberName: "dev",
      mode: "resumed_dev_session",
      fallbackReason: null,
    });
    await act(async () => {
      const okRes = await resNoCb.current.launchManualRetro({
        targetNodeId: "nd-dev",
      });
      expect(okRes?.sessionId).toBe(500);
    });

    let resolveUnmount!: (val: {
      runId: number;
      sessionId: number;
      targetNodeId: string;
      targetMemberName: string;
      mode: "resumed_dev_session";
      fallbackReason: null;
    }) => void;
    launchMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUnmount = resolve;
        }),
    );
    let pUnmount!: Promise<unknown>;
    act(() => {
      pUnmount = resNoCb.current.launchManualRetro({ targetNodeId: "nd-dev" });
    });
    unmountNoCb();
    resolveUnmount({
      runId: 15,
      sessionId: 501,
      targetNodeId: "nd-dev",
      targetMemberName: "dev",
      mode: "resumed_dev_session",
      fallbackReason: null,
    });
    expect(await pUnmount).toBeNull();

    const { result: resNoCb2, unmount: unmountNoCb2 } = renderHook(
      () => useWorkflowRunEval({ runId: 16, status: "completed" }),
      { wrapper },
    );
    await waitFor(() => expect(resNoCb2.current.evalRecord?.id).toBe(71));
    let rejectUnmount!: (err: Error) => void;
    launchMock.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectUnmount = reject;
        }),
    );
    let pUnmountErr!: Promise<unknown>;
    act(() => {
      pUnmountErr = resNoCb2.current.launchManualRetro({
        targetNodeId: "nd-dev",
      });
    });
    unmountNoCb2();
    rejectUnmount(new Error("late unmount error"));
    expect(await pUnmountErr).toBeNull();
  });
});
