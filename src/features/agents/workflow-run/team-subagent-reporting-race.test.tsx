import { render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  listWorkflowRunEvents,
  steerWorkflowRunNode,
  type WorkflowRunDetail,
  type WorkflowRunNodeRecord,
} from "../../../shared/commands/workflow-run-commands";
import {
  listChildIssues,
  listWorkflowPlanRevisions,
} from "../../../shared/commands/workflow-directive-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  cancelAgentTurn,
  listAgentProfileModels,
  readAgentTimeline,
} from "../agent-session-commands";
import { createInitialState } from "../message-stream/message-stream-reducer";
import type { MessageStreamState } from "../message-stream/message-stream-types";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import { AgentSessionView } from "../session-pane/agent-session-view";
import { TeamCollabOverviewPanel } from "./team-collab-overview-panel";
import { TeamCollabLiveSlotBody } from "./team-collab/team-collab-live-slot-body";
import type { TeamCollabMemberSlotItem } from "./team-collab/team-collab-types";

const streamMockRef = vi.hoisted(() => ({
  bySessionId: {} as Record<number, MessageStreamState>,
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: vi.fn((path: string) => `asset://${path}`),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => undefined),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../shared/paths/use-home-path", () => ({
  useHomePath: () => "/Users/tester",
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

vi.mock(
  "../../../shared/commands/workflow-directive-commands",
  async (orig) => {
    const actual =
      await orig<
        typeof import("../../../shared/commands/workflow-directive-commands")
      >();
    return {
      ...actual,
      listWorkflowPlanRevisions: vi.fn(),
      listChildIssues: vi.fn(),
    };
  },
);

vi.mock("../agent-session-commands", async (orig) => {
  const actual = await orig<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    listAgentProfileModels: vi.fn(),
    readAgentTimeline: vi.fn(),
    cancelAgentTurn: vi.fn(),
  };
});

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

vi.mock("../message-stream/use-agent-message-stream", () => ({
  useAgentMessageStream: (args: { sessionId: number }) => ({
    state: streamMockRef.bySessionId[args.sessionId] ?? createInitialState(),
    dispatch: vi.fn(),
  }),
}));

vi.mock("../message-stream/use-expand-timeline-entry", () => ({
  useExpandTimelineEntry: () => vi.fn(),
}));

vi.mock("../composer/agent-composer", () => ({
  AgentComposer: () => <div data-testid="mock-composer" />,
}));

vi.mock("../message-stream/agent-message-stream", () => ({
  AgentMessageStreamView: ({
    subagents,
  }: {
    subagents?: SubagentDisplayItem[];
  }) => (
    <div
      data-subagent-ids={(subagents ?? []).map((s) => s.subagentId).join(",")}
      data-testid="mock-message-stream"
    />
  ),
}));

const listWorkflowRunEventsMock = vi.mocked(listWorkflowRunEvents);
const steerWorkflowRunNodeMock = vi.mocked(steerWorkflowRunNode);
const listWorkflowPlanRevisionsMock = vi.mocked(listWorkflowPlanRevisions);
const listChildIssuesMock = vi.mocked(listChildIssues);
const listAgentProfileModelsMock = vi.mocked(listAgentProfileModels);
const readAgentTimelineMock = vi.mocked(readAgentTimeline);
const cancelAgentTurnMock = vi.mocked(cancelAgentTurn);

function makeRunningSubagentState(
  id: string,
  title: string,
  isInitialized: boolean,
): MessageStreamState {
  return {
    ...createInitialState(),
    isInitialized,
    turnStatus: "running",
    subagents: [
      {
        id,
        title,
        prompt: "work",
        live: true,
        ended: false,
        latestSummary: "running",
        lastActivityOrder: 1,
        startedAtMs: 1_700_000_000_000,
        endedAtMs: null,
      },
    ],
  };
}

function makeRunningJsonSlot(sessionId: number): TeamCollabMemberSlotItem {
  return {
    kind: "member_slot",
    id: `slot-${sessionId}`,
    nodeId: "node-1",
    attempt: 1,
    isLatestAttempt: true,
    phase: "streaming",
    sessionId,
    displayMode: "json",
    node: {
      id: 1,
      runId: 12,
      nodeId: "node-1",
      nodeOrder: 0,
      name: "实现阶段",
      nodeType: "agent",
      status: "running",
      attempt: 1,
      sessionId,
    },
    parsedGateResult: {
      artifacts: [],
      findings: [],
      actionRequired: null,
    },
    embeddedSteers: [],
    pendingSteers: [],
  } as unknown as TeamCollabMemberSlotItem;
}

describe("同会话双源 Subagent 上报竞态与 TeamCollabOverviewPanel 接线", () => {
  beforeEach(() => {
    streamMockRef.bySessionId = {};
    listWorkflowRunEventsMock.mockReset().mockResolvedValue({ events: [] });
    steerWorkflowRunNodeMock.mockReset();
    listWorkflowPlanRevisionsMock
      .mockReset()
      .mockResolvedValue({ revisions: [] });
    listChildIssuesMock.mockReset().mockResolvedValue({ issues: [] });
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
  });

  it("AgentSessionView 独立守卫：sessionId <= 0 不上报（isActive 与 isInitialized 均为 true）", () => {
    const onSessionSubagentsChange = vi.fn();
    const hydratedState = makeRunningSubagentState("sub-sid", "SidGuard", true);

    render(
      <I18nProvider fixedLocale="zh">
        <AgentSessionView
          agentType="claude"
          isActive
          projectId={1}
          sessionId={0}
          stream={{ state: hydratedState, dispatch: vi.fn() }}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );

    expect(onSessionSubagentsChange).not.toHaveBeenCalled();
  });

  it("AgentSessionView 独立守卫：isActive === false 不上报，切回总览后 isTurnRunning 变化不以陈旧花名册覆写最新数据", () => {
    let latestRoster = [
      {
        subagentId: "sub-1",
        title: "Latest",
      },
    ];
    const onSessionSubagentsChange = vi.fn(
      (_sid: number, items: SubagentDisplayItem[]) => {
        latestRoster = items.map((item) => ({
          subagentId: item.subagentId,
          title: item.title,
        }));
      },
    );
    const staleState = makeRunningSubagentState("sub-stale", "Stale", true);

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <AgentSessionView
          agentType="claude"
          isActive={false}
          isTurnRunning={false}
          projectId={1}
          sessionId={501}
          stream={{ state: staleState, dispatch: vi.fn() }}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );

    expect(onSessionSubagentsChange).not.toHaveBeenCalled();
    expect(latestRoster).toEqual([{ subagentId: "sub-1", title: "Latest" }]);

    // 模拟切回总览置 isActive=false 后，隐藏态实例的 isTurnRunning 变化也不得上报陈旧花名册
    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentSessionView
          agentType="claude"
          isActive={false}
          isTurnRunning
          projectId={1}
          sessionId={501}
          stream={{ state: staleState, dispatch: vi.fn() }}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );

    expect(onSessionSubagentsChange).not.toHaveBeenCalled();
    expect(latestRoster).toEqual([{ subagentId: "sub-1", title: "Latest" }]);
  });

  it("AgentSessionView 独立守卫：state.isInitialized === false 首帧不上报不清空，水合为 true 后才上报", () => {
    let cachedSubagents = ["sub-1"];
    const onSessionSubagentsChange = vi.fn(
      (_sid: number, items: SubagentDisplayItem[]) => {
        cachedSubagents = items.map((item) => item.subagentId);
      },
    );
    const unhydratedState: MessageStreamState = {
      ...createInitialState(),
      isInitialized: false,
      turnStatus: "running",
      subagents: [],
    };

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <AgentSessionView
          agentType="claude"
          isActive
          projectId={1}
          sessionId={501}
          stream={{ state: unhydratedState, dispatch: vi.fn() }}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );

    expect(onSessionSubagentsChange).not.toHaveBeenCalled();
    expect(cachedSubagents).toEqual(["sub-1"]);

    const hydratedState = makeRunningSubagentState("sub-1", "Hydrated", true);
    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentSessionView
          agentType="claude"
          isActive
          projectId={1}
          sessionId={501}
          stream={{ state: hydratedState, dispatch: vi.fn() }}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );

    expect(onSessionSubagentsChange).toHaveBeenCalledTimes(1);
    expect(onSessionSubagentsChange).toHaveBeenCalledWith(
      501,
      expect.arrayContaining([
        expect.objectContaining({
          subagentId: "sub-1",
          title: "Hydrated",
          status: "running",
        }),
      ]),
    );
  });

  it("AgentSessionView 切回 isActive=true 同帧（冻结旧 state）不得以旧花名册覆写，待 state 更新后再上报", () => {
    let latestRoster: string[] = [];
    const onSessionSubagentsChange = vi.fn(
      (_sid: number, items: SubagentDisplayItem[]) => {
        latestRoster = items.map((item) => item.subagentId);
      },
    );
    const emptyHydratedState: MessageStreamState = {
      ...createInitialState(),
      isInitialized: true,
      turnStatus: "running",
      subagents: [],
    };
    const frozenStream = { state: emptyHydratedState, dispatch: vi.fn() };

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <AgentSessionView
          agentType="claude"
          isActive
          projectId={1}
          sessionId={501}
          stream={frozenStream}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );

    expect(onSessionSubagentsChange).toHaveBeenCalledTimes(1);
    expect(onSessionSubagentsChange).toHaveBeenCalledWith(501, []);
    expect(latestRoster).toEqual([]);
    onSessionSubagentsChange.mockClear();

    // 切走为隐藏态，模拟外部（如总览）已将花名册更新为 ["sub-1"]
    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentSessionView
          agentType="claude"
          isActive={false}
          projectId={1}
          sessionId={501}
          stream={frozenStream}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );
    latestRoster = ["sub-1"];
    expect(onSessionSubagentsChange).not.toHaveBeenCalled();

    // 切回 isActive=true 同帧仍持冻结旧 state，不得覆写外部最新花名册
    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentSessionView
          agentType="claude"
          isActive
          projectId={1}
          sessionId={501}
          stream={frozenStream}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );
    expect(onSessionSubagentsChange).not.toHaveBeenCalled();
    expect(latestRoster).toEqual(["sub-1"]);

    // state 更新为含 sub-1 的新引用后上报 1 次
    const updatedState = makeRunningSubagentState("sub-1", "Updated", true);
    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentSessionView
          agentType="claude"
          isActive
          projectId={1}
          sessionId={501}
          stream={{ state: updatedState, dispatch: vi.fn() }}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );
    expect(onSessionSubagentsChange).toHaveBeenCalledTimes(1);
    expect(onSessionSubagentsChange).toHaveBeenCalledWith(
      501,
      expect.arrayContaining([
        expect.objectContaining({
          subagentId: "sub-1",
          title: "Updated",
          status: "running",
        }),
      ]),
    );
    expect(latestRoster).toEqual(["sub-1"]);
  });

  it("AgentSessionView 隐藏态首次水合完成（从未上报），首次切到 isActive=true 时立即上报 1 次", () => {
    const onSessionSubagentsChange = vi.fn();
    const hydratedState = makeRunningSubagentState(
      "sub-hidden-first",
      "HiddenFirst",
      true,
    );
    const stream = { state: hydratedState, dispatch: vi.fn() };

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <AgentSessionView
          agentType="claude"
          isActive={false}
          projectId={1}
          sessionId={501}
          stream={stream}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );
    expect(onSessionSubagentsChange).not.toHaveBeenCalled();

    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentSessionView
          agentType="claude"
          isActive
          projectId={1}
          sessionId={501}
          stream={stream}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );
    expect(onSessionSubagentsChange).toHaveBeenCalledTimes(1);
    expect(onSessionSubagentsChange).toHaveBeenCalledWith(
      501,
      expect.arrayContaining([
        expect.objectContaining({
          subagentId: "sub-hidden-first",
          title: "HiddenFirst",
          status: "running",
        }),
      ]),
    );
  });

  it("AgentSessionView 同实例原地切换 sessionId（复用同一 stream 与 subagents 引用）仍为新会话上报", () => {
    const onSessionSubagentsChange = vi.fn();
    const sharedStream = {
      state: makeRunningSubagentState("sub-shared", "Shared", true),
      dispatch: vi.fn(),
    };

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <AgentSessionView
          agentType="claude"
          isActive
          projectId={1}
          sessionId={501}
          stream={sharedStream}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );
    expect(onSessionSubagentsChange).toHaveBeenCalledTimes(1);
    expect(onSessionSubagentsChange).toHaveBeenCalledWith(
      501,
      expect.arrayContaining([
        expect.objectContaining({ subagentId: "sub-shared" }),
      ]),
    );
    onSessionSubagentsChange.mockClear();

    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentSessionView
          agentType="claude"
          isActive
          projectId={1}
          sessionId={502}
          stream={sharedStream}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );
    expect(onSessionSubagentsChange).toHaveBeenCalledTimes(1);
    expect(onSessionSubagentsChange).toHaveBeenCalledWith(
      502,
      expect.arrayContaining([
        expect.objectContaining({ subagentId: "sub-shared" }),
      ]),
    );
  });

  it("TeamCollabLiveSlotBody 独立守卫：state.isInitialized === false 首帧不上报，水合为 true 后才上报", () => {
    const onSessionSubagentsChange = vi.fn();
    streamMockRef.bySessionId[501] = {
      ...createInitialState(),
      isInitialized: false,
      turnStatus: "running",
      subagents: [],
    };

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabLiveSlotBody
          projectId={1}
          slot={makeRunningJsonSlot(501)}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );

    expect(onSessionSubagentsChange).not.toHaveBeenCalled();

    streamMockRef.bySessionId[501] = makeRunningSubagentState(
      "sub-live-hydrated",
      "LiveHydrated",
      true,
    );
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabLiveSlotBody
          projectId={1}
          slot={{ ...makeRunningJsonSlot(501) }}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );

    expect(onSessionSubagentsChange).toHaveBeenCalledTimes(1);
    expect(onSessionSubagentsChange).toHaveBeenCalledWith(
      501,
      expect.arrayContaining([
        expect.objectContaining({
          subagentId: "sub-live-hydrated",
          title: "LiveHydrated",
          status: "running",
        }),
      ]),
    );
  });

  it("TeamCollabOverviewPanel 将 onSessionSubagentsChange 透传给运行中 JSON 节点行并收到上报", async () => {
    const onSessionSubagentsChange = vi.fn();
    streamMockRef.bySessionId[501] = makeRunningSubagentState(
      "sub-ov",
      "Overview Worker",
      true,
    );
    const detail = {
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
        activeNodeId: "node-1",
      },
      nodes: [
        {
          id: 1,
          runId: 12,
          nodeId: "node-1",
          nodeOrder: 0,
          name: "实现阶段",
          nodeType: "agent",
          status: "running",
          attempt: 1,
          reworkCount: 0,
          maxReworks: 1,
          sessionId: 501,
          startedAt: 1_700_000_000_000,
          finishedAt: null,
        } as WorkflowRunNodeRecord,
      ],
    } as unknown as WorkflowRunDetail;
    const runningSession = makeAgentSession({
      sessionId: 501,
      projectId: 1,
      displayMode: "json",
      status: "running",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          detail={detail}
          sessions={[runningSession]}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(onSessionSubagentsChange).toHaveBeenCalledWith(
        501,
        expect.arrayContaining([
          expect.objectContaining({
            subagentId: "sub-ov",
            title: "Overview Worker",
            status: "running",
          }),
        ]),
      );
    });
  });
});
