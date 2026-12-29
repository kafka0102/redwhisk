import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getWorkflowRunTelemetryAndEval,
  type WorkflowRunTelemetryAndEvalResponse,
} from "../../../../shared/commands/workflow-eval-commands";
import {
  listWorkflowRunEvents,
  type WorkflowRunDetail,
  type WorkflowRunEventRecord,
  type WorkflowRunNodeRecord,
  type WorkflowRunRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import type { Locale } from "../../../../shared/i18n/i18n-constants";
import {
  listAgentProfileModels,
  readAgentTimeline,
} from "../../agent-session-commands";
import { createInitialState } from "../../message-stream/message-stream-reducer";
import { TeamCollabOverviewPanel } from "../team-collab-overview-panel";

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: vi.fn((path: string) => `asset://${path}`),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../../shared/commands/user-profile-commands", () => ({
  USER_PROFILE_CHANGED_EVENT: "user-profile-changed",
  getUserProfile: vi.fn().mockResolvedValue({ name: null, avatarPath: null }),
  updateUserProfile: vi.fn(),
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
  };
});

vi.mock("../../agent-session-commands", async (orig) => {
  const actual = await orig<typeof import("../../agent-session-commands")>();
  return {
    ...actual,
    listAgentProfileModels: vi.fn(),
    readAgentTimeline: vi.fn(),
  };
});

vi.mock("../../message-stream/use-agent-message-stream", () => ({
  useAgentMessageStream: vi.fn(() => ({
    state: {
      ...createInitialState(),
      turnStatus: "idle",
      isInitialized: true,
    },
    dispatch: vi.fn(),
  })),
}));

vi.mock("../../../../shared/workspace/workspace-commands", () => ({
  statProjectWorktreeFile: vi
    .fn()
    .mockResolvedValue({ exists: true, isFile: true }),
  statProjectWorktreeFiles: vi.fn(
    async ({ filePaths }: { filePaths: string[] }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: true })),
    }),
  ),
  readSessionImagePreview: vi.fn().mockRejectedValue(new Error("none")),
  readProjectWorktreeFile: vi.fn().mockRejectedValue(new Error("none")),
}));

const listWorkflowRunEventsMock = vi.mocked(listWorkflowRunEvents);
const getTelemetryAndEvalMock = vi.mocked(getWorkflowRunTelemetryAndEval);
const listAgentProfileModelsMock = vi.mocked(listAgentProfileModels);
const readAgentTimelineMock = vi.mocked(readAgentTimeline);

function makeNode(
  overrides: Partial<WorkflowRunNodeRecord> = {},
): WorkflowRunNodeRecord {
  return {
    id: 1,
    runId: 12,
    nodeId: "n-dev",
    nodeOrder: 0,
    name: "编码实现",
    nodeType: "agent",
    status: "succeeded",
    attempt: 1,
    reworkCount: 0,
    maxReworks: 1,
    rejectToNodeId: null,
    requireConfirmAfter: false,
    reportMode: "card",
    teamMemberId: 71,
    memberNameSnapshot: "Leader",
    agentTypeSnapshot: "codex",
    sessionId: 501,
    gateDecision: null,
    gateReason: null,
    summary: "主流程编码完成",
    gateResult: null,
    skipReason: null,
    waitingReason: null,
    startedAt: 1000,
    finishedAt: 2000,
    updatedAt: 2000,
    ...overrides,
  };
}

