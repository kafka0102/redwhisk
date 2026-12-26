import { act, fireEvent, render, renderHook } from "@testing-library/react";
import { createElement, memo } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import type { ToolCallDetail } from "../agent-stream-types";
import { AgentsSessionPane } from "../session-pane/agents-session-pane";
import { AgentSessionView } from "../session-pane/agent-session-view";
import type { SessionWorkspaceEntry } from "../session-pane/session-workspace-pane";
import { buildAgentsSessionPaneProps } from "../single-window/single-window-sessions-pane-props";
import { useSingleWindowSessionActions } from "../single-window/use-single-window-session-actions";
import { AgentMessageCards } from "./agent-message-cards";
import { createInitialState } from "./message-stream-reducer";
import type {
  MessageStreamEntry,
  MessageStreamState,
} from "./message-stream-types";
import { projectMessageStream } from "./output-source";
import type { SessionFileLinks } from "./session-file-links";
import { SubagentActivityGroupCard } from "./subagent-activity-card";
import type { SubagentDisplayItem } from "./subagent-roster";
import { useAgentMessageStream } from "./use-agent-message-stream";
import { useExpandTimelineEntry } from "./use-expand-timeline-entry";
import { WorklogGroupCard } from "./worklog-group-card";

const spies = vi.hoisted(() => ({
  readTimelineItemAtOffset: vi.fn(),
  readAgentTimeline: vi.fn(async () => ({
    items: [],
    effort: null,
    model: null,
    windowEndOffset: 0,
    pendingPermissions: [],
  })),
  subscribeAgentSessionStream: vi.fn(async () => () => {}),
  subagentWindowFocusCalls: 0,
  toolCallRenderIds: [] as string[],
  workspaceHostRenderedSessionIds: [] as number[],
  agentSessionViewStateProps: [] as MessageStreamState[],
}));

vi.mock("../agent-session-commands", () => ({
  readTimelineItemAtOffset: spies.readTimelineItemAtOffset,
  readAgentTimeline: spies.readAgentTimeline,
  resumeAgentSession: vi.fn(),
  switchAgentSessionDisplayMode: vi.fn(),
  updateAgentSessionTitle: vi.fn(),
}));

vi.mock("./agent-stream-events", () => ({
  subscribeAgentSessionStream: spies.subscribeAgentSessionStream,
}));

vi.mock("../../../shared/window/use-window-focus", () => ({
  useWindowFocus: () => {
    spies.subagentWindowFocusCalls += 1;
    return true;
  },
  useWindowFocusState: () => {
    spies.subagentWindowFocusCalls += 1;
    return { isFocused: true, isNativeSupported: true };
  },
}));

vi.mock("../../../shared/workspace/workspace-commands", () => ({
  statProjectWorktreeFile: vi.fn(() => Promise.reject(new Error("not found"))),
  statProjectWorktreeFiles: vi.fn(
    async ({ filePaths }: { filePaths: string[] }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: false })),
    }),
  ),
  readSessionImagePreview: vi.fn(() => Promise.reject(new Error("not found"))),
  readProjectWorktreeFile: vi.fn(() => Promise.reject(new Error("not found"))),
}));

vi.mock("./tool-call-card", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./tool-call-card")>();
  const RealToolCallCard = actual.ToolCallCard;
  return {
    ...actual,
    ToolCallCard: (props: Parameters<typeof RealToolCallCard>[0]) => {
      if (props.entryId) {
        spies.toolCallRenderIds.push(props.entryId);
      }
      return createElement(RealToolCallCard, props);
    },
  };
});

vi.mock("./agent-message-stream", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./agent-message-stream")>();
  const RealView = actual.AgentMessageStreamView;
  return {
    ...actual,
    AgentMessageStreamView: (props: Parameters<typeof RealView>[0]) => {
      spies.agentSessionViewStateProps.push(props.state);
      return createElement(RealView, props);
    },
  };
});

vi.mock("../session-pane/session-workspace-pane", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../session-pane/session-workspace-pane")
    >();
  type RealPaneProps = Parameters<typeof actual.SessionWorkspacePane>[0];
  const SpyPane = memo((props: RealPaneProps) => {
    spies.workspaceHostRenderedSessionIds.push(props.workspace.sessionId);
    return createElement("div", {
      "data-testid": `mock-workspace-pane-${props.workspace.sessionId}`,
      hidden: !props.isCurrent,
      onMouseDown: () =>
        props.onAcknowledgeSessionAttention(props.workspace.sessionId),
    });
  });
  return {
    ...actual,
    SessionWorkspacePane: SpyPane,
  };
});

