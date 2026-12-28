import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { readAgentTimeline } from "../agent-session-commands";
import { AgentSessionView } from "../session-pane/agent-session-view";
import { JsonSessionWorkspaceHost } from "../session-pane/json-session-workspace-host";
import { SessionSubagentTabView } from "../session-workspace/session-subagent-tab-view";
import {
  AgentMessageStream,
  AgentMessageStreamView,
} from "./agent-message-stream";
import { clearAgentMessageStreamCacheForTest } from "./message-stream-cache";
import { createInitialState } from "./message-stream-reducer";
import type { MessageStreamState } from "./message-stream-types";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: () => Promise.resolve(true),
    onFocusChanged: () => Promise.resolve(() => {}),
  }),
}));

vi.mock("./agent-stream-events", () => ({
  subscribeAgentSessionStream: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    readAgentTimeline: vi.fn(),
  };
});

const readAgentTimelineMock = vi.mocked(readAgentTimeline);

function renderWithI18n(node: ReactNode) {
  return render(<I18nProvider initialLocale="zh">{node}</I18nProvider>);
}

function makeState(overrides: Partial<MessageStreamState>): MessageStreamState {
  return {
    ...createInitialState(),
    isInitialized: true,
    entries: [
      {
        id: "m-2",
        kind: "assistant_message",
        item: { type: "assistant_message", messageId: "m-2", text: "当前消息" },
        logOffset: 500,
      },
    ],
    ...overrides,
  };
}

