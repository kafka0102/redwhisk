import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  WORKFLOW_PROGRESS_EVENT,
  listWorkflowRunEvents,
  type WorkflowProgressEvent,
  type WorkflowRunEventRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { useTeamCollabEvents } from "./use-team-collab-events";

const listeners = new Map<string, (event: { payload: unknown }) => void>();

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, cb: (event: { payload: unknown }) => void) => {
    listeners.set(name, cb);
    return Promise.resolve(() => {
      if (listeners.get(name) === cb) listeners.delete(name);
    });
  }),
}));

vi.mock("../../../../shared/commands/workflow-run-commands", async (orig) => {
  const actual =
    await orig<
      typeof import("../../../../shared/commands/workflow-run-commands")
    >();
  return {
    ...actual,
    listWorkflowRunEvents: vi.fn(),
  };
});

const listWorkflowRunEventsMock = vi.mocked(listWorkflowRunEvents);

function makeEvt(
  overrides: Partial<WorkflowRunEventRecord> = {},
): WorkflowRunEventRecord {
  return {
    seq: 1,
    runId: 10,
    issueId: 42,
    projectId: 1,
    nodeId: "n1",
    eventType: "node_started",
    attempt: 1,
    reworkCount: 0,
    payload: {},
    createdAt: 1000,
    ...overrides,
  };
}

function emitProgress(payload: WorkflowProgressEvent): void {
  listeners.get(WORKFLOW_PROGRESS_EVENT)?.({ payload });
}

