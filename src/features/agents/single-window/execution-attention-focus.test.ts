import { describe, expect, it } from "vitest";

import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  reconcileAttentionSnapshot,
  type ExecutionSessionSnapshotState,
} from "./execution-attention";

describe("reconcileAttentionSnapshot 硬阻塞与窗口焦点交互", () => {
  it("已聚焦且窗口聚焦时的新硬阻塞不扫光；失焦时扫光且窗口重新 focus 停扫光保留橘红点，切走切回也保持橘红点", () => {
    const running = makeAgentSession({
      sessionId: 963,
      issueStatus: "running",
      status: "running",
      isTurnRunning: true,
      attention: "none",
    });
    const prevRunning = new Map<number, ExecutionSessionSnapshotState>([
      [
        963,
        {
          category: "running",
          attention: "none",
          externalWaiting: false,
          pendingPermission: false,
          isTurnActivelyRunning: true,
          issueStatus: "running",
        },
      ],
    ]);

    const focusedHard = reconcileAttentionSnapshot({
      sessions: [running],
      previousSnapshot: prevRunning,
      currentUnreadSessionIds: new Set(),
      pendingPermissionSessionIds: new Set([963]),
      focusedSessionId: 963,
      previousFocusedSessionId: 963,
      isWindowFocused: true,
      previousIsWindowFocused: true,
    });
    expect(focusedHard.nextSnapshot.get(963)?.category).toBe("confirm");
    expect(focusedHard.nextUnreadSessionIds.has(963)).toBe(false);

    const blurredHard = reconcileAttentionSnapshot({
      sessions: [running],
      previousSnapshot: prevRunning,
      currentUnreadSessionIds: new Set(),
      pendingPermissionSessionIds: new Set([963]),
      focusedSessionId: 963,
      previousFocusedSessionId: 963,
      isWindowFocused: false,
      previousIsWindowFocused: false,
    });
    expect(blurredHard.nextUnreadSessionIds.has(963)).toBe(true);

    const refocusedHard = reconcileAttentionSnapshot({
      sessions: [running],
      previousSnapshot: blurredHard.nextSnapshot,
      currentUnreadSessionIds: blurredHard.nextUnreadSessionIds,
      pendingPermissionSessionIds: new Set([963]),
      focusedSessionId: 963,
      previousFocusedSessionId: 963,
      isWindowFocused: true,
      previousIsWindowFocused: false,
    });
    expect(refocusedHard.nextSnapshot.get(963)?.category).toBe("confirm");
    expect(refocusedHard.nextUnreadSessionIds.has(963)).toBe(false);

    const switchedBack = reconcileAttentionSnapshot({
      sessions: [running],
      previousSnapshot: blurredHard.nextSnapshot,
      currentUnreadSessionIds: blurredHard.nextUnreadSessionIds,
      pendingPermissionSessionIds: new Set([963]),
      focusedSessionId: 963,
      previousFocusedSessionId: 999,
      isWindowFocused: true,
      previousIsWindowFocused: true,
    });
    expect(switchedBack.nextSnapshot.get(963)?.category).toBe("confirm");
    expect(switchedBack.nextUnreadSessionIds.has(963)).toBe(false);
  });

  it("失焦下切入已有软未读与扫光的会话（isWindowFocused=false 且 previousFocusedSessionId!==id）不清除未读", () => {
    const idleSession = makeAgentSession({
      sessionId: 964,
      issueStatus: "running",
      status: "running",
      isTurnRunning: false,
      attention: "none",
    });
    const prevSnapshot = new Map<number, ExecutionSessionSnapshotState>([
      [
        964,
        {
          category: "confirm",
          attention: "none",
          externalWaiting: false,
          pendingPermission: false,
          isTurnActivelyRunning: false,
          issueStatus: "running",
        },
      ],
    ]);

    const result = reconcileAttentionSnapshot({
      sessions: [idleSession],
      previousSnapshot: prevSnapshot,
      currentUnreadSessionIds: new Set([964]),
      currentUnreadSoftConfirmSessionIds: new Set([964]),
      pendingPermissionSessionIds: new Set(),
      focusedSessionId: 964,
      previousFocusedSessionId: 999,
      isWindowFocused: false,
      previousIsWindowFocused: false,
    });

    expect(result.nextUnreadSoftConfirmSessionIds.has(964)).toBe(true);
    expect(result.nextUnreadSessionIds.has(964)).toBe(true);
  });

  it("持续停留且窗口持续聚焦时，turnEndedToIdle 一律先进入橘红软待确认与扫光", () => {
    const idleSession = makeAgentSession({
      sessionId: 970,
      issueStatus: "running",
      status: "running",
      isTurnRunning: false,
      attention: "none",
    });
    const prevSnapshot = new Map<number, ExecutionSessionSnapshotState>([
      [
        970,
        {
          category: "running",
          attention: "none",
          externalWaiting: false,
          pendingPermission: false,
          isTurnActivelyRunning: true,
          issueStatus: "running",
        },
      ],
    ]);

    const result = reconcileAttentionSnapshot({
      sessions: [idleSession],
      previousSnapshot: prevSnapshot,
      currentUnreadSessionIds: new Set(),
      currentUnreadSoftConfirmSessionIds: new Set(),
      pendingPermissionSessionIds: new Set(),
      focusedSessionId: 970,
      previousFocusedSessionId: 970,
      isWindowFocused: true,
      previousIsWindowFocused: true,
    });

    expect(result.nextUnreadSoftConfirmSessionIds.has(970)).toBe(true);
    expect(result.nextUnreadSessionIds.has(970)).toBe(true);
    expect(result.nextSnapshot.get(970)?.category).toBe("confirm");
  });

  it("持续停留且窗口持续聚焦时，newlyRequestedAttention 一律先进入橘红软待确认与扫光", () => {
    const requestedSession = makeAgentSession({
      sessionId: 971,
      issueStatus: "running",
      status: "running",
      isTurnRunning: false,
      attention: "requested",
    });
    const prevSnapshot = new Map<number, ExecutionSessionSnapshotState>([
      [
        971,
        {
          category: "running",
          attention: "none",
          externalWaiting: false,
          pendingPermission: false,
          isTurnActivelyRunning: false,
          issueStatus: "running",
        },
      ],
    ]);

    const result = reconcileAttentionSnapshot({
      sessions: [requestedSession],
      previousSnapshot: prevSnapshot,
      currentUnreadSessionIds: new Set(),
      currentUnreadSoftConfirmSessionIds: new Set(),
      pendingPermissionSessionIds: new Set(),
      focusedSessionId: 971,
      previousFocusedSessionId: 971,
      isWindowFocused: true,
      previousIsWindowFocused: true,
    });

    expect(result.nextUnreadSoftConfirmSessionIds.has(971)).toBe(true);
    expect(result.nextUnreadSessionIds.has(971)).toBe(true);
    expect(result.nextSnapshot.get(971)?.category).toBe("confirm");
  });

  it("持续停留且窗口持续聚焦时，enteredReviewIdle 一律先进入橘红软待确认与扫光", () => {
    const reviewSession = makeAgentSession({
      sessionId: 972,
      issueStatus: "review",
      status: "closed",
      isTurnRunning: false,
      attention: "none",
    });
    const prevSnapshot = new Map<number, ExecutionSessionSnapshotState>([
      [
        972,
        {
          category: "running",
          attention: "none",
          externalWaiting: false,
          pendingPermission: false,
          isTurnActivelyRunning: false,
          issueStatus: "running",
        },
      ],
    ]);

    const result = reconcileAttentionSnapshot({
      sessions: [reviewSession],
      previousSnapshot: prevSnapshot,
      currentUnreadSessionIds: new Set(),
      currentUnreadSoftConfirmSessionIds: new Set(),
      pendingPermissionSessionIds: new Set(),
      focusedSessionId: 972,
      previousFocusedSessionId: 972,
      isWindowFocused: true,
      previousIsWindowFocused: true,
    });

    expect(result.nextUnreadSoftConfirmSessionIds.has(972)).toBe(true);
    expect(result.nextUnreadSessionIds.has(972)).toBe(true);
    expect(result.nextSnapshot.get(972)?.category).toBe("confirm");
  });

  it("externalSoftTriggered 仅在边沿触发一次，显式已读后即使集合仍保留 ID 也不回弹", () => {
    const idleSession = makeAgentSession({
      sessionId: 973,
      issueStatus: "running",
      status: "running",
      isTurnRunning: false,
      attention: "none",
    });
    const prevSnapshot = new Map<number, ExecutionSessionSnapshotState>([
      [
        973,
        {
          category: "running",
          attention: "none",
          externalWaiting: false,
          pendingPermission: false,
          isTurnActivelyRunning: false,
          issueStatus: "running",
          externalSoftTriggered: false,
        },
      ],
    ]);

    const first = reconcileAttentionSnapshot({
      sessions: [idleSession],
      previousSnapshot: prevSnapshot,
      currentUnreadSessionIds: new Set(),
      currentUnreadSoftConfirmSessionIds: new Set(),
      pendingPermissionSessionIds: new Set(),
      externalSoftConfirmTriggerSessionIds: new Set([973]),
      focusedSessionId: 973,
      previousFocusedSessionId: 973,
      isWindowFocused: true,
      previousIsWindowFocused: true,
    });

    expect(first.nextSnapshot.get(973)?.externalSoftTriggered).toBe(true);
    expect(first.nextUnreadSoftConfirmSessionIds.has(973)).toBe(true);
    expect(first.nextUnreadSessionIds.has(973)).toBe(true);

    // 显式已读后，externalSoftConfirmTriggerSessionIds 仍包含 973，不应再次触发
    const afterRead = reconcileAttentionSnapshot({
      sessions: [idleSession],
      previousSnapshot: first.nextSnapshot,
      currentUnreadSessionIds: new Set(),
      currentUnreadSoftConfirmSessionIds: new Set(),
      pendingPermissionSessionIds: new Set(),
      externalSoftConfirmTriggerSessionIds: new Set([973]),
      focusedSessionId: 973,
      previousFocusedSessionId: 973,
      isWindowFocused: true,
      previousIsWindowFocused: true,
    });

    expect(afterRead.nextUnreadSoftConfirmSessionIds.has(973)).toBe(false);
    expect(afterRead.nextUnreadSessionIds.has(973)).toBe(false);
    expect(afterRead.nextSnapshot.get(973)?.externalSoftTriggered).toBe(true);

    // 当外部触发集移除后再重新加入时，可再次触发边沿
    const cleared = reconcileAttentionSnapshot({
      sessions: [idleSession],
      previousSnapshot: afterRead.nextSnapshot,
      currentUnreadSessionIds: new Set(),
      currentUnreadSoftConfirmSessionIds: new Set(),
      pendingPermissionSessionIds: new Set(),
      externalSoftConfirmTriggerSessionIds: new Set(),
      focusedSessionId: 973,
      previousFocusedSessionId: 973,
      isWindowFocused: true,
      previousIsWindowFocused: true,
    });
    expect(cleared.nextSnapshot.get(973)?.externalSoftTriggered).toBe(false);

    const reTriggered = reconcileAttentionSnapshot({
      sessions: [idleSession],
      previousSnapshot: cleared.nextSnapshot,
      currentUnreadSessionIds: new Set(),
      currentUnreadSoftConfirmSessionIds: new Set(),
      pendingPermissionSessionIds: new Set(),
      externalSoftConfirmTriggerSessionIds: new Set([973]),
      focusedSessionId: 973,
      previousFocusedSessionId: 973,
      isWindowFocused: true,
      previousIsWindowFocused: true,
    });
    expect(reTriggered.nextUnreadSoftConfirmSessionIds.has(973)).toBe(true);
    expect(reTriggered.nextUnreadSessionIds.has(973)).toBe(true);
  });

  it("窗口失焦状态下切入新软待确认不清除；从失焦回到聚焦时立即清除软待确认与扫光", () => {
    const idleSession = makeAgentSession({
      sessionId: 974,
      issueStatus: "running",
      status: "running",
      isTurnRunning: false,
      attention: "none",
    });
    const prevSnapshot = new Map<number, ExecutionSessionSnapshotState>([
      [
        974,
        {
          category: "confirm",
          attention: "none",
          externalWaiting: false,
          pendingPermission: false,
          isTurnActivelyRunning: false,
          issueStatus: "running",
        },
      ],
    ]);

    const refocused = reconcileAttentionSnapshot({
      sessions: [idleSession],
      previousSnapshot: prevSnapshot,
      currentUnreadSessionIds: new Set([974]),
      currentUnreadSoftConfirmSessionIds: new Set([974]),
      pendingPermissionSessionIds: new Set(),
      focusedSessionId: 974,
      previousFocusedSessionId: 974,
      isWindowFocused: true,
      previousIsWindowFocused: false,
    });

    expect(refocused.nextUnreadSoftConfirmSessionIds.has(974)).toBe(false);
    expect(refocused.nextUnreadSessionIds.has(974)).toBe(false);
    expect(refocused.nextSnapshot.get(974)?.category).toBe("running");
  });

  it("同帧窗口从失焦回到聚焦并发生软跃迁时，clearedByFocus 优先清除不亮橘红", () => {
    const idleSession = makeAgentSession({
      sessionId: 975,
      issueStatus: "running",
      status: "running",
      isTurnRunning: false,
      attention: "none",
    });
    const prevSnapshot = new Map<number, ExecutionSessionSnapshotState>([
      [
        975,
        {
          category: "running",
          attention: "none",
          externalWaiting: false,
          pendingPermission: false,
          isTurnActivelyRunning: true,
          issueStatus: "running",
        },
      ],
    ]);

    const result = reconcileAttentionSnapshot({
      sessions: [idleSession],
      previousSnapshot: prevSnapshot,
      currentUnreadSessionIds: new Set(),
      currentUnreadSoftConfirmSessionIds: new Set(),
      pendingPermissionSessionIds: new Set(),
      focusedSessionId: 975,
      previousFocusedSessionId: 975,
      isWindowFocused: true,
      previousIsWindowFocused: false,
    });

    expect(result.nextUnreadSoftConfirmSessionIds.has(975)).toBe(false);
    expect(result.nextUnreadSessionIds.has(975)).toBe(false);
    expect(result.nextSnapshot.get(975)?.category).toBe("running");
  });

  it("省略 previousFocusedSessionId 时保持兼容：聚焦即清除", () => {
    const idleSession = makeAgentSession({
      sessionId: 976,
      issueStatus: "running",
      status: "running",
      isTurnRunning: false,
      attention: "none",
    });
    const prevSnapshot = new Map<number, ExecutionSessionSnapshotState>([
      [
        976,
        {
          category: "confirm",
          attention: "none",
          externalWaiting: false,
          pendingPermission: false,
          isTurnActivelyRunning: false,
          issueStatus: "running",
        },
      ],
    ]);

    const result = reconcileAttentionSnapshot({
      sessions: [idleSession],
      previousSnapshot: prevSnapshot,
      currentUnreadSessionIds: new Set([976]),
      currentUnreadSoftConfirmSessionIds: new Set([976]),
      pendingPermissionSessionIds: new Set(),
      focusedSessionId: 976,
      isWindowFocused: true,
    });

    expect(result.nextUnreadSoftConfirmSessionIds.has(976)).toBe(false);
    expect(result.nextUnreadSessionIds.has(976)).toBe(false);
  });

  it("首次出现会话且无 previousSnapshot，同时传入 externalSoftConfirmTriggerSessionIds 时触发一次", () => {
    const idleSession = makeAgentSession({
      sessionId: 977,
      issueStatus: "running",
      status: "running",
      isTurnRunning: false,
      attention: "none",
    });

    const result = reconcileAttentionSnapshot({
      sessions: [idleSession],
      previousSnapshot: new Map(),
      currentUnreadSessionIds: new Set(),
      currentUnreadSoftConfirmSessionIds: new Set(),
      pendingPermissionSessionIds: new Set(),
      externalSoftConfirmTriggerSessionIds: new Set([977]),
      focusedSessionId: 977,
      previousFocusedSessionId: 977,
      isWindowFocused: true,
      previousIsWindowFocused: true,
    });

    expect(result.nextSnapshot.get(977)?.externalSoftTriggered).toBe(true);
    expect(result.nextUnreadSoftConfirmSessionIds.has(977)).toBe(true);
    expect(result.nextUnreadSessionIds.has(977)).toBe(true);
  });
});
