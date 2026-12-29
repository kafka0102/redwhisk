import { describe, expect, it } from "vitest";

import type { WorkflowSnapshotMember } from "../../../../shared/commands/workflow-commands";
import type {
  WorkflowRunDetail,
  WorkflowRunEventRecord,
  WorkflowRunEventType,
  WorkflowRunNodeRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { assembleTeamCollabFeed } from "./team-collab-assembler";
import {
  isTechnicalDirectiveSummary,
  reconcileDirectivePairingAndActions,
} from "./team-collab-feed-reconcile";
import type {
  TeamCollabDirectiveItem,
  TeamCollabEngineHandoffItem,
  TeamCollabFeedItem,
  TeamCollabMemberSlotItem,
} from "./team-collab-types";

function makeMember(
  id: number,
  name: string,
  abbr: string,
  avatarColor: string,
): WorkflowSnapshotMember {
  return {
    member: {
      id,
      teamId: 2,
      name,
      abbr,
      avatarColor,
      summary: "",
      agentProfileId: 11,
      defaultModel: null,
      toolPermission: "read_write",
      instructions: "",
      sortOrder: id,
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
  };
}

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
  members: WorkflowSnapshotMember[] = [
    makeMember(100, "Leader", "LD", "#7c3aed"),
    makeMember(101, "Coder", "CD", "#2563eb"),
    makeMember(102, "Reviewer", "RV", "#0f766e"),
  ],
  leaderMemberId: number | null = 100,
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
            enableLeader: leaderMemberId != null,
            leaderMemberId,
            maxDispatchRounds: 4,
            members: [],
            createdAt: 0,
            updatedAt: 0,
          },
          members,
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

const dd = (
  seq: number,
  round: number,
  targetMemberId: number,
  origin = "leader",
  nodeId: string | null = "n-dev",
  attempt = 1,
  targetMemberName?: string,
) =>
  ev(
    seq,
    "directive_dispatched",
    { origin, targetMemberId, round, targetMemberName },
    nodeId,
    attempt,
  );

const dc = (
  seq: number,
  round: number,
  memberId: number,
  nodeId: string | null = "n-dev",
  attempt = 1,
  extra: Record<string, unknown> = {},
) =>
  ev(
    seq,
    "directive_completed",
    { memberId, round, ...extra },
    nodeId,
    attempt,
  );

const bySeq = (feed: TeamCollabFeedItem[], seq: number) =>
  feed.find(
    (i): i is TeamCollabDirectiveItem =>
      i.kind === "directive" && i.seq === seq,
  );

function makeDirectiveItem(
  overrides: Partial<TeamCollabDirectiveItem>,
): TeamCollabDirectiveItem {
  return {
    kind: "directive",
    id: `directive:${overrides.seq ?? 1}`,
    eventType: "directive_dispatched",
    seq: 1,
    timestamp: 100,
    origin: "leader",
    fromMemberId: 100,
    fromMemberName: "Leader",
    targetMemberId: 100,
    targetMemberName: "Leader",
    sessionId: 1,
    round: 1,
    prompt: null,
    summary: null,
    artifacts: [],
    tripReason: null,
    roundsUsed: null,
    maxDispatchRounds: null,
    consecutivePairRounds: null,
    ...overrides,
  };
}

describe("team-collab-feed-reconcile — 指令配对置前、元数据与动作聚合", () => {
  it("同 round 的 directive_completed 移动至对应 directive_dispatched 紧邻下方，孤立 completed 保持原位", () => {
    const devNode = makeNode({ status: "running", attempt: 2, reworkCount: 1 });
    const crNode = makeNode({
      id: 2,
      nodeId: "n-cr",
      nodeOrder: 1,
      name: "代码审查",
      status: "stale",
      teamMemberId: 102,
      memberNameSnapshot: "Reviewer",
      sessionId: 502,
    });
    const blk = {
      category: "correctness",
      location: "src/a.ts:10",
      blocking: true,
      message: "缺少边界校验",
      fixRequirement: "补齐判空",
    };
    const events = [
      dd(10, 1, 100, "leader", "n-cr", 1, "Leader"),
      ev(
        11,
        "gate_decided",
        { action: "reject_to", targetNodeId: "n-dev", reason: "补充边界校验" },
        "n-cr",
      ),
      ev(
        12,
        "rework",
        {
          targetNodeId: "n-dev",
          reason: " 补充边界校验 ",
          trigger: "human_reject",
          blocking: [blk],
          blockingCategoryCounts: { correctness: 1 },
        },
        "n-cr",
      ),
      ev(13, "node_started", {}, "n-dev", 2),
      dc(14, 1, 100, "n-cr", 1, {
        memberName: "Leader",
        summary: "已安排返工",
      }),
      ev(
        15,
        "circuit_breaker_tripped",
        { tripReason: "max_rounds", fromMemberId: 100, toMemberId: 101 },
        "n-cr",
      ),
      dc(20, 9, 999, "n-cr", 9, {
        memberName: "Ghost Member",
        summary: "孤立",
      }),
    ];

    const feed = assembleTeamCollabFeed({
      detail: makeDetail([devNode, crNode]),
      events,
      sessions: [],
    });

    expect(
      feed.map((i) =>
        i.kind === "directive"
          ? `${i.eventType}:${i.seq}`
          : i.kind === "engine_handoff"
            ? `handoff:${i.eventType}`
            : i.kind === "member_slot"
              ? `slot:${i.nodeId}:a${i.attempt}`
              : i.kind,
      ),
    ).toEqual([
      "directive_dispatched:10",
      "directive_completed:14",
      "handoff:rework",
      "slot:n-dev:a2",
      "circuit_breaker_tripped:15",
      "directive_completed:20",
    ]);

    const merged = feed[2] as TeamCollabEngineHandoffItem;
    expect(merged.blocking).toHaveLength(1);
    expect(merged.blockingCategoryCounts).toEqual({ correctness: 1 });
    expect(bySeq(feed, 20)).toMatchObject({
      memberAbbr: "GH",
      memberAvatarColor: "#64748b",
    });
  });

  it("跨 revision 复用 round=1 时每条 completed 配对最近尚未配对的同 round dispatched", () => {
    const events = [
      dd(1, 1, 100),
      ev(2, "node_started"),
      dc(3, 1, 100),
      dd(4, 1, 100),
      dd(5, 1, 101),
      dc(6, 1, 101),
      dc(7, 1, 100),
    ];

    const feed = assembleTeamCollabFeed({
      detail: makeDetail([makeNode({ status: "succeeded" })]),
      events,
      sessions: [],
    });
    expect(
      feed.map((i) =>
        i.kind === "directive" ? `${i.eventType}:${i.seq}` : i.kind,
      ),
    ).toEqual([
      "directive_dispatched:1",
      "directive_completed:3",
      "member_slot",
      "directive_dispatched:4",
      "directive_completed:7",
      "directive_dispatched:5",
      "directive_completed:6",
    ]);
  });

  it("填充成员头像元数据（ID 优先、名称回退、completed 不按名回退、空串回退）并聚合跨度内去重 actions", () => {
    const devNode = makeNode({ id: 1, nodeId: "n-dev", name: "编码实现" });
    const planNode = makeNode({
      id: 2,
      nodeId: "n-plan",
      nodeOrder: 1,
      name: "方案设计",
      status: "stale",
    });
    const events = [
      dd(1, 1, 999, "leader", "n-plan", 1, "Reviewer"),
      dd(2, 2, 100, "leader", "n-plan", 2, "Reviewer"),
      ev(
        3,
        "gate_decided",
        { action: "reject_to", targetNodeId: "n-dev", reason: "返工" },
        "n-plan",
      ),
      ev(
        4,
        "rework",
        { targetNodeId: "n-dev", reason: "返工", trigger: "human_reject" },
        "n-plan",
      ),
      ev(
        5,
        "gate_decided",
        { action: "reject_to", targetNodeId: "n-solo" },
        "n-unknown",
      ),
      ev(
        6,
        "gate_decided",
        { action: "rerun", targetNodeId: "n-missing" },
        "n-plan",
      ),
      ev(
        7,
        "gate_decided",
        { action: "rerun", targetNodeId: "n-other" },
        "n-unknown",
      ),
      dd(8, 3, 101, "member", "n-plan", 3, "Custom Name"),
      ev(
        9,
        "directive_dispatched",
        { origin: "member", round: 4 },
        "n-plan",
        4,
      ),
      dd(10, 5, 102, "engine", "n-plan", 5),
      ev(
        11,
        "plan_revision_proposed",
        { revisionId: 11, reason: "增加验证步骤" },
        null,
        0,
      ),
      ev(
        12,
        "plan_revision_proposed",
        { revisionId: 12, reason: "   " },
        null,
        0,
      ),
      ev(
        13,
        "child_issue_created",
        { childIssueId: 50, number: 88, title: "拆分子任务" },
        null,
      ),
      ev(
        14,
        "child_issue_created",
        { childIssueId: 51, title: "无编号子任务" },
        null,
      ),
      ev(15, "child_issue_created", { childIssueId: 52, number: 99 }, null),
      ev(16, "child_issue_created", { childIssueId: 53 }, null),
      ev(
        17,
        "gate_decided",
        { action: "approve", reason: "通过不计动作" },
        "n-plan",
      ),
      ev(18, "rework", { trigger: "human_reject" }, null),
      ev(19, "rework", null, null),
      dd(20, 6, 998, "leader", "n-plan", 6),
      dd(24, 7, 101, "member", "n-plan", 7),
      dc(25, 1, 102, "n-plan", 1, { summary: "全部完成" }),
      ev(
        26,
        "plan_revision_proposed",
        { revisionId: 99, reason: "跨度外修订" },
        null,
        0,
      ),
      dc(27, 9, 999, "n-plan", 9, {
        memberName: "Reviewer",
        summary: "不按名回退",
      }),
    ];

    const feed = assembleTeamCollabFeed({
      detail: makeDetail([devNode, planNode]),
      events,
      sessions: [],
    });

    expect(bySeq(feed, 1)).toMatchObject({
      memberAbbr: "RV",
      memberAvatarColor: "#0f766e",
    });
    expect(bySeq(feed, 2)).toMatchObject({
      memberAbbr: "LD",
      memberAvatarColor: "#7c3aed",
    });
    expect(bySeq(feed, 10)).toMatchObject({
      memberAbbr: "RV",
      memberAvatarColor: "#0f766e",
    });
    expect(bySeq(feed, 27)).toMatchObject({
      memberAbbr: "RE",
      memberAvatarColor: "#64748b",
    });
    expect(bySeq(feed, 25)).toMatchObject({
      memberAbbr: "RV",
      memberAvatarColor: "#0f766e",
      actions: [
        { kind: "dispatch_member", targetLabel: "Reviewer" },
        { kind: "rerun_node", targetLabel: "编码实现" },
        { kind: "rerun_node", targetLabel: "n-solo" },
        { kind: "rerun_node", targetLabel: "方案设计" },
        { kind: "rerun_node", targetLabel: "n-other" },
        { kind: "dispatch_member", targetLabel: "Custom Name" },
        { kind: "dispatch_member", targetLabel: "" },
        { kind: "plan_revision", targetLabel: "增加验证步骤" },
        { kind: "plan_revision", targetLabel: "" },
        { kind: "child_issue", targetLabel: "#88 拆分子任务" },
        { kind: "child_issue", targetLabel: "无编号子任务" },
        { kind: "child_issue", targetLabel: "#99" },
        { kind: "child_issue", targetLabel: "" },
        { kind: "rerun_node", targetLabel: "" },
        { kind: "dispatch_member", targetLabel: "Coder" },
      ],
    });
  });

  it("成员快照 abbr 或 avatarColor 为空串时回退 deriveAbbr 与 #64748b", () => {
    const members = [makeMember(105, "Alice", "   ", "   ")];
    const feed = assembleTeamCollabFeed({
      detail: makeDetail(
        [makeNode({ status: "waiting_approval" })],
        members,
        105,
      ),
      events: [
        dd(1, 1, 105),
        dd(2, 2, 999, "leader", "n-dev", 2),
        dc(3, 1, 105),
      ],
      sessions: [],
    });
    expect(bySeq(feed, 1)).toMatchObject({
      memberAbbr: "AL",
      memberAvatarColor: "#64748b",
    });
    expect(bySeq(feed, 2)).toMatchObject({
      memberAbbr: "AI",
      memberAvatarColor: "#64748b",
    });
    expect(bySeq(feed, 3)).toMatchObject({
      memberAbbr: "AL",
      memberAvatarColor: "#64748b",
    });
  });

  it("reconcileDirectivePairingAndActions 覆盖无动作、逆序 seq 与 leaderMemberId 未传边界", () => {
    const nodeMap = new Map([["n-dev", makeNode()]]);
    const memberMap = new Map([
      [100, makeMember(100, "Leader", "LD", "#7c3aed")],
    ]);
    const noActionFeed: TeamCollabFeedItem[] = [
      makeDirectiveItem({
        seq: 1,
        eventType: "directive_dispatched",
        isCompleted: true,
      }),
      makeDirectiveItem({
        seq: 2,
        eventType: "directive_completed",
        origin: "member",
      }),
    ];
    const noActionRes = reconcileDirectivePairingAndActions(
      noActionFeed,
      [dd(1, 1, 100), dc(2, 1, 100)],
      nodeMap,
      memberMap,
    );
    expect((noActionRes[1] as TeamCollabDirectiveItem).actions).toBeUndefined();

    const slot: TeamCollabMemberSlotItem = {
      kind: "member_slot",
      id: "slot:n-dev:attempt:2",
      nodeId: "n-dev",
      attempt: 2,
      reworkCount: 1,
      isLatestAttempt: true,
      node: makeNode({ attempt: 2 }),
      phase: "streaming",
      sessionId: 501,
      memberName: "Coder",
      abbr: "CD",
      avatarColor: "#2563eb",
      agentType: "codex",
      displayMode: "json",
      startedAt: 1000,
      finishedAt: null,
      summary: null,
      parsedGateResult: { artifacts: [], findings: [], actionRequired: null },
      waitingReason: null,
      gateReason: null,
      embeddedSteers: [],
    };
    const outOfOrderFeed: TeamCollabFeedItem[] = [
      makeDirectiveItem({
        seq: 10,
        eventType: "directive_dispatched",
        origin: "member",
        targetMemberId: null,
      }),
      slot,
      makeDirectiveItem({
        seq: 5,
        eventType: "directive_completed",
        origin: "member",
        targetMemberId: null,
      }),
    ];
    const outOfOrderRes = reconcileDirectivePairingAndActions(
      outOfOrderFeed,
      [
        ev(10, "directive_dispatched", { origin: "member", round: 1 }),
        ev(
          11,
          "gate_decided",
          { action: "rerun", targetNodeId: "n-dev" },
          "n-dev",
        ),
        ev(12, "node_started", {}, "n-dev", 2),
      ],
      nodeMap,
      memberMap,
    );
    expect(outOfOrderRes.map((i) => i.id)).toEqual([
      "directive:10",
      "slot:n-dev:attempt:2",
      "directive:5",
    ]);
    expect(
      (outOfOrderRes[1] as TeamCollabMemberSlotItem).suppressReworkPrompt,
    ).toBeUndefined();
  });
});

describe("isTechnicalDirectiveSummary", () => {
  it("命中至少 2 项技术特征时返回 true，0-1 项与空值返回 false", () => {
    expect(
      isTechnicalDirectiveSummary(
        "已执行 runId=7 status=running revision=3 activeNodeId=nd-impl attempt=2，请等待 `succeeded`。",
      ),
    ).toBe(true);
    expect(isTechnicalDirectiveSummary("runId=7 status=running")).toBe(true);
    expect(isTechnicalDirectiveSummary("revision=2 activeNodeId=nd-plan")).toBe(
      true,
    );
    expect(isTechnicalDirectiveSummary("attempt=2 nd-review")).toBe(true);
    expect(isTechnicalDirectiveSummary("当前节点 nd-plan，状态 stale")).toBe(
      true,
    );
    expect(isTechnicalDirectiveSummary("状态 skipped 且包含 nd-qa")).toBe(true);
    expect(
      isTechnicalDirectiveSummary("已重跑编码实现，完成后进入审查。"),
    ).toBe(false);
    expect(isTechnicalDirectiveSummary("当前 running 阶段，请稍候。")).toBe(
      false,
    );
    expect(isTechnicalDirectiveSummary("已定位到 nd-plan，准备执行。")).toBe(
      false,
    );
    expect(isTechnicalDirectiveSummary("runId=7 runId=8")).toBe(false);
    expect(isTechnicalDirectiveSummary("")).toBe(false);
    expect(isTechnicalDirectiveSummary("   ")).toBe(false);
    expect(isTechnicalDirectiveSummary(null)).toBe(false);
    expect(isTechnicalDirectiveSummary(undefined)).toBe(false);
  });
});

describe("重复退回双行提示合并", () => {
  it("连续同源同目标同归一化原因的 gate_decided(reject_to) 与 rework(human_reject) 合并为单条 rework", () => {
    const devNode = makeNode({ id: 1, nodeId: "n-dev", name: "编码实现" });
    const crNode = makeNode({
      id: 2,
      nodeId: "n-cr",
      name: "审查",
      nodeOrder: 1,
    });
    const blk = {
      category: "test_quality",
      location: "a.test.ts:1",
      blocking: true,
      message: "缺断言",
      fixRequirement: null,
    };
    const feed = assembleTeamCollabFeed({
      detail: makeDetail([devNode, crNode]),
      events: [
        ev(
          1,
          "gate_decided",
          { action: "reject_to", targetNodeId: "n-dev", reason: "  补测  " },
          "n-cr",
        ),
        ev(
          2,
          "rework",
          {
            targetNodeId: "n-dev",
            reason: "补测",
            trigger: "human_reject",
            blocking: [blk],
            blockingCategoryCounts: { test_quality: 1 },
          },
          "n-cr",
        ),
        ev(
          3,
          "gate_decided",
          { action: "reject_to", targetNodeId: "n-dev", reason: "   " },
          "n-cr",
        ),
        ev(
          4,
          "rework",
          { targetNodeId: "n-dev", reason: null, trigger: "human_reject" },
          "n-cr",
        ),
        ev(
          5,
          "gate_decided",
          { action: "reject_to", targetNodeId: "n-dev", reason: "尾项" },
          "n-cr",
        ),
      ],
      sessions: [],
    });
    const handoffs = feed.filter(
      (i): i is TeamCollabEngineHandoffItem => i.kind === "engine_handoff",
    );
    expect(handoffs).toHaveLength(3);
    expect(handoffs[0]).toMatchObject({
      eventType: "rework",
      reason: "补测",
      blockingCategoryCounts: { test_quality: 1 },
    });
    expect(handoffs[0]?.blocking).toHaveLength(1);
    expect(handoffs[1]).toMatchObject({ eventType: "rework", reason: null });
    expect(handoffs[2]).toMatchObject({
      eventType: "gate_decided",
      reason: "尾项",
    });
  });

  it("任一合并条件不满足或 payload 为 null 时均不合并", () => {
    const nodes = [
      makeNode({ id: 1, nodeId: "n-dev" }),
      makeNode({ id: 2, nodeId: "n-cr", nodeOrder: 1 }),
      makeNode({ id: 3, nodeId: "n-qa", nodeOrder: 2 }),
    ];
    const g = (action = "reject_to", reason = "r", nodeId = "n-cr") =>
      ev(1, "gate_decided", { action, targetNodeId: "n-dev", reason }, nodeId);
    const rw = (
      seq: number,
      targetNodeId = "n-dev",
      reason = "r",
      trigger = "human_reject",
      nodeId = "n-cr",
    ) => ev(seq, "rework", { targetNodeId, reason, trigger }, nodeId);
    const cases: Array<[string, WorkflowRunEventRecord[], number]> = [
      [
        "different nodeId",
        [g(), rw(2, "n-dev", "r", "human_reject", "n-qa")],
        2,
      ],
      ["different targetNodeId", [g(), rw(2, "n-qa")], 2],
      ["different reason", [g(), rw(2, "n-dev", "r2")], 2],
      [
        "non-adjacent",
        [
          g(),
          ev(2, "node_skipped", { skipReason: "skipped_at_launch" }, "n-qa"),
          rw(3),
        ],
        3,
      ],
      ["action is not reject_to", [g("rerun"), rw(2)], 2],
      [
        "trigger is not human_reject",
        [g(), rw(2, "n-dev", "r", "agent_rework")],
        2,
      ],
      [
        "prev not gate_decided",
        [
          ev(
            1,
            "node_skipped",
            {
              action: "reject_to",
              targetNodeId: "n-dev",
              reason: "r",
              skipReason: "skipped_at_launch",
            },
            "n-cr",
          ),
          rw(2),
        ],
        2,
      ],
      [
        "curr not rework",
        [
          g(),
          ev(
            2,
            "node_skipped",
            {
              trigger: "human_reject",
              targetNodeId: "n-dev",
              reason: "r",
              skipReason: "skipped_at_launch",
            },
            "n-cr",
          ),
        ],
        2,
      ],
      [
        "null payloads",
        [ev(1, "gate_decided", null, "n-cr"), ev(2, "rework", null, "n-cr")],
        2,
      ],
    ];
    for (const [name, events, expectedLen] of cases) {
      const feed = assembleTeamCollabFeed({
        detail: makeDetail(nodes),
        events,
        sessions: [],
      });
      const handoffs = feed.filter((i) => i.kind === "engine_handoff");
      expect(handoffs, name).toHaveLength(expectedLen);
    }
  });
});

describe("suppressReworkPrompt 判定", () => {
  it("已配对和未完成的 Leader 指令跨度内由 reject_to/rerun/human_reject 触发的新槽位标 true，跨度外与无关事件不标", () => {
    const devNode = makeNode({
      id: 1,
      nodeId: "n-dev",
      attempt: 4,
      status: "running",
    });
    const crNode = makeNode({
      id: 2,
      nodeId: "n-cr",
      nodeOrder: 1,
      status: "stale",
    });
    const rejNode = makeNode({
      id: 3,
      nodeId: "n-rej",
      nodeOrder: 2,
      status: "stale",
    });
    const crossNode = makeNode({
      id: 4,
      nodeId: "n-cross",
      nodeOrder: 3,
      status: "stale",
    });
    const feed = assembleTeamCollabFeed({
      detail: makeDetail([devNode, crNode, rejNode, crossNode]),
      events: [
        dd(1, 1, 100, "member"),
        ev(
          2,
          "rework",
          { targetNodeId: "n-dev", trigger: "human_reject" },
          "n-cr",
        ),
        ev(3, "node_succeeded", {}, "n-dev", 9),
        ev(4, "node_started", {}, "n-cr", 5),
        ev(5, "node_started", {}, "n-dev", 1),
        ev(
          6,
          "gate_decided",
          { action: "reject_to", targetNodeId: "n-rej" },
          "n-cr",
        ),
        ev(7, "node_started", {}, "n-rej", 1),
        ev(
          8,
          "rework",
          { targetNodeId: "n-cross", trigger: "human_reject" },
          "n-cr",
        ),
        ev(9, "rework", null, "n-cr"),
        ev(
          21,
          "rework",
          { targetNodeId: "n-cr", trigger: "agent_rework" },
          "n-cr",
        ),
        ev(22, "node_started", {}, "n-cr", 6),
        dc(10, 1, 100),
        ev(11, "node_started", {}, "n-cross", 1),
        ev(
          12,
          "gate_decided",
          { action: "rerun", targetNodeId: "n-dev" },
          "n-cr",
        ),
        ev(13, "node_started", {}, "n-dev", 2),
        dd(14, 2, 101, "member"),
        ev(
          15,
          "gate_decided",
          { action: "reject_to", targetNodeId: "n-dev" },
          "n-cr",
        ),
        ev(16, "node_started", {}, "n-dev", 3),
        dc(17, 2, 101),
        dd(18, 3, 101, "leader"),
        ev(
          19,
          "gate_decided",
          { action: "rerun", targetNodeId: "n-dev" },
          "n-cr",
        ),
        ev(20, "node_started", {}, "n-dev", 4),
      ],
      sessions: [],
    });

    expect(slotOf(feed, "slot:n-dev:attempt:1")?.suppressReworkPrompt).toBe(
      true,
    );
    expect(slotOf(feed, "slot:n-rej:attempt:1")?.suppressReworkPrompt).toBe(
      true,
    );
    expect(
      slotOf(feed, "slot:n-dev:attempt:9")?.suppressReworkPrompt,
    ).toBeUndefined();
    expect(
      slotOf(feed, "slot:n-cr:attempt:5")?.suppressReworkPrompt,
    ).toBeUndefined();
    expect(
      slotOf(feed, "slot:n-cr:attempt:6")?.suppressReworkPrompt,
    ).toBeUndefined();
    expect(
      slotOf(feed, "slot:n-cross:attempt:1")?.suppressReworkPrompt,
    ).toBeUndefined();
    expect(
      slotOf(feed, "slot:n-dev:attempt:2")?.suppressReworkPrompt,
    ).toBeUndefined();
    expect(
      slotOf(feed, "slot:n-dev:attempt:3")?.suppressReworkPrompt,
    ).toBeUndefined();
    expect(slotOf(feed, "slot:n-dev:attempt:4")?.suppressReworkPrompt).toBe(
      true,
    );
  });

  it("旧快照缺失 execution.team 时不抛错且仍按 origin=leader 抑制", () => {
    const base = makeDetail([makeNode({ attempt: 2, status: "running" })]);
    const legacy: WorkflowRunDetail = {
      ...base,
      run: {
        ...base.run,
        snapshot: {
          ...base.run.snapshot,
          execution: {
            ...base.run.snapshot.execution,
            team: undefined as unknown as WorkflowRunDetail["run"]["snapshot"]["execution"]["team"],
          },
        },
      },
    };
    const feed = assembleTeamCollabFeed({
      detail: legacy,
      events: [
        dd(1, 1, 101, "leader"),
        ev(2, "gate_decided", { action: "rerun", reason: "重跑" }, "n-dev"),
        ev(3, "node_started", {}, "n-dev", 2),
      ],
      sessions: [],
    });
    expect(slotOf(feed, "slot:n-dev:attempt:2")?.suppressReworkPrompt).toBe(
      true,
    );
  });
});
