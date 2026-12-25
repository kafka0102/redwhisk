import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  getWorkflowRunTelemetryAndEval,
  launchRunManualRetro,
  previewRunEvalRecommendation,
  type RunEvalRecommendationPreview,
  type WorkflowRunEvalRecord,
} from "../../../../shared/commands/workflow-eval-commands";
import type { WorkflowRunDetail } from "../../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import { TeamCollabOverviewPanel } from "../team-collab-overview-panel";
import { TeamCollabRunEvalCard } from "./team-collab-run-eval-card";
import { TeamCollabRunEvalRecItem } from "./team-collab-run-eval-rec-item";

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
    listWorkflowRunEvents: vi.fn().mockResolvedValue({ events: [] }),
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

const getEvalMock = vi.mocked(getWorkflowRunTelemetryAndEval);
const previewMock = vi.mocked(previewRunEvalRecommendation);
const launchRetroMock = vi.mocked(launchRunManualRetro);

function makePreview(): RunEvalRecommendationPreview {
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
  };
}

function makeEvalWithRetro(): WorkflowRunEvalRecord {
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
    blockingByCategory: {},
    retroAdvice: {
      shouldRecommend: true,
      reasonCode: "rework_triggered",
      reason: "rework",
      highFrictionSessionCount: 1,
      evidenceSummaryByDim: [],
      recommendedTargetId: "resume:nd-dev:1:101",
      candidates: [
        {
          targetId: "resume:nd-dev:1:101",
          nodeId: "nd-dev",
          nodeName: "代码实现",
          memberId: 11,
          memberName: "开发",
          attempt: 1,
          sessionId: 101,
          providerSessionId: "p-1",
          mode: "resume",
          canResume: true,
          cannotResumeReason: null,
          isRecommended: true,
        },
      ],
    },
  };
}

function makeCompletedRunDetail(): WorkflowRunDetail {
  return {
    run: {
      id: 15,
      issueId: 40,
      projectId: 1,
      workflowDefinitionId: 5,
      teamId: 1,
      workflowNameSnapshot: "标准交付流",
      teamNameSnapshot: "后端小队",
      snapshot: { execution: { members: [] } },
      status: "completed",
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
      startedAt: 1,
      finishedAt: 2,
      updatedAt: 2,
    },
    nodes: [],
  } as unknown as WorkflowRunDetail;
}

beforeEach(() => {
  getEvalMock.mockReset();
  previewMock.mockReset();
  launchRetroMock.mockReset();
});

describe("TeamCollabRunEvalCard & OverviewPanel — props 透传隔离验证", () => {
  it("TeamCollabRunEvalCard 透传 isApplying、onPreviewRecommendation、isLaunchingManualRetro、manualRetroErrorMessage 与默认 RecItem props", async () => {
    const user = userEvent.setup();
    const customPreview = vi.fn().mockResolvedValue(makePreview());
    const evalRecord = makeEvalWithRetro();

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalCard
          evalRecord={evalRecord}
          applyErrorById={{ "rec-1": "模板已被删除" }}
          onLaunchManualRetro={vi.fn()}
          onPreviewRecommendation={customPreview}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByRole("button", { name: "发起开发会话 Retro" }),
    ).toBeEnabled();
    expect(screen.getAllByRole("alert")).toHaveLength(1);

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalCard
          evalRecord={evalRecord}
          isLaunchingManualRetro
          manualRetroErrorMessage="Retro 启动异常"
          onLaunchManualRetro={vi.fn()}
          onPreviewRecommendation={customPreview}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("button", { name: "启动复盘会话中..." }),
    ).toBeDisabled();
    expect(screen.getByText("Retro 启动异常")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalCard
          evalRecord={evalRecord}
          onPreviewRecommendation={customPreview}
        />
      </I18nProvider>,
    );
    await user.click(screen.getByRole("button", { name: "查看 Diff 并采纳" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(customPreview).toHaveBeenCalledTimes(1);
    expect(previewMock).not.toHaveBeenCalled();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalCard
          evalRecord={evalRecord}
          applyingRecommendationId="rec-1"
          onPreviewRecommendation={customPreview}
        />
      </I18nProvider>,
    );
    expect(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "更新模板中...",
      }),
    ).toBeDisabled();

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabRunEvalRecItem
          recommendation={evalRecord.recommendations[0]}
          onInspect={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".tf-eval-rec__crumb")).toHaveTextContent(
      "nd-dev",
    );
    expect(
      within(container).getByRole("button", { name: "查看 Diff 并采纳" }),
    ).toBeEnabled();
    expect(within(container).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("TeamCollabOverviewPanel 透传 isLaunchingManualRetro 与 manualRetroErrorMessage 到确认弹窗", async () => {
    const user = userEvent.setup();
    getEvalMock.mockResolvedValueOnce({
      runId: 15,
      telemetry: [],
      eval: makeEvalWithRetro(),
    });
    let rejectRetro!: (err: Error) => void;
    launchRetroMock.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectRetro = reject;
        }),
    );

    render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel detail={makeCompletedRunDetail()} />
      </I18nProvider>,
    );

    expect(screen.queryByRole("button", { name: /Retro 复盘/ })).toBeNull();
    const retroBtn = await screen.findByRole("button", {
      name: "发起开发会话 Retro",
    });
    await user.click(retroBtn);
    const confirmDialog = await screen.findByRole("dialog");
    await user.click(
      within(confirmDialog).getByRole("button", { name: "确认发起" }),
    );
    expect(
      await within(confirmDialog).findByRole("button", {
        name: "启动复盘会话中...",
      }),
    ).toBeDisabled();

    rejectRetro(new Error("overview retro failed"));
    expect(await within(confirmDialog).findByRole("alert")).toHaveTextContent(
      "overview retro failed",
    );
  });
});
