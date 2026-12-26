import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AgentPermissionRequest,
  AgentStreamEventEnvelope,
} from "../agent-stream-types";
import {
  clearMessageStreamReturnState,
  createMessageStreamReturnStateWriter,
  resetMessageStreamReturnStateCacheForTests,
  writeMessageStreamReturnState,
} from "../message-stream/message-stream-return-state";
import { shouldAutoScrollJsonSessionOnReturn } from "../message-stream/message-stream-return-scroll";
import { AgentMessageStreamView } from "../message-stream/agent-message-stream";
import type { MessageStreamState } from "../message-stream/message-stream-types";
import { clearAgentMessageStreamCacheForTest } from "../message-stream/use-agent-message-stream";
import { clearWorkspaceFileExistenceCacheForTest } from "../message-stream/use-workspace-file-existence";
import { clearAgentModelsCacheForTest } from "../composer/agent-models-cache";
import { clearAgentSlashCommandsCacheForTest } from "../composer/agent-slash-commands-cache";
import { clearComposerDraftCacheForTest } from "../composer/use-agent-composer";
import { clearAgentSkillsCacheForTesting } from "../../../shared/agent-skills/use-agent-skills";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { WorkflowMemberTabHost } from "../workflow-run/workflow-member-tab-host";
import { AgentSessionView } from "./agent-session-view";
import { JsonSessionWorkspaceHost } from "./json-session-workspace-host";
import type { SessionWorkspaceEntry } from "./session-workspace-pane";

const mocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: AgentStreamEventEnvelope }) => void;
  }>,
}));

const windowMocks = vi.hoisted(() => ({
  focusListeners: new Set<(event: { payload: boolean }) => void>(),
  isFocused: vi.fn(async () => true),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (
      eventName: string,
      callback: (event: { payload: AgentStreamEventEnvelope }) => void,
    ) => {
      const entry = { eventName, callback };
      mocks.listeners.push(entry);
      return Promise.resolve(() => {
        const index = mocks.listeners.indexOf(entry);
        if (index >= 0) mocks.listeners.splice(index, 1);
      });
    },
  ),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: windowMocks.isFocused,
    onFocusChanged: (handler: (event: { payload: boolean }) => void) => {
      windowMocks.focusListeners.add(handler);
      return Promise.resolve(() => {
        windowMocks.focusListeners.delete(handler);
      });
    },
  }),
}));

vi.mock("../agent-session-commands", () => ({
  readAgentTimeline: vi.fn(),
  readTimelineItemAtOffset: vi.fn(),
  resumeAgentSession: vi.fn(),
  sendAgentMessage: vi.fn(),
  steerAgentTurn: vi.fn(),
  cancelAgentTurn: vi.fn(),
  respondAgentPermission: vi.fn(),
  setAgentModel: vi.fn(),
  setAgentThinking: vi.fn(),
  setAgentMode: vi.fn(),
  listAgentModels: vi.fn(),
  listAgentProfileModels: vi.fn(),
  listAgentModes: vi.fn(),
  saveAgentAttachment: vi.fn(),
}));

