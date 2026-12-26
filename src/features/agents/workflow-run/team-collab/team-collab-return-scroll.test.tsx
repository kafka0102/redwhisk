import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { useRef, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  listWorkflowRunEvents,
  listWorkflowRuns,
  type WorkflowRunDetail,
  type WorkflowRunEventRecord,
  type WorkflowRunNodeRecord,
  type WorkflowRunRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../../test/agent-session-fixture";
import { createInitialState } from "../../message-stream/message-stream-reducer";
import {
  clearConfirmReturnScrollIntent,
  peekConfirmReturnScrollToken,
  requestConfirmReturnScroll,
  resetConfirmReturnScrollIntentsForTests,
  teamCollabConfirmReturnScrollKey,
} from "../../single-window/confirm-return-scroll-intent";
import {
  TeamCollabOverviewPanel,
  type TeamCollabOverviewPanelProps,
} from "../team-collab-overview-panel";
import { useSingleWindowWorkflowBridge } from "../use-single-window-workflow-bridge";
import { useWorkflowBridgeActions } from "../use-workflow-bridge-actions";
import { liveActivityReducer } from "./team-collab-live-activity";
import {
  MAX_TEAM_COLLAB_RETURN_STATES,
  clearTeamCollabReturnState,
  createTeamCollabReturnStateWriter,
  readTeamCollabReturnState,
  resetTeamCollabReturnStateCacheForTests,
  writeTeamCollabReturnState,
} from "./team-collab-return-state";
import { useTeamCollabEvents } from "./use-team-collab-events";
import { useTeamCollabReturnScroll } from "./use-team-collab-return-scroll";

const windowFocusState = vi.hoisted(() => ({
  focused: true,
  handler: null as ((event: { payload: boolean }) => void) | null,
}));

const useAgentMessageStreamMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: vi.fn((path: string) => `asset://${path}`),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: () => Promise.resolve(windowFocusState.focused),
    onFocusChanged: (cb: (event: { payload: boolean }) => void) => {
      windowFocusState.handler = cb;
      return Promise.resolve(() => {
        if (windowFocusState.handler === cb) windowFocusState.handler = null;
      });
    },
  }),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../../shared/commands/user-profile-commands", () => ({
  USER_PROFILE_CHANGED_EVENT: "user-profile-changed",
  getUserProfile: vi.fn().mockResolvedValue({ name: null, avatarPath: null }),
  updateUserProfile: vi.fn(),
}));

vi.mock("../../../../shared/commands/workflow-run-commands", async (orig) => ({
  ...(await orig<
    typeof import("../../../../shared/commands/workflow-run-commands")
  >()),
  listWorkflowRunEvents: vi.fn(),
  listWorkflowRuns: vi.fn(),
  steerWorkflowRunNode: vi.fn(),
}));

vi.mock("../../../../shared/commands/workflow-eval-commands", async (orig) => ({
  ...(await orig<
    typeof import("../../../../shared/commands/workflow-eval-commands")
  >()),
  getWorkflowRunTelemetryAndEval: vi
    .fn()
    .mockResolvedValue({ evalRecord: null, telemetry: [] }),
  applyRunEvalRecommendation: vi.fn(),
}));

vi.mock("../../agent-session-commands", async (orig) => ({
  ...(await orig<typeof import("../../agent-session-commands")>()),
  listAgentProfileModels: vi.fn().mockResolvedValue({
    models: [],
    isReadOnly: false,
    capabilities: {
      modelTypeLabel: "",
      canShowModel: false,
      supportsModelSwitching: false,
      supportsReasoningEffort: false,
      supportsModes: false,
      supportsTuiResume: false,
    },
  }),
  readAgentTimeline: vi.fn().mockResolvedValue({
    items: [],
    effort: null,
    model: null,
    pendingPermissions: [],
  }),
  cancelAgentTurn: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../message-stream/use-agent-message-stream", () => ({
  useAgentMessageStream: (...args: unknown[]) =>
    useAgentMessageStreamMock(...args),
}));

vi.mock("../../../../shared/workspace/workspace-commands", () => ({
  statProjectWorktreeFiles: vi.fn(
    async ({ filePaths }: { filePaths: string[] }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: true })),
    }),
  ),
  readSessionImagePreview: vi.fn().mockRejectedValue(new Error("none")),
  readProjectWorktreeFile: vi.fn().mockRejectedValue(new Error("none")),
}));

const listWorkflowRunEventsMock = vi.mocked(listWorkflowRunEvents);
const listWorkflowRunsMock = vi.mocked(listWorkflowRuns);

interface ScrollMetricsController {
  node: HTMLDivElement;
  getScrollTop: () => number;
  setScrollTop: (val: number) => void;
  setScrollHeight: (val: number) => void;
  setClientHeight: (val: number) => void;
}

function createScrollContainer(metrics: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  clamp?: boolean;
}): ScrollMetricsController {
  const node = document.createElement("div");
  return attachScrollMetrics(node, metrics);
}

function attachScrollMetrics(
  node: HTMLDivElement,
  metrics: {
    scrollTop: number;
    scrollHeight: number;
    clientHeight: number;
    clamp?: boolean;
  },
): ScrollMetricsController {
  let scrollTop = metrics.scrollTop;
  let scrollHeight = metrics.scrollHeight;
  let clientHeight = metrics.clientHeight;
  Object.defineProperty(node, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (next: number) => {
      scrollTop = metrics.clamp
        ? Math.max(0, Math.min(next, Math.max(0, scrollHeight - clientHeight)))
        : next;
    },
  });
  Object.defineProperty(node, "scrollHeight", {
    configurable: true,
    get: () => scrollHeight,
  });
  Object.defineProperty(node, "clientHeight", {
    configurable: true,
    get: () => clientHeight,
  });
  return {
    node,
    getScrollTop: () => scrollTop,
    setScrollTop: (val) => {
      scrollTop = val;
    },
    setScrollHeight: (val) => {
      scrollHeight = val;
    },
    setClientHeight: (val) => {
      clientHeight = val;
    },
  };
}

