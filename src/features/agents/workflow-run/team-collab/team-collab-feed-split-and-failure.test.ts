import { describe, expect, it } from "vitest";

import type {
  WorkflowRunDetail,
  WorkflowRunEventRecord,
  WorkflowRunEventType,
  WorkflowRunNodeRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { assembleTeamCollabFeed } from "./team-collab-assembler";
import { splitFeedAtRunCompletion } from "./team-collab-feed-reconcile";
import type {
  TeamCollabDirectiveItem,
  TeamCollabFeedItem,
  TeamCollabMemberSlotItem,
} from "./team-collab-types";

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
            enableLeader: true,
            leaderMemberId: 100,
            maxDispatchRounds: 4,
            members: [],
            createdAt: 0,
            updatedAt: 0,
          },
          members: [],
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

function ev(
  seq: number,
  eventType: WorkflowRunEventType,
  payload: unknown = {},
  nodeId: string | null = "n-dev",
  attempt = 1,
  createdAt = 1000 + seq,
): WorkflowRunEventRecord {
  return {
    seq,
    runId: 10,
    issueId: 42,
    projectId: 1,
    nodeId,
    eventType,
    attempt,
    reworkCount: 0,
    payload,
    createdAt,
  };
}

const slotOf = (feed: TeamCollabFeedItem[], id: string) =>
  feed.find(
    (i): i is TeamCollabMemberSlotItem =>
      i.kind === "member_slot" && i.id === id,
  );

const tagFeed = (feed: TeamCollabFeedItem[]) =>
  feed.map((i) =>
    i.kind === "directive" ? `${i.eventType}:${i.seq}` : i.kind,
  );

function dir(
  seq: number,
  eventType: TeamCollabDirectiveItem["eventType"],
  round: number,
  timestamp = seq * 100,
): TeamCollabDirectiveItem {
  return {
    kind: "directive",
    id: `directive:${seq}`,
    eventType,
    seq,
    timestamp,
    origin: "leader",
    fromMemberId: 100,
    fromMemberName: "Leader",
    targetMemberId: 100,
    targetMemberName: "Leader",
    sessionId: null,
    round,
    prompt: null,
    summary: null,
    artifacts: [],
    tripReason: null,
    roundsUsed: null,
    maxDispatchRounds: null,
    consecutivePairRounds: null,
  };
}

describe("历史 attempt 失败元数据与最新 attemptOutcome", () => {
  it("历史 attempt 回填 node_failed/node_succeeded 元数据，最新 attempt 按 node.status 对齐", () => {
    const histNode = makeNode({
      attempt: 3,
      status: "failed",
      summary: "当前失败",
      waitingReason: "gate_result_missing",
      gateReason: "缺结果",
      finishedAt: 3000,
    });
    const okNode = makeNode({
      id: 2,
      nodeId: "n-ok",
      nodeOrder: 1,
      status: "succeeded",
      finishedAt: 4000,
    });
    const runNode = makeNode({
      id: 3,
      nodeId: "n-run",
      nodeOrder: 2,
      status: "running",
    });

    const feed = assembleTeamCollabFeed({
      detail: makeDetail([histNode, okNode, runNode]),
      events: [
        ev(1, "node_started", {}, "n-dev", 1, 100),
        ev(
          2,
          "node_failed",
          {
            waitingReason: "agent_turn_canceled",
            gateReason: "执行中断",
            summary: "首轮失败摘录",
          },
          "n-dev",
          1,
          200,
        ),
        ev(3, "node_started", {}, "n-dev", 2, 300),
        ev(4, "node_succeeded", { summary: "二轮通过" }, "n-dev", 2, 400),
        ev(5, "node_started", {}, "n-dev", 3, 500),
        ev(
          6,
          "node_failed",
          {
            waitingReason: "ignored",
            gateReason: "ignored",
            summary: "ignored",
          },
          "n-dev",
          3,
          600,
        ),
      ],
      sessions: [],
    });

    expect(slotOf(feed, "slot:n-dev:attempt:1")).toMatchObject({
      attemptOutcome: "failed",
      waitingReason: "agent_turn_canceled",
      gateReason: "执行中断",
      summary: "首轮失败摘录",
      finishedAt: 200,
    });
    expect(slotOf(feed, "slot:n-dev:attempt:2")).toMatchObject({
      attemptOutcome: "succeeded",
      summary: "二轮通过",
      finishedAt: 400,
    });
    expect(slotOf(feed, "slot:n-dev:attempt:3")).toMatchObject({
      attemptOutcome: "failed",
      waitingReason: "gate_result_missing",
      gateReason: "缺结果",
      summary: "当前失败",
      finishedAt: 3000,
    });
    expect(slotOf(feed, "slot:n-ok:attempt:1")?.attemptOutcome).toBe(
      "succeeded",
    );
    expect(slotOf(feed, "slot:n-run:attempt:1")?.attemptOutcome).toBeNull();
  });

  it("历史 attempt 遇 payload 为 null 的 node_failed 仍置 attemptOutcome=failed 与 finishedAt", () => {
    const feed = assembleTeamCollabFeed({
      detail: makeDetail([makeNode({ attempt: 2, status: "running" })]),
      events: [
        ev(1, "node_started", {}, "n-dev", 1, 10),
        ev(2, "node_failed", null, "n-dev", 1, 25),
      ],
      sessions: [],
    });
    expect(slotOf(feed, "slot:n-dev:attempt:1")).toMatchObject({
      attemptOutcome: "failed",
      finishedAt: 25,
    });
  });
});