function makeToolEntry(
  id: string,
  detail: ToolCallDetail,
  status: "running" | "completed" = "completed",
  logOffset?: number,
): MessageStreamEntry {
  return {
    id,
    kind: "tool_call",
    item: {
      type: "tool_call",
      callId: id,
      name: detail.type,
      detail,
      status,
    },
    ...(logOffset !== undefined ? { logOffset } : {}),
  };
}

function makeAssistantEntry(id: string, text: string): MessageStreamEntry {
  return {
    id,
    kind: "assistant_message",
    item: {
      type: "assistant_message",
      messageId: id,
      text,
    },
  };
}

function makeCollabEntry(id: string, subagentId: string): MessageStreamEntry {
  return {
    id,
    kind: "tool_call",
    item: {
      type: "tool_call",
      callId: id,
      name: "spawn_agent",
      detail: {
        type: "collab_agent",
        prompt: "inspect",
        receiverThreadIds: [subagentId],
      },
      status: "completed",
    },
  };
}

const SESSION_LINKS: SessionFileLinks = {
  projectId: 1,
  sessionId: 42,
  workspacePath: "/workspace/repo",
  homePath: "/home/dev",
  openFilePath: () => {},
};

beforeEach(() => {
  spies.readTimelineItemAtOffset.mockReset();
  spies.readAgentTimeline.mockClear();
  spies.subscribeAgentSessionStream.mockClear();
  spies.subagentWindowFocusCalls = 0;
  spies.toolCallRenderIds = [];
  spies.workspaceHostRenderedSessionIds = [];
  spies.agentSessionViewStateProps = [];
});

describe("useExpandTimelineEntry 引用稳定性", () => {
  it("state 变化时返回函数引用保持不变，切换 projectId / sessionId 时更新", async () => {
    const dispatch = vi.fn();
    const entry = makeToolEntry(
      "c1",
      { type: "shell", command: "ls" },
      "completed",
      128,
    );
    const state1: MessageStreamState = {
      ...createInitialState(),
      entries: [entry],
      isInitialized: true,
    };
    const state2: MessageStreamState = {
      ...state1,
      entries: [...state1.entries, makeAssistantEntry("a1", "done")],
    };

    const { result, rerender } = renderHook(
      ({
        projectId,
        sessionId,
        state,
      }: {
        projectId: number;
        sessionId: number;
        state: MessageStreamState;
      }) => useExpandTimelineEntry(projectId, sessionId, state, dispatch),
      {
        initialProps: { projectId: 1, sessionId: 10, state: state1 },
        wrapper: ({ children }) => <I18nProvider>{children}</I18nProvider>,
      },
    );

    const fn1 = result.current;
    rerender({ projectId: 1, sessionId: 10, state: state2 });
    expect(result.current).toBe(fn1);

    rerender({ projectId: 2, sessionId: 10, state: state2 });
    const fn2 = result.current;
    expect(fn2).not.toBe(fn1);

    rerender({ projectId: 2, sessionId: 11, state: state2 });
    expect(result.current).not.toBe(fn2);

    // 验证异步错误仍读取最新 tRef，以及折叠/无正文/缺条目/竞态取消分支
    const entryWithBody = makeToolEntry(
      "c-body",
      { type: "shell", command: "ls", output: "ok" },
      "completed",
      256,
    );
    rerender({
      projectId: 2,
      sessionId: 11,
      state: { ...state2, entries: [entry, entryWithBody] },
    });

    act(() => {
      result.current("c1", false);
      result.current("missing-id", true);
      result.current("c-body", true);
    });
    expect(spies.readTimelineItemAtOffset).not.toHaveBeenCalled();

    let resolveStale!: (value: unknown) => void;
    let rejectStale!: (reason?: unknown) => void;
    spies.readTimelineItemAtOffset.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStale = resolve;
        }),
    );
    act(() => {
      result.current("c1", true);
    });
    spies.readTimelineItemAtOffset.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectStale = reject;
        }),
    );
    act(() => {
      result.current("c1", true);
    });
    rerender({
      projectId: 2,
      sessionId: 12,
      state: { ...state2, entries: [entry, entryWithBody] },
    });
    await act(async () => {
      resolveStale(entryWithBody.item);
      rejectStale(new Error("stale fail"));
      await Promise.resolve();
    });
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "RESTORE_ENTRY_BODY" }),
    );
    expect(dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "SET_ENTRY_LOAD_ERROR" }),
    );

    spies.readTimelineItemAtOffset.mockRejectedValueOnce(
      new Error("read failed"),
    );
    act(() => {
      result.current("c1", true);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "SET_ENTRY_LOAD_ERROR",
        entryId: "c1",
      }),
    );
  });
});

