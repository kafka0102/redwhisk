import { render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  listWorkflowRunEvents,
  type WorkflowRunDetail,
  type WorkflowRunNodeRecord,
  type WorkflowRunRecord,
} from "../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  cancelAgentTurn,
  listAgentProfileModels,
  readAgentTimeline,
} from "../agent-session-commands";
import { createInitialState } from "../message-stream/message-stream-reducer";
import { TeamCollabOverviewPanel } from "./team-collab-overview-panel";

const useAgentMessageStreamMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: vi.fn((path: string) => `asset://${path}`),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("../../../shared/commands/user-profile-commands", () => ({
  USER_PROFILE_CHANGED_EVENT: "user-profile-changed",
  getUserProfile: vi.fn().mockResolvedValue({ name: null, avatarPath: null }),
  updateUserProfile: vi.fn(),
}));

vi.mock("../../../shared/commands/workflow-run-commands", async (orig) => {
  const actual =
    await orig<
      typeof import("../../../shared/commands/workflow-run-commands")
    >();
  return {
    ...actual,
    listWorkflowRunEvents: vi.fn(),
    steerWorkflowRunNode: vi.fn(),
  };
});

vi.mock("../agent-session-commands", async (orig) => {
  const actual = await orig<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    listAgentProfileModels: vi.fn(),
    readAgentTimeline: vi.fn(),
    cancelAgentTurn: vi.fn(),
  };
});

vi.mock("../message-stream/use-agent-message-stream", () => ({
  useAgentMessageStream: (...args: unknown[]) =>
    useAgentMessageStreamMock(...args),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../shared/workspace/workspace-commands", () => ({
  statProjectWorktreeFile: vi.fn().mockResolvedValue({
    exists: true,
    isFile: true,
  }),
  statProjectWorktreeFiles: vi.fn(
    async ({ filePaths }: { filePaths: string[] }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: true })),
    }),
  ),
  readSessionImagePreview: vi.fn().mockRejectedValue(new Error("none")),
  readProjectWorktreeFile: vi.fn().mockRejectedValue(new Error("none")),
}));

const listWorkflowRunEventsMock = vi.mocked(listWorkflowRunEvents);
const listAgentProfileModelsMock = vi.mocked(listAgentProfileModels);
const readAgentTimelineMock = vi.mocked(readAgentTimeline);
const cancelAgentTurnMock = vi.mocked(cancelAgentTurn);

const mkNode = (
  nodeId: string,
  nodeOrder: number,
  name: string,
  nodeType: WorkflowRunNodeRecord["nodeType"],
  status: WorkflowRunNodeRecord["status"],
  o: Partial<WorkflowRunNodeRecord> = {},
) =>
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
    sessionId: null,
    startedAt: null,
    finishedAt: null,
    ...o,
  }) as WorkflowRunNodeRecord;

const mkRun = (
  nodes: WorkflowRunNodeRecord[],
  o: Partial<WorkflowRunRecord> = {},
) =>
  ({
    run: {
      id: 12,
      projectId: 1,
      issueId: 40,
      workflowNameSnapshot: "标准交付流",
      teamNameSnapshot: "核心研发小队",
      workspacePath: "/repo",
      snapshot: {
        execution: {
          members: [
            {
              member: {
                id: 71,
                name: "架构师",
                abbr: "AR",
                avatarColor: "#0f766e",
              },
              agentProfile: {
                name: "Codex Architect",
                mode: "json",
                agentType: "codex",
              },
            },
          ],
        },
      },
      status: "running",
      revision: 1,
      activeNodeId: null,
      ...o,
    },
    nodes,
  }) as unknown as WorkflowRunDetail;

beforeEach(() => {
  listWorkflowRunEventsMock.mockReset().mockResolvedValue({ events: [] });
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
  cancelAgentTurnMock.mockReset().mockResolvedValue(undefined);
  useAgentMessageStreamMock.mockReset().mockReturnValue({
    state: {
      ...createInitialState(),
      turnStatus: "running",
      isInitialized: true,
    },
    dispatch: vi.fn(),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("TeamCollabOverviewPanel 隐藏模板已禁用节点", () => {
  it("同时在步骤条与对话流隐藏集成测试并保留 skipped_at_launch 与活跃节点", async () => {
    listWorkflowRunEventsMock.mockResolvedValue({
      events: [
        {
          seq: 1,
          runId: 12,
          issueId: 40,
          projectId: 1,
          nodeId: "n-skip-launch",
          eventType: "node_skipped",
          attempt: 1,
          reworkCount: 0,
          payload: { skipReason: "skipped_at_launch" },
          createdAt: 1_700_000_000_000,
        },
        {
          seq: 2,
          runId: 12,
          issueId: 40,
          projectId: 1,
          nodeId: "n-hidden",
          eventType: "node_skipped",
          attempt: 0,
          reworkCount: 0,
          payload: { skipReason: "disabled_in_template" },
          createdAt: 1_700_000_000_500,
        },
        {
          seq: 3,
          runId: 12,
          issueId: 40,
          projectId: 1,
          nodeId: "n-agent",
          eventType: "node_started",
          attempt: 1,
          reworkCount: 0,
          payload: {},
          createdAt: 1_700_000_001_000,
        },
      ],
    });

    const detail = mkRun(
      [
        mkNode("n-skip-launch", 0, "构建检查", "script", "skipped", {
          skipReason: "skipped_at_launch",
          attempt: 0,
        }),
        mkNode("n-hidden", 1, "集成测试", "script", "skipped", {
          skipReason: "disabled_in_template",
          attempt: 0,
        }),
        mkNode("n-agent", 2, "编码实施", "agent", "running", {
          teamMemberId: 71,
          memberNameSnapshot: "架构师",
          agentTypeSnapshot: "codex",
          sessionId: 501,
          startedAt: 1_700_000_001_000,
        }),
      ],
      { activeNodeId: "n-agent" },
    );

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          activeMemberSessionId={501}
          detail={detail}
          sessions={[
            makeAgentSession({
              sessionId: 501,
              projectId: 1,
              agentType: "codex",
              displayMode: "json",
              workflowRunNodeId: "run:12:node:n-agent:attempt:1",
            }),
          ]}
        />
      </I18nProvider>,
    );

    // 先等待同作用域相邻可见实体渲染，防止未水合空态造成假阳性
    await waitFor(() => {
      const rows = container.querySelectorAll(".tf-engine-row");
      expect(rows.length).toBeGreaterThan(0);
      expect(rows[0]).toHaveTextContent(/构建检查.*启动时已跳过/);
      expect(
        container.querySelector('.team-feed [data-node-id="n-agent"]'),
      ).not.toBeNull();
    });

    const stepper = container.querySelector<HTMLElement>(".stepper-strip");
    expect(stepper).not.toBeNull();
    expect(
      within(stepper!)
        .getAllByRole("button")
        .map((btn) => btn.dataset.nodeId),
    ).toEqual(["n-skip-launch", "n-agent"]);
    expect(stepper!.querySelectorAll(".step-arrow")).toHaveLength(1);
    expect(stepper!.querySelector('[data-node-id="n-hidden"]')).toBeNull();
    expect(stepper!).not.toHaveTextContent("集成测试");

    const engineRows = container.querySelectorAll(".tf-engine-row");
    expect(engineRows).toHaveLength(1);
    expect(engineRows[0]).toHaveTextContent(/构建检查.*启动时已跳过/);
    expect(engineRows[0]).not.toHaveTextContent("集成测试");
  });
});
