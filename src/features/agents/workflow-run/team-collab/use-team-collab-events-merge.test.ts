import { act, renderHook, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  listWorkflowRunEvents,
  type WorkflowRunEventRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { WORKFLOW_PROGRESS_EVENT } from "../workflow-run-events";
import { useTeamCollabEvents } from "./use-team-collab-events";

const listeners = vi.hoisted(
  () =>
    [] as Array<{ eventName: string; cb: (e: { payload: unknown }) => void }>,
);

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((eventName: string, cb: (e: { payload: unknown }) => void) => {
    const entry = { eventName, cb };
    listeners.push(entry);
    return Promise.resolve(() => {
      const idx = listeners.indexOf(entry);
      if (idx >= 0) listeners.splice(idx, 1);
    });
  }),
}));

vi.mock("../../../../shared/commands/workflow-run-commands", async (orig) => ({
  ...(await orig<
    typeof import("../../../../shared/commands/workflow-run-commands")
  >()),
  listWorkflowRunEvents: vi.fn(),
}));

const listEventsMock = vi.mocked(listWorkflowRunEvents);

function makeEvent(
  seq: number,
  overrides: Partial<WorkflowRunEventRecord> = {},
): WorkflowRunEventRecord {
  return {
    seq,
    runId: 10,
    issueId: 40,
    projectId: 1,
    nodeId: "n0",
    eventType: "node_started",
    attempt: 1,
    reworkCount: 0,
    payload: { marker: `seq-${seq}` },
    createdAt: seq * 1000,
    ...overrides,
  };
}

function emitProgress(event: WorkflowRunEventRecord) {
  for (const l of listeners) {
    if (l.eventName === WORKFLOW_PROGRESS_EVENT) {
      l.cb({ payload: event });
    }
  }
}

