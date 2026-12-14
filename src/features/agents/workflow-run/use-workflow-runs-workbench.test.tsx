import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  WORKFLOW_NODE_UPDATED_EVENT,
  WORKFLOW_RUN_UPDATED_EVENT,
  listWorkflowRuns,
  type WorkflowRunDetail,
  type WorkflowRunNodeRecord,
  type WorkflowRunRecord,
} from "../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { useWorkflowRunsWorkbench } from "./use-workflow-runs-workbench";

const listeners = new Map<string, (event: { payload: unknown }) => void>();
const unlistenByEvent = new Map<string, ReturnType<typeof vi.fn>>();

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, cb: (event: { payload: unknown }) => void) => {
    listeners.set(name, cb);
    const unlisten = vi.fn(() => {
      if (listeners.get(name) === cb) listeners.delete(name);
    });
    unlistenByEvent.set(name, unlisten);
    return Promise.resolve(unlisten);
  }),
}));

vi.mock("../../../shared/commands/workflow-run-commands", async (orig) => {
  const actual =
    await orig<
      typeof import("../../../shared/commands/workflow-run-commands")
    >();
  return { ...actual, listWorkflowRuns: vi.fn() };
});

const listWorkflowRunsMock = vi.mocked(listWorkflowRuns);
const wrapper = ({ children }: { children: ReactNode }) => (
  <I18nProvider fixedLocale="zh">{children}</I18nProvider>
);
const emit = (name: string, projectId: number, runId = 9) =>
  listeners.get(name)?.({ payload: { projectId, issueId: 42, runId } });
const flushTimers = async (ms = 120) => {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await Promise.resolve();
  });
};

const mkRun = (
  id: number,
  projectId: number,
  anchorSessionId: number | null,
): WorkflowRunDetail => ({
  run: {
    id,
    projectId,
    issueId: 42,
    workflowNameSnapshot: "研发流",
    teamNameSnapshot: "小队A",
    snapshot: {
      execution: { members: [] },
    } as unknown as WorkflowRunRecord["snapshot"],
    status: "running",
    revision: 1,
    activeNodeId: "n0",
    anchorSessionId,
    workspaceMode: "worktree",
    workspacePath: "/tmp/wt",
    targetBranch: "main",
    startedAt: 1_700_000_000_000,
    finishedAt: null,
    updatedAt: 1_700_000_005_000,
  } as unknown as WorkflowRunRecord,
  nodes: [
    {
      id: 1,
      runId: id,
      nodeId: "n0",
      nodeOrder: 0,
      name: "节点0",
      nodeType: anchorSessionId == null ? "script" : "agent",
      status: "running",
      attempt: 1,
      sessionId: anchorSessionId,
    } as unknown as WorkflowRunNodeRecord,
  ],
});

