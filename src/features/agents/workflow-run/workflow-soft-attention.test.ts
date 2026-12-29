import { renderHook, act } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
  WorkflowRunRecord,
  WorkflowRunStatus,
} from "../../../shared/commands/workflow-run-commands";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { reconcileAttentionSnapshot } from "../single-window/execution-attention";
import { useWorkflowCompletionAttention } from "./use-workflow-completion-attention";
import {
  reconcileWorkflowSoftAttentionSnapshot,
  type WorkflowRunSoftAttentionSnapshot,
} from "./workflow-soft-attention";

const mkNode = (
  nodeId: string,
  nodeOrder: number,
  o: Partial<WorkflowRunNodeRecord> = {},
): WorkflowRunNodeRecord =>
  ({
    id: nodeOrder + 1,
    nodeId,
    nodeOrder,
    name: nodeId,
    nodeType: "agent",
    status: "running",
    attempt: 1,
    sessionId: null,
    ...o,
  }) as unknown as WorkflowRunNodeRecord;

const mkRun = (
  id: number,
  status: WorkflowRunStatus,
  anchorSessionId: number | null,
  activeNodeId: string | null,
  nodes: WorkflowRunNodeRecord[],
): WorkflowRunDetail => ({
  run: {
    id,
    projectId: 1,
    issueId: id,
    workflowNameSnapshot: `Run ${id}`,
    teamNameSnapshot: "Team",
    snapshot: { execution: { members: [] } },
    status,
    activeNodeId,
    anchorSessionId,
    workspaceMode: "worktree",
    workspacePath: "/tmp/wt",
    targetBranch: "main",
    startedAt: 1,
    finishedAt: status === "completed" ? 2 : null,
    updatedAt: 2,
  } as unknown as WorkflowRunRecord,
  nodes: nodes.map((n) => ({ ...n, runId: id })),
});

