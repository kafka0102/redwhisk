import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const focusState = vi.hoisted(() => ({
  windowFocused: true,
}));

vi.mock("../../../shared/window/use-window-focus", () => ({
  useWindowFocus: () => focusState.windowFocused,
  useWindowFocusState: () => ({
    isFocused: focusState.windowFocused,
    isNativeSupported: true,
  }),
}));

import { I18nProvider } from "../../../shared/i18n/i18n";
import { createInitialState } from "../message-stream/message-stream-reducer";
import type { MessageStreamState } from "../message-stream/message-stream-types";
import type { SessionFileLinks } from "../message-stream/session-file-links";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import { clearWorkspaceFileExistenceCacheForTest } from "../message-stream/use-workspace-file-existence";
import { SessionSubagentTabView } from "./session-subagent-tab-view";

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

const { readProjectWorktreeFile, statProjectWorktreeFiles } =
  await import("../../../shared/workspace/workspace-commands");
const statProjectWorktreeFileMock = vi.mocked(statProjectWorktreeFiles);
const readProjectWorktreeFileMock = vi.mocked(readProjectWorktreeFile);

beforeEach(() => {
  focusState.windowFocused = true;
  clearWorkspaceFileExistenceCacheForTest();
  statProjectWorktreeFileMock.mockReset();
  statProjectWorktreeFileMock.mockImplementation(async ({ filePaths }) => ({
    entries: filePaths.map((filePath) => ({ filePath, exists: false })),
  }));
  readProjectWorktreeFileMock.mockReset();
  readProjectWorktreeFileMock.mockImplementation(() =>
    Promise.reject(new Error("not found")),
  );
});

function makeSubagent(
  overrides: Partial<SubagentDisplayItem> & { subagentId: string },
): SubagentDisplayItem {
  return {
    title: overrides.subagentId,
    status: "running",
    isRunning: overrides.status ? overrides.status === "running" : true,
    latestSummary: null,
    lastActivityOrder: 1,
    endedOrder: null,
    startedAtMs: 1_000,
    endedAtMs: null,
    ordinal: 1,
    ...overrides,
  };
}

function makeStreamState(): MessageStreamState {
  const base = createInitialState();
  return {
    ...base,
    isInitialized: true,
    turnStatus: "idle",
    turnInterrupted: true,
    interruptedStopReason: "max_tokens",
    subagentInterrupted: true,
    entries: [
      {
        id: "main-msg-1",
        kind: "assistant_message",
        item: {
          type: "assistant_message",
          text: "这是主会话消息",
        },
      },
      {
        id: "sub-msg-1",
        kind: "assistant_message",
        item: {
          type: "assistant_message",
          text: "这是 sub-alpha 的消息",
          subagentId: "sub-alpha",
        },
      },
      {
        id: "sub-msg-2",
        kind: "assistant_message",
        item: {
          type: "assistant_message",
          text: "这是 sub-beta 的消息",
          subagentId: "sub-beta",
        },
      },
    ],
  };
}