describe("LoadEarlierHistoryBar 与滚动锚点补偿", () => {
  beforeEach(() => {
    readAgentTimelineMock.mockReset();
    clearAgentMessageStreamCacheForTest();
  });

  it("仅在已初始化、hasEarlierHistory=true 且传入 onLoadEarlier 时展示按钮", () => {
    const { rerender } = renderWithI18n(
      <AgentMessageStreamView
        state={makeState({ isInitialized: false, hasEarlierHistory: true })}
        sessionFileLinks={undefined}
        onLoadEarlier={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "加载更早消息" })).toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageStreamView
          state={makeState({ hasEarlierHistory: false })}
          sessionFileLinks={undefined}
          onLoadEarlier={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("button", { name: "加载更早消息" })).toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageStreamView
          state={makeState({ hasEarlierHistory: true })}
          sessionFileLinks={undefined}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("button", { name: "加载更早消息" })).toBeNull();

    const onLoadEarlier = vi.fn();
    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageStreamView
          state={makeState({ hasEarlierHistory: true })}
          sessionFileLinks={undefined}
          onLoadEarlier={onLoadEarlier}
        />
      </I18nProvider>,
    );
    const btn = screen.getByRole("button", { name: "加载更早消息" });
    fireEvent.click(btn);
    expect(onLoadEarlier).toHaveBeenCalledTimes(1);
  });

  it("加载中禁用按钮并显示进度文案，失败时展示错误提示且允许重试", () => {
    const onLoadEarlier = vi.fn();
    const { rerender } = renderWithI18n(
      <AgentMessageStreamView
        state={makeState({
          hasEarlierHistory: true,
          isLoadingEarlier: true,
        })}
        sessionFileLinks={undefined}
        onLoadEarlier={onLoadEarlier}
      />,
    );
    const loadingBtn = screen.getByRole("button", {
      name: "正在加载更早消息…",
    });
    expect(loadingBtn).toBeDisabled();

    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageStreamView
          state={makeState({
            hasEarlierHistory: true,
            isLoadingEarlier: false,
            loadEarlierError: "日志读取失败",
          })}
          sessionFileLinks={undefined}
          onLoadEarlier={onLoadEarlier}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("日志读取失败")).toBeInTheDocument();
    const retryBtn = screen.getByRole("button", { name: "加载更早消息" });
    expect(retryBtn).toBeEnabled();
    fireEvent.click(retryBtn);
    expect(onLoadEarlier).toHaveBeenCalledTimes(1);
  });

  it("头部插入更早消息后按 scrollHeight 增量补偿 scrollTop", () => {
    const onLoadEarlier = vi.fn();
    const { container, rerender } = renderWithI18n(
      <AgentMessageStreamView
        state={makeState({
          hasEarlierHistory: true,
          isLoadingEarlier: false,
        })}
        sessionFileLinks={undefined}
        onLoadEarlier={onLoadEarlier}
      />,
    );

    const scrollNode = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLDivElement;
    let currentScrollHeight = 800;
    Object.defineProperty(scrollNode, "scrollHeight", {
      configurable: true,
      get: () => currentScrollHeight,
    });
    Object.defineProperty(scrollNode, "clientHeight", {
      configurable: true,
      get: () => 400,
    });
    scrollNode.scrollTop = 120;

    fireEvent.click(screen.getByRole("button", { name: "加载更早消息" }));
    expect(onLoadEarlier).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageStreamView
          state={makeState({
            hasEarlierHistory: true,
            isLoadingEarlier: true,
          })}
          sessionFileLinks={undefined}
          onLoadEarlier={onLoadEarlier}
        />
      </I18nProvider>,
    );
    currentScrollHeight = 1400;
    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageStreamView
          state={makeState({
            hasEarlierHistory: true,
            isLoadingEarlier: false,
            entries: [
              {
                id: "m-1",
                kind: "assistant_message",
                item: {
                  type: "assistant_message",
                  messageId: "m-1",
                  text: "更早消息",
                },
                logOffset: 100,
              },
              {
                id: "m-2",
                kind: "assistant_message",
                item: {
                  type: "assistant_message",
                  messageId: "m-2",
                  text: "当前消息",
                },
                logOffset: 500,
              },
            ],
          })}
          sessionFileLinks={undefined}
          onLoadEarlier={onLoadEarlier}
        />
      </I18nProvider>,
    );

    expect(scrollNode.scrollTop).toBe(720);
  });

  it("加载失败（首项 id 不变且 isLoadingEarlier 复位）时清理锚点且不误改 scrollTop", () => {
    const onLoadEarlier = vi.fn();
    const initialState = makeState({
      hasEarlierHistory: true,
      isLoadingEarlier: false,
    });
    const { container, rerender } = renderWithI18n(
      <AgentMessageStreamView
        state={initialState}
        sessionFileLinks={undefined}
        onLoadEarlier={onLoadEarlier}
      />,
    );
    const scrollNode = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLDivElement;
    let currentScrollHeight = 800;
    Object.defineProperty(scrollNode, "scrollHeight", {
      configurable: true,
      get: () => currentScrollHeight,
    });
    scrollNode.scrollTop = 100;

    fireEvent.click(screen.getByRole("button", { name: "加载更早消息" }));
    currentScrollHeight = 1200;
    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageStreamView
          state={{
            ...initialState,
            isLoadingEarlier: true,
          }}
          sessionFileLinks={undefined}
          onLoadEarlier={onLoadEarlier}
        />
      </I18nProvider>,
    );
    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageStreamView
          state={{
            ...initialState,
            isLoadingEarlier: false,
            loadEarlierError: "fail",
          }}
          sessionFileLinks={undefined}
          onLoadEarlier={onLoadEarlier}
        />
      </I18nProvider>,
    );
    expect(scrollNode.scrollTop).toBe(100);

    // 锚点已被清理：后续首项变更也不得误补偿旧 scrollHeight 差值
    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageStreamView
          state={{
            ...initialState,
            entries: [
              {
                id: "m-0",
                kind: "assistant_message",
                item: {
                  type: "assistant_message",
                  messageId: "m-0",
                  text: "无关变化",
                },
                logOffset: 50,
              },
              ...initialState.entries,
            ],
          }}
          sessionFileLinks={undefined}
          onLoadEarlier={onLoadEarlier}
        />
      </I18nProvider>,
    );
    expect(scrollNode.scrollTop).toBe(100);
  });

  it("空列表（entries 为空）点击加载更早消息仍触发回调并锚定 prevFirstId=null", () => {
    const onLoadEarlier = vi.fn();
    const { container, rerender } = renderWithI18n(
      <AgentMessageStreamView
        state={makeState({
          entries: [],
          hasEarlierHistory: true,
          isLoadingEarlier: false,
        })}
        sessionFileLinks={undefined}
        onLoadEarlier={onLoadEarlier}
      />,
    );

    const scrollNode = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLDivElement;
    let currentScrollHeight = 400;
    Object.defineProperty(scrollNode, "scrollHeight", {
      configurable: true,
      get: () => currentScrollHeight,
    });
    scrollNode.scrollTop = 0;

    fireEvent.click(screen.getByRole("button", { name: "加载更早消息" }));
    expect(onLoadEarlier).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageStreamView
          state={makeState({
            entries: [],
            hasEarlierHistory: true,
            isLoadingEarlier: true,
          })}
          sessionFileLinks={undefined}
          onLoadEarlier={onLoadEarlier}
        />
      </I18nProvider>,
    );
    currentScrollHeight = 900;
    rerender(
      <I18nProvider initialLocale="zh">
        <AgentMessageStreamView
          state={makeState({
            hasEarlierHistory: false,
            isLoadingEarlier: false,
            entries: [
              {
                id: "m-1",
                kind: "assistant_message",
                item: {
                  type: "assistant_message",
                  messageId: "m-1",
                  text: "首条更早消息",
                },
                logOffset: 100,
              },
            ],
          })}
          sessionFileLinks={undefined}
          onLoadEarlier={onLoadEarlier}
        />
      </I18nProvider>,
    );
    expect(scrollNode.scrollTop).toBe(500);
  });

  it("AgentMessageStream、AgentSessionView 与 SessionSubagentTabView 均正确透传 loadEarlier", async () => {
    readAgentTimelineMock
      .mockResolvedValueOnce({
        items: [
          {
            logOffset: 500,
            turnId: "turn-1",
            item: {
              type: "assistant_message",
              messageId: "m-2",
              text: "最新",
            },
          },
        ],
        effort: null,
        model: null,
        windowEndOffset: 500,
        windowStartOffset: 500,
        hasEarlier: true,
      })
      .mockResolvedValueOnce({
        items: [
          {
            logOffset: 100,
            turnId: "turn-1",
            item: {
              type: "assistant_message",
              messageId: "m-1",
              text: "更早",
            },
          },
        ],
        effort: null,
        model: null,
        windowEndOffset: 100,
        hasEarlier: false,
      });

    const { unmount } = renderWithI18n(
      <AgentMessageStream projectId={1} sessionId={901} />,
    );
    const btn = await screen.findByRole("button", { name: "加载更早消息" });
    fireEvent.click(btn);
    await waitFor(() => {
      expect(readAgentTimelineMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 901,
        beforeLogOffset: 500,
      });
    });
    unmount();

    const loadEarlier = vi.fn();
    const viewState = makeState({ hasEarlierHistory: true });
    const { unmount: unmountSession } = renderWithI18n(
      <AgentSessionView
        projectId={1}
        sessionId={902}
        agentType="codex"
        readOnly={true}
        stream={{ state: viewState, dispatch: vi.fn(), loadEarlier }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "加载更早消息" }));
    expect(loadEarlier).toHaveBeenCalledTimes(1);
    unmountSession();

    const subLoadEarlier = vi.fn();
    renderWithI18n(
      <SessionSubagentTabView
        subagentId="sub-1"
        subagent={{
          subagentId: "sub-1",
          ordinal: 1,
          title: "子代理 1",
          status: "completed",
          latestSummary: null,
          lastActivityOrder: 1,
          endedOrder: 1,
          isRunning: false,
          startedAtMs: null,
          endedAtMs: null,
        }}
        streamState={makeState({
          hasEarlierHistory: true,
          entries: [
            {
              id: "sub-1:m-1",
              kind: "assistant_message",
              item: {
                type: "assistant_message",
                messageId: "m-1",
                subagentId: "sub-1",
                text: "子消息",
              },
              logOffset: 500,
            },
          ],
        })}
        agentType="codex"
        isActive={true}
        onLoadEarlier={subLoadEarlier}
        sessionFileLinks={undefined}
        onBackToMain={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "加载更早消息" }));
    expect(subLoadEarlier).toHaveBeenCalledTimes(1);
  });

  it("JsonSessionWorkspaceHost 主流按 viewScope=main 订阅，Subagent Tab 按 viewScope=subagent 独立订阅与分页", async () => {
    readAgentTimelineMock.mockImplementation(async (params) => {
      if (params.beforeLogOffset === 500 && params.viewScope === "subagent") {
        return {
          items: [
            {
              logOffset: 100,
              turnId: "turn-1",
              item: {
                type: "assistant_message",
                messageId: "sm-0",
                subagentId: "sub-host",
                text: "子代理更早正文",
              },
            },
          ],
          effort: null,
          model: null,
          windowEndOffset: 100,
          hasEarlier: false,
        };
      }
      if (params.viewScope === "subagent") {
        return {
          items: [
            {
              logOffset: 520,
              turnId: "turn-1",
              item: {
                type: "assistant_message",
                messageId: "sm-1",
                subagentId: "sub-host",
                text: "子代理正文",
              },
            },
          ],
          effort: null,
          model: null,
          windowEndOffset: 520,
          windowStartOffset: 500,
          hasEarlier: true,
        };
      }
      return {
        items: [
          {
            logOffset: 500,
            turnId: "turn-1",
            item: {
              type: "subagent_roster",
              subagentId: "sub-host",
              status: "ended",
            },
          },
        ],
        effort: null,
        model: null,
        windowEndOffset: 500,
        windowStartOffset: 500,
        hasEarlier: false,
      };
    });

    renderWithI18n(
      <JsonSessionWorkspaceHost
        completed={false}
        isCurrent={true}
        projectId={1}
        workspace={{
          sessionId: 903,
          projectId: 1,
          issueId: null,
          agentType: "codex",
          sessionStatus: "running",
          issueStatus: null,
          isTurnRunning: false,
          displayMode: "json",
          logPath: "/tmp/s903.jsonl",
          runtimeLogPath: null,
          activeWorkspaceTab: "subagent:sub-host",
          changeTab: null,
          fileTab: null,
          openSubagentIds: ["sub-host"],
          toolTabs: [],
          workspacePath: null,
        }}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
        onAcknowledgeSessionAttention={vi.fn()}
      />,
    );

    const btn = await screen.findByRole("button", { name: "加载更早消息" });
    fireEvent.click(btn);
    await waitFor(() => {
      expect(readAgentTimelineMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 903,
        viewScope: "main",
      });
      expect(readAgentTimelineMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 903,
        viewScope: "subagent",
        subagentId: "sub-host",
      });
      expect(readAgentTimelineMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 903,
        beforeLogOffset: 500,
        viewScope: "subagent",
        subagentId: "sub-host",
      });
    });
  });

  it("AgentMessageStream 与 AgentSessionView 均正确透传 loadLater 与 jumpToLatest", async () => {
    readAgentTimelineMock
      .mockResolvedValueOnce({
        items: [
          {
            logOffset: 200,
            turnId: "turn-1",
            item: {
              type: "assistant_message",
              messageId: "m-200",
              text: "窗口中段",
            },
          },
        ],
        effort: null,
        model: null,
        windowEndOffset: 200,
        hasLater: true,
      })
      .mockResolvedValueOnce({
        items: [],
        effort: null,
        model: null,
        windowEndOffset: 300,
        hasLater: true,
      })
      .mockResolvedValueOnce({
        items: [],
        effort: null,
        model: null,
        windowEndOffset: 500,
        hasLater: false,
      });

    renderWithI18n(<AgentMessageStream projectId={1} sessionId={904} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "加载更新记录" }),
    );
    await waitFor(() => {
      expect(readAgentTimelineMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 904,
        afterLogOffset: 200,
      });
    });
    fireEvent.click(await screen.findByRole("button", { name: "跳到最新" }));
    await waitFor(() => {
      expect(readAgentTimelineMock).toHaveBeenCalledTimes(3);
    });

    const loadLater = vi.fn();
    const jumpToLatest = vi.fn();
    renderWithI18n(
      <AgentSessionView
        projectId={1}
        sessionId={905}
        agentType="codex"
        readOnly={true}
        stream={{
          state: makeState({ hasLaterHistory: true }),
          dispatch: vi.fn(),
          loadLater,
          jumpToLatest,
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "加载更新记录" }));
    fireEvent.click(screen.getByRole("button", { name: "跳到最新" }));
    expect(loadLater).toHaveBeenCalledTimes(1);
    expect(jumpToLatest).toHaveBeenCalledTimes(1);
  });
});