describe("useWorkflowRunsWorkbench", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listeners.clear();
    unlistenByEvent.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("初始化拉取并在 -run.id 选中态下等待 anchorSessionId 生成后平滑迁移", async () => {
    const firstRun = mkRun(7, 1, null);
    const readyRun = mkRun(7, 1, 808);
    listWorkflowRunsMock.mockResolvedValueOnce({ runs: [firstRun] });
    const onSelectSessionId = vi.fn();

    const { result, rerender } = renderHook(
      ({ selectedSessionId }: { selectedSessionId: number | null }) =>
        useWorkflowRunsWorkbench({
          sessions: [],
          selectedSessionId,
          onSelectSessionId,
        }),
      { initialProps: { selectedSessionId: -7 }, wrapper },
    );

    await waitFor(() => expect(result.current.isLoadingRuns).toBe(false));
    expect(listWorkflowRunsMock).toHaveBeenCalledWith({});
    expect(result.current.projectedSessions.map((s) => s.sessionId)).toEqual([
      -7,
    ]);
    expect(onSelectSessionId).not.toHaveBeenCalled();

    listWorkflowRunsMock.mockResolvedValueOnce({ runs: [readyRun] });
    await act(async () => {
      await result.current.refreshRuns();
    });
    expect(onSelectSessionId).toHaveBeenCalledWith(808);

    rerender({ selectedSessionId: 808 });
    expect(result.current.runs).toEqual([readyRun]);
  });

  it("防抖监听 workflow-run-updated 与 workflow-node-updated 并按 projectId 过滤", async () => {
    vi.useFakeTimers();
    const run = mkRun(9, 5, 501);
    listWorkflowRunsMock.mockResolvedValue({ runs: [run] });

    const { result, unmount } = renderHook(
      () =>
        useWorkflowRunsWorkbench({
          sessions: [
            makeAgentSession({
              sessionId: 501,
              projectId: 5,
              sessionKind: "workflow_node",
            }),
          ],
          selectedSessionId: null,
          projectId: 5,
        }),
      { wrapper },
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(listWorkflowRunsMock).toHaveBeenCalledWith({ projectId: 5 });
    expect(result.current.isLoadingRuns).toBe(false);
    listWorkflowRunsMock.mockClear();

    // 不匹配项目被忽略
    act(() => {
      emit(WORKFLOW_RUN_UPDATED_EVENT, 99, 1);
      emit(WORKFLOW_NODE_UPDATED_EVENT, 99, 1);
    });
    await flushTimers(150);
    expect(listWorkflowRunsMock).not.toHaveBeenCalled();

    // 独立时间窗 1：单发 workflow-run-updated 触发刷新
    act(() => {
      emit(WORKFLOW_RUN_UPDATED_EVENT, 5);
    });
    await flushTimers();
    expect(listWorkflowRunsMock).toHaveBeenCalledTimes(1);
    listWorkflowRunsMock.mockClear();

    // 独立时间窗 2：单发 workflow-node-updated 独立触发刷新
    act(() => {
      emit(WORKFLOW_NODE_UPDATED_EVENT, 5);
    });
    await flushTimers();
    expect(listWorkflowRunsMock).toHaveBeenCalledTimes(1);
    listWorkflowRunsMock.mockClear();

    // 独立时间窗 3：突发匹配双事件合并为一次防抖拉取
    act(() => {
      emit(WORKFLOW_RUN_UPDATED_EVENT, 5);
      emit(WORKFLOW_NODE_UPDATED_EVENT, 5);
    });
    await flushTimers();
    expect(listWorkflowRunsMock).toHaveBeenCalledTimes(1);
    listWorkflowRunsMock.mockClear();

    // 防抖期内 unmount() 取消挂起定时器不发请求，且 unlisten 被调用
    act(() => {
      emit(WORKFLOW_RUN_UPDATED_EVENT, 5);
    });
    await flushTimers(50);
    unmount();
    await flushTimers(150);
    expect(listWorkflowRunsMock).not.toHaveBeenCalled();
    expect(
      unlistenByEvent.get(WORKFLOW_RUN_UPDATED_EVENT),
    ).toHaveBeenCalledTimes(1);
    expect(
      unlistenByEvent.get(WORKFLOW_NODE_UPDATED_EVENT),
    ).toHaveBeenCalledTimes(1);
  });

  it("省略或 null projectId 的全局工作台模式下，独立事件均可防抖刷新", async () => {
    vi.useFakeTimers();
    listWorkflowRunsMock.mockResolvedValue({ runs: [mkRun(9, 5, 501)] });

    const { rerender, unmount } = renderHook(
      ({ projectId }: { projectId?: number | null }) =>
        useWorkflowRunsWorkbench({
          sessions: [],
          selectedSessionId: null,
          projectId,
        }),
      { initialProps: {} as { projectId?: number | null }, wrapper },
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(listWorkflowRunsMock).toHaveBeenCalledWith({});
    listWorkflowRunsMock.mockClear();

    // 省略 projectId 时单发 run 事件刷新
    act(() => {
      emit(WORKFLOW_RUN_UPDATED_EVENT, 5, 9);
    });
    await flushTimers();
    expect(listWorkflowRunsMock).toHaveBeenCalledTimes(1);
    expect(listWorkflowRunsMock).toHaveBeenLastCalledWith({});
    listWorkflowRunsMock.mockClear();

    // 显式 null 时单发 node 事件也可刷新不同项目事件
    rerender({ projectId: null });
    act(() => {
      emit(WORKFLOW_NODE_UPDATED_EVENT, 99, 10);
    });
    await flushTimers();
    expect(listWorkflowRunsMock).toHaveBeenCalledTimes(1);
    expect(listWorkflowRunsMock).toHaveBeenLastCalledWith({});
    unmount();
  });

  it("维护 openMemberSessionIdsByRunId（含负 ID 保护、幂等打开与清空关闭）", async () => {
    listWorkflowRunsMock.mockResolvedValue({ runs: [] });
    const { result } = renderHook(
      () => useWorkflowRunsWorkbench({ sessions: [], selectedSessionId: null }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.isLoadingRuns).toBe(false));

    act(() => {
      result.current.openMemberTab(7, -7);
      result.current.openMemberTab(7, 0);
    });
    expect(result.current.openMemberSessionIdsByRunId).toEqual({});

    act(() => {
      result.current.openMemberTab(7, 102);
      result.current.openMemberTab(7, 102);
      result.current.openMemberTab(7, 103);
    });
    expect(result.current.openMemberSessionIdsByRunId).toEqual({
      7: [102, 103],
    });

    act(() => {
      result.current.closeMemberTab(8, 102);
      result.current.closeMemberTab(7, 999);
      result.current.closeMemberTab(7, 102);
    });
    expect(result.current.openMemberSessionIdsByRunId).toEqual({ 7: [103] });

    act(() => {
      result.current.closeMemberTab(7, 103);
    });
    expect(result.current.openMemberSessionIdsByRunId).toEqual({});
  });

  it("处理请求失败、省略 onSelectSessionId 及过期/卸载响应隔离", async () => {
    listWorkflowRunsMock.mockRejectedValueOnce(new Error("runs down"));
    const { result } = renderHook(
      () => useWorkflowRunsWorkbench({ sessions: [], selectedSessionId: -7 }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.isLoadingRuns).toBe(false));
    expect(result.current.runsError).toContain("runs down");

    // 竞态：先发请求 A，再发请求 B，A 晚到被忽略；且不传 onSelectSessionId 时迁移安全无报错
    let resolveA!: (val: { runs: WorkflowRunDetail[] }) => void;
    listWorkflowRunsMock
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolveA = r;
          }),
      )
      .mockResolvedValueOnce({ runs: [mkRun(7, 1, 909)] });

    let pA!: Promise<WorkflowRunDetail[]>;
    let pB!: Promise<WorkflowRunDetail[]>;
    act(() => {
      pA = result.current.refreshRuns();
      pB = result.current.refreshRuns();
    });
    await act(async () => {
      await pB;
      resolveA({ runs: [mkRun(99, 1, null)] });
      await pA;
    });
    expect(result.current.runs.map((r) => r.run.id)).toEqual([7]);

    // 卸载后再 reject 不触发 setState
    let rejectLate!: (err: Error) => void;
    listWorkflowRunsMock.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectLate = reject;
        }),
    );
    const hook2 = renderHook(
      () => useWorkflowRunsWorkbench({ sessions: [], selectedSessionId: null }),
      { wrapper },
    );
    hook2.unmount();
    await act(async () => {
      rejectLate(new Error("late fail"));
      await Promise.resolve();
    });

    // 非法/缺省响应体（如未 stub 的测试环境返回 {}）安全回落空数组
    listWorkflowRunsMock.mockResolvedValueOnce(
      {} as unknown as { runs: WorkflowRunDetail[] },
    );
    await act(async () => {
      expect(await result.current.refreshRuns()).toEqual([]);
    });
    expect(result.current.runs).toEqual([]);
  });
});