describe("WorklogGroupCard / SubagentActivityGroupCard / AgentMessageCards memo 链路", () => {
  it("WorklogGroupCard 自定义 comparator 仅在本组条目或状态变更时重渲染", () => {
    const w1 = makeToolEntry("w1", { type: "read", path: "a.ts" });
    const w2 = makeToolEntry("w2", { type: "read", path: "b.ts" });
    const onExpand = vi.fn();
    const onLightbox = vi.fn();

    const { container, rerender } = render(
      <I18nProvider>
        <WorklogGroupCard
          entries={[w1, w2]}
          viewedImagePaths={["img.png"]}
          onEntryExpandedChange={onExpand}
          sessionFileLinks={SESSION_LINKS}
          onOpenImageLightbox={onLightbox}
        />
      </I18nProvider>,
    );
    const worklogHead = container.querySelector(
      ".agents-message__worklog-head",
    );
    expect(worklogHead).not.toBeNull();
    fireEvent.click(worklogHead!);
    expect(spies.toolCallRenderIds).toEqual(["w1", "w2"]);

    spies.toolCallRenderIds = [];
    // 省略 expandedEntryIds / entryLoadErrors 时命中默认空常量比较分支，不重渲染
    rerender(
      <I18nProvider>
        <WorklogGroupCard
          entries={[w1, w2]}
          viewedImagePaths={["img.png"]}
          onEntryExpandedChange={onExpand}
          sessionFileLinks={SESSION_LINKS}
          onOpenImageLightbox={onLightbox}
        />
      </I18nProvider>,
    );
    expect(spies.toolCallRenderIds).toEqual([]);

    // 模拟 groupMessageStreamBlocks 重建外层数组 + 无关条目展开/报错
    rerender(
      <I18nProvider>
        <WorklogGroupCard
          entries={[w1, w2]}
          viewedImagePaths={["img.png"]}
          expandedEntryIds={["other-entry"]}
          entryLoadErrors={{ "other-entry": "unrelated error" }}
          onEntryExpandedChange={onExpand}
          sessionFileLinks={SESSION_LINKS}
          onOpenImageLightbox={onLightbox}
        />
      </I18nProvider>,
    );
    expect(spies.toolCallRenderIds).toEqual([]);

    // 本组 entry 展开变更 -> 精确重渲染
    rerender(
      <I18nProvider>
        <WorklogGroupCard
          entries={[w1, w2]}
          viewedImagePaths={["img.png"]}
          expandedEntryIds={["w1"]}
          entryLoadErrors={{ "other-entry": "unrelated error" }}
          onEntryExpandedChange={onExpand}
          sessionFileLinks={SESSION_LINKS}
          onOpenImageLightbox={onLightbox}
        />
      </I18nProvider>,
    );
    expect(spies.toolCallRenderIds).toEqual(["w1", "w2"]);

    spies.toolCallRenderIds = [];
    // 本组 entry error 变更 -> 精确重渲染
    rerender(
      <I18nProvider>
        <WorklogGroupCard
          entries={[w1, w2]}
          viewedImagePaths={["img.png"]}
          expandedEntryIds={["w1"]}
          entryLoadErrors={{ w2: "load failed" }}
          onEntryExpandedChange={onExpand}
          sessionFileLinks={SESSION_LINKS}
          onOpenImageLightbox={onLightbox}
        />
      </I18nProvider>,
    );
    expect(spies.toolCallRenderIds).toEqual(["w1", "w2"]);

    spies.toolCallRenderIds = [];
    // entries 中元素引用替换 -> 精确重渲染
    rerender(
      <I18nProvider>
        <WorklogGroupCard
          entries={[w1, { ...w2 }]}
          viewedImagePaths={["img.png"]}
          expandedEntryIds={["w1"]}
          entryLoadErrors={{ w2: "load failed" }}
          onEntryExpandedChange={onExpand}
          sessionFileLinks={SESSION_LINKS}
          onOpenImageLightbox={onLightbox}
        />
      </I18nProvider>,
    );
    expect(spies.toolCallRenderIds).toEqual(["w1", "w2"]);

    spies.toolCallRenderIds = [];
    const w3 = makeToolEntry("w3", { type: "read", path: "c.ts" });
    rerender(
      <I18nProvider>
        <WorklogGroupCard
          entries={[w1, w2, w3]}
          viewedImagePaths={["img.png"]}
          expandedEntryIds={["w1"]}
          entryLoadErrors={{ w2: "load failed" }}
          onEntryExpandedChange={onExpand}
          sessionFileLinks={SESSION_LINKS}
          onOpenImageLightbox={onLightbox}
        />
      </I18nProvider>,
    );
    expect(spies.toolCallRenderIds).toEqual(["w1", "w2", "w3"]);
  });

  it("SubagentActivityGroupCard 自定义 comparator 仅在相关 props 变更时重渲染", () => {
    const collab = makeCollabEntry("c1", "sub-1");
    const subagent: SubagentDisplayItem = {
      subagentId: "sub-1",
      title: "Worker",
      status: "completed",
      isRunning: false,
      latestSummary: "ok",
      lastActivityOrder: 1,
      endedOrder: 2,
      startedAtMs: 1000,
      endedAtMs: 2000,
      ordinal: 1,
    };
    const onOpenTab = vi.fn();

    const { rerender } = render(
      <I18nProvider>
        <SubagentActivityGroupCard
          entries={[collab]}
          subagents={[subagent]}
          agentLabel="Codex"
          activeSubagentId={null}
          isActive={true}
          onOpenSubagentTab={onOpenTab}
        />
      </I18nProvider>,
    );
    expect(spies.subagentWindowFocusCalls).toBe(1);

    // 外层数组重建但元素引用相同 -> 不重渲染
    rerender(
      <I18nProvider>
        <SubagentActivityGroupCard
          entries={[collab]}
          subagents={[subagent]}
          agentLabel="Codex"
          activeSubagentId={null}
          isActive={true}
          onOpenSubagentTab={onOpenTab}
        />
      </I18nProvider>,
    );
    expect(spies.subagentWindowFocusCalls).toBe(1);

    // isActive 变更 -> 精确重渲染
    rerender(
      <I18nProvider>
        <SubagentActivityGroupCard
          entries={[collab]}
          subagents={[subagent]}
          agentLabel="Codex"
          activeSubagentId={null}
          isActive={false}
          onOpenSubagentTab={onOpenTab}
        />
      </I18nProvider>,
    );
    expect(spies.subagentWindowFocusCalls).toBe(2);

    // entries 长度变化 -> 精确重渲染
    const collab2 = makeCollabEntry("c2", "sub-1");
    rerender(
      <I18nProvider>
        <SubagentActivityGroupCard
          entries={[collab, collab2]}
          subagents={[subagent]}
          agentLabel="Codex"
          activeSubagentId={null}
          isActive={false}
          onOpenSubagentTab={onOpenTab}
        />
      </I18nProvider>,
    );
    expect(spies.subagentWindowFocusCalls).toBe(3);

    rerender(
      <I18nProvider>
        <SubagentActivityGroupCard entries={[]} />
      </I18nProvider>,
    );
    expect(spies.subagentWindowFocusCalls).toBe(4);
  });

  it("AgentMessageCards 追加末尾条目时，前序 WorklogGroupCard 与 SubagentActivityGroupCard 不重渲染", () => {
    const w1 = makeToolEntry("w1", { type: "read", path: "a.ts" });
    const w2 = makeToolEntry("w2", { type: "read", path: "b.ts" });
    const collab = makeCollabEntry("c1", "sub-1");
    const a1 = makeAssistantEntry("a1", "first message");
    const a2 = makeAssistantEntry("a2", "second message");
    const subagent: SubagentDisplayItem = {
      subagentId: "sub-1",
      title: "Worker",
      status: "completed",
      isRunning: false,
      latestSummary: "done",
      lastActivityOrder: 1,
      endedOrder: 2,
      startedAtMs: 1000,
      endedAtMs: 2000,
      ordinal: 1,
    };
    const subagents = [subagent];
    const onExpand = vi.fn();
    const onOpenSubagent = vi.fn();

    const { container, rerender } = render(
      <I18nProvider>
        <AgentMessageCards
          entries={[w1, w2, collab, a1]}
          sessionFileLinks={SESSION_LINKS}
          subagents={subagents}
          onEntryExpandedChange={onExpand}
          onOpenSubagentTab={onOpenSubagent}
        />
      </I18nProvider>,
    );

    // 展开 WorklogGroupCard 以观测组内 ToolCallCard 渲染次数
    const worklogHead = container.querySelector(
      ".agents-message__worklog-head",
    );
    expect(worklogHead).not.toBeNull();
    fireEvent.click(worklogHead!);

    spies.toolCallRenderIds = [];
    spies.subagentWindowFocusCalls = 0;

    // 模拟流式追加新条目（不传 expandedEntryIds / entryLoadErrors 以覆盖默认常量分支）
    rerender(
      <I18nProvider>
        <AgentMessageCards
          entries={[w1, w2, collab, a1, a2]}
          sessionFileLinks={SESSION_LINKS}
          subagents={subagents}
          onEntryExpandedChange={onExpand}
          onOpenSubagentTab={onOpenSubagent}
        />
      </I18nProvider>,
    );

    expect(spies.toolCallRenderIds).toEqual([]);
    expect(spies.subagentWindowFocusCalls).toBe(0);
  });
});