vi.mock("../session-create/standalone-session-commands", () => ({
  listVisibleEnabledAgentProfiles: vi.fn(async () => []),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/api/path", () => ({
  homeDir: vi.fn().mockResolvedValue("/Users/tester"),
}));
vi.mock("../../../shared/agent-skills/agent-skill-commands", () => ({
  AGENT_SKILLS_UPDATED_EVENT: "agent-skills-updated",
  listAgentSkills: vi.fn(async () => ({
    skills: [],
    globalStatus: "ready",
    projectStatus: "ready",
    lastError: null,
  })),
  refreshAgentSkills: vi.fn(async () => ({ changedCount: 0 })),
  reconcileSavedAgentSkills: vi.fn(),
  subscribeAgentSkillsUpdated: vi.fn(() => () => {}),
}));
vi.mock("../agent-slash-commands", () => ({
  listAgentSlashCommands: vi.fn(async () => ({
    commands: [],
    availability: "pending_connection",
  })),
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

const { readAgentTimeline, listAgentModels, listAgentModes } =
  await import("../agent-session-commands");

function installManualRafQueue() {
  let nextId = 1;
  const queue: Array<{ id: number; callback: FrameRequestCallback }> = [];
  const origRaf = window.requestAnimationFrame;
  const origCancel = window.cancelAnimationFrame;
  window.requestAnimationFrame = (cb) => {
    const id = nextId++;
    queue.push({ id, callback: cb });
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    const idx = queue.findIndex((item) => item.id === id);
    if (idx >= 0) queue.splice(idx, 1);
  };
  return {
    flush: () => {
      act(() => {
        const pending = [...queue];
        queue.length = 0;
        for (const item of pending) {
          item.callback(performance.now());
        }
      });
    },
    restore: () => {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancel;
    },
  };
}

function mockScrollBox(
  element: HTMLElement,
  metrics: { clientHeight: number; scrollHeight: number },
) {
  Object.defineProperty(element, "clientHeight", {
    configurable: true,
    get: () => metrics.clientHeight,
  });
  Object.defineProperty(element, "scrollHeight", {
    configurable: true,
    get: () => metrics.scrollHeight,
  });
  let current = element.scrollTop;
  Object.defineProperty(element, "scrollTop", {
    configurable: true,
    get: () => current,
    set: (value: number) => {
      current = Math.min(
        Math.max(value, 0),
        Math.max(0, metrics.scrollHeight - metrics.clientHeight),
      );
    },
  });
}

function withScrollLayout(
  metrics: { clientHeight: number; scrollHeight: number },
  run: () => void,
): void {
  const host = HTMLElement.prototype;
  const prevClient = Object.getOwnPropertyDescriptor(host, "clientHeight");
  const prevScroll = Object.getOwnPropertyDescriptor(host, "scrollHeight");
  const prevTop = Object.getOwnPropertyDescriptor(host, "scrollTop");
  const scrollTops = new WeakMap<Element, number>();
  Object.defineProperty(host, "clientHeight", {
    configurable: true,
    get: () => metrics.clientHeight,
  });
  Object.defineProperty(host, "scrollHeight", {
    configurable: true,
    get: () => metrics.scrollHeight,
  });
  Object.defineProperty(host, "scrollTop", {
    configurable: true,
    get() {
      return scrollTops.get(this) ?? 0;
    },
    set(value: number) {
      const maxOffset = Math.max(
        0,
        metrics.scrollHeight - metrics.clientHeight,
      );
      const box = {
        value: Math.min(Math.max(value, 0), maxOffset),
      };
      Object.defineProperty(this, "scrollTop", {
        configurable: true,
        get: () => box.value,
        set: (next: number) => {
          box.value = Math.min(Math.max(next, 0), maxOffset);
        },
      });
    },
  });
  try {
    run();
  } finally {
    if (prevClient) Object.defineProperty(host, "clientHeight", prevClient);
    else delete (host as { clientHeight?: number }).clientHeight;
    if (prevScroll) Object.defineProperty(host, "scrollHeight", prevScroll);
    else delete (host as { scrollHeight?: number }).scrollHeight;
    if (prevTop) Object.defineProperty(host, "scrollTop", prevTop);
    else delete (host as { scrollTop?: number }).scrollTop;
  }
}

function emitEvent(payload: AgentStreamEventEnvelope) {
  act(() => {
    for (const listener of [...mocks.listeners]) {
      if (listener.eventName === "agent-session-stream-event") {
        listener.callback({ payload });
      }
    }
  });
}

function emitFocus(focused: boolean) {
  act(() => {
    for (const listener of [...windowMocks.focusListeners]) {
      listener({ payload: focused });
    }
  });
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function setupTimeline(
  text: string,
  extra?: { pendingPermissions?: AgentPermissionRequest[] },
) {
  vi.mocked(readAgentTimeline).mockResolvedValue({
    items: [{ type: "assistant_message", text, messageId: "a1" }] as never,
    effort: null,
    model: null,
    ...(extra?.pendingPermissions
      ? { pendingPermissions: extra.pendingPermissions }
      : {}),
  } as never);
}

const permRequest: AgentPermissionRequest = {
  id: "perm-1",
  kind: "tool",
  actions: [{ id: "allow", label: "Allow", behavior: "allow" }],
};

beforeEach(() => {
  clearAgentMessageStreamCacheForTest();
  clearAgentModelsCacheForTest();
  clearAgentSlashCommandsCacheForTest();
  clearAgentSkillsCacheForTesting();
  clearWorkspaceFileExistenceCacheForTest();
  resetMessageStreamReturnStateCacheForTests();
  mocks.listeners.length = 0;
  windowMocks.focusListeners.clear();
  windowMocks.isFocused.mockReset().mockResolvedValue(true);
  vi.mocked(readAgentTimeline).mockReset();
  vi.mocked(listAgentModels)
    .mockReset()
    .mockResolvedValue({
      capabilities: {
        modelTypeLabel: "Codex",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: true,
        supportsModes: true,
        supportsTuiResume: false,
      },
      models: [],
    });
  vi.mocked(listAgentModes)
    .mockReset()
    .mockResolvedValue({
      modes: [],
      currentModeId: null,
    } as never);
});

afterEach(() => {
  clearAgentMessageStreamCacheForTest();
  clearAgentSkillsCacheForTesting();
  clearComposerDraftCacheForTest();
  resetMessageStreamReturnStateCacheForTests();
});

describe("Issue #597 JSON session return scroll regressions", () => {
  it.each([
    {
      label: "completed issue",
      issueStatus: "completed" as const,
      isCompletedSession: false,
    },
    {
      label: "cancelled issue",
      issueStatus: "cancelled" as const,
      isCompletedSession: false,
    },
    {
      label: "standalone completed session",
      issueStatus: null,
      isCompletedSession: true,
    },
  ])(
    "R1a: $label 首次打开（无返回位置记录）推进 rAF 与失焦聚焦均保持顶部 0",
    async ({ label, issueStatus, isCompletedSession }) => {
      const raf = installManualRafQueue();
      try {
        setupTimeline(`完成态正文 ${label}`);
        const { container } = render(
          <AgentSessionView
            projectId={1}
            sessionId={10}
            agentType="codex"
            sessionStatus="closed"
            issueStatus={issueStatus}
            isCompletedSession={isCompletedSession}
            isTurnRunning={false}
            isActive
          />,
        );
        const scroll = container.querySelector(
          ".agents-message-stream__scroll",
        ) as HTMLElement;
        mockScrollBox(scroll, { clientHeight: 100, scrollHeight: 500 });
        await waitFor(() =>
          expect(screen.getByText(`完成态正文 ${label}`)).toBeInTheDocument(),
        );
        raf.flush();
        expect(scroll.scrollTop).toBe(0);

        emitFocus(false);
        emitFocus(true);
        raf.flush();
        await flushMicrotasks();
        expect(scroll.scrollTop).toBe(0);
      } finally {
        raf.restore();
      }
    },
  );

  it("R1b: 完成态滚到顶部 0 后重挂载，loading 期(scrollHeight===clientHeight)不得提前清 pending 并滚到底部", async () => {
    const raf = installManualRafQueue();
    try {
      let resolveTimeline!: (value: unknown) => void;
      vi.mocked(readAgentTimeline).mockReturnValue(
        new Promise((resolve) => {
          resolveTimeline = resolve;
        }) as never,
      );
      writeMessageStreamReturnState(createMessageStreamReturnStateWriter(10), {
        scrollOffset: 0,
        wasTurnRunning: false,
      });

      const metrics = { clientHeight: 100, scrollHeight: 100 };
      let view!: ReturnType<typeof render>;
      withScrollLayout(metrics, () => {
        view = render(
          <AgentSessionView
            projectId={1}
            sessionId={10}
            agentType="codex"
            sessionStatus="closed"
            issueStatus="completed"
            isTurnRunning={false}
            isActive
          />,
        );
      });
      const scroll = view.container.querySelector(
        ".agents-message-stream__scroll",
      ) as HTMLElement;
      mockScrollBox(scroll, metrics);

      await act(async () => {
        resolveTimeline({
          items: [
            {
              type: "assistant_message",
              text: "完成态正文 R1b",
              messageId: "a1",
            },
          ],
          effort: null,
          model: null,
        });
        await Promise.resolve();
        await Promise.resolve();
      });
      metrics.scrollHeight = 500;
      await waitFor(() =>
        expect(screen.getByText("完成态正文 R1b")).toBeInTheDocument(),
      );
      raf.flush();
      expect(scroll.scrollTop).toBe(0);
    } finally {
      raf.restore();
    }
  });

  it("R2a-prop: 权限待确认（isTurnRunning=true + pendingPermissions），OS 失焦聚焦应保持 180", async () => {
    const raf = installManualRafQueue();
    try {
      setupTimeline("权限待确认 R2a-prop", {
        pendingPermissions: [permRequest],
      });
      const { container } = render(
        <AgentSessionView
          projectId={1}
          sessionId={10}
          agentType="codex"
          sessionStatus="running"
          issueStatus="running"
          isTurnRunning
          isActive
        />,
      );
      const scroll = container.querySelector(
        ".agents-message-stream__scroll",
      ) as HTMLElement;
      mockScrollBox(scroll, { clientHeight: 100, scrollHeight: 500 });
      await waitFor(() =>
        expect(screen.getByText("权限待确认 R2a-prop")).toBeInTheDocument(),
      );
      raf.flush();
      await flushMicrotasks();
      expect(scroll.scrollTop).toBe(0);

      scroll.scrollTop = 180;
      fireEvent.scroll(scroll);
      emitFocus(false);
      emitFocus(true);
      raf.flush();
      await flushMicrotasks();

      expect(scroll.scrollTop).toBe(180);
    } finally {
      raf.restore();
    }
  });

  it("R2a-prop-cached: 已有缓存 180 后重挂载且 timeline 延迟返回 pendingPermissions，不得因陈旧 bottom 跳底", async () => {
    const raf = installManualRafQueue();
    try {
      let resolveTimeline!: (value: unknown) => void;
      vi.mocked(readAgentTimeline).mockReturnValue(
        new Promise((resolve) => {
          resolveTimeline = resolve;
        }) as never,
      );
      writeMessageStreamReturnState(createMessageStreamReturnStateWriter(10), {
        scrollOffset: 180,
        wasTurnRunning: false,
      });

      const metrics = { clientHeight: 100, scrollHeight: 100 };
      let view!: ReturnType<typeof render>;
      withScrollLayout(metrics, () => {
        view = render(
          <AgentSessionView
            projectId={1}
            sessionId={10}
            agentType="codex"
            sessionStatus="running"
            issueStatus="running"
            isTurnRunning
            isActive
          />,
        );
      });
      const scroll = view.container.querySelector(
        ".agents-message-stream__scroll",
      ) as HTMLElement;
      mockScrollBox(scroll, metrics);

      metrics.scrollHeight = 500;
      await act(async () => {
        resolveTimeline({
          items: [
            {
              type: "assistant_message",
              text: "缓存待确认 R2a-prop-cached",
              messageId: "a1",
            },
          ],
          effort: null,
          model: null,
          pendingPermissions: [permRequest],
        });
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() =>
        expect(
          screen.getByText("缓存待确认 R2a-prop-cached"),
        ).toBeInTheDocument(),
      );
      raf.flush();
      await flushMicrotasks();

      expect(scroll.scrollTop).toBe(180);
    } finally {
      raf.restore();
    }
  });

  it("R2a-prop-first-no-cache: 首次挂载无缓存且 timeline 延迟返回 pendingPermissions，保持顶部 0 不跳底", async () => {
    const raf = installManualRafQueue();
    try {
      let resolveTimeline!: (value: unknown) => void;
      vi.mocked(readAgentTimeline).mockReturnValue(
        new Promise((resolve) => {
          resolveTimeline = resolve;
        }) as never,
      );

      const metrics = { clientHeight: 100, scrollHeight: 100 };
      let view!: ReturnType<typeof render>;
      withScrollLayout(metrics, () => {
        view = render(
          <AgentSessionView
            projectId={1}
            sessionId={10}
            agentType="codex"
            sessionStatus="running"
            issueStatus="running"
            isTurnRunning
            isActive
          />,
        );
      });
      const scroll = view.container.querySelector(
        ".agents-message-stream__scroll",
      ) as HTMLElement;
      mockScrollBox(scroll, metrics);

      await act(async () => {
        resolveTimeline({
          items: [
            {
              type: "assistant_message",
              text: "无缓存待确认 R2a-prop-first-no-cache",
              messageId: "a1",
            },
          ],
          effort: null,
          model: null,
          pendingPermissions: [permRequest],
        });
        await Promise.resolve();
        await Promise.resolve();
      });
      metrics.scrollHeight = 500;
      await waitFor(() =>
        expect(
          screen.getByText("无缓存待确认 R2a-prop-first-no-cache"),
        ).toBeInTheDocument(),
      );
      raf.flush();
      await flushMicrotasks();

      expect(scroll.scrollTop).toBe(0);
    } finally {
      raf.restore();
    }
  });

  it("R2a-stream: 实时 turn_started + permission_requested flush 后（即使 prop isTurnRunning=false），OS 失焦聚焦应保持 180", async () => {
    const raf = installManualRafQueue();
    try {
      setupTimeline("权限待确认 R2a-stream");
      const { container } = render(
        <AgentSessionView
          projectId={1}
          sessionId={10}
          agentType="codex"
          sessionStatus="running"
          issueStatus="review"
          isTurnRunning={false}
          isActive
        />,
      );
      const scroll = container.querySelector(
        ".agents-message-stream__scroll",
      ) as HTMLElement;
      mockScrollBox(scroll, { clientHeight: 100, scrollHeight: 500 });
      await waitFor(() =>
        expect(screen.getByText("权限待确认 R2a-stream")).toBeInTheDocument(),
      );
      raf.flush();
      await flushMicrotasks();
      expect(scroll.scrollTop).toBe(0);

      emitEvent({
        projectId: 1,
        sessionId: 10,
        seq: 1,
        epoch: "e1",
        event: { type: "turn_started", turnId: "t1" },
      });
      emitEvent({
        projectId: 1,
        sessionId: 10,
        seq: 2,
        epoch: "e1",
        event: { type: "permission_requested", request: permRequest },
      });
      raf.flush();
      raf.flush();
      await flushMicrotasks();
      expect(scroll.scrollTop).toBe(0);

      scroll.scrollTop = 180;
      fireEvent.scroll(scroll);
      emitFocus(false);
      emitFocus(true);
      raf.flush();
      await flushMicrotasks();

      expect(scroll.scrollTop).toBe(180);
    } finally {
      raf.restore();
    }
  });

  it.each([
    {
      label: "review/non-running",
      nextSessionStatus: "running" as const,
      nextIssueStatus: "review" as const,
    },
    {
      label: "completed/closed",
      nextSessionStatus: "closed" as const,
      nextIssueStatus: "completed" as const,
    },
  ])(
    "R4: 离开时运行中、失焦期转为 $label，返回聚焦时保持离开位置 180",
    async ({ label, nextSessionStatus, nextIssueStatus }) => {
      const raf = installManualRafQueue();
      try {
        setupTimeline(`运行转待确认或完成 ${label}`);
        const { container, rerender } = render(
          <AgentSessionView
            projectId={1}
            sessionId={10}
            agentType="codex"
            sessionStatus="running"
            issueStatus="running"
            isTurnRunning
            isActive
          />,
        );
        const scroll = container.querySelector(
          ".agents-message-stream__scroll",
        ) as HTMLElement;
        mockScrollBox(scroll, { clientHeight: 100, scrollHeight: 500 });
        await waitFor(() =>
          expect(
            screen.getByText(`运行转待确认或完成 ${label}`),
          ).toBeInTheDocument(),
        );
        raf.flush();
        await flushMicrotasks();

        scroll.scrollTop = 180;
        fireEvent.scroll(scroll);
        emitFocus(false);
        rerender(
          <AgentSessionView
            projectId={1}
            sessionId={10}
            agentType="codex"
            sessionStatus={nextSessionStatus}
            issueStatus={nextIssueStatus}
            isTurnRunning={false}
            isActive
          />,
        );
        emitFocus(true);
        raf.flush();
        await flushMicrotasks();

        expect(scroll.scrollTop).toBe(180);
      } finally {
        raf.restore();
      }
    },
  );

  it("Control: 纯运行中（无 pendingPermissions），OS 失焦聚焦应定位到底部 400", async () => {
    const raf = installManualRafQueue();
    try {
      setupTimeline("纯运行中 Control");
      const { container } = render(
        <AgentSessionView
          projectId={1}
          sessionId={10}
          agentType="codex"
          sessionStatus="running"
          issueStatus="running"
          isTurnRunning
          isActive
        />,
      );
      const scroll = container.querySelector(
        ".agents-message-stream__scroll",
      ) as HTMLElement;
      mockScrollBox(scroll, { clientHeight: 100, scrollHeight: 500 });
      await waitFor(() =>
        expect(screen.getByText("纯运行中 Control")).toBeInTheDocument(),
      );
      raf.flush();
      await flushMicrotasks();

      scroll.scrollTop = 180;
      fireEvent.scroll(scroll);
      emitFocus(false);
      emitFocus(true);
      raf.flush();
      await flushMicrotasks();

      expect(scroll.scrollTop).toBe(400);
    } finally {
      raf.restore();
    }
  });

  it("shouldAutoScrollJsonSessionOnReturn 逐条件隔离与 attention 默认值校验", () => {
    // 省略 attention 默认视为 "none"
    expect(
      shouldAutoScrollJsonSessionOnReturn({
        effectiveTurnStatus: "running",
        pendingPermissionsCount: 0,
      }),
    ).toBe(true);

    // 显式 attention="none" 正例
    expect(
      shouldAutoScrollJsonSessionOnReturn({
        effectiveTurnStatus: "running",
        pendingPermissionsCount: 0,
        attention: "none",
      }),
    ).toBe(true);

    // 单翻转 effectiveTurnStatus
    expect(
      shouldAutoScrollJsonSessionOnReturn({
        effectiveTurnStatus: "idle",
        pendingPermissionsCount: 0,
        attention: "none",
      }),
    ).toBe(false);

    // 单翻转 pendingPermissionsCount
    expect(
      shouldAutoScrollJsonSessionOnReturn({
        effectiveTurnStatus: "running",
        pendingPermissionsCount: 1,
        attention: "none",
      }),
    ).toBe(false);

    // 单翻转 attention="requested"
    expect(
      shouldAutoScrollJsonSessionOnReturn({
        effectiveTurnStatus: "running",
        pendingPermissionsCount: 0,
        attention: "requested",
      }),
    ).toBe(false);
  });

  it("AgentMessageStreamView 在 isInitialized=false 期间不提前消耗待恢复 offset=0（即便 isTurnRunning=true）", () => {
    const raf = installManualRafQueue();
    try {
      clearMessageStreamReturnState(9);
      writeMessageStreamReturnState(createMessageStreamReturnStateWriter(9), {
        scrollOffset: 0,
        wasTurnRunning: false,
      });

      const baseState: MessageStreamState = {
        entries: [],
        turnStatus: "idle",
        usage: null,
        pendingPermissions: [],
        mode: null,
        model: null,
        effort: null,
        lastSeq: null,
        lastError: null,
        turnInterrupted: false,
        interruptedStopReason: null,
        subagentInterrupted: false,
        subagents: [],
        isInitialized: false,
        expandedEntryIds: [],
        entryLoadErrors: {},
        unclaimedUserEchoId: null,
      };
      const metrics = { clientHeight: 100, scrollHeight: 100 };
      let view!: ReturnType<typeof render>;
      withScrollLayout(metrics, () => {
        view = render(
          <AgentMessageStreamView
            state={baseState}
            sessionId={9}
            isActive
            autoScrollOnActivate={false}
            isTurnRunning
            sessionFileLinks={undefined}
          />,
        );
      });
      const scroll = view.container.querySelector(
        ".agents-message-stream__scroll",
      ) as HTMLElement;
      mockScrollBox(scroll, metrics);

      metrics.scrollHeight = 500;
      view.rerender(
        <AgentMessageStreamView
          state={{
            ...baseState,
            isInitialized: true,
            entries: [
              {
                id: "a1",
                kind: "assistant_message",
                item: {
                  type: "assistant_message",
                  text: "已加载内容",
                  messageId: "a1",
                },
              },
            ],
          }}
          sessionId={9}
          isActive
          autoScrollOnActivate={false}
          isTurnRunning
          sessionFileLinks={undefined}
        />,
      );
      raf.flush();
      expect(scroll.scrollTop).toBe(0);
    } finally {
      raf.restore();
    }
  });

  it("AgentSessionView attention='requested' 时失焦聚焦保持 180；省略 attention 时默认滚到底部 400", async () => {
    const raf = installManualRafQueue();
    try {
      setupTimeline("attention 门控校验");
      const { container, rerender } = render(
        <AgentSessionView
          projectId={1}
          sessionId={10}
          agentType="codex"
          sessionStatus="running"
          attention="requested"
          issueStatus="running"
          isTurnRunning
          isActive
        />,
      );
      const scroll = container.querySelector(
        ".agents-message-stream__scroll",
      ) as HTMLElement;
      mockScrollBox(scroll, { clientHeight: 100, scrollHeight: 500 });
      await waitFor(() =>
        expect(screen.getByText("attention 门控校验")).toBeInTheDocument(),
      );
      raf.flush();
      await flushMicrotasks();
      expect(scroll.scrollTop).toBe(0);

      scroll.scrollTop = 180;
      fireEvent.scroll(scroll);
      emitFocus(false);
      emitFocus(true);
      raf.flush();
      await flushMicrotasks();
      expect(scroll.scrollTop).toBe(180);

      // 省略 attention 默认视为 "none"，运行态切窗聚焦应滚到底部 400
      rerender(
        <AgentSessionView
          projectId={1}
          sessionId={10}
          agentType="codex"
          sessionStatus="running"
          issueStatus="running"
          isTurnRunning
          isActive
        />,
      );
      await flushMicrotasks();
      scroll.scrollTop = 180;
      fireEvent.scroll(scroll);
      emitFocus(false);
      emitFocus(true);
      raf.flush();
      await flushMicrotasks();
      expect(scroll.scrollTop).toBe(400);
    } finally {
      raf.restore();
    }
  });

  it("JsonSessionWorkspaceHost 将 workspace.attention='requested' 透传给 AgentSessionView", async () => {
    const raf = installManualRafQueue();
    try {
      setupTimeline("宿主透传 attention");
      const workspace: SessionWorkspaceEntry = {
        sessionId: 10,
        projectId: 1,
        issueId: 5,
        agentType: "codex",
        agentProfileId: 1,
        agentProfileName: "Codex",
        sessionStatus: "running",
        attention: "requested",
        issueStatus: "running",
        isTurnRunning: true,
        displayMode: "json",
        logPath: "/tmp/runtime/session-10.jsonl",
        runtimeLogPath: null,
        activeWorkspaceTab: "session",
        changeTab: null,
        fileTab: null,
        openSubagentIds: [],
        toolTabs: [],
        workspacePath: null,
      };
      const { container } = render(
        <JsonSessionWorkspaceHost
          completed={false}
          isCurrent
          projectId={1}
          workspace={workspace}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />,
      );
      const scroll = container.querySelector(
        ".agents-message-stream__scroll",
      ) as HTMLElement;
      mockScrollBox(scroll, { clientHeight: 100, scrollHeight: 500 });
      await waitFor(() =>
        expect(screen.getByText("宿主透传 attention")).toBeInTheDocument(),
      );
      raf.flush();
      await flushMicrotasks();
      expect(scroll.scrollTop).toBe(0);

      scroll.scrollTop = 180;
      fireEvent.scroll(scroll);
      emitFocus(false);
      emitFocus(true);
      raf.flush();
      await flushMicrotasks();
      expect(scroll.scrollTop).toBe(180);
    } finally {
      raf.restore();
    }
  });

  it("WorkflowMemberTabHost 真实渲染 JSON 会话透传 attention='requested' 保持 0/180，切为 'none' 后滚底 400", async () => {
    const raf = installManualRafQueue();
    try {
      setupTimeline("WorkflowMemberTabHost JSON 透传 attention");
      const waitingSession = makeAgentSession({
        sessionId: 302,
        projectId: 1,
        issueId: 5,
        agentType: "codex",
        displayMode: "json",
        status: "running",
        attention: "requested",
        issueStatus: "running",
        isTurnRunning: true,
        logPath: "/tmp/runtime/session-302.jsonl",
      });
      const { container, rerender } = render(
        <I18nProvider fixedLocale="zh">
          <WorkflowMemberTabHost isActive session={waitingSession} />
        </I18nProvider>,
      );
      const scroll = container.querySelector(
        ".agents-message-stream__scroll",
      ) as HTMLElement;
      mockScrollBox(scroll, { clientHeight: 100, scrollHeight: 500 });
      await waitFor(() =>
        expect(
          screen.getByText("WorkflowMemberTabHost JSON 透传 attention"),
        ).toBeInTheDocument(),
      );
      raf.flush();
      await flushMicrotasks();
      expect(scroll.scrollTop).toBe(0);

      scroll.scrollTop = 180;
      fireEvent.scroll(scroll);
      emitFocus(false);
      emitFocus(true);
      raf.flush();
      await flushMicrotasks();
      expect(scroll.scrollTop).toBe(180);

      rerender(
        <I18nProvider fixedLocale="zh">
          <WorkflowMemberTabHost
            isActive
            session={{ ...waitingSession, attention: "none" }}
          />
        </I18nProvider>,
      );
      await flushMicrotasks();
      scroll.scrollTop = 180;
      fireEvent.scroll(scroll);
      emitFocus(false);
      emitFocus(true);
      raf.flush();
      await flushMicrotasks();
      expect(scroll.scrollTop).toBe(400);
    } finally {
      raf.restore();
    }
  });
});