describe("useTeamCollabEvents", () => {
  beforeEach(() => {
    listeners.clear();
    listWorkflowRunEventsMock.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("水合 listWorkflowRunEvents，过滤项目与 runId 并按 seq 去重升序合并 WORKFLOW_PROGRESS_EVENT", async () => {
    listWorkflowRunEventsMock.mockResolvedValueOnce({
      events: [
        makeEvt({ seq: 2, runId: 10, projectId: 1 }),
        makeEvt({ seq: 1, runId: 10, projectId: 1 }),
      ],
    });

    const { result } = renderHook(() =>
      useTeamCollabEvents({ projectId: 1, runId: 10 }),
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.events.map((e) => e.seq)).toEqual([1, 2]);
    });

    act(() => {
      emitProgress(makeEvt({ seq: 2, runId: 10, projectId: 1 }));
      emitProgress(makeEvt({ seq: 3, runId: 10, projectId: 2 }));
      emitProgress(makeEvt({ seq: 4, runId: 99, projectId: 1 }));
      emitProgress(makeEvt({ seq: 5, runId: 10, projectId: 1 }));
    });

    expect(result.current.events.map((e) => e.seq)).toEqual([1, 2, 5]);
  });

  it("runId A -> B -> A 切换与 runId = null 时立即复位状态并使 B 挂起请求的旧响应失效", async () => {
    let resolveB!: (value: { events: WorkflowRunEventRecord[] }) => void;
    const pendingB = new Promise<{ events: WorkflowRunEventRecord[] }>(
      (resolve) => {
        resolveB = resolve;
      },
    );

    listWorkflowRunEventsMock
      .mockResolvedValueOnce({
        events: [makeEvt({ seq: 1, runId: 10, projectId: 1 })],
      })
      .mockReturnValueOnce(pendingB)
      .mockResolvedValueOnce({
        events: [makeEvt({ seq: 10, runId: 10, projectId: 1 })],
      });

    const { result, rerender } = renderHook(
      ({
        projectId,
        runId,
      }: {
        projectId: number | null;
        runId: number | null;
      }) => useTeamCollabEvents({ projectId, runId }),
      { initialProps: { projectId: 1, runId: 10 as number | null } },
    );

    await waitFor(() => {
      expect(result.current.events.map((e) => e.seq)).toEqual([1]);
    });

    act(() => {
      result.current.addPendingSteer({
        clientId: "c-a",
        nodeId: "n1",
        attempt: 1,
        message: "A 消息",
        targetMemberName: "Coder",
      });
    });
    expect(result.current.pendingSteers).toHaveLength(1);

    rerender({ projectId: 1, runId: 20 });
    expect(result.current.events).toEqual([]);
    expect(result.current.pendingSteers).toEqual([]);
    expect(result.current.isLoading).toBe(true);

    rerender({ projectId: 1, runId: 10 });
    await waitFor(() => {
      expect(result.current.events.map((e) => e.seq)).toEqual([10]);
    });

    await act(async () => {
      resolveB({ events: [makeEvt({ seq: 999, runId: 20, projectId: 1 })] });
      await Promise.resolve();
    });
    expect(result.current.events.map((e) => e.seq)).toEqual([10]);

    rerender({ projectId: 1, runId: null });
    expect(result.current.events).toEqual([]);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.errorMessage).toBeNull();
  });

  it("乐观 steer 管理：WORKFLOW_PROGRESS_EVENT 与 mergeConfirmedEvent 交接去重、失败标记、手动移除与加载失败重试", async () => {
    listWorkflowRunEventsMock
      .mockRejectedValueOnce(new Error("db busy"))
      .mockResolvedValueOnce({ events: [] });

    const { result } = renderHook(() =>
      useTeamCollabEvents({ projectId: null, runId: 10 }),
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.errorMessage).toBe("db busy");
    });

    act(() => {
      result.current.reloadEvents();
    });
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.errorMessage).toBeNull();
    });

    act(() => {
      result.current.addPendingSteer({
        clientId: "c1",
        nodeId: "n1",
        attempt: 1,
        message: "同一条插话",
        targetMemberName: "Coder",
        createdAt: 100,
      });
      result.current.addPendingSteer({
        clientId: "c2",
        nodeId: "n1",
        attempt: 1,
        message: "同一条插话",
        targetMemberName: "Coder",
        createdAt: 200,
      });
      result.current.addPendingSteer({
        clientId: "c3",
        nodeId: "n1",
        attempt: 1,
        message: "要失败的插话",
        targetMemberName: "Coder",
      });
    });
    expect(result.current.pendingSteers).toHaveLength(3);

    act(() => {
      emitProgress(
        makeEvt({
          seq: 11,
          runId: 10,
          projectId: 7,
          nodeId: "n1",
          eventType: "user_steer",
          attempt: 1,
          payload: { message: "同一条插话", deliveredAt: 150 },
        }),
      );
    });

    expect(result.current.pendingSteers.map((p) => p.clientId)).toEqual([
      "c2",
      "c3",
    ]);

    act(() => {
      result.current.mergeConfirmedEvent(
        makeEvt({
          seq: 12,
          runId: 10,
          projectId: 7,
          nodeId: "n1",
          eventType: "user_steer",
          attempt: 1,
          payload: { message: "同一条插话", deliveredAt: 250 },
        }),
        "c2",
      );
    });
    expect(result.current.pendingSteers.map((p) => p.clientId)).toEqual(["c3"]);
    expect(result.current.events.map((e) => e.seq)).toEqual([11, 12]);

    act(() => {
      result.current.markPendingSteerFailed("c3", "发送失败");
    });
    expect(result.current.pendingSteers[0]).toMatchObject({
      clientId: "c3",
      status: "failed",
      errorMessage: "发送失败",
    });

    act(() => {
      result.current.removePendingSteer("c3");
    });
    expect(result.current.pendingSteers).toEqual([]);
  });

  it("覆盖非 Error 异常、null payload user_steer、nodeId=null 与 runId=null/不匹配守卫分支", async () => {
    let rejectSlow!: (reason?: unknown) => void;
    listWorkflowRunEventsMock
      .mockRejectedValueOnce("string error")
      .mockReturnValueOnce(
        new Promise((_, reject) => {
          rejectSlow = reject;
        }),
      );

    const { result, rerender } = renderHook(
      ({ runId }: { runId: number | null }) =>
        useTeamCollabEvents({ projectId: 1, runId }),
      { initialProps: { runId: 10 as number | null } },
    );

    await waitFor(() => {
      expect(result.current.errorMessage).toBe("string error");
    });

    rerender({ runId: 20 });
    rerender({ runId: null });

    await act(async () => {
      rejectSlow(new Error("late failure"));
      await Promise.resolve();
    });
    expect(result.current.errorMessage).toBeNull();

    act(() => {
      result.current.addPendingSteer({
        clientId: "ignored",
        nodeId: "n1",
        attempt: 1,
        message: "no run",
        targetMemberName: "Coder",
      });
      result.current.mergeConfirmedEvent(makeEvt({ seq: 50, runId: 20 }));
    });
    expect(result.current.pendingSteers).toEqual([]);
    expect(result.current.events).toEqual([]);

    listWorkflowRunEventsMock.mockResolvedValueOnce({ events: [] });
    rerender({ runId: 30 });
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    act(() => {
      emitProgress(
        makeEvt({
          seq: 1,
          runId: 30,
          projectId: 1,
          nodeId: "n1",
          eventType: "user_steer",
          payload: null,
        }),
      );
      result.current.addPendingSteer({
        clientId: "k1",
        nodeId: "n1",
        attempt: 1,
        message: "另一条",
        targetMemberName: "Coder",
      });
      result.current.addPendingSteer({
        clientId: "k2",
        nodeId: "n1",
        attempt: 1,
        message: "目标",
        targetMemberName: "Coder",
      });
      emitProgress(
        makeEvt({
          seq: 2,
          runId: 30,
          projectId: 1,
          nodeId: null,
          eventType: "user_steer",
          payload: { message: "目标" },
        }),
      );
      emitProgress(
        makeEvt({
          seq: 3,
          runId: 30,
          projectId: 1,
          nodeId: "n1",
          eventType: "user_steer",
          payload: { message: 123 },
        }),
      );
      emitProgress(
        makeEvt({
          seq: 5,
          runId: 30,
          projectId: 1,
          nodeId: "n1",
          eventType: "user_steer",
          payload: null,
        }),
      );
      result.current.markPendingSteerFailed("k1", "err1");
      result.current.mergeConfirmedEvent(
        makeEvt({ seq: 4, runId: 99, projectId: 1 }),
        "k2",
      );
    });

    expect(result.current.pendingSteers).toHaveLength(2);
    expect(result.current.pendingSteers[0].status).toBe("failed");
    expect(result.current.pendingSteers[1].status).toBe("delivering");
  });

  it("同文案双条 pending 并存时：传 matchedClientId 精确移除目标条，省略时回落 FIFO 移除首条", async () => {
    listWorkflowRunEventsMock.mockResolvedValue({ events: [] });

    const { result: matchedHook } = renderHook(() =>
      useTeamCollabEvents({ projectId: 1, runId: 10 }),
    );
    await waitFor(() => {
      expect(matchedHook.current.isLoading).toBe(false);
    });

    act(() => {
      matchedHook.current.addPendingSteer({
        clientId: "c1",
        nodeId: "n1",
        attempt: 1,
        message: "重复插话",
        targetMemberName: "Coder",
        createdAt: 100,
      });
      matchedHook.current.addPendingSteer({
        clientId: "c2",
        nodeId: "n1",
        attempt: 1,
        message: "重复插话",
        targetMemberName: "Coder",
        createdAt: 200,
      });
    });
    expect(
      matchedHook.current.pendingSteers.map((item) => item.clientId),
    ).toEqual(["c1", "c2"]);

    act(() => {
      matchedHook.current.mergeConfirmedEvent(
        makeEvt({
          seq: 21,
          runId: 10,
          projectId: 1,
          nodeId: "n1",
          eventType: "user_steer",
          attempt: 1,
          payload: { message: "重复插话" },
        }),
        "c2",
      );
    });
    expect(
      matchedHook.current.pendingSteers.map((item) => item.clientId),
    ).toEqual(["c1"]);
    expect(matchedHook.current.events.map((evt) => evt.seq)).toEqual([21]);

    const { result: fifoHook } = renderHook(() =>
      useTeamCollabEvents({ projectId: 1, runId: 11 }),
    );
    await waitFor(() => {
      expect(fifoHook.current.isLoading).toBe(false);
    });

    act(() => {
      fifoHook.current.addPendingSteer({
        clientId: "c1",
        nodeId: "n1",
        attempt: 1,
        message: "重复插话",
        targetMemberName: "Coder",
        createdAt: 100,
      });
      fifoHook.current.addPendingSteer({
        clientId: "c2",
        nodeId: "n1",
        attempt: 1,
        message: "重复插话",
        targetMemberName: "Coder",
        createdAt: 200,
      });
    });

    act(() => {
      fifoHook.current.mergeConfirmedEvent(
        makeEvt({
          seq: 22,
          runId: 11,
          projectId: 1,
          nodeId: "n1",
          eventType: "user_steer",
          attempt: 1,
          payload: { message: "重复插话" },
        }),
      );
    });
    expect(fifoHook.current.pendingSteers.map((item) => item.clientId)).toEqual(
      ["c2"],
    );
    expect(fifoHook.current.events.map((evt) => evt.seq)).toEqual([22]);
  });

  it("addPendingSteer 透传携带的 attachments，省略时保持 undefined", async () => {
    listWorkflowRunEventsMock.mockResolvedValue({ events: [] });

    const { result } = renderHook(() =>
      useTeamCollabEvents({ projectId: 1, runId: 10 }),
    );
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    const attachments = [
      {
        path: "/app/att/design.png",
        displayName: "design.png",
        kind: "image" as const,
      },
      {
        path: "/app/att/spec.md",
        displayName: "spec.md",
        kind: "text" as const,
      },
    ];

    act(() => {
      result.current.addPendingSteer({
        clientId: "c-with-att",
        nodeId: "n1",
        attempt: 1,
        message: "附带设计稿",
        targetMemberName: "Coder",
        attachments,
      });
      result.current.addPendingSteer({
        clientId: "c-without-att",
        nodeId: "n1",
        attempt: 1,
        message: "纯文本插话",
        targetMemberName: "Coder",
      });
    });

    expect(result.current.pendingSteers).toHaveLength(2);
    expect(result.current.pendingSteers[0].attachments).toEqual(attachments);
    expect(result.current.pendingSteers[1].attachments).toBeUndefined();
  });
});