describe("workflow-soft-attention", () => {
  it("interactive 首节点与非首节点 Turn 结束触发软待确认（含持续聚焦），冷启动空闲不亮，新 Turn 与节点推进清除", () => {
    const runId = 10;
    const anchorRun = mkRun(runId, "running", 101, "chat", [
      mkNode("chat", 0, {
        nodeType: "interactive",
        status: "running",
        sessionId: 101,
      }),
    ]);
    const idleAnchor = makeAgentSession({
      sessionId: 101,
      issueId: runId,
      issueStatus: "running",
      sessionKind: "workflow_node",
      status: "running",
      isTurnRunning: false,
      attention: "none",
    });
    const busyAnchor = { ...idleAnchor, isTurnRunning: true };

    const coldIdle = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { 101: anchorRun },
      projectedSessions: [idleAnchor],
      allSessions: [idleAnchor],
      previousSnapshotByRunId: new Map(),
      currentCompletedSoftTriggerSessionIds: new Set(),
      currentSoftUnreadSyntheticIds: new Set(),
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(coldIdle.nextCompletedSoftTriggerSessionIds.has(101)).toBe(false);

    const frame1 = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { 101: anchorRun },
      projectedSessions: [busyAnchor],
      allSessions: [busyAnchor],
      previousSnapshotByRunId: new Map(),
      currentCompletedSoftTriggerSessionIds: new Set(),
      currentSoftUnreadSyntheticIds: new Set(),
      focusedSessionId: 101,
      previousFocusedSessionId: 101,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(frame1.nextCompletedSoftTriggerSessionIds.has(101)).toBe(false);

    const frame2TurnEndedWhileFocused = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { 101: anchorRun },
      projectedSessions: [idleAnchor],
      allSessions: [idleAnchor],
      previousSnapshotByRunId: frame1.nextSnapshotByRunId,
      currentCompletedSoftTriggerSessionIds:
        frame1.nextCompletedSoftTriggerSessionIds,
      currentSoftUnreadSyntheticIds: frame1.nextSoftUnreadSyntheticIds,
      focusedSessionId: 101,
      previousFocusedSessionId: 101,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(
      frame2TurnEndedWhileFocused.nextCompletedSoftTriggerSessionIds.has(101),
    ).toBe(true);

    const frame3NewTurnClears = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { 101: anchorRun },
      projectedSessions: [busyAnchor],
      allSessions: [busyAnchor],
      previousSnapshotByRunId: frame2TurnEndedWhileFocused.nextSnapshotByRunId,
      currentCompletedSoftTriggerSessionIds:
        frame2TurnEndedWhileFocused.nextCompletedSoftTriggerSessionIds,
      currentSoftUnreadSyntheticIds:
        frame2TurnEndedWhileFocused.nextSoftUnreadSyntheticIds,
      focusedSessionId: 101,
      previousFocusedSessionId: 101,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(
      frame3NewTurnClears.nextCompletedSoftTriggerSessionIds.has(101),
    ).toBe(false);

    const advancedRun = mkRun(runId, "running", 101, "impl", [
      mkNode("chat", 0, {
        nodeType: "interactive",
        status: "succeeded",
        sessionId: 101,
      }),
      mkNode("impl", 1, {
        nodeType: "agent",
        status: "running",
        sessionId: 102,
      }),
    ]);
    const frame4NodeAdvanceClears = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { 101: advancedRun },
      projectedSessions: [idleAnchor],
      allSessions: [idleAnchor],
      previousSnapshotByRunId: frame2TurnEndedWhileFocused.nextSnapshotByRunId,
      currentCompletedSoftTriggerSessionIds:
        frame2TurnEndedWhileFocused.nextCompletedSoftTriggerSessionIds,
      currentSoftUnreadSyntheticIds:
        frame2TurnEndedWhileFocused.nextSoftUnreadSyntheticIds,
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(
      frame4NodeAdvanceClears.nextCompletedSoftTriggerSessionIds.has(101),
    ).toBe(false);

    const childRun = mkRun(20, "running", null, "review", [
      mkNode("init", 0, { status: "succeeded", sessionId: 201 }),
      mkNode("review", 1, {
        nodeType: "interactive",
        status: "running",
        sessionId: 202,
      }),
    ]);
    const childBusy = makeAgentSession({
      sessionId: 202,
      issueId: 20,
      issueStatus: "running",
      sessionKind: "workflow_node",
      status: "running",
      isTurnRunning: true,
      attention: "none",
    });
    const childIdle = { ...childBusy, isTurnRunning: false };
    const syn1 = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { [-20]: childRun },
      projectedSessions: [],
      allSessions: [childBusy],
      previousSnapshotByRunId: new Map(),
      currentCompletedSoftTriggerSessionIds: new Set(),
      currentSoftUnreadSyntheticIds: new Set(),
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    const syn2 = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { [-20]: childRun },
      projectedSessions: [],
      allSessions: [childIdle],
      previousSnapshotByRunId: syn1.nextSnapshotByRunId,
      currentCompletedSoftTriggerSessionIds:
        syn1.nextCompletedSoftTriggerSessionIds,
      currentSoftUnreadSyntheticIds: syn1.nextSoftUnreadSyntheticIds,
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(syn2.nextSoftUnreadSyntheticIds.has(-20)).toBe(true);

    const syn3RefocusClears = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { [-20]: childRun },
      projectedSessions: [],
      allSessions: [childIdle],
      previousSnapshotByRunId: syn2.nextSnapshotByRunId,
      currentCompletedSoftTriggerSessionIds:
        syn2.nextCompletedSoftTriggerSessionIds,
      currentSoftUnreadSyntheticIds: syn2.nextSoftUnreadSyntheticIds,
      focusedSessionId: -20,
      previousFocusedSessionId: -20,
      isWindowFocused: true,
      previousWindowFocused: false,
    });
    expect(syn3RefocusClears.nextSoftUnreadSyntheticIds.has(-20)).toBe(false);
  });

  it("interactive attention=requested 上升触发软待确认，缺少 sessionId 时不误触发", () => {
    const run = mkRun(30, "running", 301, "chat", [
      mkNode("chat", 0, {
        nodeType: "interactive",
        status: "running",
        sessionId: 301,
      }),
    ]);
    const noneSession = makeAgentSession({
      sessionId: 301,
      issueId: 30,
      issueStatus: "running",
      sessionKind: "workflow_node",
      status: "running",
      isTurnRunning: false,
      attention: "none",
    });
    const requestedSession = {
      ...noneSession,
      attention: "requested" as const,
    };

    const s1 = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { 301: run },
      projectedSessions: [noneSession],
      allSessions: [noneSession],
      previousSnapshotByRunId: new Map(),
      currentCompletedSoftTriggerSessionIds: new Set(),
      currentSoftUnreadSyntheticIds: new Set(),
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    const s2 = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { 301: run },
      projectedSessions: [requestedSession],
      allSessions: [requestedSession],
      previousSnapshotByRunId: s1.nextSnapshotByRunId,
      currentCompletedSoftTriggerSessionIds:
        s1.nextCompletedSoftTriggerSessionIds,
      currentSoftUnreadSyntheticIds: s1.nextSoftUnreadSyntheticIds,
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(s2.nextCompletedSoftTriggerSessionIds.has(301)).toBe(true);

    const s3FocusSwitchClears = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { 301: run },
      projectedSessions: [requestedSession],
      allSessions: [requestedSession],
      previousSnapshotByRunId: s2.nextSnapshotByRunId,
      currentCompletedSoftTriggerSessionIds:
        s2.nextCompletedSoftTriggerSessionIds,
      currentSoftUnreadSyntheticIds: s2.nextSoftUnreadSyntheticIds,
      focusedSessionId: 301,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(
      s3FocusSwitchClears.nextCompletedSoftTriggerSessionIds.has(301),
    ).toBe(false);

    const nullNodeRun = mkRun(31, "running", null, "chat", [
      mkNode("chat", 0, {
        nodeType: "interactive",
        status: "running",
        sessionId: null,
      }),
    ]);
    const nullRes = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { [-31]: nullNodeRun },
      projectedSessions: [],
      allSessions: [],
      previousSnapshotByRunId: s1.nextSnapshotByRunId,
      currentCompletedSoftTriggerSessionIds: new Set(),
      currentSoftUnreadSyntheticIds: new Set(),
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(nullRes.nextSoftUnreadSyntheticIds.size).toBe(0);
  });

  it("Directive 结束触发软待确认，新 Directive 启动清除，重开 running 与进入非追踪状态清除", () => {
    const runCompleted = mkRun(40, "completed", 401, "impl", [
      mkNode("impl", 0, { status: "succeeded", sessionId: 401 }),
    ]);
    const anchor = makeAgentSession({
      sessionId: 401,
      issueId: 40,
      issueStatus: "review",
      status: "closed",
    });
    const d1Running = makeAgentSession({
      sessionId: 411,
      issueId: 40,
      issueStatus: "review",
      sessionKind: "subagent",
      workflowRunNodeId: "run:40:directive:1",
      status: "running",
      isTurnRunning: true,
    });
    const d1Idle = { ...d1Running, isTurnRunning: false };
    const d2Running = makeAgentSession({
      sessionId: 412,
      issueId: 40,
      issueStatus: "review",
      sessionKind: "subagent",
      workflowRunNodeId: "run:40:directive:2",
      status: "running",
      isTurnRunning: true,
    });
    const otherDirective = makeAgentSession({
      sessionId: 999,
      issueId: 99,
      sessionKind: "subagent",
      workflowRunNodeId: "run:99:directive:1",
      status: "running",
      isTurnRunning: true,
    });

    const f1 = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { 401: runCompleted },
      projectedSessions: [anchor],
      allSessions: [anchor, d1Running, otherDirective],
      previousSnapshotByRunId: new Map(),
      currentCompletedSoftTriggerSessionIds: new Set(),
      currentSoftUnreadSyntheticIds: new Set(),
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    const f2DirectiveEnded = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { 401: runCompleted },
      projectedSessions: [anchor],
      allSessions: [anchor, d1Idle, otherDirective],
      previousSnapshotByRunId: f1.nextSnapshotByRunId,
      currentCompletedSoftTriggerSessionIds:
        f1.nextCompletedSoftTriggerSessionIds,
      currentSoftUnreadSyntheticIds: f1.nextSoftUnreadSyntheticIds,
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(f2DirectiveEnded.nextCompletedSoftTriggerSessionIds.has(401)).toBe(
      true,
    );

    const f3NewDirectiveClears = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { 401: runCompleted },
      projectedSessions: [anchor],
      allSessions: [anchor, d1Idle, d2Running],
      previousSnapshotByRunId: f2DirectiveEnded.nextSnapshotByRunId,
      currentCompletedSoftTriggerSessionIds:
        f2DirectiveEnded.nextCompletedSoftTriggerSessionIds,
      currentSoftUnreadSyntheticIds:
        f2DirectiveEnded.nextSoftUnreadSyntheticIds,
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(
      f3NewDirectiveClears.nextCompletedSoftTriggerSessionIds.has(401),
    ).toBe(false);

    const runReopened = mkRun(40, "running", 401, "impl", [
      mkNode("impl", 0, { status: "running", sessionId: 401 }),
    ]);
    const f4ReopenClears = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { 401: runReopened },
      projectedSessions: [
        { ...anchor, issueStatus: "running", status: "running" },
      ],
      allSessions: [{ ...anchor, issueStatus: "running", status: "running" }],
      previousSnapshotByRunId: f2DirectiveEnded.nextSnapshotByRunId,
      currentCompletedSoftTriggerSessionIds:
        f2DirectiveEnded.nextCompletedSoftTriggerSessionIds,
      currentSoftUnreadSyntheticIds:
        f2DirectiveEnded.nextSoftUnreadSyntheticIds,
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(f4ReopenClears.nextCompletedSoftTriggerSessionIds.has(401)).toBe(
      false,
    );

    const prevMap = new Map<number, WorkflowRunSoftAttentionSnapshot>([
      [
        40,
        {
          runStatus: "running",
          activeNodeId: "impl",
          interactiveSessionId: null,
          interactiveRunning: false,
          interactiveAttention: null,
          runningDirectiveIds: new Set(),
        },
      ],
    ]);
    const f5WaitingDrops = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: {
        401: mkRun(40, "waiting_approval", 401, "impl", [
          mkNode("impl", 0, { status: "waiting_approval", sessionId: 401 }),
        ]),
      },
      projectedSessions: [anchor],
      allSessions: [anchor],
      previousSnapshotByRunId: prevMap,
      currentCompletedSoftTriggerSessionIds: new Set([401]),
      currentSoftUnreadSyntheticIds: new Set(),
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(f5WaitingDrops.nextCompletedSoftTriggerSessionIds.has(401)).toBe(
      false,
    );

    const f6CompletedTransition = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { 401: runCompleted },
      projectedSessions: [anchor],
      allSessions: [anchor],
      previousSnapshotByRunId: prevMap,
      currentCompletedSoftTriggerSessionIds: new Set(),
      currentSoftUnreadSyntheticIds: new Set(),
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(
      f6CompletedTransition.nextCompletedSoftTriggerSessionIds.has(401),
    ).toBe(true);

    const f7FailedDrops = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: {
        401: mkRun(40, "failed", 401, "impl", [
          mkNode("impl", 0, { status: "failed", sessionId: 401 }),
        ]),
      },
      projectedSessions: [anchor],
      allSessions: [anchor],
      previousSnapshotByRunId: f6CompletedTransition.nextSnapshotByRunId,
      currentCompletedSoftTriggerSessionIds:
        f6CompletedTransition.nextCompletedSoftTriggerSessionIds,
      currentSoftUnreadSyntheticIds: new Set(),
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(f7FailedDrops.nextCompletedSoftTriggerSessionIds.has(401)).toBe(
      false,
    );
  });

  it("reconcileAttentionSnapshot 在 externalSoftTriggered true->false 时立即清除软待确认与扫光", () => {
    const session = makeAgentSession({
      sessionId: 501,
      issueId: 50,
      issueStatus: "running",
      sessionKind: "workflow_node",
      status: "running",
      isTurnRunning: false,
      attention: "none",
    });

    const step1 = reconcileAttentionSnapshot({
      sessions: [session],
      previousSnapshot: new Map(),
      currentUnreadSessionIds: new Set(),
      currentUnreadSoftConfirmSessionIds: new Set(),
      pendingPermissionSessionIds: new Set(),
      externalSoftConfirmTriggerSessionIds: new Set([501]),
      focusedSessionId: 501,
      previousFocusedSessionId: 501,
      isWindowFocused: true,
      previousIsWindowFocused: true,
    });
    expect(step1.nextUnreadSoftConfirmSessionIds.has(501)).toBe(true);
    expect(step1.nextUnreadSessionIds.has(501)).toBe(true);

    const step2Cleared = reconcileAttentionSnapshot({
      sessions: [session],
      previousSnapshot: step1.nextSnapshot,
      currentUnreadSessionIds: step1.nextUnreadSessionIds,
      currentUnreadSoftConfirmSessionIds: step1.nextUnreadSoftConfirmSessionIds,
      pendingPermissionSessionIds: new Set(),
      externalSoftConfirmTriggerSessionIds: new Set(),
      focusedSessionId: 501,
      previousFocusedSessionId: 501,
      isWindowFocused: true,
      previousIsWindowFocused: true,
    });
    expect(step2Cleared.nextUnreadSoftConfirmSessionIds.has(501)).toBe(false);
    expect(step2Cleared.nextUnreadSessionIds.has(501)).toBe(false);

    // 外部软标记持续为 true 时不得误清除
    const stepStillExternal = reconcileAttentionSnapshot({
      sessions: [session],
      previousSnapshot: step1.nextSnapshot,
      currentUnreadSessionIds: step1.nextUnreadSessionIds,
      currentUnreadSoftConfirmSessionIds: step1.nextUnreadSoftConfirmSessionIds,
      pendingPermissionSessionIds: new Set(),
      externalSoftConfirmTriggerSessionIds: new Set([501]),
      focusedSessionId: 501,
      previousFocusedSessionId: 501,
      isWindowFocused: true,
      previousIsWindowFocused: true,
    });
    expect(stepStillExternal.nextUnreadSoftConfirmSessionIds.has(501)).toBe(
      true,
    );

    // 上一帧非外部软触发（普通 attention=requested）留在未读时，externalSoftCleared 必须为 false
    const requestedSession = { ...session, attention: "requested" as const };
    const reqStep1 = reconcileAttentionSnapshot({
      sessions: [requestedSession],
      previousSnapshot: new Map(),
      currentUnreadSessionIds: new Set(),
      currentUnreadSoftConfirmSessionIds: new Set(),
      pendingPermissionSessionIds: new Set(),
      externalSoftConfirmTriggerSessionIds: new Set(),
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousIsWindowFocused: true,
    });
    const reqStep2 = reconcileAttentionSnapshot({
      sessions: [requestedSession],
      previousSnapshot: reqStep1.nextSnapshot,
      currentUnreadSessionIds: reqStep1.nextUnreadSessionIds,
      currentUnreadSoftConfirmSessionIds:
        reqStep1.nextUnreadSoftConfirmSessionIds,
      pendingPermissionSessionIds: new Set(),
      externalSoftConfirmTriggerSessionIds: new Set(),
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousIsWindowFocused: true,
    });
    expect(reqStep2.nextUnreadSoftConfirmSessionIds.has(501)).toBe(true);
  });

  it("补锁无前缀 subagent、非 running interactive、同节点换会话、稳态无变化、cancelled 与 issueStatus 回退", () => {
    const baseRun = mkRun(70, "running", 701, "chat", [
      mkNode("chat", 0, {
        nodeType: "interactive",
        status: "running",
        sessionId: 701,
      }),
    ]);
    const idle701 = makeAgentSession({
      sessionId: 701,
      issueId: 70,
      issueStatus: "running",
      sessionKind: "workflow_node",
      status: "running",
      isTurnRunning: false,
      attention: "none",
    });
    const busy701 = { ...idle701, isTurnRunning: true };
    const req701 = { ...idle701, attention: "requested" as const };
    const standaloneSubagent = makeAgentSession({
      sessionId: 799,
      issueId: 70,
      sessionKind: "subagent",
      workflowRunNodeId: null,
      status: "running",
      isTurnRunning: true,
    });

    const prevBusy = new Map<number, WorkflowRunSoftAttentionSnapshot>([
      [
        70,
        {
          runStatus: "running",
          activeNodeId: "chat",
          interactiveSessionId: 701,
          interactiveRunning: true,
          interactiveAttention: "none",
          runningDirectiveIds: new Set(),
        },
      ],
    ]);
    const stayBusy = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { 701: baseRun },
      projectedSessions: [busy701],
      allSessions: [busy701, standaloneSubagent],
      previousSnapshotByRunId: prevBusy,
      currentCompletedSoftTriggerSessionIds: new Set([701]),
      currentSoftUnreadSyntheticIds: new Set(),
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(stayBusy.nextCompletedSoftTriggerSessionIds.has(701)).toBe(true);

    const stayBusyNoTrigger = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { 701: baseRun },
      projectedSessions: [busy701],
      allSessions: [busy701],
      previousSnapshotByRunId: prevBusy,
      currentCompletedSoftTriggerSessionIds: new Set(),
      currentSoftUnreadSyntheticIds: new Set(),
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(stayBusyNoTrigger.nextCompletedSoftTriggerSessionIds.has(701)).toBe(
      false,
    );

    const prevIdle = new Map<number, WorkflowRunSoftAttentionSnapshot>([
      [
        70,
        {
          runStatus: "running",
          activeNodeId: "chat",
          interactiveSessionId: 701,
          interactiveRunning: false,
          interactiveAttention: "none",
          runningDirectiveIds: new Set(),
        },
      ],
    ]);
    const stayIdle = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { 701: baseRun },
      projectedSessions: [idle701],
      allSessions: [idle701],
      previousSnapshotByRunId: prevIdle,
      currentCompletedSoftTriggerSessionIds: new Set(),
      currentSoftUnreadSyntheticIds: new Set(),
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(stayIdle.nextCompletedSoftTriggerSessionIds.has(701)).toBe(false);

    const prevRequested = new Map<number, WorkflowRunSoftAttentionSnapshot>([
      [
        70,
        {
          runStatus: "running",
          activeNodeId: "chat",
          interactiveSessionId: 701,
          interactiveRunning: false,
          interactiveAttention: "requested",
          runningDirectiveIds: new Set(),
        },
      ],
    ]);
    const stayRequested = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { 701: baseRun },
      projectedSessions: [req701],
      allSessions: [req701],
      previousSnapshotByRunId: prevRequested,
      currentCompletedSoftTriggerSessionIds: new Set(),
      currentSoftUnreadSyntheticIds: new Set(),
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(stayRequested.nextCompletedSoftTriggerSessionIds.has(701)).toBe(
      false,
    );

    const swappedRun = mkRun(70, "running", 701, "chat", [
      mkNode("chat", 0, {
        nodeType: "interactive",
        status: "running",
        sessionId: 702,
      }),
    ]);
    const swapped702 = {
      ...idle701,
      sessionId: 702,
      attention: "requested" as const,
    };
    const swappedRes = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { 701: swappedRun },
      projectedSessions: [idle701],
      allSessions: [idle701, swapped702],
      previousSnapshotByRunId: prevBusy,
      currentCompletedSoftTriggerSessionIds: new Set(),
      currentSoftUnreadSyntheticIds: new Set(),
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(swappedRes.nextCompletedSoftTriggerSessionIds.has(701)).toBe(false);

    const succeededInteractiveRun = mkRun(70, "running", 701, "chat", [
      mkNode("chat", 0, {
        nodeType: "interactive",
        status: "succeeded",
        sessionId: 701,
      }),
    ]);
    const nonRunningInteractive = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { 701: succeededInteractiveRun },
      projectedSessions: [idle701],
      allSessions: [idle701],
      previousSnapshotByRunId: prevBusy,
      currentCompletedSoftTriggerSessionIds: new Set(),
      currentSoftUnreadSyntheticIds: new Set(),
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(
      nonRunningInteractive.nextCompletedSoftTriggerSessionIds.has(701),
    ).toBe(false);

    const advanceToCompleted = mkRun(70, "completed", 701, "done", [
      mkNode("chat", 0, {
        nodeType: "interactive",
        status: "succeeded",
        sessionId: 701,
      }),
      mkNode("done", 1, { status: "succeeded", sessionId: 701 }),
    ]);
    const advanceCompleteRes = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { 701: advanceToCompleted },
      projectedSessions: [{ ...idle701, issueStatus: "review" }],
      allSessions: [{ ...idle701, issueStatus: "review" }],
      previousSnapshotByRunId: prevBusy,
      currentCompletedSoftTriggerSessionIds: new Set(),
      currentSoftUnreadSyntheticIds: new Set(),
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(advanceCompleteRes.nextCompletedSoftTriggerSessionIds.has(701)).toBe(
      true,
    );

    const cancelledRes = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: {
        701: mkRun(70, "cancelled", 701, "chat", [
          mkNode("chat", 0, {
            nodeType: "interactive",
            status: "stale",
            sessionId: 701,
          }),
        ]),
      },
      projectedSessions: [idle701],
      allSessions: [idle701],
      previousSnapshotByRunId: prevBusy,
      currentCompletedSoftTriggerSessionIds: new Set([701]),
      currentSoftUnreadSyntheticIds: new Set(),
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(cancelledRes.nextCompletedSoftTriggerSessionIds.has(701)).toBe(
      false,
    );

    const projectedTerminalRes = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { 701: advanceToCompleted },
      projectedSessions: [{ ...idle701, issueStatus: "completed" }],
      allSessions: [{ ...idle701, issueStatus: "review" }],
      previousSnapshotByRunId: prevBusy,
      currentCompletedSoftTriggerSessionIds: new Set(),
      currentSoftUnreadSyntheticIds: new Set(),
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(
      projectedTerminalRes.nextCompletedSoftTriggerSessionIds.has(701),
    ).toBe(false);

    const fallbackTerminalRes = reconcileWorkflowSoftAttentionSnapshot({
      runsByDisplaySessionId: { 701: advanceToCompleted },
      projectedSessions: [],
      allSessions: [{ ...idle701, issueStatus: "completed" }],
      previousSnapshotByRunId: prevBusy,
      currentCompletedSoftTriggerSessionIds: new Set(),
      currentSoftUnreadSyntheticIds: new Set(),
      focusedSessionId: null,
      previousFocusedSessionId: null,
      isWindowFocused: true,
      previousWindowFocused: true,
    });
    expect(
      fallbackTerminalRes.nextCompletedSoftTriggerSessionIds.has(701),
    ).toBe(false);
  });

  it("useWorkflowCompletionAttention 省略 allSessions 时回退 projectedSessions，传入时追踪隐藏成员与 Directive", () => {
    const run = mkRun(60, "running", 601, "chat", [
      mkNode("chat", 0, {
        nodeType: "interactive",
        status: "running",
        sessionId: 601,
      }),
    ]);
    const busy = makeAgentSession({
      sessionId: 601,
      issueId: 60,
      issueStatus: "running",
      sessionKind: "workflow_node",
      status: "running",
      isTurnRunning: true,
    });
    const idle = { ...busy, isTurnRunning: false };

    const { result, rerender } = renderHook(
      (props: Parameters<typeof useWorkflowCompletionAttention>[0]) =>
        useWorkflowCompletionAttention(props),
      {
        initialProps: {
          runsByDisplaySessionId: { 601: run },
          projectedSessions: [busy],
          focusedSessionId: 601,
        },
      },
    );
    expect(result.current.completedSoftTriggerSessionIds.has(601)).toBe(false);

    rerender({
      runsByDisplaySessionId: { 601: run },
      projectedSessions: [idle],
      focusedSessionId: 601,
    });
    expect(result.current.completedSoftTriggerSessionIds.has(601)).toBe(true);

    act(() => {
      result.current.acknowledgeCompleted(601);
    });
    expect(result.current.completedSoftTriggerSessionIds.has(601)).toBe(false);

    const hiddenRun = mkRun(61, "running", 611, "chat", [
      mkNode("chat", 0, {
        nodeType: "interactive",
        status: "running",
        sessionId: 612,
      }),
    ]);
    const anchor = makeAgentSession({
      sessionId: 611,
      issueId: 61,
      issueStatus: "running",
      status: "closed",
    });
    const hiddenBusy = makeAgentSession({
      sessionId: 612,
      issueId: 61,
      issueStatus: "running",
      sessionKind: "workflow_node",
      status: "running",
      isTurnRunning: true,
    });
    const hiddenHook = renderHook(
      (props: Parameters<typeof useWorkflowCompletionAttention>[0]) =>
        useWorkflowCompletionAttention(props),
      {
        initialProps: {
          runsByDisplaySessionId: { 611: hiddenRun },
          projectedSessions: [anchor],
          allSessions: [anchor, hiddenBusy],
          focusedSessionId: null,
        },
      },
    );
    hiddenHook.rerender({
      runsByDisplaySessionId: { 611: hiddenRun },
      projectedSessions: [anchor],
      allSessions: [anchor, { ...hiddenBusy, isTurnRunning: false }],
      focusedSessionId: null,
    });
    expect(
      hiddenHook.result.current.completedSoftTriggerSessionIds.has(611),
    ).toBe(true);
  });
});