const rafQueue = new Map<number, FrameRequestCallback>();
let rafSeq = 0;
function flushRaf(): void {
  const batch = [...rafQueue.entries()];
  rafQueue.clear();
  act(() => {
    for (const [, cb] of batch) cb(performance.now());
  });
}
function emitWindowFocus(focused: boolean): void {
  windowFocusState.focused = focused;
  act(() => {
    windowFocusState.handler?.({ payload: focused });
  });
  flushRaf();
}

function installMockResizeObserver() {
  const instances: Array<{
    cb: ResizeObserverCallback;
    observe: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  }> = [];
  const Original = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class MockResizeObserver {
    cb: ResizeObserverCallback;
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb;
      instances.push({
        cb,
        observe: this.observe,
        disconnect: this.disconnect,
      });
    }
  } as unknown as typeof ResizeObserver;
  return {
    instances,
    trigger: () => {
      act(() => {
        for (const inst of instances) inst.cb([], {} as ResizeObserver);
      });
      flushRaf();
    },
    restore: () => {
      globalThis.ResizeObserver = Original;
    },
  };
}

function mkDetail(
  overrides: Partial<WorkflowRunRecord> = {},
  nodes: WorkflowRunNodeRecord[] = [],
): WorkflowRunDetail {
  return {
    run: {
      id: 12,
      projectId: 1,
      issueId: 40,
      workflowNameSnapshot: "标准交付流",
      teamNameSnapshot: "核心研发小队",
      workspacePath: "/repo",
      snapshot: {
        execution: {
          members: [
            {
              member: {
                id: 71,
                name: "架构师",
                abbr: "AR",
                avatarColor: "#0f766e",
              },
              agentProfile: {
                name: "Codex",
                mode: "json",
                agentType: "codex",
              },
            },
          ],
        },
      },
      status: "running",
      revision: 1,
      activeNodeId: null,
      ...overrides,
    },
    nodes,
  } as unknown as WorkflowRunDetail;
}

function mkNode(
  status: WorkflowRunNodeRecord["status"],
  sessionId: number | null = 501,
): WorkflowRunNodeRecord {
  return {
    id: 2,
    runId: 12,
    nodeId: "n-agent",
    nodeOrder: 1,
    name: "编码实施",
    nodeType: "agent",
    status,
    attempt: 1,
    reworkCount: 0,
    maxReworks: 1,
    teamMemberId: 71,
    memberNameSnapshot: "架构师",
    agentTypeSnapshot: "codex",
    sessionId,
    startedAt: 100_000,
    finishedAt: null,
  } as unknown as WorkflowRunNodeRecord;
}

function mkEvt(seq: number, runId = 12): WorkflowRunEventRecord {
  return {
    seq,
    runId,
    issueId: 40,
    projectId: 1,
    nodeId: "n-agent",
    eventType: "node_started",
    attempt: 1,
    reworkCount: 0,
    payload: {},
    createdAt: 1000 + seq,
  };
}

function renderPanel(props: TeamCollabOverviewPanelProps) {
  return render(
    <I18nProvider fixedLocale="zh">
      <TeamCollabOverviewPanel {...props} />
    </I18nProvider>,
  );
}

const zhWrapper = ({ children }: { children: ReactNode }) => (
  <I18nProvider fixedLocale="zh">{children}</I18nProvider>
);

const OriginalResizeObserver = globalThis.ResizeObserver;

beforeEach(() => {
  resetTeamCollabReturnStateCacheForTests();
  resetConfirmReturnScrollIntentsForTests();
  windowFocusState.focused = true;
  windowFocusState.handler = null;
  listWorkflowRunEventsMock.mockReset().mockResolvedValue({ events: [] });
  listWorkflowRunsMock.mockReset().mockResolvedValue({ runs: [] });
  useAgentMessageStreamMock.mockReset().mockReturnValue({
    state: {
      ...createInitialState(),
      turnStatus: "running",
      isInitialized: true,
    },
    dispatch: vi.fn(),
  });
});

afterEach(() => {
  globalThis.ResizeObserver = OriginalResizeObserver;
  vi.restoreAllMocks();
});

describe("liveActivityReducer", () => {
  it("set 写入与去重、prune 清理非当前 runId 键", () => {
    const first = liveActivityReducer(
      {},
      {
        type: "set",
        runId: 1,
        nodeId: "n1",
        activity: { isTurnRunning: true, summary: "a" },
      },
    );
    expect(first["1:n1"]).toEqual({ isTurnRunning: true, summary: "a" });
    expect(
      liveActivityReducer(first, {
        type: "set",
        runId: 1,
        nodeId: "n1",
        activity: { isTurnRunning: true, summary: "a" },
      }),
    ).toBe(first);
    const second = liveActivityReducer(first, {
      type: "set",
      runId: 2,
      nodeId: "n2",
      activity: { isTurnRunning: false, summary: "b" },
    });
    const flippedRunning = liveActivityReducer(first, {
      type: "set",
      runId: 1,
      nodeId: "n1",
      activity: { isTurnRunning: false, summary: "a" },
    });
    expect(flippedRunning["1:n1"]).toEqual({
      isTurnRunning: false,
      summary: "a",
    });
    const flippedSummary = liveActivityReducer(first, {
      type: "set",
      runId: 1,
      nodeId: "n1",
      activity: { isTurnRunning: true, summary: "a2" },
    });
    expect(flippedSummary["1:n1"]).toEqual({
      isTurnRunning: true,
      summary: "a2",
    });
    const pruned = liveActivityReducer(second, { type: "prune", runId: 2 });
    expect(pruned).toEqual({
      "2:n2": { isTurnRunning: false, summary: "b" },
    });
    expect(liveActivityReducer(pruned, { type: "prune", runId: 2 })).toBe(
      pruned,
    );
  });
});

