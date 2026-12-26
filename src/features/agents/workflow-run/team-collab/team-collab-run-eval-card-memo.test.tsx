import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  WorkflowRunEvalRecord,
  WorkflowRunNodeTelemetryRecord,
} from "../../../../shared/commands/workflow-eval-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import { TeamCollabRunEvalCard } from "./team-collab-run-eval-card";

const spies = vi.hoisted(() => ({
  parseBlockingInputs: [] as unknown[],
  recItemRenders: 0,
  lastDiffDialogOpenChange: null as ((open: boolean) => void) | null,
}));

vi.mock("./team-collab-artifacts", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./team-collab-artifacts")>();
  return {
    ...actual,
    parseBlockingCategoryCounts: (rawCounts: unknown) => {
      spies.parseBlockingInputs.push(rawCounts);
      return actual.parseBlockingCategoryCounts(rawCounts);
    },
  };
});

vi.mock("./team-collab-run-eval-rec-item", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./team-collab-run-eval-rec-item")>();
  return {
    ...actual,
    TeamCollabRunEvalRecItem: function SpyRecItem(
      props: ComponentProps<typeof actual.TeamCollabRunEvalRecItem>,
    ) {
      spies.recItemRenders += 1;
      return <actual.TeamCollabRunEvalRecItem {...props} />;
    },
  };
});

vi.mock("./team-collab-run-eval-diff-dialog", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./team-collab-run-eval-diff-dialog")>();
  return {
    ...actual,
    TeamCollabRunEvalDiffDialog: function SpyDiffDialog(
      props: ComponentProps<typeof actual.TeamCollabRunEvalDiffDialog>,
    ) {
      spies.lastDiffDialogOpenChange = props.onOpenChange;
      return <actual.TeamCollabRunEvalDiffDialog {...props} />;
    },
  };
});

function makeEvalRecord(
  overrides: Partial<WorkflowRunEvalRecord> = {},
): WorkflowRunEvalRecord {
  return {
    id: 71,
    runId: 15,
    workflowDefinitionId: 5,
    projectId: 1,
    totalScore: 84,
    passedThreshold: true,
    dimensions: [],
    recommendations: [
      {
        id: "rec-1",
        kind: "increase_max_reworks",
        title: "Raise",
        description: "",
        targetNodeId: "nd-dev",
        targetTeamId: null,
        payload: { maxReworks: 2 },
        applied: false,
        appliedAt: null,
      },
    ],
    summary: "",
    createdAt: 1,
    autoReworkCount: 1,
    humanRejectCount: 0,
    blockingByCategory: { correctness: 2 },
    retroAdvice: null,
    ...overrides,
  };
}

function makeTelemetryWithGetter(processingMsValue: number): {
  rows: WorkflowRunNodeTelemetryRecord[];
  getReadCount: () => number;
} {
  let reads = 0;
  const row = {
    id: 1,
    runId: 15,
    nodeId: "nd-dev",
    attempt: 1,
    tokenInput: 100,
    tokenOutput: 50,
    toolCallsTotal: 4,
    toolCallsFailed: 1,
    reworkTriggered: 1,
  } as WorkflowRunNodeTelemetryRecord;
  Object.defineProperty(row, "processingMs", {
    enumerable: true,
    get() {
      reads += 1;
      return processingMsValue;
    },
  });
  return { rows: [row], getReadCount: () => reads };
}

const REACT_MEMO_TYPE = Symbol.for("react.memo");

