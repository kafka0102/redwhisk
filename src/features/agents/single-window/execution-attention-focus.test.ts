import { describe, expect, it } from "vitest";

import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  reconcileAttentionSnapshot,
  type ExecutionSessionSnapshotState,
} from "./execution-attention";

describe("reconcileAttentionSnapshot 硬阻塞与窗口焦点交互", () => {
  it("已聚焦且窗口聚焦时的新硬阻塞不扫光；失焦时扫光且窗口重新 focus 保留，切走切回清零", () => {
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
    });
    expect(refocusedHard.nextUnreadSessionIds.has(963)).toBe(true);

    const switchedBack = reconcileAttentionSnapshot({
      sessions: [running],
      previousSnapshot: refocusedHard.nextSnapshot,
      currentUnreadSessionIds: refocusedHard.nextUnreadSessionIds,
      pendingPermissionSessionIds: new Set([963]),
      focusedSessionId: 963,
      previousFocusedSessionId: 999,
      isWindowFocused: true,
    });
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
    });

    expect(result.nextUnreadSoftConfirmSessionIds.has(964)).toBe(true);
    expect(result.nextUnreadSessionIds.has(964)).toBe(true);
  });
});