describe("SessionSubagentTabView", () => {
  it("renders not-found prompt and Back to main session button when subagent is null", () => {
    const onBackToMain = vi.fn();

    render(
      <I18nProvider initialLocale="zh">
        <SessionSubagentTabView
          agentType="codex"
          isActive={true}
          sessionFileLinks={undefined}
          streamState={makeStreamState()}
          subagent={null}
          subagentId="missing-sub"
          onBackToMain={onBackToMain}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("未找到该 Subagent")).toBeInTheDocument();
    const backBtn = screen.getByRole("button", { name: "返回" });
    expect(backBtn).toHaveTextContent("返回");
    expect(backBtn).not.toHaveTextContent("返回主会话");
    expect(backBtn.querySelector("svg")).not.toBeNull();
    fireEvent.click(backBtn);
    expect(onBackToMain).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("renders banner metadata, read-only filtered stream for target subagentId without composer, and suppresses main turn interruption banner", () => {
    const onBackToMain = vi.fn();

    render(
      <I18nProvider initialLocale="zh">
        <SessionSubagentTabView
          agentLabel="Codex"
          agentType="codex"
          isActive={true}
          sessionFileLinks={undefined}
          streamState={makeStreamState()}
          subagent={makeSubagent({
            subagentId: "sub-alpha",
            title: "Alpha Explorer",
            status: "completed",
            isRunning: false,
            startedAtMs: 1_000,
            endedAtMs: 13_000,
          })}
          subagentId="sub-alpha"
          onBackToMain={onBackToMain}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("Alpha Explorer")).toBeInTheDocument();
    expect(screen.getByText("Codex")).toBeInTheDocument();
    expect(screen.getByText("已完成")).toBeInTheDocument();
    expect(screen.getByText("12s")).toBeInTheDocument();

    expect(screen.getByText("这是 sub-alpha 的消息")).toBeInTheDocument();
    expect(screen.queryByText("这是主会话消息")).toBeNull();
    expect(screen.queryByText("这是 sub-beta 的消息")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(
      screen.queryByText(
        "后台子智能体被中断，工作流可能已暂停。可重新发送消息继续。",
      ),
    ).toBeNull();

    const topBackBtn = screen.getByRole("button", { name: "返回" });
    expect(topBackBtn).toHaveTextContent("返回");
    expect(topBackBtn).not.toHaveTextContent("返回主会话");
    expect(topBackBtn.querySelector("svg")).not.toBeNull();
    fireEvent.click(topBackBtn);
    expect(onBackToMain).toHaveBeenCalledTimes(1);
  });

  it("omits .session-subagent-tab__agent when agentLabel is omitted and shows it when provided", () => {
    const subagent = makeSubagent({
      subagentId: "sub-alpha",
      title: "Alpha Explorer",
      status: "completed",
      isRunning: false,
      startedAtMs: 1_000,
      endedAtMs: 13_000,
    });

    const { container, rerender } = render(
      <I18nProvider initialLocale="zh">
        <SessionSubagentTabView
          agentType="codex"
          isActive={true}
          sessionFileLinks={undefined}
          streamState={makeStreamState()}
          subagent={subagent}
          subagentId="sub-alpha"
          onBackToMain={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      container.querySelector(".session-subagent-tab__banner"),
    ).not.toBeNull();
    expect(container.querySelector(".session-subagent-tab__agent")).toBeNull();
    expect(screen.getByText("Alpha Explorer")).toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSubagentTabView
          agentLabel="Codex"
          agentType="codex"
          isActive={true}
          sessionFileLinks={undefined}
          streamState={makeStreamState()}
          subagent={subagent}
          subagentId="sub-alpha"
          onBackToMain={vi.fn()}
        />
      </I18nProvider>,
    );

    const agentBadge = container.querySelector(".session-subagent-tab__agent");
    expect(agentBadge).not.toBeNull();
    expect(agentBadge).toHaveTextContent("Codex");
  });

  it("forwards full sourceEntries so cross-turn subagent HTML writes do not leak past turn_boundary while current-turn writes render", async () => {
    statProjectWorktreeFileMock.mockResolvedValue({
      entries: [{ filePath: "docs/v2.html", exists: true }],
    });
    readProjectWorktreeFileMock.mockImplementation(async (input) => ({
      filePath: input.filePath,
      language: "html",
      content: `<p>${input.filePath}</p>`,
      modifiedAt: null,
      sizeBytes: 24,
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      previewBytesBase64: "",
    }));

    const sessionFileLinks: SessionFileLinks = {
      projectId: 1,
      sessionId: 10,
      workspacePath: "/repo/app",
      homePath: "/Users/tester",
      openFilePath: vi.fn(),
    };

    const base = createInitialState();
    const streamState: MessageStreamState = {
      ...base,
      isInitialized: true,
      entries: [
        {
          id: "turn:t1",
          kind: "turn_boundary",
          item: { type: "compaction", status: "completed" },
        },
        {
          id: "sub-w1",
          kind: "tool_call",
          item: {
            type: "tool_call",
            callId: "sub-w1",
            name: "write",
            detail: { type: "write", path: "docs/v1.html" },
            status: "completed",
            subagentId: "sub-alpha",
          },
        },
        {
          id: "turn:t2",
          kind: "turn_boundary",
          item: { type: "compaction", status: "completed" },
        },
        {
          id: "sub-w2",
          kind: "tool_call",
          item: {
            type: "tool_call",
            callId: "sub-w2",
            name: "write",
            detail: { type: "write", path: "docs/v2.html" },
            status: "completed",
            subagentId: "sub-alpha",
          },
        },
        {
          id: "sub-a2",
          kind: "assistant_message",
          item: {
            type: "assistant_message",
            text: "本轮产出 [v2](docs/v2.html)，未改 [v1](docs/v1.html)",
            messageId: "sub-a2",
            subagentId: "sub-alpha",
          },
        },
      ],
    };

    const { container } = render(
      <I18nProvider initialLocale="zh">
        <SessionSubagentTabView
          agentType="codex"
          isActive={true}
          sessionFileLinks={sessionFileLinks}
          streamState={streamState}
          subagent={makeSubagent({
            subagentId: "sub-alpha",
            title: "Alpha Explorer",
            status: "completed",
            isRunning: false,
          })}
          subagentId="sub-alpha"
          onBackToMain={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(container.querySelectorAll("iframe")).toHaveLength(1);
    });
    expect(readProjectWorktreeFileMock).toHaveBeenCalledTimes(1);
    expect(readProjectWorktreeFileMock).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: "docs/v2.html" }),
    );
  });

  it("运行中子代理 Tab 仅在自身超过 5 分钟无新输出时提示停滞，不受主会话或其它子代理影响", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-10-28T16:01:50Z"));
      const subagent = makeSubagent({
        subagentId: "sub-alpha",
        title: "Alpha Explorer",
        status: "running",
        isRunning: true,
        startedAtMs: 1_000,
      });
      const initialState = makeStreamState();
      const { rerender } = render(
        <I18nProvider initialLocale="zh">
          <SessionSubagentTabView
            agentType="codex"
            isActive={true}
            sessionFileLinks={undefined}
            streamState={initialState}
            subagent={subagent}
            subagentId="sub-alpha"
            onBackToMain={vi.fn()}
          />
        </I18nProvider>,
      );

      expect(screen.getByText("正在思考…")).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(4 * 60 * 1000);
      });
      const stateWithAlphaOutput: MessageStreamState = {
        ...initialState,
        entries: [
          ...initialState.entries,
          {
            id: "sub-alpha-tool-1",
            kind: "tool_call",
            item: {
              type: "tool_call",
              callId: "sub-alpha-tool-1",
              name: "read",
              status: "completed",
              detail: { type: "read", path: "src/index.ts", content: "ok" },
              subagentId: "sub-alpha",
            },
          },
        ],
      };
      rerender(
        <I18nProvider initialLocale="zh">
          <SessionSubagentTabView
            agentType="codex"
            isActive={true}
            sessionFileLinks={undefined}
            streamState={stateWithAlphaOutput}
            subagent={subagent}
            subagentId="sub-alpha"
            onBackToMain={vi.fn()}
          />
        </I18nProvider>,
      );

      act(() => {
        vi.advanceTimersByTime(4 * 60 * 1000);
      });
      expect(screen.getByText("正在思考…")).toBeInTheDocument();
      expect(
        screen.queryByText("已超过 5 分钟没有新输出"),
      ).not.toBeInTheDocument();

      // 期间仅向主会话与其它子代理追加输出，sub-alpha 无新输出满 5 分钟后应提示停滞
      rerender(
        <I18nProvider initialLocale="zh">
          <SessionSubagentTabView
            agentType="codex"
            isActive={true}
            sessionFileLinks={undefined}
            streamState={{
              ...stateWithAlphaOutput,
              entries: [
                ...stateWithAlphaOutput.entries,
                {
                  id: "main-later",
                  kind: "assistant_message",
                  item: {
                    type: "assistant_message",
                    text: "主会话新消息",
                    messageId: "main-later",
                  },
                },
                {
                  id: "sub-beta-later",
                  kind: "assistant_message",
                  item: {
                    type: "assistant_message",
                    text: "sub-beta 新消息",
                    messageId: "sub-beta-later",
                    subagentId: "sub-beta",
                  },
                },
              ],
            }}
            subagent={subagent}
            subagentId="sub-alpha"
            onBackToMain={vi.fn()}
          />
        </I18nProvider>,
      );

      act(() => {
        vi.advanceTimersByTime(60 * 1000);
      });
      expect(screen.getByText("已超过 5 分钟没有新输出")).toBeInTheDocument();
      expect(screen.queryByText("正在思考…")).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("已结束子代理 Tab 不继承父会话运行中的 turnStatus", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-10-28T16:01:50Z"));
      const runningMainState: MessageStreamState = {
        ...makeStreamState(),
        turnStatus: "running",
      };

      render(
        <I18nProvider initialLocale="zh">
          <SessionSubagentTabView
            agentType="codex"
            isActive={true}
            sessionFileLinks={undefined}
            streamState={runningMainState}
            subagent={makeSubagent({
              subagentId: "sub-alpha",
              title: "Alpha Explorer",
              status: "completed",
              isRunning: false,
              startedAtMs: 1_000,
              endedAtMs: 13_000,
            })}
            subagentId="sub-alpha"
            onBackToMain={vi.fn()}
          />
        </I18nProvider>,
      );

      expect(screen.queryByText("正在思考…")).not.toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(5 * 60 * 1000);
      });
      expect(screen.queryByText("正在思考…")).not.toBeInTheDocument();
      expect(
        screen.queryByText("已超过 5 分钟没有新输出"),
      ).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("isActive=false 或 windowFocused=false 时停止 1s 计时，恢复 true 时立即刷新 Date.now()", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(100_000);
      const subagent = makeSubagent({
        subagentId: "sub-alpha",
        title: "Alpha Timer",
        status: "running",
        isRunning: true,
        startedAtMs: 100_000,
      });

      const { rerender } = render(
        <I18nProvider initialLocale="zh">
          <SessionSubagentTabView
            agentType="codex"
            isActive={false}
            sessionFileLinks={undefined}
            streamState={makeStreamState()}
            subagent={subagent}
            subagentId="sub-alpha"
            onBackToMain={vi.fn()}
          />
        </I18nProvider>,
      );
      expect(screen.getByText("<1s")).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(4_000);
      });
      expect(screen.getByText("<1s")).toBeInTheDocument();

      rerender(
        <I18nProvider initialLocale="zh">
          <SessionSubagentTabView
            agentType="codex"
            isActive={true}
            sessionFileLinks={undefined}
            streamState={makeStreamState()}
            subagent={subagent}
            subagentId="sub-alpha"
            onBackToMain={vi.fn()}
          />
        </I18nProvider>,
      );
      expect(screen.getByText("4s")).toBeInTheDocument();

      focusState.windowFocused = false;
      rerender(
        <I18nProvider initialLocale="zh">
          <SessionSubagentTabView
            agentType="codex"
            isActive={true}
            sessionFileLinks={undefined}
            streamState={makeStreamState()}
            subagent={subagent}
            subagentId="sub-alpha"
            onBackToMain={vi.fn()}
          />
        </I18nProvider>,
      );
      act(() => {
        vi.advanceTimersByTime(3_000);
      });
      expect(screen.getByText("4s")).toBeInTheDocument();

      focusState.windowFocused = true;
      rerender(
        <I18nProvider initialLocale="zh">
          <SessionSubagentTabView
            agentType="codex"
            isActive={true}
            sessionFileLinks={undefined}
            streamState={makeStreamState()}
            subagent={subagent}
            subagentId="sub-alpha"
            onBackToMain={vi.fn()}
          />
        </I18nProvider>,
      );
      expect(screen.getByText("7s")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("isActive=true 且 windowFocused=true 时，非运行中、startedAtMs 为 null 或 subagent={null} 均不注册 1s 定时器", () => {
    vi.useFakeTimers();
    const setIntervalSpy = vi.spyOn(window, "setInterval");
    try {
      vi.setSystemTime(100_000);
      const completedSubagent = makeSubagent({
        subagentId: "sub-alpha",
        title: "Alpha Completed",
        status: "completed",
        isRunning: false,
        startedAtMs: 90_000,
        endedAtMs: 96_000,
      });

      const { rerender } = render(
        <I18nProvider initialLocale="zh">
          <SessionSubagentTabView
            agentType="codex"
            isActive={true}
            sessionFileLinks={undefined}
            streamState={makeStreamState()}
            subagent={completedSubagent}
            subagentId="sub-alpha"
            onBackToMain={vi.fn()}
          />
        </I18nProvider>,
      );
      expect(setIntervalSpy).not.toHaveBeenCalled();

      const runningNoStartSubagent = makeSubagent({
        subagentId: "sub-alpha",
        title: "Alpha No Start",
        status: "running",
        isRunning: true,
        startedAtMs: null,
      });
      rerender(
        <I18nProvider initialLocale="zh">
          <SessionSubagentTabView
            agentType="codex"
            isActive={true}
            sessionFileLinks={undefined}
            streamState={makeStreamState()}
            subagent={runningNoStartSubagent}
            subagentId="sub-alpha"
            onBackToMain={vi.fn()}
          />
        </I18nProvider>,
      );
      expect(setIntervalSpy).not.toHaveBeenCalled();

      rerender(
        <I18nProvider initialLocale="zh">
          <SessionSubagentTabView
            agentType="codex"
            isActive={true}
            sessionFileLinks={undefined}
            streamState={makeStreamState()}
            subagent={null}
            subagentId="missing-sub"
            onBackToMain={vi.fn()}
          />
        </I18nProvider>,
      );
      expect(setIntervalSpy).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      setIntervalSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});