describe("projectMessageStream 与 AgentSessionViewInner 引用透传", () => {
  it("projectMessageStream 无条目被过滤时返回严格 === 原 entries 引用，有过滤时返回新数组", () => {
    const e1 = makeAssistantEntry("a1", "hello");
    const e2 = makeToolEntry("t1", { type: "shell", command: "pwd" });
    const baseState: MessageStreamState = {
      ...createInitialState(),
      entries: [e1, e2],
      isInitialized: true,
    };

    const unFilteredMain = projectMessageStream(baseState, "main", false);
    expect(unFilteredMain.entries).toBe(baseState.entries);

    const unFilteredAll = projectMessageStream(baseState, "all", false);
    expect(unFilteredAll.entries).toBe(baseState.entries);

    const stateWithBoundary: MessageStreamState = {
      ...baseState,
      entries: [
        {
          id: "turn:1",
          kind: "turn_boundary",
          item: { type: "compaction", status: "completed" },
        },
        e1,
      ],
    };
    const filteredBoundary = projectMessageStream(
      stateWithBoundary,
      "main",
      false,
    );
    expect(filteredBoundary.entries).not.toBe(stateWithBoundary.entries);
    expect(filteredBoundary.entries).toEqual([e1]);
  });

  it("AgentSessionViewInner 无过滤时直传 stream.state，不包装新 state 对象", () => {
    const streamState: MessageStreamState = {
      ...createInitialState(),
      entries: [makeAssistantEntry("a1", "hi")],
      isInitialized: true,
    };
    const stream = { state: streamState, dispatch: vi.fn() };

    const { rerender } = render(
      <I18nProvider>
        <AgentSessionView
          projectId={1}
          sessionId={10}
          agentType="codex"
          sessionStatus="running"
          isTurnRunning={false}
          stream={stream}
        />
      </I18nProvider>,
    );

    expect(spies.agentSessionViewStateProps[0]).toBe(streamState);

    rerender(
      <I18nProvider>
        <AgentSessionView
          projectId={1}
          sessionId={10}
          agentType="codex"
          sessionStatus="running"
          isTurnRunning={true}
          stream={stream}
        />
      </I18nProvider>,
    );

    expect(spies.agentSessionViewStateProps[1]).toBe(streamState);
  });

  it("useAgentMessageStream 返回值在 state 未变时保持引用相等", () => {
    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: number }) =>
        useAgentMessageStream({ projectId: 1, sessionId }),
      {
        initialProps: { sessionId: 10 },
        wrapper: ({ children }) => <I18nProvider>{children}</I18nProvider>,
      },
    );

    const firstReturn = result.current;
    rerender({ sessionId: 10 });
    expect(result.current).toBe(firstReturn);
  });
});