describe("team-collab-return-state", () => {
  it("未记录返回 null，负数与非有限值 clamp 为 0", () => {
    expect(readTeamCollabReturnState(1)).toBeNull();
    const writer = createTeamCollabReturnStateWriter(1);
    writeTeamCollabReturnState(writer, { scrollOffset: 320 });
    expect(readTeamCollabReturnState(1)).toEqual({ scrollOffset: 320 });

    writeTeamCollabReturnState(writer, { scrollOffset: -24 });
    expect(readTeamCollabReturnState(1)).toEqual({ scrollOffset: 0 });
    writeTeamCollabReturnState(writer, { scrollOffset: Number.NaN });
    expect(readTeamCollabReturnState(1)).toEqual({ scrollOffset: 0 });
    writeTeamCollabReturnState(writer, {
      scrollOffset: Number.POSITIVE_INFINITY,
    });
    expect(readTeamCollabReturnState(1)).toEqual({ scrollOffset: 0 });
  });

  it("按 runId 隔离，read 刷新 LRU 且超过上限淘汰最久未访问键", () => {
    for (let id = 1; id <= MAX_TEAM_COLLAB_RETURN_STATES; id += 1) {
      writeTeamCollabReturnState(createTeamCollabReturnStateWriter(id), {
        scrollOffset: id,
      });
    }
    expect(readTeamCollabReturnState(1)).toEqual({ scrollOffset: 1 });
    writeTeamCollabReturnState(
      createTeamCollabReturnStateWriter(MAX_TEAM_COLLAB_RETURN_STATES + 1),
      { scrollOffset: 999 },
    );
    expect(readTeamCollabReturnState(1)).toEqual({ scrollOffset: 1 });
    expect(readTeamCollabReturnState(2)).toBeNull();
    expect(
      readTeamCollabReturnState(MAX_TEAM_COLLAB_RETURN_STATES + 1),
    ).toEqual({ scrollOffset: 999 });
  });

  it("clear 后旧写者防复活，新写者可写入，且代际表超限时清理无缓存旧代际", () => {
    const staleWriter = createTeamCollabReturnStateWriter(42);
    writeTeamCollabReturnState(staleWriter, { scrollOffset: 180 });
    clearTeamCollabReturnState(42);
    expect(readTeamCollabReturnState(42)).toBeNull();

    writeTeamCollabReturnState(staleWriter, { scrollOffset: 500 });
    expect(readTeamCollabReturnState(42)).toBeNull();

    const freshWriter = createTeamCollabReturnStateWriter(42);
    writeTeamCollabReturnState(freshWriter, { scrollOffset: 260 });
    expect(readTeamCollabReturnState(42)).toEqual({ scrollOffset: 260 });

    const protectedWriter = createTeamCollabReturnStateWriter(10);
    clearTeamCollabReturnState(10);
    const activeProtectedWriter = createTeamCollabReturnStateWriter(10);
    writeTeamCollabReturnState(activeProtectedWriter, { scrollOffset: 77 });
    for (let id = 1000; id < 1410; id += 1) {
      clearTeamCollabReturnState(id);
    }
    writeTeamCollabReturnState(protectedWriter, { scrollOffset: 999 });
    expect(readTeamCollabReturnState(10)).toEqual({ scrollOffset: 77 });
  });
});

describe("useTeamCollabEvents isInitialized", () => {
  it("精确区分 runId == null、首帧 PREPARE_RUN 前、loading 与加载完成四态", async () => {
    const nullHook = renderHook(() =>
      useTeamCollabEvents({ projectId: 1, runId: null }),
    );
    expect(nullHook.result.current.isInitialized).toBe(true);
    nullHook.unmount();

    let resolveEvents!: (val: { events: WorkflowRunEventRecord[] }) => void;
    listWorkflowRunEventsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveEvents = resolve;
        }),
    );
    const seen: boolean[] = [];
    function Probe({
      projectId,
      runId,
    }: {
      projectId: number | null;
      runId: number | null;
    }) {
      const res = useTeamCollabEvents({ projectId, runId });
      seen.push(res.isInitialized);
      return <div data-init={String(res.isInitialized)} />;
    }

    const { rerender } = render(<Probe projectId={1} runId={10} />);
    expect(seen[0]).toBe(false);
    expect(seen[seen.length - 1]).toBe(false);

    await act(async () => {
      resolveEvents({ events: [mkEvt(1, 10)] });
      await Promise.resolve();
    });
    expect(seen[seen.length - 1]).toBe(true);

    let rejectEvents!: (err: Error) => void;
    listWorkflowRunEventsMock.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectEvents = reject;
        }),
    );
    const beforeSwitchLen = seen.length;
    rerender(<Probe projectId={null} runId={11} />);
    expect(seen[beforeSwitchLen]).toBe(false);
    expect(seen[seen.length - 1]).toBe(false);

    await act(async () => {
      rejectEvents(new Error("boom"));
      await Promise.resolve();
    });
    expect(seen[seen.length - 1]).toBe(true);

    // runId 从已加载切回 null 时，首帧 PREPARE_RUN 之前即精确返回 true
    const beforeNullLen = seen.length;
    rerender(<Probe projectId={null} runId={null} />);
    expect(seen[beforeNullLen]).toBe(true);
    expect(seen[seen.length - 1]).toBe(true);
  });
});