describe("TeamCollabRunEvalCard React.memo 与聚合统计缓存", () => {
  beforeEach(() => {
    spies.parseBlockingInputs = [];
    spies.recItemRenders = 0;
    spies.lastDiffDialogOpenChange = null;
  });

  it("包裹 React.memo，省略 telemetry/applyErrorById 时父组件无关重渲染零重渲染", async () => {
    const user = userEvent.setup();
    expect(
      (TeamCollabRunEvalCard as unknown as { $$typeof?: unknown }).$$typeof,
    ).toBe(REACT_MEMO_TYPE);

    const evalRecord = makeEvalRecord();
    function ParentHarness() {
      const [tick, setTick] = useState(0);
      return (
        <I18nProvider fixedLocale="zh">
          <button type="button" onClick={() => setTick((v) => v + 1)}>
            tick-{tick}
          </button>
          <TeamCollabRunEvalCard evalRecord={evalRecord} />
        </I18nProvider>
      );
    }

    render(<ParentHarness />);
    expect(spies.recItemRenders).toBe(1);
    const countFor = (target: unknown) =>
      spies.parseBlockingInputs.filter((item) => item === target).length;
    expect(countFor(evalRecord.blockingByCategory)).toBe(1);

    await user.click(screen.getByRole("button", { name: "tick-0" }));
    expect(screen.getByRole("button", { name: "tick-1" })).toBeInTheDocument();
    expect(spies.recItemRenders).toBe(1);
    expect(countFor(evalRecord.blockingByCategory)).toBe(1);
  });

  it("相同 telemetry 与 blockingByCategory 下变更无关 prop 不重复计算统计，且 onOpenChange 引用稳定", async () => {
    const user = userEvent.setup();
    const evalRecord = makeEvalRecord();
    const telemetryA = makeTelemetryWithGetter(2_500);
    const countFor = (target: unknown) =>
      spies.parseBlockingInputs.filter((item) => item === target).length;
    const onPreview = vi.fn().mockResolvedValue({
      evalId: 71,
      recommendationId: "rec-1",
      kind: "increase_max_reworks",
      workflowName: "标准交付流",
      targetNodeId: "nd-dev",
      targetNodeName: "代码实现",
      targetTeamId: null,
      targetTeamName: null,
      fieldKey: "max_reworks",
      fieldLabel: "Max reworks",
      triggerReason: "rework",
      positionKey: "field_update",
      positionReason: "field",
      impactKey: "workflow_template",
      impactNote: "impact",
      beforeValue: "1",
      afterValue: "2",
      selectedAnchorId: null,
      anchorOptions: [],
      defaultSnippet: null,
      alreadySatisfied: false,
      applied: false,
    });

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalCard
          evalRecord={evalRecord}
          telemetry={telemetryA.rows}
          workflowName="flow-a"
          onPreviewRecommendation={onPreview}
        />
      </I18nProvider>,
    );

    const firstOpenChange = spies.lastDiffDialogOpenChange;
    expect(firstOpenChange).toBeTypeOf("function");
    expect(telemetryA.getReadCount()).toBe(1);
    expect(countFor(evalRecord.blockingByCategory)).toBe(1);
    expect(screen.getByText(/2\.5s/)).toBeInTheDocument();

    // 仅改变 workflowName：summarizeTelemetry 与 parseBlockingCategoryCounts 均命中缓存，onOpenChange 稳定
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalCard
          evalRecord={evalRecord}
          telemetry={telemetryA.rows}
          workflowName="flow-b"
          onPreviewRecommendation={onPreview}
        />
      </I18nProvider>,
    );

    expect(telemetryA.getReadCount()).toBe(1);
    expect(countFor(evalRecord.blockingByCategory)).toBe(1);
    expect(spies.lastDiffDialogOpenChange).toBe(firstOpenChange);

    // 传入新 telemetry 与新 blockingByCategory：重新计算并更新渲染
    const telemetryB = makeTelemetryWithGetter(4_200);
    const updatedEvalRecord = makeEvalRecord({
      totalScore: 96,
      blockingByCategory: { spec: 3 },
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalCard
          evalRecord={updatedEvalRecord}
          telemetry={telemetryB.rows}
          workflowName="flow-b"
          onPreviewRecommendation={onPreview}
        />
      </I18nProvider>,
    );

    expect(telemetryB.getReadCount()).toBe(1);
    expect(countFor(updatedEvalRecord.blockingByCategory)).toBe(1);
    expect(screen.getByText(/4\.2s/)).toBeInTheDocument();
    expect(screen.getByTestId("run-eval-total-score")).toHaveTextContent("96");

    // 省略 telemetry 时，变更 workflowName 也不因默认参数重建空数组而重调 parseBlockingCategoryCounts
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalCard
          evalRecord={updatedEvalRecord}
          workflowName="flow-c"
          onPreviewRecommendation={onPreview}
        />
      </I18nProvider>,
    );
    expect(countFor(updatedEvalRecord.blockingByCategory)).toBe(1);

    // 打开并关闭 Diff 弹窗，验证稳定后的 onOpenChange 正确收起弹窗
    await user.click(screen.getByRole("button", { name: "查看 Diff 并采纳" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