describe("splitFeedAtRunCompletion", () => {
  it("有 run_finished 事件时取最大 seq（即使乱序），仅将锚点后 directive 及其配对汇报放入 postEvalFeed", () => {
    const detail = makeDetail([makeNode({ status: "succeeded" })], {
      status: "completed",
      finishedAt: 5000,
    });
    const events = [
      ev(1, "node_started", {}, "n-dev", 1, 1000),
      ev(2, "directive_dispatched", { round: 1 }, "n-dev", 1, 1500),
      ev(3, "run_finished", {}, null, 1, 2000),
      ev(5, "run_finished", {}, null, 1, 4000),
      ev(4, "directive_dispatched", { round: 3 }, "n-dev", 1, 2500),
      ev(6, "directive_dispatched", { round: 2 }, "n-dev", 1, 4500),
      ev(7, "directive_completed", { round: 2 }, "n-dev", 1, 4600),
      ev(8, "directive_completed", { round: 1 }, "n-dev", 1, 4700),
      ev(9, "directive_completed", { round: 9 }, "n-dev", 1, 4800),
    ];
    const feed = assembleTeamCollabFeed({ detail, events, sessions: [] });
    const { preEvalFeed, postEvalFeed } = splitFeedAtRunCompletion(
      feed,
      events,
      detail,
    );

    expect(tagFeed(preEvalFeed)).toEqual([
      "member_slot",
      "directive_dispatched:2",
      "directive_completed:8",
      "directive_dispatched:4",
    ]);
    expect(tagFeed(postEvalFeed)).toEqual([
      "directive_dispatched:6",
      "directive_completed:7",
      "directive_completed:9",
    ]);
  });

  it("逐项隔离 isPairedCompletedFollowUp 的五项守卫条件", () => {
    const detail = makeDetail([makeNode({ status: "succeeded" })], {
      status: "completed",
      finishedAt: 2000,
    });
    const slot: TeamCollabMemberSlotItem = {
      kind: "member_slot",
      id: "slot:n-dev:attempt:1",
      nodeId: "n-dev",
      attempt: 1,
      reworkCount: 0,
      isLatestAttempt: true,
      node: makeNode({ status: "succeeded" }),
      phase: "settled",
      sessionId: 501,
      memberName: "Coder",
      abbr: "CD",
      avatarColor: "#2563eb",
      agentType: "codex",
      displayMode: "json",
      startedAt: 1000,
      finishedAt: 1500,
      summary: null,
      parsedGateResult: { artifacts: [], findings: [], actionRequired: null },
      waitingReason: null,
      gateReason: null,
      embeddedSteers: [],
    };
    const res = splitFeedAtRunCompletion(
      [
        dir(1, "directive_dispatched", 1, 1000),
        dir(3, "directive_completed", 2, 3100),
        dir(2, "directive_dispatched", 1, 3000),
        slot,
        dir(4, "directive_completed", 1, 3200),
        dir(5, "directive_completed", 1, 1000),
        dir(6, "directive_completed", 1, 3300),
        dir(7, "directive_dispatched", 1, 1000),
        dir(6, "directive_completed", 1, 3400),
      ],
      [],
      detail,
    );
    expect(tagFeed(res.preEvalFeed)).toEqual([
      "directive_dispatched:1",
      "member_slot",
      "directive_completed:5",
      "directive_dispatched:7",
    ]);
    expect(tagFeed(res.postEvalFeed)).toEqual([
      "directive_completed:3",
      "directive_dispatched:2",
      "directive_completed:4",
      "directive_completed:6",
      "directive_completed:6",
    ]);
  });

  it("无 run_finished 事件但 detail.run.finishedAt 非空时按时间戳切分，无锚点时全留 preEvalFeed", () => {
    const withFinish = makeDetail([makeNode({ status: "succeeded" })], {
      status: "completed",
      finishedAt: 3000,
    });
    const events = [
      ev(1, "directive_dispatched", { round: 1 }, "n-dev", 1, 3000),
      ev(2, "directive_dispatched", { round: 2 }, "n-dev", 1, 3001),
    ];
    const feed1 = assembleTeamCollabFeed({
      detail: withFinish,
      events,
      sessions: [],
    });
    const split1 = splitFeedAtRunCompletion(feed1, events, withFinish);
    expect(
      split1.preEvalFeed
        .filter((i): i is TeamCollabDirectiveItem => i.kind === "directive")
        .map((i) => i.seq),
    ).toEqual([1]);
    expect(
      split1.postEvalFeed.map((i) => (i as TeamCollabDirectiveItem).seq),
    ).toEqual([2]);

    const noAnchor = makeDetail([makeNode({ status: "running" })], {
      finishedAt: null,
    });
    const evs2 = [
      ev(1, "directive_dispatched", { round: 1 }, "n-dev", 1, 5000),
    ];
    const feed2 = assembleTeamCollabFeed({
      detail: noAnchor,
      events: evs2,
      sessions: [],
    });
    const split2 = splitFeedAtRunCompletion(feed2, evs2, noAnchor);
    expect(split2.preEvalFeed).toEqual(feed2);
    expect(split2.postEvalFeed).toEqual([]);
  });
});

