import { describe, expect, it } from "vitest";

import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  collectTuiSessionNotificationIntents,
  createTuiSessionNotificationSnapshotMap,
  type TuiSessionNotificationCopy,
} from "./tui-session-notification-rules";

const TEST_COPY: TuiSessionNotificationCopy = {
  attentionRequestedTitle: (projectName) => `${projectName} needs your input`,
  attentionRequestedBody: (projectName, issueNumber) =>
    issueNumber == null
      ? `${projectName} terminal session needs confirmation.`
      : `${projectName} · #${issueNumber} terminal session needs confirmation.`,
  turnCompletedTitle: (projectName) => `${projectName} session updated`,
  turnCompletedBody: (projectName, issueNumber) =>
    issueNumber == null
      ? `${projectName} terminal session finished a turn.`
      : `${projectName} · #${issueNumber} terminal session finished a turn.`,
};

describe("collectTuiSessionNotificationIntents", () => {
  it("首次快照仅建立基线，不产生任何通知意图", () => {
    const sessions = [
      makeAgentSession({
        sessionId: 10,
        displayMode: "tui",
        status: "running",
        attention: "requested",
        isTurnRunning: false,
      }),
    ];

    const result = collectTuiSessionNotificationIntents({
      copy: TEST_COPY,
      hasInitialized: false,
      previousSnapshots: new Map(),
      resolveProjectName: (s) => s.projectName,
      sessions,
    });

    expect(result.intents).toEqual([]);
    expect(result.nextSnapshots.get(10)).toEqual({
      status: "running",
      attention: "requested",
      isTurnRunning: false,
      edgeSeq: 0,
    });
  });

  it("仅对 displayMode === 'tui' 生效，排除 json 模式会话以防双报", () => {
    const prev = makeAgentSession({
      sessionId: 11,
      displayMode: "json",
      status: "running",
      attention: "none",
      isTurnRunning: true,
    });
    const next = makeAgentSession({
      sessionId: 11,
      displayMode: "json",
      status: "running",
      attention: "requested",
      isTurnRunning: false,
    });

    const result = collectTuiSessionNotificationIntents({
      copy: TEST_COPY,
      hasInitialized: true,
      previousSnapshots: createTuiSessionNotificationSnapshotMap([prev]),
      resolveProjectName: (s) => s.projectName,
      sessions: [next],
    });

    expect(result.intents).toEqual([]);
    expect(result.nextSnapshots.size).toBe(0);
  });

  it("排除 workflow_node 以及带 workflowRunId 的 subagent，但保留独立 subagent", () => {
    const wfNodePrev = makeAgentSession({
      sessionId: 21,
      displayMode: "tui",
      sessionKind: "workflow_node",
      status: "running",
      attention: "none",
      isTurnRunning: true,
    });
    const wfSubPrev = makeAgentSession({
      sessionId: 22,
      displayMode: "tui",
      sessionKind: "subagent",
      workflowRunNodeId: "run:9:plan",
      status: "running",
      attention: "none",
      isTurnRunning: true,
    });
    const standaloneSubPrev = makeAgentSession({
      sessionId: 23,
      displayMode: "tui",
      sessionKind: "subagent",
      workflowRunNodeId: null,
      projectName: "Alpha",
      issueNumber: 7,
      status: "running",
      attention: "none",
      isTurnRunning: true,
    });
    const singleWithWorkflowNodeIdPrev = makeAgentSession({
      sessionId: 24,
      displayMode: "tui",
      sessionKind: "single_execution",
      workflowRunNodeId: "run:9:single",
      projectName: "Gamma",
      issueNumber: null,
      status: "running",
      attention: "none",
      isTurnRunning: true,
    });

    const result = collectTuiSessionNotificationIntents({
      copy: TEST_COPY,
      hasInitialized: true,
      previousSnapshots: createTuiSessionNotificationSnapshotMap([
        wfNodePrev,
        wfSubPrev,
        standaloneSubPrev,
        singleWithWorkflowNodeIdPrev,
      ]),
      resolveProjectName: (s) => s.projectName,
      sessions: [
        { ...wfNodePrev, attention: "requested", isTurnRunning: false },
        { ...wfSubPrev, attention: "requested", isTurnRunning: false },
        { ...standaloneSubPrev, attention: "requested" },
        { ...singleWithWorkflowNodeIdPrev, attention: "requested" },
      ],
    });

    expect(result.intents).toEqual([
      {
        key: "tui-session:23:attention:1",
        level: "urgent",
        title: "Alpha needs your input",
        body: "Alpha · #7 terminal session needs confirmation.",
      },
      {
        key: "tui-session:24:attention:1",
        level: "urgent",
        title: "Gamma needs your input",
        body: "Gamma terminal session needs confirmation.",
      },
    ]);
  });

  it("attention 升至 requested 产出 urgent 意图，回落后再升起使用新去重键", () => {
    const base = makeAgentSession({
      sessionId: 30,
      displayMode: "tui",
      projectName: "RedWhisk",
      issueNumber: null,
      status: "running",
      attention: "none",
      isTurnRunning: true,
    });

    const first = collectTuiSessionNotificationIntents({
      copy: TEST_COPY,
      hasInitialized: true,
      previousSnapshots: createTuiSessionNotificationSnapshotMap([base]),
      resolveProjectName: (s) => s.projectName,
      sessions: [{ ...base, attention: "requested" }],
    });
    expect(first.intents).toEqual([
      {
        key: "tui-session:30:attention:1",
        level: "urgent",
        title: "RedWhisk needs your input",
        body: "RedWhisk terminal session needs confirmation.",
      },
    ]);

    // 停留在 requested 不重复产生意图
    const stayed = collectTuiSessionNotificationIntents({
      copy: TEST_COPY,
      hasInitialized: true,
      previousSnapshots: first.nextSnapshots,
      resolveProjectName: (s) => s.projectName,
      sessions: [{ ...base, attention: "requested" }],
    });
    expect(stayed.intents).toEqual([]);

    // 回落到 none 后再次升至 requested，产生新的 key
    const dropped = collectTuiSessionNotificationIntents({
      copy: TEST_COPY,
      hasInitialized: true,
      previousSnapshots: stayed.nextSnapshots,
      resolveProjectName: (s) => s.projectName,
      sessions: [{ ...base, attention: "none" }],
    });
    expect(dropped.intents).toEqual([]);

    const second = collectTuiSessionNotificationIntents({
      copy: TEST_COPY,
      hasInitialized: true,
      previousSnapshots: dropped.nextSnapshots,
      resolveProjectName: (s) => s.projectName,
      sessions: [{ ...base, attention: "requested" }],
    });
    expect(second.intents).toEqual([
      {
        key: "tui-session:30:attention:2",
        level: "urgent",
        title: "RedWhisk needs your input",
        body: "RedWhisk terminal session needs confirmation.",
      },
    ]);
  });

  it("isTurnRunning 从 true 降至 false 且 status === running 时产出 normal 意图；非 running 状态不产出", () => {
    const running = makeAgentSession({
      sessionId: 40,
      displayMode: "tui",
      projectName: "RedWhisk",
      issueNumber: 12,
      status: "running",
      attention: "none",
      isTurnRunning: true,
    });

    const completed = collectTuiSessionNotificationIntents({
      copy: TEST_COPY,
      hasInitialized: true,
      previousSnapshots: createTuiSessionNotificationSnapshotMap([running]),
      resolveProjectName: (s) => s.projectName,
      sessions: [{ ...running, isTurnRunning: false }],
    });
    expect(completed.intents).toEqual([
      {
        key: "tui-session:40:turn-completed:1",
        level: "normal",
        title: "RedWhisk session updated",
        body: "RedWhisk · #12 terminal session finished a turn.",
      },
    ]);

    // closed / crashed 由 status 通知兜底，不发 TUI turn-completed
    const closedResult = collectTuiSessionNotificationIntents({
      copy: TEST_COPY,
      hasInitialized: true,
      previousSnapshots: createTuiSessionNotificationSnapshotMap([running]),
      resolveProjectName: (s) => s.projectName,
      sessions: [{ ...running, isTurnRunning: false, status: "closed" }],
    });
    expect(closedResult.intents).toEqual([]);

    const crashedResult = collectTuiSessionNotificationIntents({
      copy: TEST_COPY,
      hasInitialized: true,
      previousSnapshots: createTuiSessionNotificationSnapshotMap([running]),
      resolveProjectName: (s) => s.projectName,
      sessions: [{ ...running, isTurnRunning: false, status: "crashed" }],
    });
    expect(crashedResult.intents).toEqual([]);
  });

  it("同一快照同时命中 attention=requested 与 turn 下降沿时合并为单条 urgent 意图", () => {
    const prev = makeAgentSession({
      sessionId: 50,
      displayMode: "tui",
      projectName: "RedWhisk",
      issueNumber: 9,
      status: "running",
      attention: "none",
      isTurnRunning: true,
    });

    const result = collectTuiSessionNotificationIntents({
      copy: TEST_COPY,
      hasInitialized: true,
      previousSnapshots: createTuiSessionNotificationSnapshotMap([prev]),
      resolveProjectName: (s) => s.projectName,
      sessions: [{ ...prev, attention: "requested", isTurnRunning: false }],
    });

    expect(result.intents).toHaveLength(1);
    expect(result.intents[0]).toEqual({
      key: "tui-session:50:attention:1",
      level: "urgent",
      title: "RedWhisk needs your input",
      body: "RedWhisk · #9 terminal session needs confirmation.",
    });
  });

  it("基线建立后新出现的 TUI 会话若直接处于 requested，立即产生 urgent 意图", () => {
    const fresh = makeAgentSession({
      sessionId: 60,
      displayMode: "tui",
      projectName: "Beta",
      issueNumber: null,
      status: "running",
      attention: "requested",
      isTurnRunning: false,
    });

    const result = collectTuiSessionNotificationIntents({
      copy: TEST_COPY,
      hasInitialized: true,
      previousSnapshots: new Map(),
      resolveProjectName: (s) => s.projectName,
      sessions: [fresh],
    });

    expect(result.intents).toEqual([
      {
        key: "tui-session:60:attention:1",
        level: "urgent",
        title: "Beta needs your input",
        body: "Beta terminal session needs confirmation.",
      },
    ]);
  });
});
