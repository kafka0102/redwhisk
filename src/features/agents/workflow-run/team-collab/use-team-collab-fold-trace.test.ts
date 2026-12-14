import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkflowRunNodeRecord } from "../../../../shared/commands/workflow-run-commands";
import { readAgentTimeline } from "../../agent-session-commands";
import type { TeamCollabMemberSlotItem } from "./team-collab-types";
import { useTeamCollabFoldTrace } from "./use-team-collab-fold-trace";

vi.mock("../../agent-session-commands", async (orig) => {
  const actual = await orig<typeof import("../../agent-session-commands")>();
  return {
    ...actual,
    readAgentTimeline: vi.fn(),
  };
});

const readAgentTimelineMock = vi.mocked(readAgentTimeline);

function makeSlot(
  overrides: Partial<TeamCollabMemberSlotItem> = {},
): TeamCollabMemberSlotItem {
  const node: WorkflowRunNodeRecord = {
    id: 1,
    runId: 10,
    nodeId: overrides.nodeId ?? "n-dev",
    nodeOrder: 0,
    name: "编码实现",
    nodeType: "agent",
    status: "running",
    attempt: overrides.attempt ?? 1,
    reworkCount: 0,
    maxReworks: 1,
    rejectToNodeId: null,
    requireConfirmAfter: false,
    reportMode: "card",
    teamMemberId: 101,
    memberNameSnapshot: "Coder",
    agentTypeSnapshot: "codex",
    sessionId: overrides.sessionId === undefined ? 501 : overrides.sessionId,
    gateDecision: null,
    gateReason: null,
    summary: null,
    gateResult: null,
    skipReason: null,
    waitingReason: null,
    startedAt: 1000,
    finishedAt: null,
    updatedAt: 1000,
  };
  return {
    kind: "member_slot",
    id: "slot:n-dev:attempt:1",
    nodeId: "n-dev",
    attempt: 1,
    reworkCount: 0,
    isLatestAttempt: true,
    node,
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
    ...overrides,
  };
}

