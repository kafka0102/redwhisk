import { describe, expect, it } from "vitest";

import type {
  WorkflowRunDetail,
  WorkflowRunEventRecord,
  WorkflowRunNodeRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { makeAgentSession } from "../../../../test/agent-session-fixture";
import type { MessageStreamEntry } from "../../message-stream/message-stream-types";
import {
  assembleTeamCollabFeed,
  mapTimelineEntriesToCollabSteps,
  resolveTeamCollabComposerState,
} from "./team-collab-assembler";
import type { TeamCollabPendingSteer } from "./team-collab-types";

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

describe("assembleTeamCollabFeed", () => {
  it("装配多轮 rework 历史 attempt、从 workflowRunNodeId 恢复历史 sessionId、生成交接条与 approval 兜底槽位", () => {
    const devNode = makeNode({
      nodeId: "n-dev",
      status: "succeeded",
      attempt: 2,
      reworkCount: 1,
      sessionId: 502,
      summary: "v2 已修复",
      gateResult: { artifacts: ["diff:src/a.ts"] },
      finishedAt: 4000,
    });
    const gateNode = makeNode({
      id: 2,
      nodeId: "n-gate",
      nodeOrder: 1,
      name: "人工验收",
      nodeType: "approval",
      status: "waiting_approval",
      attempt: 1,
      teamMemberId: null,
      memberNameSnapshot: null,
      agentTypeSnapshot: null,
      sessionId: null,
      waitingReason: "approval_gate",
    });
    const detail = makeDetail([devNode, gateNode], {
      status: "waiting_approval",
      activeNodeId: "n-gate",
    });

    const events: WorkflowRunEventRecord[] = [
      makeEvent({
        seq: 3,
        nodeId: "n-dev",
        eventType: "node_started",
        attempt: 2,
        reworkCount: 1,
        createdAt: 3000,
      }),
      makeEvent({
        seq: 1,
        nodeId: "n-dev",
        eventType: "node_started",
        attempt: 1,
        reworkCount: 0,
        createdAt: 1000,
      }),
      makeEvent({
        seq: 2,
        nodeId: "n-dev",
        eventType: "rework",
        attempt: 1,
        reworkCount: 0,
        payload: {
          targetNodeId: "n-dev",
          reason: "单测失败",
          trigger: "agent_rework",
        },
        createdAt: 2000,
      }),
      makeEvent({
        seq: 4,
        nodeId: "n-gate",
        eventType: "gate_waiting",
        attempt: 1,
        reworkCount: 0,
        payload: {},
        createdAt: 4500,
      }),
    ];

    const sessions = [
      makeAgentSession({
        sessionId: 500,
        agentType: "codex",
        displayMode: "json",
        workflowRunNodeId: "run:10:node:n-dev:attempt:1",
      }),
      makeAgentSession({
        sessionId: 502,
        agentType: "codex",
        displayMode: "json",
        workflowRunNodeId: "run:10:node:n-dev:attempt:2",
      }),
    ];

    const feed = assembleTeamCollabFeed({ detail, events, sessions });
    expect(feed.map((item) => item.kind)).toEqual([
      "member_slot",
      "engine_handoff",
      "member_slot",
      "member_slot",
    ]);

    const firstSlot = feed[0];
    expect(firstSlot.kind).toBe("member_slot");
    if (firstSlot.kind === "member_slot") {
      expect(firstSlot.attempt).toBe(1);
      expect(firstSlot.phase).toBe("settled");
      expect(firstSlot.sessionId).toBe(500);
      expect(firstSlot.abbr).toBe("CD");
      expect(firstSlot.avatarColor).toBe("#2563eb");
    }

    const secondSlot = feed[2];
    if (secondSlot.kind === "member_slot") {
      expect(secondSlot.attempt).toBe(2);
      expect(secondSlot.phase).toBe("settled");
      expect(secondSlot.sessionId).toBe(502);
      expect(secondSlot.parsedGateResult.artifacts).toHaveLength(1);
    }

    const gateSlot = feed[3];
    if (gateSlot.kind === "member_slot") {
      expect(gateSlot.nodeId).toBe("n-gate");
      expect(gateSlot.phase).toBe("gate");
      expect(gateSlot.sessionId).toBeNull();
    }
  });

  it("对称支持 waiting_approval 与 failed 均判为 phase: gate", () => {
    const failedNode = makeNode({
      nodeId: "n-script",
      nodeType: "script",
      status: "failed",
      sessionId: null,
      waitingReason: "script_nonzero_exit",
    });
    const detail = makeDetail([failedNode], { status: "failed" });
    const feed = assembleTeamCollabFeed({
      detail,
      events: [makeEvent({ nodeId: "n-script", eventType: "node_started" })],
      sessions: [],
    });
    expect(feed[0].kind).toBe("member_slot");
    if (feed[0].kind === "member_slot") {
      expect(feed[0].phase).toBe("gate");
    }
  });

  it("user_steer 事件与乐观 pendingSteers 按 FIFO 一次去重且同文案发两次不误吞第二条", () => {
    const detail = makeDetail([makeNode()]);
    const events: WorkflowRunEventRecord[] = [
      makeEvent({ seq: 1, eventType: "node_started" }),
      makeEvent({
        seq: 2,
        eventType: "user_steer",
        attempt: 1,
        payload: {
          message: "先跑单测",
          targetMemberName: "Coder",
          deliveryMode: "steered",
          deliveredAt: 1500,
        },
        createdAt: 1500,
      }),
    ];
    const pendingSteers: TeamCollabPendingSteer[] = [
      {
        clientId: "c1",
        runId: 10,
        nodeId: "n-dev",
        attempt: 1,
        message: "  先跑单测  ",
        targetMemberName: "Coder",
        createdAt: 1400,
        status: "delivering",
      },
      {
        clientId: "c2",
        runId: 10,
        nodeId: "n-dev",
        attempt: 1,
        message: "先跑单测",
        targetMemberName: "Coder",
        createdAt: 1600,
        status: "delivering",
      },
      {
        clientId: "c3",
        runId: 10,
        nodeId: "n-dev",
        attempt: 1,
        message: "失败消息",
        targetMemberName: "Coder",
        createdAt: 1700,
        status: "failed",
        errorMessage: "network error",
      },
    ];

    const feed = assembleTeamCollabFeed({
      detail,
      events,
      sessions: [],
      pendingSteers,
    });
    const steerRows = feed.filter((item) => item.kind === "user_steer");
    expect(steerRows).toHaveLength(3);
    expect(steerRows[0]).toMatchObject({
      receiptStatus: "delivered",
      message: "先跑单测",
    });
    expect(steerRows[1]).toMatchObject({
      clientId: "c2",
      receiptStatus: "delivering",
    });
    expect(steerRows[2]).toMatchObject({
      clientId: "c3",
      receiptStatus: "failed",
      errorMessage: "network error",
    });
  });
});

describe("mapTimelineEntriesToCollabSteps", () => {
  it("agent 节点跳过首条 user_message，保留后续 steer 并去重合并 embeddedSteers，产出 liveStatus 与 streamDraft", () => {
    const entries: MessageStreamEntry[] = [
      {
        id: "u0",
        kind: "user_message",
        item: { type: "user_message", text: "引擎下发初始提示词" },
      },
      {
        id: "r1",
        kind: "reasoning",
        item: { type: "reasoning", text: "正在检查路由", durationMs: 320 },
      },
      {
        id: "t1",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "t1",
          name: "read",
          detail: { type: "read", path: "src/app.ts" },
          status: "completed",
        },
      },
      {
        id: "u1",
        kind: "user_message",
        item: { type: "user_message", text: "请补全测试" },
      },
      {
        id: "a1",
        kind: "assistant_message",
        item: { type: "assistant_message", text: "已完成路由检查。" },
      },
    ];

    const result = mapTimelineEntriesToCollabSteps({
      entries,
      nodeType: "agent",
      embeddedSteers: [
        {
          id: "s1",
          message: "请补全测试",
          deliveredAt: 2000,
          deliveryMode: "steered",
        },
        {
          id: "s2",
          message: "尚未回显的插话",
          deliveredAt: 3000,
          deliveryMode: "steered",
        },
      ],
    });

    expect(result.steps.map((s) => [s.kind, s.label])).toEqual([
      ["thinking", "正在检查路由"],
      ["tool", "read: src/app.ts"],
      ["steer", "请补全测试"],
      ["output", "已完成路由检查。"],
      ["steer", "尚未回显的插话"],
    ]);
    expect(result.streamDraft).toBe("已完成路由检查。");
    expect(result.liveStatus).toBe("正在检查路由");
  });

  it("interactive 节点保留首条 user_message", () => {
    const entries: MessageStreamEntry[] = [
      {
        id: "u0",
        kind: "user_message",
        item: { type: "user_message", text: "用户首条输入" },
      },
    ];
    const result = mapTimelineEntriesToCollabSteps({
      entries,
      nodeType: "interactive",
    });
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0]).toMatchObject({
      kind: "steer",
      label: "用户首条输入",
    });
  });
});

