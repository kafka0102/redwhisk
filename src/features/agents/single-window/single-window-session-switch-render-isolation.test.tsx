import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { memo, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import type { AgentSessionListItem } from "../agent-session-commands";
import { AgentMessageStreamView } from "../message-stream/agent-message-stream";
import { createInitialState } from "../message-stream/message-stream-reducer";
import type { MessageStreamState } from "../message-stream/message-stream-types";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import { clearSessionWorkspaceCacheForTest } from "../session-workspace/use-session-workspace-cache";
import { clearSessionToolTabsCacheForTest } from "../use-session-tool-tabs";
import { SingleWindowSessionsPane } from "./single-window-sessions-pane";

const renderSpies = vi.hoisted(() => ({
  paneRendersBySessionId: new Map<number, number>(),
  cardMapCalls: 0,
}));

vi.mock("../session-pane/session-workspace-pane", () => ({
  SessionWorkspacePane: memo(function MockSessionWorkspacePane({
    isCurrent,
    workspace,
  }: {
    isCurrent: boolean;
    workspace: { sessionId: number };
  }) {
    renderSpies.paneRendersBySessionId.set(
      workspace.sessionId,
      (renderSpies.paneRendersBySessionId.get(workspace.sessionId) ?? 0) + 1,
    );
    return (
      <div
        data-current={String(isCurrent)}
        data-testid={`iso-pane-${workspace.sessionId}`}
      />
    );
  }),
}));

vi.mock("../message-stream/reasoning-state", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../message-stream/reasoning-state")>();
  return {
    ...actual,
    isTrailingActiveReasoningBlock: (
      ...args: Parameters<typeof actual.isTrailingActiveReasoningBlock>
    ) => {
      renderSpies.cardMapCalls += 1;
      return actual.isTrailingActiveReasoningBlock(...args);
    },
  };
});

vi.mock("../../../shared/window/use-window-focus", () => ({
  useWindowFocus: () => true,
  useWindowFocusState: () => ({ isFocused: true, isNativeSupported: true }),
}));

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    listAgentSessions: vi.fn().mockResolvedValue({ sessions: [] }),
    setAgentSessionAttention: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock(
  "../../../shared/workspace/workspace-commands",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../shared/workspace/workspace-commands")
      >();
    return {
      ...actual,
      getProjectWorktreeChanges: vi.fn().mockResolvedValue({
        signature: "changes-empty",
        files: [],
      }),
      getProjectWorktreeCommitHistory: vi.fn().mockResolvedValue({
        signature: "commits-empty",
        commits: [],
        isWorktree: false,
        hasMore: false,
      }),
      getProjectWorktreeFileTree: vi.fn().mockResolvedValue({
        directory: "",
        entries: [],
      }),
      readProjectWorktreeDiff: vi.fn(),
      readProjectWorktreeFile: vi.fn(),
    };
  },
);