describe("useTeamCollabReturnScroll", () => {
  interface HookProps {
    runId: number;
    isActive: boolean;
    isRunning: boolean;
    isWaitingConfirmation?: boolean;
    isInitialized: boolean;
    contentVersion: string;
  }

  function mountReturnScroll(
    metrics: ScrollMetricsController,
    initial: HookProps,
  ) {
    const rendered = renderHook(
      (props: HookProps) => {
        const ref = useRef<HTMLDivElement | null>(metrics.node);
        return useTeamCollabReturnScroll({ scrollRef: ref, ...props });
      },
      { initialProps: initial },
    );
    flushRaf();
    const rawRerender = rendered.rerender;
    return {
      ...rendered,
      rerender: (next: HookProps) => {
        rawRerender(next);
        flushRaf();
      },
    };
  }
  beforeEach(() => {
    rafQueue.clear();
    rafSeq = 0;
    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
      const id = ++rafSeq;
      rafQueue.set(id, cb);
      return id;
    });
    vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation((id) => {
      rafQueue.delete(id);
    });
  });

  it("蓝点首次打开停顶部不滚底，离开/切子 Tab/失焦重聚焦恢复偏移且支持 clamp 延迟补齐", () => {
    const metrics = createScrollContainer({
      scrollTop: 0,
      scrollHeight: 1200,
      clientHeight: 400,
      clamp: true,
    });
    const p12 = {
      runId: 12,
      isActive: true,
      isRunning: false,
      isInitialized: true,
      contentVersion: "v1",
    };
    const first = mountReturnScroll(metrics, p12);
    expect(metrics.getScrollTop()).toBe(0);

    first.rerender({ ...p12, contentVersion: "v2" });
    expect(metrics.getScrollTop()).toBe(0);

    metrics.setScrollTop(340);
    act(() => {
      first.result.current.handleScroll(metrics.node);
    });
    first.rerender({ ...p12, isActive: false, contentVersion: "v2" });
    metrics.setScrollTop(0);
    first.rerender({ ...p12, contentVersion: "v2" });
    expect(metrics.getScrollTop()).toBe(340);

    emitWindowFocus(false);
    metrics.setScrollTop(0);
    emitWindowFocus(true);
    expect(metrics.getScrollTop()).toBe(340);

    first.unmount();

    const remountMetrics = createScrollContainer({
      scrollTop: 0,
      scrollHeight: 600,
      clientHeight: 400,
      clamp: true,
    });
    const remount = mountReturnScroll(remountMetrics, p12);
    expect(remountMetrics.getScrollTop()).toBe(200);
    remountMetrics.setScrollHeight(1200);
    remount.rerender({ ...p12, contentVersion: "v2" });
    expect(remountMetrics.getScrollTop()).toBe(340);
  });

  it("绿点（含省略 isWaitingConfirmation 默认 false）切回/重聚焦滚底、贴底跟随、上翻超阈值不拽底", () => {
    const metrics = createScrollContainer({
      scrollTop: 0,
      scrollHeight: 1000,
      clientHeight: 400,
    });
    const hook = mountReturnScroll(metrics, {
      runId: 12,
      isActive: true,
      isRunning: true,
      isInitialized: true,
      contentVersion: "v1",
    });
    expect(metrics.getScrollTop()).toBe(600);

    metrics.setScrollHeight(1300);
    hook.rerender({
      runId: 12,
      isActive: true,
      isRunning: true,
      isInitialized: true,
      contentVersion: "v2",
    });
    expect(metrics.getScrollTop()).toBe(900);

    // 距底 80px 仍在阈值内，继续贴底跟随
    metrics.setScrollTop(820);
    act(() => {
      hook.result.current.handleScroll(metrics.node);
    });
    metrics.setScrollHeight(1500);
    hook.rerender({
      runId: 12,
      isActive: true,
      isRunning: true,
      isInitialized: true,
      contentVersion: "v3",
    });
    expect(metrics.getScrollTop()).toBe(1100);

    // 手动上翻超过 80px，不再拽底
    metrics.setScrollTop(700);
    act(() => {
      hook.result.current.handleScroll(metrics.node);
    });
    metrics.setScrollHeight(1800);
    hook.rerender({
      runId: 12,
      isActive: true,
      isRunning: true,
      isInitialized: true,
      contentVersion: "v4",
    });
    expect(metrics.getScrollTop()).toBe(700);

    // 切离再切回滚底
    hook.rerender({
      runId: 12,
      isActive: false,
      isRunning: true,
      isInitialized: true,
      contentVersion: "v4",
    });
    hook.rerender({
      runId: 12,
      isActive: true,
      isRunning: true,
      isInitialized: true,
      contentVersion: "v4",
    });
    expect(metrics.getScrollTop()).toBe(1400);

    // 失焦期间内容增长，重聚焦滚底
    metrics.setScrollTop(500);
    emitWindowFocus(false);
    metrics.setScrollHeight(2000);
    emitWindowFocus(true);
    expect(metrics.getScrollTop()).toBe(1600);

    // 待应用 bottom 在转为蓝点后回退已保存偏移
    writeTeamCollabReturnState(createTeamCollabReturnStateWriter(15), {
      scrollOffset: 222,
    });
    const fallbackMetrics = createScrollContainer({
      scrollTop: 0,
      scrollHeight: 1200,
      clientHeight: 400,
    });
    const fallbackHook = mountReturnScroll(fallbackMetrics, {
      runId: 15,
      isActive: true,
      isRunning: true,
      isInitialized: false,
      contentVersion: "v1",
    });
    fallbackHook.rerender({
      runId: 15,
      isActive: true,
      isRunning: false,
      isInitialized: true,
      contentVersion: "v1",
    });
    expect(fallbackMetrics.getScrollTop()).toBe(222);

    const noFallbackMetrics = createScrollContainer({
      scrollTop: 0,
      scrollHeight: 1200,
      clientHeight: 400,
    });
    const noFallbackHook = mountReturnScroll(noFallbackMetrics, {
      runId: 16,
      isActive: true,
      isRunning: true,
      isInitialized: false,
      contentVersion: "v1",
    });
    noFallbackHook.rerender({
      runId: 16,
      isActive: true,
      isRunning: false,
      isInitialized: true,
      contentVersion: "v1",
    });
    expect(noFallbackMetrics.getScrollTop()).toBe(0);
  });

  it("橘红 token：激活/已激活到达/未初始化或零高度延迟消费/外部 clear 回退/消费后切子 Tab 保位", () => {
    const key = teamCollabConfirmReturnScrollKey(12);
    const resize = installMockResizeObserver();
    const metrics = createScrollContainer({
      scrollTop: 0,
      scrollHeight: 1400,
      clientHeight: 0,
    });

    const token1 = requestConfirmReturnScroll(key);
    const hook = mountReturnScroll(metrics, {
      runId: 12,
      isActive: false,
      isRunning: true,
      isWaitingConfirmation: true,
      isInitialized: false,
      contentVersion: "v1",
    });
    expect(peekConfirmReturnScrollToken(key)).toBe(token1);

    // 激活但未初始化且零高度：不消费
    hook.rerender({
      runId: 12,
      isActive: true,
      isRunning: true,
      isWaitingConfirmation: true,
      isInitialized: false,
      contentVersion: "v1",
    });
    expect(peekConfirmReturnScrollToken(key)).toBe(token1);
    expect(metrics.getScrollTop()).toBe(0);

    // 已初始化但仍零高度：不消费
    hook.rerender({
      runId: 12,
      isActive: true,
      isRunning: true,
      isWaitingConfirmation: true,
      isInitialized: true,
      contentVersion: "v1",
    });
    expect(peekConfirmReturnScrollToken(key)).toBe(token1);
    expect(metrics.getScrollTop()).toBe(0);

    // ResizeObserver 可见后滚底并消费，且写入最新底部偏移
    metrics.setClientHeight(400);
    resize.trigger();
    expect(metrics.getScrollTop()).toBe(1000);
    expect(peekConfirmReturnScrollToken(key)).toBeNull();
    expect(readTeamCollabReturnState(12)).toEqual({ scrollOffset: 1000 });

    // 消费后（hard confirm 仍为 true）上翻并切子 Tab 返回保持位置
    metrics.setScrollTop(280);
    act(() => {
      hook.result.current.handleScroll(metrics.node);
    });
    hook.rerender({
      runId: 12,
      isActive: false,
      isRunning: true,
      isWaitingConfirmation: true,
      isInitialized: true,
      contentVersion: "v1",
    });
    metrics.setScrollTop(0);
    hook.rerender({
      runId: 12,
      isActive: true,
      isRunning: true,
      isWaitingConfirmation: true,
      isInitialized: true,
      contentVersion: "v1",
    });
    expect(metrics.getScrollTop()).toBe(280);

    // 已处于 isActive === true 时新 token 到达立即滚底并消费
    let token2 = 0;
    act(() => {
      token2 = requestConfirmReturnScroll(key);
    });
    flushRaf();
    expect(token2).toBeGreaterThan(token1);
    expect(metrics.getScrollTop()).toBe(1000);
    expect(peekConfirmReturnScrollToken(key)).toBeNull();

    // 外部 clear 后回退保存偏移而不误滚底
    writeTeamCollabReturnState(createTeamCollabReturnStateWriter(13), {
      scrollOffset: 310,
    });
    const key13 = teamCollabConfirmReturnScrollKey(13);
    requestConfirmReturnScroll(key13);
    const metrics13 = createScrollContainer({
      scrollTop: 0,
      scrollHeight: 1200,
      clientHeight: 400,
    });
    const hook13 = mountReturnScroll(metrics13, {
      runId: 13,
      isActive: true,
      isRunning: false,
      isInitialized: false,
      contentVersion: "v1",
    });
    act(() => {
      clearConfirmReturnScrollIntent(key13);
    });
    hook13.rerender({
      runId: 13,
      isActive: true,
      isRunning: false,
      isInitialized: true,
      contentVersion: "v1",
    });
    expect(metrics13.getScrollTop()).toBe(310);

    // 无保存偏移时外部 clear 停顶部不滚底
    const key14 = teamCollabConfirmReturnScrollKey(14);
    requestConfirmReturnScroll(key14);
    const metrics14 = createScrollContainer({
      scrollTop: 0,
      scrollHeight: 1200,
      clientHeight: 400,
    });
    const hook14 = mountReturnScroll(metrics14, {
      runId: 14,
      isActive: true,
      isRunning: false,
      isInitialized: false,
      contentVersion: "v1",
    });
    act(() => {
      clearConfirmReturnScrollIntent(key14);
    });
    hook14.rerender({
      runId: 14,
      isActive: true,
      isRunning: false,
      isInitialized: true,
      contentVersion: "v1",
    });
    expect(metrics14.getScrollTop()).toBe(0);
    resize.restore();
  });

  it("零高度与等待恢复期间不覆写有效偏移，runId 切换保存旧偏移并重置未记录蓝点到 0", () => {
    writeTeamCollabReturnState(createTeamCollabReturnStateWriter(20), {
      scrollOffset: 410,
    });
    const metrics = createScrollContainer({
      scrollTop: 0,
      scrollHeight: 1200,
      clientHeight: 0,
    });
    const hook = mountReturnScroll(metrics, {
      runId: 20,
      isActive: true,
      isRunning: false,
      isInitialized: false,
      contentVersion: "v1",
    });
    // 等待恢复期间滚动/零高度离开/卸载都不覆写 410
    act(() => {
      hook.result.current.handleScroll(metrics.node);
    });
    hook.rerender({
      runId: 20,
      isActive: false,
      isRunning: false,
      isInitialized: false,
      contentVersion: "v1",
    });
    expect(readTeamCollabReturnState(20)).toEqual({ scrollOffset: 410 });

    // 恢复可见后切换 runId 保存旧 runId 偏移，且新无记录蓝点重置到 0
    metrics.setClientHeight(400);
    hook.rerender({
      runId: 20,
      isActive: true,
      isRunning: false,
      isInitialized: true,
      contentVersion: "v1",
    });
    expect(metrics.getScrollTop()).toBe(410);
    metrics.setScrollTop(520);
    hook.rerender({
      runId: 21,
      isActive: true,
      isRunning: false,
      isInitialized: true,
      contentVersion: "v1",
    });
    expect(readTeamCollabReturnState(20)).toEqual({ scrollOffset: 520 });
    expect(metrics.getScrollTop()).toBe(0);

    // 卸载保存离开前偏移
    metrics.setScrollTop(175);
    hook.unmount();
    expect(readTeamCollabReturnState(21)).toEqual({ scrollOffset: 175 });
  });

  it("独立门控隔离：handleScroll/remember/focus/ResizeObserver/contentVersion/null ref", () => {
    const resize = installMockResizeObserver();

    // 1. null ref：不抛错且不挂载 ResizeObserver；卸载时 !node 兜底不抛错
    const nullRefHook = renderHook(() => {
      const ref = useRef<HTMLDivElement | null>(null);
      return useTeamCollabReturnScroll({
        scrollRef: ref,
        runId: 30,
        isActive: true,
        isRunning: false,
        isInitialized: true,
        contentVersion: "v1",
      });
    });
    expect(resize.instances).toHaveLength(0);
    nullRefHook.unmount();

    // 2. handleScroll 双条件独立：pending 非空但高度>0、pending 为空但高度=0 均不覆写
    writeTeamCollabReturnState(createTeamCollabReturnStateWriter(31), {
      scrollOffset: 410,
    });
    const m31 = createScrollContainer({
      scrollTop: 0,
      scrollHeight: 1200,
      clientHeight: 400,
    });
    const h31 = mountReturnScroll(m31, {
      runId: 31,
      isActive: true,
      isRunning: false,
      isInitialized: false,
      contentVersion: "v1",
    });
    m31.setScrollTop(50);
    act(() => {
      h31.result.current.handleScroll(m31.node);
    });
    expect(readTeamCollabReturnState(31)).toEqual({ scrollOffset: 410 });
    h31.rerender({
      runId: 31,
      isActive: true,
      isRunning: false,
      isInitialized: true,
      contentVersion: "v1",
    });
    expect(m31.getScrollTop()).toBe(410);
    m31.setClientHeight(0);
    m31.setScrollTop(0);
    act(() => {
      h31.result.current.handleScroll(m31.node);
    });
    expect(readTeamCollabReturnState(31)).toEqual({ scrollOffset: 410 });
    // pending 为空但 clientHeight===0 时离开，rememberReturnState 不覆写
    h31.rerender({
      runId: 31,
      isActive: false,
      isRunning: false,
      isInitialized: true,
      contentVersion: "v1",
    });
    expect(readTeamCollabReturnState(31)).toEqual({ scrollOffset: 410 });
    // previous.isActive === false 时切换 runId 不覆写旧偏移，且切到新无记录蓝点仍重置到 0
    m31.setClientHeight(400);
    m31.setScrollTop(99);
    h31.rerender({
      runId: 32,
      isActive: true,
      isRunning: false,
      isInitialized: true,
      contentVersion: "v1",
    });
    expect(readTeamCollabReturnState(31)).toEqual({ scrollOffset: 410 });
    expect(m31.getScrollTop()).toBe(0);
    // 保持 isActive===true 改 contentVersion 不应覆写已保存偏移或回滚到旧值
    writeTeamCollabReturnState(createTeamCollabReturnStateWriter(32), {
      scrollOffset: 340,
    });
    m31.setScrollTop(500);
    h31.rerender({
      runId: 32,
      isActive: true,
      isRunning: false,
      isInitialized: true,
      contentVersion: "v2",
    });
    expect(readTeamCollabReturnState(32)).toEqual({ scrollOffset: 340 });
    expect(m31.getScrollTop()).toBe(500);
    // 保持 windowFocused===true 且触发 focus effect 重跑时，不误保存也不误还原
    h31.rerender({
      runId: 32,
      isActive: true,
      isRunning: true,
      isInitialized: true,
      contentVersion: "v2",
    });
    expect(readTeamCollabReturnState(32)).toEqual({ scrollOffset: 340 });
    expect(m31.getScrollTop()).toBe(500);
    // 失焦态 (wasFocused=false, windowFocused=false) 触发重跑不误保存也不误还原
    emitWindowFocus(false);
    expect(readTeamCollabReturnState(32)).toEqual({ scrollOffset: 500 });
    m31.setScrollTop(777);
    h31.rerender({
      runId: 32,
      isActive: true,
      isRunning: false,
      isInitialized: true,
      contentVersion: "v2",
    });
    expect(readTeamCollabReturnState(32)).toEqual({ scrollOffset: 500 });
    expect(m31.getScrollTop()).toBe(777);
    // isActive===false 时失焦重聚焦不误还原
    h31.rerender({
      runId: 32,
      isActive: false,
      isRunning: false,
      isInitialized: true,
      contentVersion: "v2",
    });
    m31.setScrollTop(0);
    emitWindowFocus(true);
    expect(m31.getScrollTop()).toBe(0);
    h31.unmount();

    // 3. ResizeObserver：高度未从 0 变 >0 或 !isActive 时均不误恢复/消费
    const key33 = teamCollabConfirmReturnScrollKey(33);
    requestConfirmReturnScroll(key33);
    const m33 = createScrollContainer({
      scrollTop: 0,
      scrollHeight: 1200,
      clientHeight: 0,
    });
    const h33 = mountReturnScroll(m33, {
      runId: 33,
      isActive: false,
      isRunning: false,
      isInitialized: true,
      contentVersion: "v1",
    });
    resize.trigger();
    expect(peekConfirmReturnScrollToken(key33)).not.toBeNull();
    m33.setClientHeight(400);
    resize.trigger();
    expect(peekConfirmReturnScrollToken(key33)).not.toBeNull();
    h33.unmount();

    writeTeamCollabReturnState(createTeamCollabReturnStateWriter(34), {
      scrollOffset: 340,
    });
    const m34 = createScrollContainer({
      scrollTop: 100,
      scrollHeight: 1200,
      clientHeight: 400,
    });
    const h34 = mountReturnScroll(m34, {
      runId: 34,
      isActive: true,
      isRunning: false,
      isInitialized: true,
      contentVersion: "v1",
    });
    m34.setScrollTop(100);
    resize.trigger();
    expect(m34.getScrollTop()).toBe(100);
    h34.unmount();

    // 高度 400->0 后再次在 0 触发 RO（previousHeight===0 && nextHeight===0），不得误置 pending 阻塞后续滚动保存
    writeTeamCollabReturnState(createTeamCollabReturnStateWriter(36), {
      scrollOffset: 340,
    });
    const m36 = createScrollContainer({
      scrollTop: 0,
      scrollHeight: 1200,
      clientHeight: 400,
    });
    const h36 = mountReturnScroll(m36, {
      runId: 36,
      isActive: true,
      isRunning: false,
      isInitialized: true,
      contentVersion: "v1",
    });
    m36.setClientHeight(0);
    resize.trigger();
    resize.trigger();
    m36.setClientHeight(400);
    m36.setScrollTop(50);
    act(() => {
      h36.result.current.handleScroll(m36.node);
    });
    expect(readTeamCollabReturnState(36)).toEqual({ scrollOffset: 50 });
    h36.unmount();

    // 4. 绿点 contentVersion 贴底跟随后，isInitialized=false 或 clientHeight=0 不滚底
    const m35 = createScrollContainer({
      scrollTop: 0,
      scrollHeight: 1000,
      clientHeight: 400,
    });
    const h35 = mountReturnScroll(m35, {
      runId: 35,
      isActive: true,
      isRunning: true,
      isInitialized: true,
      contentVersion: "v1",
    });
    expect(m35.getScrollTop()).toBe(600);
    m35.setScrollHeight(1400);
    h35.rerender({
      runId: 35,
      isActive: true,
      isRunning: true,
      isInitialized: false,
      contentVersion: "v2",
    });
    expect(m35.getScrollTop()).toBe(600);
    m35.setClientHeight(0);
    h35.rerender({
      runId: 35,
      isActive: true,
      isRunning: true,
      isInitialized: true,
      contentVersion: "v3",
    });
    expect(m35.getScrollTop()).toBe(600);
    h35.unmount();
    resize.restore();
  });
});