describe("resolveTeamCollabComposerState", () => {
  it("按 5 种模式精确判定 steer / disabled_unsupported / interactive_idle / disabled_status", () => {
    expect(
      resolveTeamCollabComposerState({
        detail: null,
        feed: [],
        sessions: [],
      }).mode,
    ).toBe("disabled_status");

    const codexNode = makeNode({
      nodeId: "n-codex",
      nodeType: "agent",
      status: "running",
      sessionId: 501,
      agentTypeSnapshot: "codex",
    });
    const codexDetail = makeDetail([codexNode]);
    const codexSessions = [
      makeAgentSession({
        sessionId: 501,
        agentType: "codex",
        displayMode: "json",
      }),
    ];
    const codexFeed = assembleTeamCollabFeed({
      detail: codexDetail,
      events: [makeEvent({ nodeId: "n-codex", eventType: "node_started" })],
      sessions: codexSessions,
    });
    expect(
      resolveTeamCollabComposerState({
        detail: codexDetail,
        feed: codexFeed,
        sessions: codexSessions,
      }),
    ).toMatchObject({
      mode: "steer",
      disabled: false,
      targetNodeId: "n-codex",
      targetSessionId: 501,
    });

    const tuiSessions = [
      makeAgentSession({
        sessionId: 501,
        agentType: "codex",
        displayMode: "tui",
      }),
    ];
    expect(
      resolveTeamCollabComposerState({
        detail: codexDetail,
        feed: codexFeed,
        sessions: tuiSessions,
      }),
    ).toMatchObject({
      mode: "disabled_unsupported",
      disabled: true,
      reason: "tui_mode",
    });

    const interactiveNode = makeNode({
      nodeId: "n-int",
      nodeType: "interactive",
      status: "running",
      sessionId: 601,
      agentTypeSnapshot: "claude",
    });
    const intDetail = makeDetail([interactiveNode], { activeNodeId: "n-int" });
    const intSessions = [
      makeAgentSession({
        sessionId: 601,
        agentType: "claude",
        displayMode: "json",
        isTurnRunning: false,
      }),
    ];
    expect(
      resolveTeamCollabComposerState({
        detail: intDetail,
        feed: [],
        sessions: intSessions,
        activeTurnBusy: false,
      }),
    ).toMatchObject({
      mode: "interactive_idle",
      disabled: false,
      reason: "interactive_ready",
    });

    expect(
      resolveTeamCollabComposerState({
        detail: intDetail,
        feed: [],
        sessions: intSessions,
        activeTurnBusy: true,
      }),
    ).toMatchObject({
      mode: "disabled_unsupported",
      disabled: true,
      reason: "provider_unsupported",
    });
  });

  it("覆盖 assembleTeamCollabFeed 的事件回退、成员元信息回退与历史 attempt 产物回填分支", () => {
    const nSkip = makeNode({
      id: 1,
      nodeId: "n-skip",
      nodeOrder: 0,
      name: "跳过步骤",
      status: "skipped",
      attempt: 0,
      skipReason: "skipped_at_launch",
      teamMemberId: 999,
      memberNameSnapshot: " ",
      agentTypeSnapshot: null,
      sessionId: null,
    });
    const nHist = makeNode({
      id: 2,
      nodeId: "n-hist",
      nodeOrder: 1,
      name: "编码",
      status: "succeeded",
      attempt: 2,
      teamMemberId: 102,
      memberNameSnapshot: null,
      agentTypeSnapshot: null,
      sessionId: null,
      startedAt: 500,
      finishedAt: 3500,
    });
    const nPend = makeNode({
      id: 3,
      nodeId: "n-pend",
      nodeOrder: 2,
      name: "待执行",
      status: "pending",
      attempt: 0,
      sessionId: null,
    });
    const detail = makeDetail([nSkip, nHist, nPend], {
      status: "completed",
      activeNodeId: null,
    });
    detail.run.snapshot.execution.members.push({
      member: {
        id: 102,
        teamId: 2,
        name: "   ",
        abbr: "",
        avatarColor: "",
        summary: "",
        agentProfileId: null,
        defaultModel: null,
        toolPermission: "read_only",
        instructions: "",
        sortOrder: 1,
        requiredSkillIds: [],
        availableSkillIds: [],
        createdAt: 0,
        updatedAt: 0,
      },
      agentProfile: {
        id: 12,
        name: "TUI Profile",
        agentType: "claude",
        command: "claude",
        mode: "tui",
        dangerous: false,
        enabled: true,
      },
      requiredSkills: [],
      availableSkills: [],
    });

    const events: WorkflowRunEventRecord[] = [
      makeEvent({ seq: 1, eventType: "run_started", nodeId: null }),
      makeEvent({
        seq: 2,
        eventType: "node_skipped",
        nodeId: "n-skip",
        payload: null,
        createdAt: 100,
      }),
      makeEvent({
        seq: 3,
        eventType: "node_skipped",
        nodeId: "n-unknown",
        payload: { skipReason: "disabled_in_template" },
        createdAt: 150,
      }),
      makeEvent({
        seq: 4,
        eventType: "node_started",
        nodeId: "n-unknown",
        createdAt: 200,
      }),
      makeEvent({
        seq: 5,
        eventType: "user_steer",
        nodeId: "n-hist",
        attempt: 1,
        payload: null,
        createdAt: 250,
      }),
      makeEvent({
        seq: 6,
        eventType: "node_started",
        nodeId: "n-hist",
        attempt: 1,
        createdAt: 300,
      }),
      makeEvent({
        seq: 7,
        eventType: "node_succeeded",
        nodeId: "n-hist",
        attempt: 1,
        payload: { summary: "首轮摘要", artifacts: ["src/first.ts"] },
        createdAt: 900,
      }),
      makeEvent({
        seq: 8,
        eventType: "node_failed",
        nodeId: "n-hist",
        attempt: 1,
        payload: { summary: "覆盖无效" },
        createdAt: 950,
      }),
      makeEvent({
        seq: 85,
        eventType: "node_failed",
        nodeId: "n-hist",
        attempt: 1,
        payload: null,
        createdAt: 955,
      }),
      makeEvent({
        seq: 9,
        eventType: "node_failed",
        nodeId: "n-unknown",
        attempt: 1,
        createdAt: 960,
      }),
      makeEvent({
        seq: 10,
        eventType: "user_steer",
        nodeId: null,
        attempt: 1,
        payload: { message: "ignored" },
        createdAt: 970,
      }),
      makeEvent({
        seq: 11,
        eventType: "user_steer",
        nodeId: "n-unknown",
        attempt: 1,
        payload: { message: "到未知节点", deliveryMode: "invalid" },
        createdAt: 980,
      }),
      makeEvent({
        seq: 12,
        eventType: "gate_decided",
        nodeId: "n-hist",
        attempt: 1,
        payload: { action: "rerun", targetNodeId: "n-missing", reason: "重跑" },
        createdAt: 1000,
      }),
      makeEvent({
        seq: 13,
        eventType: "gate_decided",
        nodeId: "n-unknown",
        attempt: 1,
        payload: null,
        createdAt: 1100,
      }),
      makeEvent({ seq: 14, eventType: "run_finished", nodeId: null }),
    ];

    const sessions = [
      makeAgentSession({
        sessionId: 777,
        agentType: "claude",
        displayMode: "tui",
        workflowRunNodeId: "run:10:node:n-hist:attempt:2",
      }),
    ];

    const feed = assembleTeamCollabFeed({ detail, events, sessions });
    const skipped = feed.filter(
      (i) => i.kind === "engine_handoff" && i.eventType === "node_skipped",
    );
    expect(skipped).toHaveLength(2);
    expect(skipped[0]).toMatchObject({ reason: "skipped_at_launch" });
    expect(skipped[1]).toMatchObject({
      nodeName: "n-unknown",
      reason: "disabled_in_template",
    });

    const histAttempt1 = feed.find(
      (i) => i.kind === "member_slot" && i.id === "slot:n-hist:attempt:1",
    );
    expect(histAttempt1).toMatchObject({
      startedAt: 300,
      finishedAt: 900,
      summary: "首轮摘要",
      abbr: "AI",
      avatarColor: "#64748b",
    });

    const histAttempt2 = feed.find(
      (i) => i.kind === "member_slot" && i.id === "slot:n-hist:attempt:2",
    );
    expect(histAttempt2).toMatchObject({
      sessionId: 777,
      displayMode: "tui",
      phase: "settled",
    });

    const decided = feed.filter(
      (i) => i.kind === "engine_handoff" && i.eventType === "gate_decided",
    );
    expect(decided[0]).toMatchObject({
      action: "rerun",
      targetNodeName: "n-missing",
    });
    expect(decided[1]).toMatchObject({
      nodeName: "n-unknown",
      targetNodeName: null,
    });
  });

  it("覆盖 mapTimelineEntriesToCollabSteps 全量工具详情、空推理、错误与控制条目分支", () => {
    const entries: MessageStreamEntry[] = [
      {
        id: "r-empty",
        kind: "reasoning",
        item: { type: "reasoning", text: "   " },
      },
      {
        id: "t-shell",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "1",
          name: "bash",
          detail: { type: "shell", command: "pnpm test" },
          status: "running",
        },
      },
      {
        id: "t-edit",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "2",
          name: "edit",
          detail: { type: "edit", path: "a.ts" },
          status: "completed",
        },
      },
      {
        id: "t-write",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "3",
          name: "write",
          detail: { type: "write", path: "b.ts" },
          status: "completed",
        },
      },
      {
        id: "t-search",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "4",
          name: "grep",
          detail: {
            type: "search",
            query: "foo",
            mode: "content",
            matches: [],
          },
          status: "completed",
        },
      },
      {
        id: "t-plan",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "5",
          name: "plan",
          detail: { type: "plan", text: "step 1" },
          status: "completed",
        },
      },
      {
        id: "t-sub",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "6",
          name: "subagent",
          detail: { type: "sub_agent" },
          status: "completed",
        },
      },
      {
        id: "t-collab",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "7",
          name: "collab",
          detail: { type: "collab_agent", receiverThreadIds: [] },
          status: "completed",
        },
      },
      {
        id: "t-unk",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "8",
          name: "mcp",
          detail: { type: "unknown" },
          status: "failed",
          error: "timeout",
        },
      },
      {
        id: "a-empty",
        kind: "assistant_message",
        item: { type: "assistant_message", text: "   " },
      },
      {
        id: "err-1",
        kind: "error",
        item: { type: "error", message: "流中断" },
      },
      {
        id: "todo-1",
        kind: "todo",
        item: { type: "todo", items: [] },
      },
      {
        id: "cmp-1",
        kind: "compaction",
        item: { type: "compaction", status: "completed" },
      },
      {
        id: "ros-1",
        kind: "subagent_roster",
        item: { type: "subagent_roster", subagentId: "s1", status: "ended" },
      },
    ];

    const res = mapTimelineEntriesToCollabSteps({
      entries,
      nodeType: "interactive",
    });
    expect(res.liveStatus).toBe("bash: pnpm test");
    expect(res.streamDraft).toBeNull();
    expect(res.steps.map((s) => s.label)).toEqual([
      "Thinking",
      "bash: pnpm test",
      "edit: a.ts",
      "write: b.ts",
      "grep: foo",
      "plan: step 1",
      "subagent",
      "collab",
      "mcp",
      "流中断",
    ]);
  });

  it("覆盖 resolveTeamCollabComposerState 所有禁用与回落边界", () => {
    const completedDetail = makeDetail([makeNode({ status: "succeeded" })], {
      status: "completed",
    });
    expect(
      resolveTeamCollabComposerState({
        detail: completedDetail,
        feed: [],
        sessions: [],
      }),
    ).toMatchObject({ mode: "disabled_status", reason: "run_not_running" });

    const noRunningDetail = makeDetail([makeNode({ status: "pending" })]);
    expect(
      resolveTeamCollabComposerState({
        detail: noRunningDetail,
        feed: [],
        sessions: [],
      }),
    ).toMatchObject({ mode: "disabled_status", reason: "no_running_node" });

    const scriptDetail = makeDetail([
      makeNode({ nodeId: "n-scr", nodeType: "script", status: "running" }),
    ]);
    expect(
      resolveTeamCollabComposerState({
        detail: scriptDetail,
        feed: [],
        sessions: [],
      }),
    ).toMatchObject({
      mode: "disabled_status",
      reason: "non_steerable_node",
    });

    const missingSidDetail = makeDetail([
      makeNode({
        nodeId: "n-syn",
        status: "running",
        sessionId: null,
        memberNameSnapshot: null,
      }),
    ]);
    expect(
      resolveTeamCollabComposerState({
        detail: missingSidDetail,
        feed: [],
        sessions: [],
      }),
    ).toMatchObject({
      mode: "disabled_status",
      reason: "synthetic_or_missing_session",
      targetMemberName: "编码实现",
    });

    const negSidDetail = makeDetail([
      makeNode({ nodeId: "n-neg", status: "running", sessionId: -3 }),
    ]);
    expect(
      resolveTeamCollabComposerState({
        detail: negSidDetail,
        feed: [],
        sessions: [],
      }),
    ).toMatchObject({
      mode: "disabled_status",
      reason: "synthetic_or_missing_session",
    });

    const claudeAgentDetail = makeDetail([
      makeNode({
        nodeId: "n-claude",
        nodeType: "agent",
        status: "running",
        sessionId: 801,
        agentTypeSnapshot: "claude",
      }),
    ]);
    expect(
      resolveTeamCollabComposerState({
        detail: claudeAgentDetail,
        feed: [],
        sessions: [],
      }),
    ).toMatchObject({
      mode: "disabled_unsupported",
      reason: "provider_unsupported",
    });

    const intBusyDetail = makeDetail([
      makeNode({
        nodeId: "n-int-codex",
        nodeType: "interactive",
        status: "running",
        sessionId: 802,
        agentTypeSnapshot: "codex",
        memberNameSnapshot: null,
      }),
    ]);
    expect(
      resolveTeamCollabComposerState({
        detail: intBusyDetail,
        feed: [],
        sessions: [
          makeAgentSession({
            sessionId: 802,
            agentType: "codex",
            displayMode: "json",
            isTurnRunning: true,
          }),
        ],
      }),
    ).toMatchObject({ mode: "steer", reason: "steer_ready" });

    expect(
      resolveTeamCollabComposerState({
        detail: intBusyDetail,
        feed: [],
        sessions: [],
      }),
    ).toMatchObject({ mode: "interactive_idle", reason: "interactive_ready" });

    const pendingOnlyFeed = assembleTeamCollabFeed({
      detail: makeDetail([makeNode({ nodeId: "n-dev", status: "running" })]),
      events: [
        makeEvent({ seq: 1, nodeId: "n-dev", eventType: "node_started" }),
      ],
      sessions: [],
      pendingSteers: [
        {
          clientId: "only-pending",
          runId: 10,
          nodeId: "n-dev",
          attempt: 1,
          message: "无历史事件",
          targetMemberName: "Coder",
          createdAt: 1200,
          status: "delivering",
        },
      ],
    });
    expect(pendingOnlyFeed).toHaveLength(2);

    const feedWithFallbackAndLatestSteer = assembleTeamCollabFeed({
      detail: makeDetail([
        makeNode({
          nodeId: "n-latest",
          status: "running",
          attempt: 1,
          startedAt: 4200,
          memberNameSnapshot: null,
        }),
      ]),
      events: [
        makeEvent({
          seq: 1,
          nodeId: "n-latest",
          eventType: "user_steer",
          attempt: 1,
          payload: { message: "先看这里" },
        }),
        makeEvent({
          seq: 2,
          nodeId: "n-missing",
          eventType: "node_skipped",
          payload: null,
        }),
      ],
      sessions: [],
    });
    const latestSlot = feedWithFallbackAndLatestSteer.find(
      (i) => i.kind === "member_slot",
    );
    expect(latestSlot).toMatchObject({ startedAt: 4200 });
    const nullSkip = feedWithFallbackAndLatestSteer.find(
      (i) => i.kind === "engine_handoff",
    );
    expect(nullSkip).toMatchObject({ reason: null });
  });

  it("marks isFirstConversationSlot only on the first conversation slot and attaches matching pendingSteers to slot", () => {
    const scriptNode = makeNode({
      id: 1,
      nodeId: "n-script",
      nodeOrder: 0,
      name: "运行检查",
      nodeType: "script",
      status: "succeeded",
      attempt: 1,
      sessionId: null,
      teamMemberId: null,
      memberNameSnapshot: null,
      agentTypeSnapshot: null,
    });
    const interactiveNode = makeNode({
      id: 2,
      nodeId: "n-int",
      nodeOrder: 1,
      name: "方案对齐",
      nodeType: "interactive",
      status: "succeeded",
      attempt: 1,
      sessionId: 601,
    });
    const agentNode = makeNode({
      id: 3,
      nodeId: "n-dev",
      nodeOrder: 2,
      name: "编码实现",
      nodeType: "agent",
      status: "running",
      attempt: 2,
      reworkCount: 1,
      sessionId: 602,
    });
    const gateNode = makeNode({
      id: 4,
      nodeId: "n-gate",
      nodeOrder: 3,
      name: "人工审批",
      nodeType: "approval",
      status: "waiting_approval",
      attempt: 1,
      sessionId: null,
      teamMemberId: null,
      memberNameSnapshot: null,
      agentTypeSnapshot: null,
    });

    const attachment = {
      path: "/data/app/agent-attachments/1/spec.png",
      displayName: "spec.png",
      kind: "image" as const,
    };
    const deliveringPending: TeamCollabPendingSteer = {
      clientId: "c-live",
      runId: 10,
      nodeId: "n-dev",
      attempt: 2,
      message: "补个单测",
      targetMemberName: "Coder",
      createdAt: 9000,
      status: "delivering",
      attachments: [attachment],
    };
    const persistedDeliveringPending: TeamCollabPendingSteer = {
      clientId: "c-dup",
      runId: 10,
      nodeId: "n-dev",
      attempt: 2,
      message: "已落盘插话",
      targetMemberName: "Coder",
      createdAt: 8500,
      status: "delivering",
    };
    const failedPending: TeamCollabPendingSteer = {
      clientId: "c-err",
      runId: 10,
      nodeId: "n-dev",
      attempt: 2,
      message: "失败追问",
      targetMemberName: "Coder",
      createdAt: 9100,
      status: "failed",
      errorMessage: "发送超时",
    };
    const orphanPending: TeamCollabPendingSteer = {
      clientId: "c-orphan",
      runId: 10,
      nodeId: "n-missing",
      attempt: 9,
      message: "不存在槽位",
      targetMemberName: "Coder",
      createdAt: 9200,
      status: "failed",
      errorMessage: "无槽位",
    };

    const feed = assembleTeamCollabFeed({
      detail: makeDetail([scriptNode, interactiveNode, agentNode, gateNode]),
      events: [
        makeEvent({
          seq: 1,
          nodeId: "n-script",
          eventType: "node_started",
          attempt: 1,
        }),
        makeEvent({
          seq: 2,
          nodeId: "n-int",
          eventType: "node_started",
          attempt: 1,
        }),
        makeEvent({
          seq: 3,
          nodeId: "n-dev",
          eventType: "node_started",
          attempt: 1,
        }),
        makeEvent({
          seq: 4,
          nodeId: "n-dev",
          eventType: "rework",
          attempt: 1,
          payload: { targetNodeId: "n-dev", reason: "重试" },
        }),
        makeEvent({
          seq: 5,
          nodeId: "n-dev",
          eventType: "node_started",
          attempt: 2,
          reworkCount: 1,
        }),
        makeEvent({
          seq: 6,
          nodeId: "n-dev",
          eventType: "user_steer",
          attempt: 2,
          reworkCount: 1,
          payload: { message: "已落盘插话" },
        }),
      ],
      sessions: [],
      pendingSteers: [
        deliveringPending,
        persistedDeliveringPending,
        failedPending,
        orphanPending,
      ],
    });

    const slots = feed.filter((item) => item.kind === "member_slot");
    expect(
      slots.map((s) => ({
        id: s.id,
        isFirst: s.isFirstConversationSlot,
      })),
    ).toEqual([
      { id: "slot:n-script:attempt:1", isFirst: false },
      { id: "slot:n-int:attempt:1", isFirst: true },
      { id: "slot:n-dev:attempt:1", isFirst: false },
      { id: "slot:n-dev:attempt:2", isFirst: false },
      { id: "slot:n-gate:attempt:1", isFirst: false },
    ]);

    const devAttempt2 = slots.find((s) => s.id === "slot:n-dev:attempt:2");
    expect(devAttempt2?.pendingSteers).toEqual([
      deliveringPending,
      failedPending,
    ]);
    const devAttempt1 = slots.find((s) => s.id === "slot:n-dev:attempt:1");
    expect(devAttempt1?.pendingSteers).toEqual([]);

    // Ticket 01 期间保留顶层 user_steer 产出，确保既有 UI 行为兼容
    expect(feed.filter((item) => item.kind === "user_steer")).toHaveLength(4);
  });

  it("marks first agent node as isFirstConversationSlot and keeps rework attempt false", () => {
    const firstAgent = makeNode({
      nodeId: "n-agent-first",
      nodeType: "agent",
      status: "running",
      attempt: 2,
      reworkCount: 1,
    });
    const feed = assembleTeamCollabFeed({
      detail: makeDetail([firstAgent]),
      events: [
        makeEvent({
          seq: 1,
          nodeId: "n-agent-first",
          eventType: "node_started",
          attempt: 1,
        }),
        makeEvent({
          seq: 2,
          nodeId: "n-agent-first",
          eventType: "node_started",
          attempt: 2,
          reworkCount: 1,
        }),
      ],
      sessions: [],
    });

    const slots = feed.filter((item) => item.kind === "member_slot");
    expect(
      slots.map((s) => ({
        id: s.id,
        isFirst: s.isFirstConversationSlot,
      })),
    ).toEqual([
      { id: "slot:n-agent-first:attempt:1", isFirst: true },
      { id: "slot:n-agent-first:attempt:2", isFirst: false },
    ]);
  });
});