function makeDetail(
  nodes: WorkflowRunNodeRecord[],
  runOverrides: Partial<WorkflowRunRecord> = {},
): WorkflowRunDetail {
  return {
    run: {
      id: 12,
      projectId: 1,
      issueId: 40,
      workflowDefinitionId: 1,
      teamId: 2,
      workflowNameSnapshot: "标准交付流",
      teamNameSnapshot: "核心研发小队",
      workspacePath: "/repo",
      snapshot: {
        execution: {
          workflow: {
            id: 1,
            name: "标准交付流",
            defaultTeamId: 2,
            templateKey: null,
            isDefault: true,
            nodes: [],
            boundProjectNames: [],
            createdAt: 0,
            updatedAt: 0,
          },
          team: {
            id: 2,
            name: "核心研发小队",
            description: "",
            isDefault: true,
            enableLeader: true,
            leaderMemberId: 71,
            maxDispatchRounds: 4,
            members: [],
            createdAt: 0,
            updatedAt: 0,
          },
          members: [
            {
              member: {
                id: 71,
                teamId: 2,
                name: "Leader",
                abbr: "LD",
                avatarColor: "#0f766e",
                summary: "",
                agentProfileId: 11,
                defaultModel: null,
                toolPermission: "read_write",
                instructions: "",
                sortOrder: 0,
                requiredSkillIds: [],
                availableSkillIds: [],
                createdAt: 0,
                updatedAt: 0,
              },
              agentProfile: {
                id: 11,
                name: "Codex",
                agentType: "codex",
                command: "codex",
                mode: "json",
                dangerous: false,
                enabled: true,
              },
              requiredSkills: [],
              availableSkills: [],
            },
          ],
        },
        overrides: [],
        skippedNodeIds: [],
        workspaceMode: "current_branch",
        targetBranch: null,
        worktreeSetupCommand: null,
        sourceContextSummary: null,
      },
      status: "completed",
      revision: 1,
      activeNodeId: null,
      anchorSessionId: 501,
      sourceSessionId: null,
      workspaceMode: "current_branch",
      targetBranch: null,
      parentRunId: null,
      parentNodeId: null,
      nestingDepth: 0,
      directiveRoundsUsed: 1,
      lastDirectivePair: null,
      consecutivePairRounds: 0,
      startedAt: 1000,
      finishedAt: 3000,
      updatedAt: 3000,
      ...runOverrides,
    },
    nodes,
  };
}

function makeEvent(
  overrides: Partial<WorkflowRunEventRecord>,
): WorkflowRunEventRecord {
  return {
    seq: 1,
    runId: 12,
    issueId: 40,
    projectId: 1,
    nodeId: "n-dev",
    eventType: "node_started",
    attempt: 1,
    reworkCount: 0,
    payload: {},
    createdAt: 1000,
    ...overrides,
  };
}

function makeEvalResponse(): WorkflowRunTelemetryAndEvalResponse {
  return {
    runId: 12,
    telemetry: [],
    eval: {
      id: 901,
      runId: 12,
      workflowDefinitionId: 1,
      projectId: 1,
      totalScore: 92,
      passedThreshold: true,
      dimensions: [],
      recommendations: [],
      summary: "交付质量优秀",
      createdAt: 3000,
      autoReworkCount: 0,
      humanRejectCount: 0,
      blockingByCategory: {},
      retroAdvice: null,
    },
  };
}

function renderPanel(detail: WorkflowRunDetail, locale: Locale = "zh") {
  return render(
    <I18nProvider fixedLocale={locale}>
      <TeamCollabOverviewPanel detail={detail} />
    </I18nProvider>,
  );
}