describe("useTeamCollabEvents 增量有序归并", () => {
  beforeEach(() => {
    listeners.length = 0;
    listEventsMock.mockReset();
  });

  it("批内重复 seq 去重保先到项，同 seq 对现有事件保旧值，空 initial 乱序批升序排列", async () => {
    const dupFirst = makeEvent(5, { payload: { marker: "batch-first" } });
    const dupSecond = makeEvent(5, { payload: { marker: "batch-second" } });
    listEventsMock.mockResolvedValueOnce({
      events: [makeEvent(9), dupFirst, makeEvent(2), dupSecond],
    });

    const { result } = renderHook(() =>
      useTeamCollabEvents({ projectId: 1, runId: 10 }),
    );
    await waitFor(() => expect(result.current.isInitialized).toBe(true));

    expect(result.current.events.map((e) => e.seq)).toEqual([2, 5, 9]);
    expect(result.current.events[1]).toBe(dupFirst);

    const existingFive = result.current.events[1];
    act(() => {
      result.current.mergeConfirmedEvent(
        makeEvent(5, { payload: { marker: "incoming-overwrite" } }),
      );
    });
    expect(result.current.events[1]).toBe(existingFive);
  });

  it("严格升序尾部追加走快路径，乱序与交叉事件有序归并", async () => {
    listEventsMock.mockResolvedValueOnce({
      events: [makeEvent(2), makeEvent(4), makeEvent(8)],
    });
    const { result } = renderHook(() =>
      useTeamCollabEvents({ projectId: 1, runId: 10 }),
    );
    await waitFor(() => expect(result.current.isInitialized).toBe(true));

    const evt10 = makeEvent(10);
    const evt12 = makeEvent(12);
    act(() => {
      emitProgress(evt10);
      emitProgress(evt12);
    });
    expect(result.current.events.map((e) => e.seq)).toEqual([2, 4, 8, 10, 12]);

    act(() => {
      emitProgress(makeEvent(6));
      emitProgress(makeEvent(1));
      emitProgress(makeEvent(11));
    });
    expect(result.current.events.map((e) => e.seq)).toEqual([
      1, 2, 4, 6, 8, 10, 11, 12,
    ]);
  });

  it("fresh 为空且 pendingSteers 未变时直接复用 state 引用（useReducer bailout 零多余提交）", async () => {
    const existing = makeEvent(5);
    listEventsMock.mockResolvedValueOnce({ events: [existing] });

    let commitCount = 0;
    const { result } = renderHook(() => {
      const hook = useTeamCollabEvents({ projectId: 1, runId: 10 });
      useEffect(() => {
        commitCount += 1;
      });
      return hook;
    });
    await waitFor(() => expect(result.current.isInitialized).toBe(true));

    const commitsAfterInit = commitCount;
    const eventsRef = result.current.events;
    const pendingRef = result.current.pendingSteers;

    act(() => {
      result.current.mergeConfirmedEvent(
        makeEvent(5, { payload: { marker: "dup" } }),
      );
      emitProgress(makeEvent(5, { payload: { marker: "dup2" } }));
    });
    expect(commitCount).toBe(commitsAfterInit);
    expect(result.current.events).toBe(eventsRef);
    expect(result.current.pendingSteers).toBe(pendingRef);

    // 未命中 pendingSteers 的 matchedClientId 且 fresh 为空同样保持引用
    act(() => {
      result.current.mergeConfirmedEvent(makeEvent(5), "missing-client");
    });
    expect(commitCount).toBe(commitsAfterInit);
    expect(result.current.pendingSteers).toBe(pendingRef);
  });

  it("fresh 为空但存在匹配的 matchedClientId 时仍过滤对应 pendingSteer", async () => {
    listEventsMock.mockResolvedValueOnce({ events: [makeEvent(5)] });
    const { result } = renderHook(() =>
      useTeamCollabEvents({ projectId: 1, runId: 10 }),
    );
    await waitFor(() => expect(result.current.isInitialized).toBe(true));

    act(() => {
      result.current.addPendingSteer({
        clientId: "c1",
        nodeId: "n0",
        attempt: 1,
        message: "补充说明",
        targetMemberName: "架构师",
      });
    });
    expect(result.current.pendingSteers).toHaveLength(1);

    const eventsRef = result.current.events;
    act(() => {
      result.current.mergeConfirmedEvent(
        makeEvent(5, {
          eventType: "user_steer",
          payload: { message: "补充说明" },
        }),
        "c1",
      );
    });
    expect(result.current.events).toBe(eventsRef);
    expect(result.current.pendingSteers).toHaveLength(0);
  });

  it("LOAD_SUCCESS 批内同时含尾部升序、尾部重复与乱序项时完整去重排序，user_steer 对账不命中时复用 pendingSteers", async () => {
    listEventsMock.mockResolvedValueOnce({
      events: [
        makeEvent(10),
        makeEvent(12),
        makeEvent(10),
        makeEvent(11),
        makeEvent(14),
      ],
    });
    const { result } = renderHook(() =>
      useTeamCollabEvents({ projectId: 1, runId: 10 }),
    );
    await waitFor(() => expect(result.current.isInitialized).toBe(true));
    expect(result.current.events.map((e) => e.seq)).toEqual([10, 11, 12, 14]);

    act(() => {
      result.current.addPendingSteer({
        clientId: "c-keep",
        nodeId: "n0",
        attempt: 1,
        message: "保持待发送",
        targetMemberName: "架构师",
      });
    });
    const pendingRef = result.current.pendingSteers;
    act(() => {
      emitProgress(
        makeEvent(15, {
          eventType: "user_steer",
          payload: { message: "另一条指令" },
        }),
      );
    });
    expect(result.current.pendingSteers).toBe(pendingRef);

    // 匹配到 delivering 中的 user_steer 时移除
    act(() => {
      emitProgress(
        makeEvent(16, {
          eventType: "user_steer",
          payload: { message: "保持待发送" },
        }),
      );
    });
    expect(result.current.pendingSteers).toHaveLength(0);
  });

  it("非空 events 上通过 reloadEvents 覆盖批量尾部升序快路径、乱序交叉归并、批内重复及尾部重复跳过", async () => {
    listEventsMock.mockResolvedValueOnce({
      events: [makeEvent(2), makeEvent(4), makeEvent(8)],
    });
    const { result } = renderHook(() =>
      useTeamCollabEvents({ projectId: 1, runId: 10 }),
    );
    await waitFor(() => expect(result.current.isInitialized).toBe(true));

    // 批量尾部严格升序快路径（含批内尾部重复 seq 12）
    listEventsMock.mockResolvedValueOnce({
      events: [makeEvent(10), makeEvent(12), makeEvent(12), makeEvent(14)],
    });
    act(() => {
      result.current.reloadEvents();
    });
    await waitFor(() =>
      expect(result.current.events.map((e) => e.seq)).toEqual([
        2, 4, 8, 10, 12, 14,
      ]),
    );

    // 非空有序交叉批（含重复已有 seq 4、批内重复 6 与 13）
    listEventsMock.mockResolvedValueOnce({
      events: [
        makeEvent(1),
        makeEvent(4),
        makeEvent(6),
        makeEvent(13),
        makeEvent(6),
        makeEvent(15),
      ],
    });
    act(() => {
      result.current.reloadEvents();
    });
    await waitFor(() =>
      expect(result.current.events.map((e) => e.seq)).toEqual([
        1, 2, 4, 6, 8, 10, 12, 13, 14, 15,
      ]),
    );

    // 全部 > lastExistingSeq 但批内乱序（appendOnly=true, sorted=false），必须排序后归并
    listEventsMock.mockResolvedValueOnce({
      events: [makeEvent(20), makeEvent(17)],
    });
    act(() => {
      result.current.reloadEvents();
    });
    await waitFor(() =>
      expect(result.current.events.map((e) => e.seq)).toEqual([
        1, 2, 4, 6, 8, 10, 12, 13, 14, 15, 17, 20,
      ]),
    );
  });
});