describe("无 Leader 快照下指令重跑不误标 suppressReworkPrompt", () => {
  it("leaderMemberId 为 null 且 directive_dispatched 为 member/targetMemberId=null 时，新槽位 suppressReworkPrompt 为 undefined", () => {
    const baseDetail = makeDetail([
      makeNode({ attempt: 2, status: "running" }),
    ]);
    const baseTeam = baseDetail.run.snapshot.execution.team;
    const detail: WorkflowRunDetail = {
      ...baseDetail,
      run: {
        ...baseDetail.run,
        snapshot: {
          ...baseDetail.run.snapshot,
          execution: {
            ...baseDetail.run.snapshot.execution,
            team: baseTeam
              ? { ...baseTeam, enableLeader: false, leaderMemberId: null }
              : baseTeam,
          },
        },
      },
    };
    const feed = assembleTeamCollabFeed({
      detail,
      events: [
        ev(1, "node_started", {}, "n-dev", 1, 1000),
        ev(
          2,
          "directive_dispatched",
          { origin: "member", targetMemberId: null, round: 1 },
          "n-dev",
          1,
          1100,
        ),
        ev(
          3,
          "gate_decided",
          { action: "reject_to", targetNodeId: "n-dev", reason: "返工重做" },
          "n-dev",
          1,
          1200,
        ),
        ev(4, "node_started", {}, "n-dev", 2, 1300),
        ev(5, "directive_completed", { round: 1 }, "n-dev", 2, 1400),
      ],
      sessions: [],
    });

    const newSlot = slotOf(feed, "slot:n-dev:attempt:2");
    expect(newSlot).toBeDefined();
    expect(newSlot?.suppressReworkPrompt).toBeUndefined();
  });
});