beforeEach(() => {
  listWorkflowRunEventsMock.mockReset().mockResolvedValue({ events: [] });
  getTelemetryAndEvalMock.mockReset().mockResolvedValue(makeEvalResponse());
  listAgentProfileModelsMock.mockReset().mockResolvedValue({
    models: [],
    isReadOnly: false,
    capabilities: {
      modelTypeLabel: "",
      canShowModel: false,
      supportsModelSwitching: false,
      supportsReasoningEffort: false,
      supportsModes: false,
      supportsTuiResume: false,
    },
  });
  readAgentTimelineMock.mockReset().mockResolvedValue({
    items: [],
    effort: null,
    model: null,
    pendingPermissions: [],
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("TeamCollabOverviewPanel — RunEval 锚定在验收期指令上方 (AC-16)", () => {
  it("存在 run_finished 后的验收期指令及其配对汇报时，DOM 顺序严格为 preEvalFeed → RunEval → 分隔线 → postEvalFeed", async () => {
    listWorkflowRunEventsMock.mockResolvedValue({
      events: [
        makeEvent({ seq: 1, eventType: "node_started", createdAt: 1000 }),
        makeEvent({
          seq: 2,
          eventType: "node_succeeded",
          payload: { summary: "主流程编码完成" },
          createdAt: 2000,
        }),
        makeEvent({
          seq: 3,
          nodeId: null,
          eventType: "run_finished",
          createdAt: 3000,
        }),
        makeEvent({
          seq: 4,
          nodeId: null,
          eventType: "directive_dispatched",
          payload: {
            origin: "engine",
            targetMemberId: 71,
            targetMemberName: "Leader",
            round: 2,
            prompt: "处理合并冲突",
          },
          createdAt: 4000,
        }),
        makeEvent({
          seq: 5,
          nodeId: null,
          eventType: "directive_completed",
          payload: {
            targetMemberId: 71,
            targetMemberName: "Leader",
            round: 2,
            summary: "合并冲突已解决",
          },
          createdAt: 4500,
        }),
      ],
    });

    const { container } = renderPanel(makeDetail([makeNode()]), "zh");
    await waitFor(() => {
      expect(container.querySelector('[data-eval-id="901"]')).not.toBeNull();
    });

    const slot = container.querySelector(
      '[data-node-id="n-dev"]',
    ) as HTMLElement;
    const evalCard = container.querySelector(
      '[data-eval-id="901"]',
    ) as HTMLElement;
    const divider = container.querySelector(
      ".tf-eval-post-divider",
    ) as HTMLElement;
    const dispatched = container.querySelector(
      '[data-directive-type="directive_dispatched"]',
    ) as HTMLElement;
    const completed = container.querySelector(
      '[data-directive-type="directive_completed"]',
    ) as HTMLElement;

    expect(divider).not.toBeNull();
    expect(divider).toHaveTextContent("验收期协作指令");
    expect(
      slot.compareDocumentPosition(evalCard) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      evalCard.compareDocumentPosition(divider) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      divider.compareDocumentPosition(dispatched) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      dispatched.compareDocumentPosition(completed) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("英文 locale 下展示英文验收期分隔线文案", async () => {
    listWorkflowRunEventsMock.mockResolvedValue({
      events: [
        makeEvent({
          seq: 1,
          nodeId: null,
          eventType: "run_finished",
          createdAt: 3000,
        }),
        makeEvent({
          seq: 2,
          nodeId: null,
          eventType: "directive_dispatched",
          payload: {
            origin: "engine",
            targetMemberId: 71,
            targetMemberName: "Leader",
            round: 1,
            prompt: "Resolve conflict",
          },
          createdAt: 4000,
        }),
      ],
    });
    const { container } = renderPanel(makeDetail([makeNode()]), "en");
    await waitFor(() => {
      expect(container.querySelector(".tf-eval-post-divider")).not.toBeNull();
    });
    expect(container.querySelector(".tf-eval-post-divider")).toHaveTextContent(
      "Post-completion directives",
    );
  });

  it("无 postEvalFeed 时仅渲染 preEvalFeed → RunEval 且不显示验收期分隔线", async () => {
    listWorkflowRunEventsMock.mockResolvedValue({
      events: [
        makeEvent({ seq: 1, eventType: "node_started", createdAt: 1000 }),
        makeEvent({ seq: 2, eventType: "node_succeeded", createdAt: 2000 }),
        makeEvent({
          seq: 3,
          nodeId: null,
          eventType: "run_finished",
          createdAt: 3000,
        }),
      ],
    });
    const { container } = renderPanel(makeDetail([makeNode()]));
    await waitFor(() => {
      expect(container.querySelector('[data-eval-id="901"]')).not.toBeNull();
    });
    expect(container.querySelector(".tf-eval-post-divider")).toBeNull();
  });

  it("终态空 feed 时渲染空提示与 RunEval 且不显示验收期分隔线", async () => {
    const { container } = renderPanel(makeDetail([]));
    await waitFor(() => {
      expect(container.querySelector('[data-eval-id="901"]')).not.toBeNull();
    });
    expect(screen.getByText("暂无协作流动态")).toBeInTheDocument();
    expect(container.querySelector(".tf-eval-post-divider")).toBeNull();
  });
});