describe("useTeamCollabFoldTrace", () => {
  beforeEach(() => {
    readAgentTimelineMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("streaming -> settled 与 streaming -> gate 自动收起展开集并触发 1500ms 高亮定时器", () => {
    vi.useFakeTimers();
    const s1Streaming = makeSlot({ id: "slot-1", phase: "streaming" });
    const { result, rerender } = renderHook(
      ({ slots }: { slots: TeamCollabMemberSlotItem[] }) =>
        useTeamCollabFoldTrace({ projectId: 1, runId: 10, slots }),
      { initialProps: { slots: [s1Streaming] } },
    );

    act(() => {
      result.current.toggleSlot(makeSlot({ id: "slot-1", sessionId: 0 }));
    });
    expect(result.current.expandedSlotIds.has("slot-1")).toBe(true);

    rerender({
      slots: [makeSlot({ id: "slot-1", phase: "settled" })],
    });
    expect(result.current.expandedSlotIds.has("slot-1")).toBe(false);
    expect(result.current.justSettledSlotId).toBe("slot-1");

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(result.current.justSettledSlotId).toBeNull();

    const s2Streaming = makeSlot({ id: "slot-2", phase: "streaming" });
    rerender({ slots: [s2Streaming] });
    act(() => {
      result.current.toggleSlot(makeSlot({ id: "slot-2", sessionId: -5 }));
    });
    expect(result.current.expandedSlotIds.has("slot-2")).toBe(true);

    rerender({ slots: [makeSlot({ id: "slot-2", phase: "gate" })] });
    expect(result.current.expandedSlotIds.has("slot-2")).toBe(false);
    expect(result.current.justSettledSlotId).toBe("slot-2");

    const s3Streaming = makeSlot({ id: "slot-3", phase: "streaming" });
    rerender({ slots: [s3Streaming] });
    rerender({ slots: [makeSlot({ id: "slot-3", phase: "settled" })] });
    expect(result.current.expandedSlotIds.size).toBe(0);
    expect(result.current.justSettledSlotId).toBe("slot-3");
  });

  it("严格拦截 projectId=null / sessionId=null / sessionId<=0 / displayMode=tui 不发 IPC", () => {
    const slotNullSid = makeSlot({ id: "s-null", sessionId: null });
    const slotZeroSid = makeSlot({ id: "s-zero", sessionId: 0 });
    const slotNegSid = makeSlot({ id: "s-neg", sessionId: -10 });
    const slotTui = makeSlot({
      id: "s-tui",
      sessionId: 801,
      displayMode: "tui",
    });

    const { result: nullProjRes } = renderHook(() =>
      useTeamCollabFoldTrace({
        projectId: null,
        runId: 10,
        slots: [makeSlot({ id: "s-valid", sessionId: 501 })],
      }),
    );
    act(() => {
      nullProjRes.current.toggleSlot(
        makeSlot({ id: "s-valid", sessionId: 501 }),
      );
    });
    expect(readAgentTimelineMock).not.toHaveBeenCalled();

    const { result } = renderHook(() =>
      useTeamCollabFoldTrace({
        projectId: 1,
        runId: 10,
        slots: [slotNullSid, slotZeroSid, slotNegSid, slotTui],
      }),
    );
    act(() => {
      result.current.toggleSlot(slotNullSid);
      result.current.toggleSlot(slotZeroSid);
      result.current.toggleSlot(slotNegSid);
      result.current.toggleSlot(slotTui);
    });
    expect(readAgentTimelineMock).not.toHaveBeenCalled();
    expect(result.current.traceBySlotId["s-tui"]).toMatchObject({
      entries: [],
      loaded: true,
      isLoading: false,
    });
  });

  it("按需拉取 readAgentTimeline、命中缓存不重复请求、支持收起与失败重试", async () => {
    readAgentTimelineMock
      .mockRejectedValueOnce(new Error("read failed"))
      .mockResolvedValueOnce({
        items: [
          {
            item: { type: "reasoning", text: "历史思考" },
            logOffset: 12,
            turnId: "t1",
          },
        ],
        effort: null,
        model: null,
      });

    const slot = makeSlot({ id: "s-ok", phase: "settled", sessionId: 501 });
    const { result } = renderHook(() =>
      useTeamCollabFoldTrace({ projectId: 1, runId: 10, slots: [slot] }),
    );

    act(() => {
      result.current.toggleSlot(slot);
    });

    await waitFor(() => {
      expect(result.current.traceBySlotId["s-ok"]).toMatchObject({
        isLoading: false,
        errorMessage: "read failed",
        loaded: false,
      });
    });

    act(() => {
      result.current.retrySlot(slot);
    });
    await waitFor(() => {
      expect(result.current.traceBySlotId["s-ok"]).toMatchObject({
        isLoading: false,
        errorMessage: null,
        loaded: true,
      });
      expect(result.current.traceBySlotId["s-ok"]?.entries).toHaveLength(2);
    });

    act(() => {
      result.current.toggleSlot(slot);
    });
    expect(result.current.expandedSlotIds.has("s-ok")).toBe(false);

    act(() => {
      result.current.toggleSlot(slot);
    });
    expect(result.current.expandedSlotIds.has("s-ok")).toBe(true);
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(2);
  });

  it("runId A -> B -> A 切换时重置展开缓存、取消高亮并使在途慢请求 epoch 失效", async () => {
    let resolveSlow!: (value: { items: []; effort: null; model: null }) => void;
    readAgentTimelineMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSlow = resolve;
      }),
    );

    const slotA = makeSlot({ id: "slot-a", phase: "settled", sessionId: 501 });
    const slotB = makeSlot({ id: "slot-b", phase: "settled", sessionId: 502 });

    const { result, rerender } = renderHook(
      ({
        runId,
        slots,
      }: {
        runId: number | null;
        slots: TeamCollabMemberSlotItem[];
      }) => useTeamCollabFoldTrace({ projectId: 1, runId, slots }),
      { initialProps: { runId: 10 as number | null, slots: [slotA] } },
    );

    act(() => {
      result.current.toggleSlot(slotA);
    });
    expect(result.current.traceBySlotId["slot-a"]?.isLoading).toBe(true);

    rerender({ runId: 20, slots: [slotB] });
    expect(result.current.expandedSlotIds.size).toBe(0);
    expect(result.current.traceBySlotId).toEqual({});

    rerender({ runId: 10, slots: [slotA] });
    await act(async () => {
      resolveSlow({ items: [], effort: null, model: null });
      await Promise.resolve();
    });
    expect(result.current.traceBySlotId["slot-a"]).toBeUndefined();
  });

  it("覆盖非 Error 失败、未展开槽位直接 retrySlot 与慢失败请求跨 epoch 失效分支", async () => {
    let rejectSlow!: (reason?: unknown) => void;
    readAgentTimelineMock
      .mockRejectedValueOnce("raw string failure")
      .mockReturnValueOnce(
        new Promise((_, reject) => {
          rejectSlow = reject;
        }),
      );

    const slot = makeSlot({ id: "slot-r", phase: "settled", sessionId: 601 });
    const { result, rerender } = renderHook(
      ({
        runId,
        slots,
      }: {
        runId: number | null;
        slots: TeamCollabMemberSlotItem[];
      }) => useTeamCollabFoldTrace({ projectId: 1, runId, slots }),
      { initialProps: { runId: 10 as number | null, slots: [slot] } },
    );

    act(() => {
      result.current.retrySlot(slot);
    });
    expect(result.current.expandedSlotIds.has("slot-r")).toBe(true);
    await waitFor(() => {
      expect(result.current.traceBySlotId["slot-r"]?.errorMessage).toBe(
        "raw string failure",
      );
    });

    act(() => {
      result.current.toggleSlot(slot);
      result.current.toggleSlot(slot);
    });
    rerender({ runId: 20, slots: [slot] });
    await act(async () => {
      rejectSlow(new Error("stale failure"));
      await Promise.resolve();
    });
    expect(result.current.traceBySlotId["slot-r"]).toBeUndefined();
  });

  it("1500ms 高亮定时器在 unmount 与 runId 切换时正确清理，不被旧定时器误清", () => {
    vi.useFakeTimers();
    try {
      const s1Streaming = makeSlot({ id: "slot-1", phase: "streaming" });
      const s1Settled = makeSlot({ id: "slot-1", phase: "settled" });
      const unmountHook = renderHook(
        ({ slots }: { slots: TeamCollabMemberSlotItem[] }) =>
          useTeamCollabFoldTrace({ projectId: 1, runId: 10, slots }),
        { initialProps: { slots: [s1Streaming] } },
      );

      unmountHook.rerender({ slots: [s1Settled] });
      expect(unmountHook.result.current.justSettledSlotId).toBe("slot-1");
      expect(vi.getTimerCount()).toBeGreaterThan(0);

      act(() => {
        vi.advanceTimersByTime(500);
      });
      unmountHook.unmount();
      expect(vi.getTimerCount()).toBe(0);

      const s10Streaming = makeSlot({ id: "slot-10", phase: "streaming" });
      const s10Settled = makeSlot({ id: "slot-10", phase: "settled" });
      const s20Streaming = makeSlot({ id: "slot-20", phase: "streaming" });
      const s20Settled = makeSlot({ id: "slot-20", phase: "settled" });

      const switchHook = renderHook(
        ({
          runId,
          slots,
        }: {
          runId: number | null;
          slots: TeamCollabMemberSlotItem[];
        }) => useTeamCollabFoldTrace({ projectId: 1, runId, slots }),
        { initialProps: { runId: 10 as number | null, slots: [s10Streaming] } },
      );

      switchHook.rerender({ runId: 10, slots: [s10Settled] });
      expect(switchHook.result.current.justSettledSlotId).toBe("slot-10");
      expect(vi.getTimerCount()).toBeGreaterThan(0);

      act(() => {
        vi.advanceTimersByTime(1000);
      });

      switchHook.rerender({ runId: 20, slots: [s20Streaming] });
      expect(switchHook.result.current.justSettledSlotId).toBeNull();
      expect(vi.getTimerCount()).toBe(0);

      switchHook.rerender({ runId: 20, slots: [s20Settled] });
      expect(switchHook.result.current.justSettledSlotId).toBe("slot-20");
      expect(vi.getTimerCount()).toBeGreaterThan(0);

      act(() => {
        vi.advanceTimersByTime(600);
      });
      expect(switchHook.result.current.justSettledSlotId).toBe("slot-20");

      act(() => {
        vi.advanceTimersByTime(900);
      });
      expect(switchHook.result.current.justSettledSlotId).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