describe("切换 session 卡片渲染隔离（P1 & P3）", () => {
  beforeEach(() => {
    renderSpies.paneRendersBySessionId.clear();
    renderSpies.cardMapCalls = 0;
    clearSessionWorkspaceCacheForTest();
    clearSessionToolTabsCacheForTest();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("P1: 切入 S1/S2/S3 后在 S1 与 S2 间切换时，后台已缓存的 S3 不重渲染", async () => {
    const user = userEvent.setup();
    const sessions: AgentSessionListItem[] = [1, 2, 3].map((id) =>
      makeAgentSession({
        sessionId: id,
        projectId: id * 10,
        projectName: `P${id}`,
        status: "running",
        isTurnRunning: true,
        issueId: null,
        issueStatus: null,
        title: `Session #${id}`,
      }),
    );

    function Harness() {
      const [allSessions, setAllSessions] = useState(sessions);
      const [selectedId, setSelectedId] = useState<number | null>(1);
      const selectedSession =
        allSessions.find((session) => session.sessionId === selectedId) ?? null;

      return (
        <I18nProvider fixedLocale="zh">
          {allSessions.map((session) => (
            <button
              key={session.sessionId}
              type="button"
              onClick={() => setSelectedId(session.sessionId)}
            >
              switch-{session.sessionId}
            </button>
          ))}
          <SingleWindowSessionsPane
            allSessions={allSessions}
            selectedSession={selectedSession}
            setAllSessions={setAllSessions}
            refreshSessions={vi.fn().mockResolvedValue(allSessions)}
            onSelectSession={setSelectedId}
          />
        </I18nProvider>
      );
    }

    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "switch-2" }));
    await user.click(screen.getByRole("button", { name: "switch-3" }));

    // 切回 S1 后再在 S1 <-> S2 之间切换，S3 处于后台未变状态，不应重渲染。
    await user.click(screen.getByRole("button", { name: "switch-1" }));
    const s3RendersBeforeSwitch =
      renderSpies.paneRendersBySessionId.get(3) ?? 0;
    expect(s3RendersBeforeSwitch).toBeGreaterThan(0);

    await user.click(screen.getByRole("button", { name: "switch-2" }));
    await user.click(screen.getByRole("button", { name: "switch-1" }));

    expect(renderSpies.paneRendersBySessionId.get(3)).toBe(
      s3RendersBeforeSwitch,
    );
  });

  it("P3: 翻转 AgentMessageStreamView 的 isActive 时普通消息卡片零重渲染，且子代理计时仍随可见性启停", () => {
    vi.useFakeTimers();
    const startMs = Date.now() - 2_000;
    const subagents: SubagentDisplayItem[] = [
      {
        subagentId: "sub-1",
        title: "Worker",
        status: "running",
        isRunning: true,
        startedAtMs: startMs,
        endedAtMs: null,
        ordinal: 1,
        latestSummary: null,
        lastActivityOrder: 1,
        endedOrder: null,
      },
    ];
    const state: MessageStreamState = {
      ...createInitialState(),
      isInitialized: true,
      turnStatus: "running",
      entries: [
        {
          id: "m-1",
          kind: "assistant_message",
          item: {
            type: "assistant_message",
            messageId: "m-1",
            text: "Hello world",
          },
        },
        {
          id: "sub-call-1",
          kind: "tool_call",
          item: {
            type: "tool_call",
            callId: "sub-call-1",
            name: "spawn_agent",
            detail: {
              type: "collab_agent",
              receiverThreadIds: ["sub-1"],
            },
            status: "running",
          },
        },
      ],
    };

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <AgentMessageStreamView
          isActive
          isTurnRunning
          sessionFileLinks={undefined}
          sessionId={1}
          state={state}
          subagents={subagents}
        />
      </I18nProvider>,
    );

    const initialCardMapCalls = renderSpies.cardMapCalls;
    expect(initialCardMapCalls).toBe(1);
    expect(screen.getByText("2s")).toBeInTheDocument();

    // 切走（isActive=false）：AgentMessageCards 本身不重跑 blocks.map，子代理计时暂停。
    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentMessageStreamView
          isActive={false}
          isTurnRunning
          sessionFileLinks={undefined}
          sessionId={1}
          state={state}
          subagents={subagents}
        />
      </I18nProvider>,
    );
    expect(renderSpies.cardMapCalls).toBe(initialCardMapCalls);

    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(screen.getByText("2s")).toBeInTheDocument();

    // 切回（isActive=true）：AgentMessageCards 仍不重跑 blocks.map，子代理计时恢复前进。
    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentMessageStreamView
          isActive
          isTurnRunning
          sessionFileLinks={undefined}
          sessionId={1}
          state={state}
          subagents={subagents}
        />
      </I18nProvider>,
    );
    expect(renderSpies.cardMapCalls).toBe(initialCardMapCalls);

    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByText("6s")).toBeInTheDocument();
  });
});
