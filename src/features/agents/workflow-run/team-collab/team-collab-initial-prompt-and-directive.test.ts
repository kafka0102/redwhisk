import { describe, expect, it } from "vitest";

import type {
  WorkflowRunDetail,
  WorkflowRunEventRecord,
  WorkflowRunNodeRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { assembleTeamCollabFeed } from "./team-collab-assembler";
import type { TeamCollabDirectiveItem } from "./team-collab-types";

function makeNode(
  overrides: Partial<WorkflowRunNodeRecord> = {},
): WorkflowRunNodeRecord {
  return {
    id: 1,
    runId: 10,
    nodeId: "n-dev",
    nodeOrder: 0,
    name: "编码实现",
    nodeType: "agent",
    status: "running",
    attempt: 1,
    reworkCount: 0,
    maxReworks: 2,
    rejectToNodeId: "n-dev",
    requireConfirmAfter: false,
    reportMode: "card",
    teamMemberId: 101,
    memberNameSnapshot: "Coder",
    agentTypeSnapshot: "codex",
    sessionId: 501,
    gateDecision: null,
    gateReason: null,
    summary: null,
    gateResult: null,
    skipReason: null,
    waitingReason: null,
    startedAt: 1000,
    finishedAt: null,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeDetail(
  nodes: WorkflowRunNodeRecord[],
  runOverrides: Partial<WorkflowRunDetail["run"]> = {},
): WorkflowRunDetail {
  return {
    run: {
      id: 10,
      projectId: 1,
      issueId: 42,
      workflowDefinitionId: 1,
      teamId: 2,
      workflowNameSnapshot: "标准研发流",
      teamNameSnapshot: "核心小队",
      snapshot: {
        execution: {
          workflow: {
            id: 1,
            name: "标准研发流",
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
            name: "核心小队",
            description: "",
            isDefault: true,
            enableLeader: false,
            leaderMemberId: null,
            maxDispatchRounds: 2,
            members: [],
            createdAt: 0,
            updatedAt: 0,
          },
          members: [
            {
              member: {
                id: 101,
                teamId: 2,
                name: "Coder",
                abbr: "CD",
                avatarColor: "#2563eb",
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
                name: "Codex Profile",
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
      status: "running",
      revision: 1,
      activeNodeId: nodes[0]?.nodeId ?? null,
      anchorSessionId: 501,
      sourceSessionId: null,
      workspaceMode: "current_branch",
      workspacePath: null,
      targetBranch: null,
      parentRunId: null,
      parentNodeId: null,
      nestingDepth: 0,
      directiveRoundsUsed: 0,
      lastDirectivePair: null,
      consecutivePairRounds: 0,
      startedAt: 1000,
      finishedAt: null,
      updatedAt: 1000,
      ...runOverrides,
    },
    nodes,
  };
}

function makeEvent(
  overrides: Partial<WorkflowRunEventRecord> = {},
): WorkflowRunEventRecord {
  return {
    seq: 1,
    runId: 10,
    issueId: 42,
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

describe("assembleTeamCollabFeed — 顶置 initial_prompt 与 directive 完成态", () => {
  it("含 detail.initialPrompt 时在 running、settled、completed 与 approval 首节点场景均顶置 initial_prompt 并清空槽位 isFirstConversationSlot", () => {
    const scenarios = [
      {
        name: "running",
        detail: {
          ...makeDetail([makeNode({ status: "running", sessionId: 501 })], {
            status: "running",
            anchorSessionId: 501,
            startedAt: 1234,
          }),
          initialPrompt: "  实现顶置任务卡  ",
        },
        events: [
          makeEvent({
            seq: 1,
            nodeId: "n-dev",
            eventType: "node_started",
            attempt: 1,
          }),
        ],
      },
      {
        name: "settled",
        detail: {
          ...makeDetail(
            [
              makeNode({
                status: "succeeded",
                sessionId: 501,
                finishedAt: 2000,
              }),
            ],
            { status: "running", anchorSessionId: 501, startedAt: 1234 },
          ),
          initialPrompt: "  实现顶置任务卡  ",
        },
        events: [
          makeEvent({
            seq: 1,
            nodeId: "n-dev",
            eventType: "node_started",
            attempt: 1,
          }),
        ],
      },
      {
        name: "completed",
        detail: {
          ...makeDetail(
            [
              makeNode({
                status: "succeeded",
                sessionId: 501,
                finishedAt: 2000,
              }),
            ],
            { status: "completed", anchorSessionId: 501, startedAt: 1234 },
          ),
          initialPrompt: "  实现顶置任务卡  ",
        },
        events: [],
      },
      {
        name: "approval-first",
        detail: {
          ...makeDetail(
            [
              makeNode({
                nodeId: "n-gate",
                nodeType: "approval",
                status: "waiting_approval",
                teamMemberId: null,
                memberNameSnapshot: null,
                agentTypeSnapshot: null,
                sessionId: null,
              }),
              makeNode({
                id: 2,
                nodeId: "n-dev",
                nodeOrder: 1,
                nodeType: "agent",
                status: "running",
                sessionId: 501,
              }),
            ],
            {
              status: "waiting_approval",
              anchorSessionId: 501,
              startedAt: 1234,
            },
          ),
          initialPrompt: "  实现顶置任务卡  ",
        },
        events: [],
      },
    ];

    for (const scenario of scenarios) {
      const feed = assembleTeamCollabFeed({
        detail: scenario.detail,
        events: scenario.events,
        sessions: [],
      });
      expect(feed[0], scenario.name).toEqual({
        kind: "initial_prompt",
        id: "initial-prompt:10",
        text: "实现顶置任务卡",
        timestamp: 1234,
        sourceSessionId: 501,
      });
      const slots = feed.filter((item) => item.kind === "member_slot");
      expect(slots.length, scenario.name).toBeGreaterThan(0);
      expect(
        slots.every((slot) => slot.isFirstConversationSlot === false),
        scenario.name,
      ).toBe(true);
    }
  });

  it("仅含单个 pending 且 attempt=0 的 approval 节点且无事件时仍顶置 initial_prompt 且槽位数为 0", () => {
    const feed = assembleTeamCollabFeed({
      detail: {
        ...makeDetail(
          [
            makeNode({
              nodeId: "n-gate",
              nodeType: "approval",
              status: "pending",
              attempt: 0,
              teamMemberId: null,
              memberNameSnapshot: null,
              agentTypeSnapshot: null,
              sessionId: null,
              startedAt: null,
            }),
          ],
          {
            status: "running",
            activeNodeId: "n-gate",
            anchorSessionId: null,
            startedAt: 1234,
          },
        ),
        initialPrompt: "  仅审批占位任务  ",
      },
      events: [],
      sessions: [],
    });

    expect(feed).toHaveLength(1);
    expect(feed[0]?.kind).toBe("initial_prompt");
    expect(feed.filter((item) => item.kind === "member_slot")).toHaveLength(0);
  });

  it("省略 detail.initialPrompt 或为 null/纯空白时不生成 initial_prompt 并回退首会话槽位 isFirstConversationSlot", () => {
    for (const initialPrompt of [undefined, null, "   \n\t  "]) {
      const base = makeDetail([
        makeNode({ status: "running", sessionId: 501 }),
      ]);
      const detail =
        initialPrompt === undefined ? base : { ...base, initialPrompt };
      const feed = assembleTeamCollabFeed({
        detail,
        events: [
          makeEvent({
            seq: 1,
            nodeId: "n-dev",
            eventType: "node_started",
            attempt: 1,
          }),
        ],
        sessions: [],
      });
      expect(feed.some((item) => item.kind === "initial_prompt")).toBe(false);
      const slots = feed.filter((item) => item.kind === "member_slot");
      expect(slots[0]?.isFirstConversationSlot).toBe(true);
    }
  });

  it("directive_dispatched 按同 round 的 directive_completed 标记 isCompleted，支持 evt.attempt 回退且不跨 round 误标", () => {
    const feed = assembleTeamCollabFeed({
      detail: makeDetail([makeNode({ status: "waiting_approval" })], {
        status: "waiting_approval",
      }),
      events: [
        makeEvent({
          seq: 1,
          eventType: "directive_dispatched",
          attempt: 1,
          payload: { round: 1, targetMemberId: 101, sessionId: 701 },
        }),
        makeEvent({
          seq: 2,
          eventType: "directive_completed",
          attempt: 1,
          payload: { round: 1, memberId: 101, summary: "round 1 done" },
        }),
        makeEvent({
          seq: 3,
          eventType: "directive_dispatched",
          attempt: 2,
          payload: { round: 2, targetMemberId: 101, sessionId: 702 },
        }),
        makeEvent({
          seq: 4,
          eventType: "directive_dispatched",
          attempt: 3,
          payload: { targetMemberId: 101, sessionId: 703 },
        }),
        makeEvent({
          seq: 5,
          eventType: "directive_completed",
          attempt: 3,
          payload: { memberId: 101, summary: "attempt 3 done" },
        }),
        makeEvent({
          seq: 6,
          eventType: "directive_dispatched",
          attempt: 4,
          payload: { targetMemberId: 101, sessionId: 704 },
        }),
        makeEvent({
          seq: 7,
          eventType: "directive_completed",
          attempt: 4,
          payload: null,
        }),
      ],
      sessions: [],
    });

    const dispatched = feed.filter(
      (item): item is TeamCollabDirectiveItem =>
        item.kind === "directive" && item.eventType === "directive_dispatched",
    );
    expect(dispatched).toHaveLength(4);
    expect(dispatched.map((item) => [item.round, item.isCompleted])).toEqual([
      [1, true],
      [2, false],
      [3, true],
      [4, true],
    ]);
  });

  it("跨 revision 重开 round=1 后按最大 directive_completed.seq 判定 isCompleted，不误标新派发轮次", () => {
    const detail = makeDetail([makeNode({ status: "waiting_approval" })], {
      status: "waiting_approval",
    });
    const oldDispatched = makeEvent({
      seq: 0,
      eventType: "directive_dispatched",
      attempt: 1,
      payload: { round: 1, targetMemberId: 101, sessionId: 700 },
    });
    const oldCompleted = makeEvent({
      seq: 1,
      eventType: "directive_completed",
      attempt: 1,
      payload: { round: 1, memberId: 101, summary: "rev1 round 1 done" },
    });
    const newDispatched = makeEvent({
      seq: 2,
      eventType: "directive_dispatched",
      attempt: 1,
      payload: { round: 1, targetMemberId: 101, sessionId: 701 },
    });
    const newCompleted = makeEvent({
      seq: 3,
      eventType: "directive_completed",
      attempt: 1,
      payload: { round: 1, memberId: 101, summary: "rev2 round 1 done" },
    });

    const getDispatched = (events: WorkflowRunEventRecord[]) =>
      assembleTeamCollabFeed({ detail, events, sessions: [] }).filter(
        (item): item is TeamCollabDirectiveItem =>
          item.kind === "directive" &&
          item.eventType === "directive_dispatched",
      );

    expect(
      getDispatched([oldDispatched, oldCompleted, newDispatched]).map(
        (item) => [item.seq, item.isCompleted],
      ),
    ).toEqual([
      [0, true],
      [2, false],
    ]);

    expect(
      getDispatched([
        oldDispatched,
        oldCompleted,
        newDispatched,
        newCompleted,
      ]).map((item) => [item.seq, item.isCompleted]),
    ).toEqual([
      [0, true],
      [2, true],
    ]);

    expect(
      getDispatched([
        oldDispatched,
        newCompleted,
        newDispatched,
        oldCompleted,
      ]).map((item) => [item.seq, item.isCompleted]),
    ).toEqual([
      [0, true],
      [2, true],
    ]);
  });
});