describe("useSingleWindowSessionActions 与 AgentsSessionPane 隐藏实例复用", () => {
  it("仅单个 session 变更时，另一未变 session 的 sessionWorkspaces 条目对象严格复用", () => {
    const s1 = makeAgentSession({
      sessionId: 1,
      projectId: 10,
      status: "running",
      isTurnRunning: false,
    });
    const s2 = makeAgentSession({
      sessionId: 2,
      projectId: 10,
      status: "running",
      isTurnRunning: false,
    });
    const sessionsById1 = new Map([
      [1, s1],
      [2, s2],
    ]);
    const getWorkspaceTabState = vi.fn(() => ({
      activeWorkspaceTab: "session" as const,
      changeTab: null,
      fileTab: null,
      openSubagentIds: [] as string[],
    }));
    const emptyRecord = {};

    const { result, rerender } = renderHook(
      ({
        sessionsById,
        selectedSession,
      }: {
        sessionsById: ReadonlyMap<number, ReturnType<typeof makeAgentSession>>;
        selectedSession: ReturnType<typeof makeAgentSession>;
      }) => {
        const { messages } = useI18n();
        return useSingleWindowSessionActions({
          sessionsById,
          selectedSession,
          setAllSessions: vi.fn(),
          refreshSessions: vi.fn(async () => []),
          setIsTransitionMenuOpen: vi.fn(),
          showCommandErrorAlert: vi.fn(),
          messages,
          workspaceCacheVersion: 1,
          getWorkspaceTabState,
          terminalPanelStateBySessionId: emptyRecord,
          browserTabsBySessionId: emptyRecord,
          clearToolTabsForSession: vi.fn(),
          clearSubagentsForSession: vi.fn(),
        });
      },
      {
        initialProps: { sessionsById: sessionsById1, selectedSession: s1 },
        wrapper: ({ children }) => <I18nProvider>{children}</I18nProvider>,
      },
    );

    // 先切换一次确保 1 和 2 都在 cachedSessionIds 内
    rerender({ sessionsById: sessionsById1, selectedSession: s2 });
    rerender({ sessionsById: sessionsById1, selectedSession: s1 });

    const beforeWs1 = result.current.sessionWorkspaces.find(
      (item) => item.sessionId === 1,
    );
    const beforeWs2 = result.current.sessionWorkspaces.find(
      (item) => item.sessionId === 2,
    );
    expect(beforeWs1).toBeDefined();
    expect(beforeWs2).toBeDefined();

    // 仅更新 session 1 的 isTurnRunning；session 2 未变化
    const s1Updated = { ...s1, isTurnRunning: true };
    const sessionsById2 = new Map([
      [1, s1Updated],
      [2, s2],
    ]);
    rerender({ sessionsById: sessionsById2, selectedSession: s1Updated });

    const afterWs1 = result.current.sessionWorkspaces.find(
      (item) => item.sessionId === 1,
    );
    const afterWs2 = result.current.sessionWorkspaces.find(
      (item) => item.sessionId === 2,
    );
    expect(afterWs1).not.toBe(beforeWs1);
    expect(afterWs2).toBe(beforeWs2);
  });

  it("useSingleWindowSessionActions 正确复用或重建含 terminal/browser toolTabs 的条目并忽略缺失 session", () => {
    const s1 = makeAgentSession({
      sessionId: 1,
      projectId: 10,
      status: "running",
      issueStatus: "running",
      isTurnRunning: false,
    });
    const s2 = makeAgentSession({
      sessionId: 2,
      projectId: 10,
      status: "running",
      issueStatus: null,
      isTurnRunning: false,
    });
    const sessionsById1 = new Map([
      [1, s1],
      [2, s2],
    ]);
    const term1 = {
      terminalSessionId: 501,
      name: "zsh",
      workingDir: "/ws",
      launchCommand: "zsh",
    };
    const terminalsBySession1 = {
      1: {
        activeTerminalSessionId: 501,
        closingTerminalSessionIds: [],
        errorMessage: null,
        height: 200,
        isCreating: false,
        isMaximized: false,
        terminals: [term1],
      },
    };
    const browserTabsBySession1 = {
      1: [{ id: 1 }],
    };
    const browserTabsBySession2 = {
      1: [{ id: 1 }, { id: 2 }],
    };
    const getWorkspaceTabState = vi.fn(() => ({
      activeWorkspaceTab: "session" as const,
      changeTab: null,
      fileTab: null,
      openSubagentIds: ["sub-1"],
    }));

    const { result, rerender } = renderHook(
      ({
        sessionsById,
        selectedSession,
        terminalPanelStateBySessionId,
        browserTabsBySessionId,
      }: {
        sessionsById: ReadonlyMap<number, ReturnType<typeof makeAgentSession>>;
        selectedSession: ReturnType<typeof makeAgentSession>;
        terminalPanelStateBySessionId: Record<
          number,
          (typeof terminalsBySession1)[1]
        >;
        browserTabsBySessionId: Record<number, Array<{ id: number }>>;
      }) => {
        const { messages } = useI18n();
        return useSingleWindowSessionActions({
          sessionsById,
          selectedSession,
          setAllSessions: vi.fn(),
          refreshSessions: vi.fn(async () => []),
          setIsTransitionMenuOpen: vi.fn(),
          showCommandErrorAlert: vi.fn(),
          messages,
          workspaceCacheVersion: 1,
          getWorkspaceTabState,
          terminalPanelStateBySessionId,
          browserTabsBySessionId,
          clearToolTabsForSession: vi.fn(),
          clearSubagentsForSession: vi.fn(),
        });
      },
      {
        initialProps: {
          sessionsById: sessionsById1,
          selectedSession: s1,
          terminalPanelStateBySessionId: terminalsBySession1,
          browserTabsBySessionId: browserTabsBySession1,
        },
        wrapper: ({ children }) => <I18nProvider>{children}</I18nProvider>,
      },
    );

    const firstWs1 = result.current.sessionWorkspaces[0];
    expect(firstWs1.toolTabs).toHaveLength(2);

    // 先切换到 s2 再切回 s1，使 cachedSessionIds 包含 [2, 1]
    rerender({
      sessionsById: sessionsById1,
      selectedSession: s2,
      terminalPanelStateBySessionId: terminalsBySession1,
      browserTabsBySessionId: browserTabsBySession1,
    });
    rerender({
      sessionsById: sessionsById1,
      selectedSession: s1,
      terminalPanelStateBySessionId: terminalsBySession1,
      browserTabsBySessionId: browserTabsBySession2,
    });
    const wsAfterBrowser2 = result.current.sessionWorkspaces.find(
      (item) => item.sessionId === 1,
    );
    expect(wsAfterBrowser2?.toolTabs).toHaveLength(3);

    // 从 sessionsById 移除 s2，覆盖 !session 跳过分支，同时保留 s1 且复用其 toolTabs
    const missingMap = new Map([[1, s1]]);
    rerender({
      sessionsById: missingMap,
      selectedSession: s1,
      terminalPanelStateBySessionId: {
        1: { ...terminalsBySession1[1], terminals: [term1] },
      },
      browserTabsBySessionId: {
        1: [...browserTabsBySession2[1]],
      },
    });
    const reusedWs1 = result.current.sessionWorkspaces.find(
      (item) => item.sessionId === 1,
    );
    expect(reusedWs1).toBe(wsAfterBrowser2);
    expect(result.current.sessionWorkspaces).toHaveLength(1);

    rerender({
      sessionsById: missingMap,
      selectedSession: s1,
      terminalPanelStateBySessionId: {
        1: { ...terminalsBySession1[1], terminals: [term1] },
      },
      browserTabsBySessionId: {
        1: [browserTabsBySession2[1][0], { id: 3 }],
      },
    });
    expect(result.current.sessionWorkspaces[0]).not.toBe(reusedWs1);
  });

  it("buildAgentsSessionPaneProps 保持 onAcknowledgeSessionAttention 稳定，隐藏 SessionWorkspacePane 不重渲染", () => {
    const s1 = makeAgentSession({
      sessionId: 1,
      projectId: 10,
      status: "running",
    });
    const ws1: SessionWorkspaceEntry = {
      sessionId: 1,
      projectId: 10,
      agentType: "codex",
      sessionStatus: "running",
      issueStatus: null,
      isTurnRunning: false,
      displayMode: "json",
      logPath: "/tmp/1.log",
      runtimeLogPath: null,
      activeWorkspaceTab: "session",
      changeTab: null,
      fileTab: null,
      toolTabs: [],
      workspacePath: "/ws",
    };
    const ws2: SessionWorkspaceEntry = {
      ...ws1,
      sessionId: 2,
      logPath: "/tmp/2.log",
    };

    const sharedCallbacks = {
      onCloseWorkspaceTab: vi.fn(),
      onDisplayModeSwitchError: vi.fn(),
      setIsSidePanelOpen: vi.fn(),
      setIsTransitionMenuOpen: vi.fn(),
      acknowledgeSessionAttention: vi.fn(),
      handleCompleteStandaloneSession: vi.fn(),
      handleRequestDeleteLinkedIssue: vi.fn(),
      handleTransitionAction: vi.fn(),
      handleTransitionMainAction: vi.fn(),
      handleDeleteSession: vi.fn(),
      handleRenameSessionTitle: vi.fn(),
      handleCreateBrowserTabForSession: vi.fn(),
      handleOpenTerminalPanelForSession: vi.fn(),
      selectWorkspaceTabForSession: vi.fn(),
      openFilePathForSession: vi.fn(),
      openChangePathForSession: vi.fn(),
      setSidePanelTab: vi.fn(),
      handleOpenSubagentTab: vi.fn(),
      handleSessionSubagentsChange: vi.fn(),
    };

    const makePaneProps = (
      workspaces: SessionWorkspaceEntry[],
      selected: typeof s1,
    ) =>
      buildAgentsSessionPaneProps({
        selectedSession: selected,
        executionMeta: undefined,
        linkedIssue: null,
        isActivityVisible: true,
        isSidePanelOpen: false,
        setIsSidePanelOpen: sharedCallbacks.setIsSidePanelOpen,
        isTransitionMenuOpen: false,
        setIsTransitionMenuOpen: sharedCallbacks.setIsTransitionMenuOpen,
        teamCollabContent: null,
        memberTabs: undefined,
        activeMemberTabSwitchLabel: null,
        transitionButtonLabel: null,
        subagents: {
          activeSubagentId: null,
          activeSubagents: [],
          clearSubagentsForSession: vi.fn(),
          effectiveSidePanelTab: "issue",
          handleOpenSubagentTab: sharedCallbacks.handleOpenSubagentTab,
          handleSessionSubagentsChange:
            sharedCallbacks.handleSessionSubagentsChange,
        },
        workspaceCache: {
          openFilePathForSession: sharedCallbacks.openFilePathForSession,
          openChangePathForSession: sharedCallbacks.openChangePathForSession,
          setSidePanelTab: sharedCallbacks.setSidePanelTab,
          selectWorkspaceTabForSession:
            sharedCallbacks.selectWorkspaceTabForSession,
        } as unknown as Parameters<
          typeof buildAgentsSessionPaneProps
        >[0]["workspaceCache"],
        toolTabs: {
          handleCreateBrowserTabForSession:
            sharedCallbacks.handleCreateBrowserTabForSession,
          handleOpenTerminalPanelForSession:
            sharedCallbacks.handleOpenTerminalPanelForSession,
        } as unknown as Parameters<
          typeof buildAgentsSessionPaneProps
        >[0]["toolTabs"],
        actions: {
          cachedSessionIds: [1, 2],
          handleDeleteSession: sharedCallbacks.handleDeleteSession,
          handleRenameSessionTitle: sharedCallbacks.handleRenameSessionTitle,
          isRenamingSessionTitle: false,
          sessionWorkspaces: workspaces,
        } as unknown as Parameters<
          typeof buildAgentsSessionPaneProps
        >[0]["actions"],
        lifecycle: {
          acknowledgeSessionAttention:
            sharedCallbacks.acknowledgeSessionAttention,
          canRenderTransitionButton: false,
          canRenderTransitionMenu: false,
          handleCompleteStandaloneSession:
            sharedCallbacks.handleCompleteStandaloneSession,
          handleRequestDeleteLinkedIssue:
            sharedCallbacks.handleRequestDeleteLinkedIssue,
          handleTransitionAction: sharedCallbacks.handleTransitionAction,
          handleTransitionMainAction:
            sharedCallbacks.handleTransitionMainAction,
          isCompletingStandalone: false,
          isDeletingAnySession: false,
          isTransitionPending: false,
          sessionTransitionPhase: null,
          transitionMenuOptions: [],
        } as unknown as Parameters<
          typeof buildAgentsSessionPaneProps
        >[0]["lifecycle"],
        onCloseWorkspaceTab: sharedCallbacks.onCloseWorkspaceTab,
        onDisplayModeSwitchError: sharedCallbacks.onDisplayModeSwitchError,
      });

    const props1 = makePaneProps([ws1, ws2], s1);
    const { container, rerender } = render(
      <I18nProvider>
        <AgentsSessionPane {...props1} />
      </I18nProvider>,
    );
    expect(spies.workspaceHostRenderedSessionIds).toEqual([1, 2]);

    const pane1El = container.querySelector(
      '[data-testid="mock-workspace-pane-1"]',
    );
    expect(pane1El).not.toBeNull();
    fireEvent.mouseDown(pane1El!);
    expect(sharedCallbacks.acknowledgeSessionAttention).toHaveBeenCalledWith(1);

    spies.workspaceHostRenderedSessionIds = [];
    const s1Updated = { ...s1, isTurnRunning: true };
    const ws1Updated = { ...ws1, isTurnRunning: true };
    const props2 = makePaneProps([ws1Updated, ws2], s1Updated);
    expect(props2.onAcknowledgeSessionAttention).toBe(
      props1.onAcknowledgeSessionAttention,
    );

    rerender(
      <I18nProvider>
        <AgentsSessionPane {...props2} />
      </I18nProvider>,
    );
    expect(spies.workspaceHostRenderedSessionIds).toEqual([1]);

    sharedCallbacks.acknowledgeSessionAttention.mockClear();
    const syntheticWs: SessionWorkspaceEntry = { ...ws1, sessionId: -1 };
    const syntheticSession = makeAgentSession({
      sessionId: -1,
      projectId: 10,
      status: "running",
    });
    const propsSynthetic = {
      ...makePaneProps([syntheticWs], syntheticSession),
      cachedSessionIds: [-1],
    };
    rerender(
      <I18nProvider>
        <AgentsSessionPane {...propsSynthetic} />
      </I18nProvider>,
    );
    const paneSyntheticEl = container.querySelector(
      '[data-testid="mock-workspace-pane--1"]',
    );
    fireEvent.mouseDown(paneSyntheticEl!);
    expect(sharedCallbacks.acknowledgeSessionAttention).not.toHaveBeenCalled();
  });
});