describe("TeamCollabOverviewPanel 与桥接层集成", () => {
  it("Panel 默认 isWaitingConfirmation=false 绿点滚底；延迟初始化期间不提前消费橘红 token，完成后滚底并持久化", async () => {
    let resolveEvents!: (val: { events: WorkflowRunEventRecord[] }) => void;
    listWorkflowRunEventsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveEvents = resolve;
        }),
    );
    const key = teamCollabConfirmReturnScrollKey(12);
    const token = requestConfirmReturnScroll(key);
    const detail = mkDetail({ status: "completed" }, [mkNode("succeeded")]);

    const emptyFeedRender = renderPanel({
      detail: mkDetail({ id: 99, status: "completed" }, []),
    });
    expect(
      emptyFeedRender.container.querySelector(".tf-feed-notice"),
    ).not.toBeNull();
    emptyFeedRender.unmount();

    const { container, unmount } = renderPanel({ detail });
    const stream = container.querySelector(
      ".room-stream.team-feed",
    ) as HTMLDivElement;
    const ctrl = attachScrollMetrics(stream, {
      scrollTop: 0,
      scrollHeight: 1600,
      clientHeight: 500,
    });
    expect(peekConfirmReturnScrollToken(key)).toBe(token);

    await act(async () => {
      resolveEvents({ events: [mkEvt(1, 12)] });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(peekConfirmReturnScrollToken(key)).toBeNull();
    });
    expect(ctrl.getScrollTop()).toBe(1100);

    ctrl.setScrollTop(260);
    fireEvent.scroll(stream);
    expect(readTeamCollabReturnState(12)).toEqual({ scrollOffset: 260 });
    unmount();

    // 运行中且省略 isWaitingConfirmation -> 默认 false -> 滚底
    const runningDetail = mkDetail({ status: "running" }, [mkNode("running")]);
    const runningRender = renderPanel({ detail: runningDetail });
    const runningStream = runningRender.container.querySelector(
      ".room-stream.team-feed",
    ) as HTMLDivElement;
    const runningCtrl = attachScrollMetrics(runningStream, {
      scrollTop: 0,
      scrollHeight: 1400,
      clientHeight: 500,
    });
    runningRender.rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel detail={runningDetail} isActive={false} />
      </I18nProvider>,
    );
    runningRender.rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel detail={runningDetail} isActive={true} />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(runningCtrl.getScrollTop()).toBe(900);
    });
    runningRender.unmount();

    // isWaitingConfirmation=true 且无 token -> 不滚底，保留已保存偏移
    writeTeamCollabReturnState(createTeamCollabReturnStateWriter(12), {
      scrollOffset: 300,
    });
    const waitRender = renderPanel({
      detail: runningDetail,
      isWaitingConfirmation: true,
    });
    const waitStream = waitRender.container.querySelector(
      ".room-stream.team-feed",
    ) as HTMLDivElement;
    const waitCtrl = attachScrollMetrics(waitStream, {
      scrollTop: 0,
      scrollHeight: 1400,
      clientHeight: 500,
    });
    waitRender.rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          detail={runningDetail}
          isActive={false}
          isWaitingConfirmation={true}
        />
      </I18nProvider>,
    );
    waitRender.rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          detail={runningDetail}
          isActive={true}
          isWaitingConfirmation={true}
        />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(waitCtrl.getScrollTop()).toBe(300);
    });
    waitRender.unmount();
  });

  it("useWorkflowBridgeActions 按 externalWaitingConfirmSessionIds 命中/未命中/省略透传 isWaitingConfirmation", async () => {
    const detail = mkDetail({ status: "running" }, [mkNode("running")]);

    const cases: Array<{
      name: string;
      waiting?: ReadonlySet<number>;
      expectedScroll: number;
    }> = [
      { name: "命中", waiting: new Set([-12]), expectedScroll: 200 },
      { name: "未命中", waiting: new Set([999]), expectedScroll: 1000 },
      { name: "省略", waiting: undefined, expectedScroll: 1000 },
    ];

    for (const c of cases) {
      resetTeamCollabReturnStateCacheForTests();
      writeTeamCollabReturnState(createTeamCollabReturnStateWriter(12), {
        scrollOffset: 200,
      });
      const { result } = renderHook(
        () =>
          useWorkflowBridgeActions({
            runsByDisplaySessionId: { [-12]: detail },
            openMemberSessionIdsByRunId: {},
            sessionsById: new Map(),
            selectedDisplaySessionId: -12,
            ...(c.waiting !== undefined
              ? { externalWaitingConfirmSessionIds: c.waiting }
              : {}),
            onOpenMemberTab: vi.fn(),
            onSelectSessionId: vi.fn(),
            onActivateSessionsView: vi.fn(),
            refreshRuns: vi.fn().mockResolvedValue([]),
            refreshSessions: vi.fn().mockResolvedValue([]),
            loadLocalIssues: vi.fn().mockResolvedValue([]),
            onNoticeError: vi.fn(),
          }),
        { wrapper: zhWrapper },
      );

      const node = result.current.renderTeamCollabContent?.({
        isActive: true,
        onOpenFilePath: vi.fn(),
        onOpenDiffPath: vi.fn(),
        onOpenChangesDrawer: vi.fn(),
      });
      const view = render(<I18nProvider fixedLocale="zh">{node}</I18nProvider>);
      const stream = (await waitFor(() => {
        const el = view.container.querySelector(".room-stream.team-feed");
        expect(el).not.toBeNull();
        return el;
      })) as HTMLDivElement;
      const ctrl = attachScrollMetrics(stream, {
        scrollTop: 0,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      view.rerender(
        <I18nProvider fixedLocale="zh">
          {result.current.renderTeamCollabContent?.({
            isActive: false,
            onOpenFilePath: vi.fn(),
            onOpenDiffPath: vi.fn(),
            onOpenChangesDrawer: vi.fn(),
          })}
        </I18nProvider>,
      );
      view.rerender(
        <I18nProvider fixedLocale="zh">
          {result.current.renderTeamCollabContent?.({
            isActive: true,
            onOpenFilePath: vi.fn(),
            onOpenDiffPath: vi.fn(),
            onOpenChangesDrawer: vi.fn(),
          })}
        </I18nProvider>,
      );
      await waitFor(() => {
        expect(ctrl.getScrollTop()).toBe(c.expectedScroll);
      });
      view.unmount();
    }
  });

  it("useSingleWindowWorkflowBridge 暴露 runsByDisplaySessionId 与 resolveDisplaySessionId 并透传 waiting 状态", async () => {
    const waitingDetail = mkDetail(
      { status: "running", anchorSessionId: 501 },
      [mkNode("running", 501)],
    );
    listWorkflowRunsMock.mockResolvedValue({ runs: [waitingDetail] });
    writeTeamCollabReturnState(createTeamCollabReturnStateWriter(12), {
      scrollOffset: 240,
    });
    const session = makeAgentSession({ sessionId: 501, projectId: 1 });
    const projects = [{ id: 1 }];
    const allSessions = [session];
    const unreadAttentionSessionIds = new Set<number>();
    const pendingPermissionSessionIds = new Set<number>([501]);
    const setSelectedSessionId = vi.fn();
    const onSelectRealSession = vi.fn();
    const onOpenRealSessionById = vi.fn().mockResolvedValue(undefined);
    const onActivateSessionsView = vi.fn();
    const onTouchProjectMru = vi.fn();
    const refreshSessions = vi.fn().mockResolvedValue(allSessions);
    const loadLocalIssues = vi.fn().mockResolvedValue([]);
    const onNoticeError = vi.fn();

    const { result } = renderHook(
      () =>
        useSingleWindowWorkflowBridge({
          projects,
          allSessions,
          selectedSessionId: 501,
          activeView: "sessions",
          isDraftActive: false,
          projectScope: "all",
          unreadAttentionSessionIds,
          attentionBadgeCount: 0,
          pendingPermissionSessionIds,
          setSelectedSessionId,
          onSelectRealSession,
          onOpenRealSessionById,
          onActivateSessionsView,
          onTouchProjectMru,
          refreshSessions,
          loadLocalIssues,
          onNoticeError,
        }),
      { wrapper: zhWrapper },
    );

    await waitFor(() => {
      expect(result.current.runsByDisplaySessionId[501]?.run.id).toBe(12);
    });
    expect(result.current.resolveDisplaySessionId(501)).toMatchObject({
      displaySessionId: 501,
      runId: 12,
    });
    expect(result.current.externalWaitingConfirmSessionIds.has(501)).toBe(true);

    const view = render(
      <I18nProvider fixedLocale="zh">
        {result.current.sessionsPaneProps.renderTeamCollabContent?.({
          isActive: true,
          onOpenFilePath: vi.fn(),
          onOpenDiffPath: vi.fn(),
          onOpenChangesDrawer: vi.fn(),
        })}
      </I18nProvider>,
    );
    const stream = (await waitFor(() => {
      const el = view.container.querySelector(".room-stream.team-feed");
      expect(el).not.toBeNull();
      return el;
    })) as HTMLDivElement;
    const ctrl = attachScrollMetrics(stream, {
      scrollTop: 0,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    view.rerender(
      <I18nProvider fixedLocale="zh">
        {result.current.sessionsPaneProps.renderTeamCollabContent?.({
          isActive: false,
          onOpenFilePath: vi.fn(),
          onOpenDiffPath: vi.fn(),
          onOpenChangesDrawer: vi.fn(),
        })}
      </I18nProvider>,
    );
    view.rerender(
      <I18nProvider fixedLocale="zh">
        {result.current.sessionsPaneProps.renderTeamCollabContent?.({
          isActive: true,
          onOpenFilePath: vi.fn(),
          onOpenDiffPath: vi.fn(),
          onOpenChangesDrawer: vi.fn(),
        })}
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(ctrl.getScrollTop()).toBe(240);
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
