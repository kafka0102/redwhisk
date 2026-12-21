import { renderHook, act } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type {
  WorkflowRunDetail,
  WorkflowRunRecord,
  WorkflowRunStatus,
} from "../../../shared/commands/workflow-run-commands";
import { readDocumentHasFocus } from "../../../shared/window/use-document-focus";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { useWorkflowCompletionAttention } from "./use-workflow-completion-attention";

function makeRunDetail(
  id: number,
  status: WorkflowRunStatus,
  anchorSessionId: number | null,
): WorkflowRunDetail {
  return {
    run: {
      id,
      projectId: 1,
      issueId: id,
      workflowNameSnapshot: `Run ${id}`,
      teamNameSnapshot: "Team",
      snapshot: { execution: { members: [] } },
      status,
      activeNodeId: null,
      anchorSessionId,
      workspaceMode: "worktree",
      workspacePath: "/tmp/wt",
      targetBranch: "main",
      startedAt: 1,
      finishedAt: status === "completed" ? 2 : null,
      updatedAt: 2,
    } as unknown as WorkflowRunRecord,
    nodes: [],
  };
}

describe("useWorkflowCompletionAttention", () => {
  it("readDocumentHasFocus 覆盖默认 document、失焦对象与空值回退 true", () => {
    expect(readDocumentHasFocus()).toBe(true);
    expect(readDocumentHasFocus({ hasFocus: () => false })).toBe(false);
    expect(readDocumentHasFocus(null)).toBe(true);
  });

  it("projectedSessions 缺项时 ?? null 仍触发完成提醒，终态 Issue 不触发，移除 Run 清理前态", () => {
    const initialRuns: Record<number, WorkflowRunDetail> = {
      101: makeRunDetail(10, "running", 101),
      201: makeRunDetail(20, "running", 201),
      [-30]: makeRunDetail(30, "running", null),
    };
    const { result, rerender } = renderHook(
      (props: Parameters<typeof useWorkflowCompletionAttention>[0]) =>
        useWorkflowCompletionAttention(props),
      {
        initialProps: {
          runsByDisplaySessionId: initialRuns,
          projectedSessions: [
            makeAgentSession({
              sessionId: 201,
              issueId: 20,
              issueStatus: "completed",
            }),
          ],
          focusedSessionId: null,
        },
      },
    );

    // 101 无 peer 会话（issueStatus ?? null）跃迁 completed -> 触发提醒
    // 201 issueStatus="completed"（终态）跃迁 completed -> 不触发
    // -30 从 runsByDisplaySessionId 移除 -> 清理 prevStatusByRunIdRef
    rerender({
      runsByDisplaySessionId: {
        101: makeRunDetail(10, "completed", 101),
        201: makeRunDetail(20, "completed", 201),
      },
      projectedSessions: [
        makeAgentSession({
          sessionId: 201,
          issueId: 20,
          issueStatus: "completed",
        }),
      ],
      focusedSessionId: null,
    });

    expect(result.current.completedSoftTriggerSessionIds.has(101)).toBe(true);
    expect(result.current.completedSoftTriggerSessionIds.has(201)).toBe(false);

    // -30 被移除后以 completed 重现不应误触发跃迁边沿
    rerender({
      runsByDisplaySessionId: {
        101: makeRunDetail(10, "completed", 101),
        [-30]: makeRunDetail(30, "completed", null),
      },
      projectedSessions: [],
      focusedSessionId: null,
    });
    expect(result.current.softUnreadSyntheticIds.has(-30)).toBe(false);

    // acknowledgeCompleted 清除 101
    act(() => {
      result.current.acknowledgeCompleted(101);
    });
    expect(result.current.completedSoftTriggerSessionIds.has(101)).toBe(false);

    // 重开 running 后二次 completed 再次触发
    rerender({
      runsByDisplaySessionId: {
        101: makeRunDetail(10, "running", 101),
      },
      projectedSessions: [],
      focusedSessionId: null,
    });
    rerender({
      runsByDisplaySessionId: {
        101: makeRunDetail(10, "completed", 101),
      },
      projectedSessions: [],
      focusedSessionId: null,
    });
    expect(result.current.completedSoftTriggerSessionIds.has(101)).toBe(true);
  });

  it("waiting_approval 与 failed 跃迁 completed 各自触发，cancelled 终态 Issue 不触发", () => {
    const { result, rerender } = renderHook(
      (props: Parameters<typeof useWorkflowCompletionAttention>[0]) =>
        useWorkflowCompletionAttention(props),
      {
        initialProps: {
          runsByDisplaySessionId: {
            301: makeRunDetail(31, "waiting_approval", 301),
            302: makeRunDetail(32, "failed", 302),
            303: makeRunDetail(33, "running", 303),
          },
          projectedSessions: [
            makeAgentSession({
              sessionId: 303,
              issueId: 33,
              issueStatus: "cancelled",
            }),
          ],
          focusedSessionId: null,
        },
      },
    );

    rerender({
      runsByDisplaySessionId: {
        301: makeRunDetail(31, "completed", 301),
        302: makeRunDetail(32, "completed", 302),
        303: makeRunDetail(33, "completed", 303),
      },
      projectedSessions: [
        makeAgentSession({
          sessionId: 303,
          issueId: 33,
          issueStatus: "cancelled",
        }),
      ],
      focusedSessionId: null,
    });

    expect(
      [...result.current.completedSoftTriggerSessionIds].sort((a, b) => a - b),
    ).toEqual([301, 302]);
    expect(result.current.completedSoftTriggerSessionIds.has(303)).toBe(false);
  });

  it("聚焦态窗口聚焦不触发，失焦触发后重新 focus 保留未读，切走切回通过 toRemove 清除", () => {
    const { result, rerender } = renderHook(
      (props: Parameters<typeof useWorkflowCompletionAttention>[0]) =>
        useWorkflowCompletionAttention(props),
      {
        initialProps: {
          runsByDisplaySessionId: {
            401: makeRunDetail(41, "running", 401),
          },
          projectedSessions: [],
          focusedSessionId: 401,
        },
      },
    );

    // 窗口聚焦且已选中 401 -> 完成不触发
    rerender({
      runsByDisplaySessionId: {
        401: makeRunDetail(41, "completed", 401),
      },
      projectedSessions: [],
      focusedSessionId: 401,
    });
    expect(result.current.completedSoftTriggerSessionIds.has(401)).toBe(false);

    // 重开 running，窗口失焦后再完成 -> 触发
    rerender({
      runsByDisplaySessionId: {
        401: makeRunDetail(41, "running", 401),
      },
      projectedSessions: [],
      focusedSessionId: 401,
    });
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    rerender({
      runsByDisplaySessionId: {
        401: makeRunDetail(41, "completed", 401),
      },
      projectedSessions: [],
      focusedSessionId: 401,
    });
    expect(result.current.completedSoftTriggerSessionIds.has(401)).toBe(true);

    // 窗口重新 focus 但未切换会话 -> 保留未读
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(result.current.completedSoftTriggerSessionIds.has(401)).toBe(true);

    // 切走再切回 -> 触发 toRemoveReal 清除
    rerender({
      runsByDisplaySessionId: {
        401: makeRunDetail(41, "completed", 401),
      },
      projectedSessions: [],
      focusedSessionId: 999,
    });
    expect(result.current.completedSoftTriggerSessionIds.has(401)).toBe(true);
    rerender({
      runsByDisplaySessionId: {
        401: makeRunDetail(41, "completed", 401),
      },
      projectedSessions: [],
      focusedSessionId: 401,
    });
    expect(result.current.completedSoftTriggerSessionIds.has(401)).toBe(false);
  });

  it("无变化时 Set 引用稳定，且同尺寸异元素 Set（{101} vs {202}）正确替换", () => {
    const completed101 = { 101: makeRunDetail(11, "completed", 101) };
    const { result, rerender } = renderHook(
      (props: Parameters<typeof useWorkflowCompletionAttention>[0]) =>
        useWorkflowCompletionAttention(props),
      {
        initialProps: {
          runsByDisplaySessionId: {
            101: makeRunDetail(11, "running", 101),
          } as Record<number, WorkflowRunDetail>,
          projectedSessions: [],
          focusedSessionId: null,
        },
      },
    );

    rerender({
      runsByDisplaySessionId: completed101,
      projectedSessions: [],
      focusedSessionId: null,
    });
    const firstRealRef = result.current.completedSoftTriggerSessionIds;
    const firstSyntheticRef = result.current.softUnreadSyntheticIds;
    expect([...firstRealRef]).toEqual([101]);

    // 相同内容重复渲染 -> 引用保持不变
    rerender({
      runsByDisplaySessionId: { 101: makeRunDetail(11, "completed", 101) },
      projectedSessions: [],
      focusedSessionId: null,
    });
    expect(result.current.completedSoftTriggerSessionIds).toBe(firstRealRef);
    expect(result.current.softUnreadSyntheticIds).toBe(firstSyntheticRef);

    // 先引入 running 202，再将 101 退出并让 202 completed -> 同尺寸 {101} 变为 {202}
    rerender({
      runsByDisplaySessionId: {
        101: makeRunDetail(11, "completed", 101),
        202: makeRunDetail(22, "running", 202),
      },
      projectedSessions: [],
      focusedSessionId: null,
    });
    rerender({
      runsByDisplaySessionId: {
        202: makeRunDetail(22, "completed", 202),
      },
      projectedSessions: [],
      focusedSessionId: null,
    });
    expect([...result.current.completedSoftTriggerSessionIds]).toEqual([202]);
    expect(result.current.completedSoftTriggerSessionIds).not.toBe(
      firstRealRef,
    );
  });

  it("负数合成卡 -run.id 进入 softUnreadSyntheticIds，失焦/focus 保持，切回与 acknowledgeCompleted 独立清除", () => {
    const { result, rerender } = renderHook(
      (props: Parameters<typeof useWorkflowCompletionAttention>[0]) =>
        useWorkflowCompletionAttention(props),
      {
        initialProps: {
          runsByDisplaySessionId: {
            [-50]: makeRunDetail(50, "running", null),
            [-51]: makeRunDetail(51, "running", null),
          },
          projectedSessions: [],
          focusedSessionId: -50 as number | null,
        },
      },
    );

    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    rerender({
      runsByDisplaySessionId: {
        [-50]: makeRunDetail(50, "completed", null),
        [-51]: makeRunDetail(51, "completed", null),
      },
      projectedSessions: [],
      focusedSessionId: -50,
    });
    expect(
      [...result.current.softUnreadSyntheticIds].sort((a, b) => a - b),
    ).toEqual([-51, -50]);

    // 重新 focus 不清除 -50
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(result.current.softUnreadSyntheticIds.has(-50)).toBe(true);

    // acknowledgeCompleted 不存在的 ID 安全空操作
    const beforeNoop = result.current.softUnreadSyntheticIds;
    act(() => {
      result.current.acknowledgeCompleted(-999);
    });
    expect(result.current.softUnreadSyntheticIds).toBe(beforeNoop);

    // acknowledgeCompleted(-51) 仅清除 -51
    act(() => {
      result.current.acknowledgeCompleted(-51);
    });
    expect([...result.current.softUnreadSyntheticIds]).toEqual([-50]);

    // 切走再切回 -50 触发 toRemoveSynthetic 清除
    rerender({
      runsByDisplaySessionId: {
        [-50]: makeRunDetail(50, "completed", null),
        [-51]: makeRunDetail(51, "completed", null),
      },
      projectedSessions: [],
      focusedSessionId: null,
    });
    rerender({
      runsByDisplaySessionId: {
        [-50]: makeRunDetail(50, "completed", null),
        [-51]: makeRunDetail(51, "completed", null),
      },
      projectedSessions: [],
      focusedSessionId: -50,
    });
    expect([...result.current.softUnreadSyntheticIds]).toEqual([]);
  });

  it("失焦下切入已完成 Run 会话（isWindowFocused=false 且 prevFocusedId!==displayId）不清除未读，聚焦后再切换才清除", () => {
    const runningRuns: Record<number, WorkflowRunDetail> = {
      101: makeRunDetail(11, "running", 101),
      [-51]: makeRunDetail(51, "running", null),
    };
    const completedRuns: Record<number, WorkflowRunDetail> = {
      101: makeRunDetail(11, "completed", 101),
      [-51]: makeRunDetail(51, "completed", null),
    };
    const { result, rerender } = renderHook(
      (props: Parameters<typeof useWorkflowCompletionAttention>[0]) =>
        useWorkflowCompletionAttention(props),
      {
        initialProps: {
          runsByDisplaySessionId: runningRuns,
          projectedSessions: [],
          focusedSessionId: null as number | null,
        },
      },
    );

    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    rerender({
      runsByDisplaySessionId: completedRuns,
      projectedSessions: [],
      focusedSessionId: null,
    });
    expect(result.current.completedSoftTriggerSessionIds.has(101)).toBe(true);
    expect(result.current.softUnreadSyntheticIds.has(-51)).toBe(true);

    // 保持窗口失焦，切入实会话 101（prevFocusedId=null !== 101, isWindowFocused=false）
    rerender({
      runsByDisplaySessionId: completedRuns,
      projectedSessions: [],
      focusedSessionId: 101,
    });
    expect(result.current.completedSoftTriggerSessionIds.has(101)).toBe(true);
    expect(result.current.softUnreadSyntheticIds.has(-51)).toBe(true);

    // 保持窗口失焦，切入合成卡 -51（prevFocusedId=101 !== -51, isWindowFocused=false）
    rerender({
      runsByDisplaySessionId: completedRuns,
      projectedSessions: [],
      focusedSessionId: -51,
    });
    expect(result.current.completedSoftTriggerSessionIds.has(101)).toBe(true);
    expect(result.current.softUnreadSyntheticIds.has(-51)).toBe(true);

    // 派发 focus 但不切卡（prevFocusedId=-51），两者均仍保留
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(result.current.completedSoftTriggerSessionIds.has(101)).toBe(true);
    expect(result.current.softUnreadSyntheticIds.has(-51)).toBe(true);

    // 聚焦下切至 101 清除 101，再切回 -51 清除 -51
    rerender({
      runsByDisplaySessionId: completedRuns,
      projectedSessions: [],
      focusedSessionId: 101,
    });
    expect(result.current.completedSoftTriggerSessionIds.has(101)).toBe(false);
    expect(result.current.softUnreadSyntheticIds.has(-51)).toBe(true);

    rerender({
      runsByDisplaySessionId: completedRuns,
      projectedSessions: [],
      focusedSessionId: -51,
    });
    expect(result.current.softUnreadSyntheticIds.has(-51)).toBe(false);
  });
});
