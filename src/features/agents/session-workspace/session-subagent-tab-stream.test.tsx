import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { readAgentTimeline } from "../agent-session-commands";
import { clearAgentMessageStreamCacheForTest } from "../message-stream/message-stream-cache";
import { createInitialState } from "../message-stream/message-stream-reducer";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import { JsonSessionWorkspaceHost } from "../session-pane/json-session-workspace-host";
import { SessionSubagentTabView } from "./session-subagent-tab-view";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: () => Promise.resolve(true),
    onFocusChanged: () => Promise.resolve(() => {}),
  }),
}));

vi.mock("../../../shared/paths/use-home-path", () => ({
  useHomePath: () => "/Users/tester",
}));

vi.mock("../message-stream/agent-stream-events", () => ({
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

const subagentItem: SubagentDisplayItem = {
  subagentId: "sub-x",
  title: "Explorer",
  status: "running",
  isRunning: true,
  latestSummary: "rg needle src/",
  lastActivityOrder: 2,
  endedOrder: null,
  startedAtMs: 1_700_000_000_000,
  endedAtMs: null,
  ordinal: 1,
};

function renderWithI18n(ui: React.ReactElement) {
  return render(<I18nProvider initialLocale="zh">{ui}</I18nProvider>);
}

describe("SessionSubagentTabView 独立流与 JsonSessionWorkspaceHost viewScope", () => {
  beforeEach(() => {
    clearAgentMessageStreamCacheForTest();
    readAgentTimelineMock.mockReset();
  });

  it("未传 streamState 且提供 projectId/sessionId 时按 viewScope='subagent' 独立加载并支持双向分页", async () => {
    readAgentTimelineMock
      .mockResolvedValueOnce({
        items: [
          {
            logOffset: 500,
            turnId: "t1",
            item: {
              type: "assistant_message",
              messageId: "sm-500",
              subagentId: "sub-x",
              text: "subagent-content",
            },
          },
        ],
        effort: null,
        model: null,
        windowStartOffset: 400,
        windowEndOffset: 550,
        hasEarlier: true,
        hasLater: true,
      })
      .mockResolvedValueOnce({
        items: [],
        effort: null,
        model: null,
        windowEndOffset: 650,
        hasLater: true,
      })
      .mockResolvedValueOnce({
        items: [],
        effort: null,
        model: null,
        windowEndOffset: 900,
        hasLater: false,
      });

    renderWithI18n(
      <SessionSubagentTabView
        projectId={1}
        sessionId={88}
        subagentId="sub-x"
        subagent={subagentItem}
        agentType="codex"
        isActive={true}
        sessionFileLinks={undefined}
        onBackToMain={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("subagent-content")).toBeInTheDocument();
    });
    expect(readAgentTimelineMock).toHaveBeenNthCalledWith(1, {
      projectId: 1,
      sessionId: 88,
      viewScope: "subagent",
      subagentId: "sub-x",
    });

    fireEvent.click(screen.getByRole("button", { name: "加载更新记录" }));
    await waitFor(() => {
      expect(readAgentTimelineMock).toHaveBeenNthCalledWith(2, {
        projectId: 1,
        sessionId: 88,
        afterLogOffset: 550,
        viewScope: "subagent",
        subagentId: "sub-x",
      });
    });

    fireEvent.click(screen.getByRole("button", { name: "跳到最新" }));
    await waitFor(() => {
      expect(readAgentTimelineMock).toHaveBeenNthCalledWith(3, {
        projectId: 1,
        sessionId: 88,
        viewScope: "subagent",
        subagentId: "sub-x",
      });
    });
  });

  it("SessionSubagentTabView 在缺少 projectId 或 sessionId 时安全回退空流且不发起请求", () => {
    const { rerender } = renderWithI18n(
      <SessionSubagentTabView
        projectId={undefined}
        sessionId={88}
        subagentId="sub-x"
        subagent={subagentItem}
        agentType="codex"
        isActive={false}
        sessionFileLinks={undefined}
        onBackToMain={vi.fn()}
      />,
    );
    expect(readAgentTimelineMock).not.toHaveBeenCalled();

    rerender(
      <I18nProvider initialLocale="zh">
        <SessionSubagentTabView
          projectId={1}
          sessionId={undefined}
          subagentId="sub-x"
          subagent={subagentItem}
          agentType="codex"
          isActive={false}
          sessionFileLinks={undefined}
          onBackToMain={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(readAgentTimelineMock).not.toHaveBeenCalled();
  });

  it("ConnectedSessionSubagentTabView 透传 isActive=false 至消息流滚动锚点", async () => {
    const scrollHeightGet = vi.fn(() => 500);
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "scrollHeight",
    );
    Object.defineProperty(Element.prototype, "scrollHeight", {
      get: scrollHeightGet,
      configurable: true,
    });
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [],
      effort: null,
      model: null,
      windowEndOffset: 100,
    });
    try {
      renderWithI18n(
        <SessionSubagentTabView
          projectId={1}
          sessionId={89}
          subagentId="sub-x"
          subagent={subagentItem}
          agentType="codex"
          isActive={false}
          sessionFileLinks={undefined}
          onBackToMain={vi.fn()}
        />,
      );
      await waitFor(() => {
        expect(readAgentTimelineMock).toHaveBeenCalledTimes(1);
      });
      expect(scrollHeightGet).not.toHaveBeenCalled();
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(
          Element.prototype,
          "scrollHeight",
          originalDescriptor,
        );
      }
    }
  });

  it("显式传入 streamState 时沿用外部流且不发起额外 readAgentTimeline", () => {
    renderWithI18n(
      <SessionSubagentTabView
        projectId={1}
        sessionId={88}
        subagentId="sub-x"
        subagent={subagentItem}
        streamState={{
          ...createInitialState(),
          isInitialized: true,
          entries: [
            {
              id: "sub-x:ext-1",
              kind: "assistant_message",
              item: {
                type: "assistant_message",
                messageId: "ext-1",
                subagentId: "sub-x",
                text: "external-body",
              },
            },
          ],
        }}
        agentType="codex"
        isActive={true}
        sessionFileLinks={undefined}
        onBackToMain={vi.fn()}
      />,
    );

    expect(screen.getByText("external-body")).toBeInTheDocument();
    expect(readAgentTimelineMock).not.toHaveBeenCalled();
  });

  it("JsonSessionWorkspaceHost 以 viewScope='main' 加载主视图并保留 Subagent 摘要信息", async () => {
    const onSubagentsChange = vi.fn();
    readAgentTimelineMock.mockResolvedValue({
      items: [],
      effort: null,
      model: null,
      windowEndOffset: 100,
      subagentSummaries: [
        {
          subagentId: "sub-summary",
          status: "running",
          latestSummary: "cargo check --lib",
          startedAtMs: 1_700_000_000_000,
          endedAtMs: null,
          lastActivityOrder: 3,
        },
      ],
    });

    renderWithI18n(
      <JsonSessionWorkspaceHost
        completed={false}
        isCurrent={true}
        projectId={1}
        workspace={{
          sessionId: 901,
          projectId: 1,
          issueId: null,
          agentType: "codex",
          sessionStatus: "running",
          issueStatus: null,
          isTurnRunning: true,
          displayMode: "json",
          logPath: "/tmp/s901.jsonl",
          runtimeLogPath: null,
          activeWorkspaceTab: "session",
          changeTab: null,
          fileTab: null,
          openSubagentIds: [],
          toolTabs: [],
          workspacePath: null,
        }}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
        onSessionSubagentsChange={onSubagentsChange}
        onAcknowledgeSessionAttention={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(readAgentTimelineMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 901,
        viewScope: "main",
      });
    });

    await waitFor(() => {
      expect(onSubagentsChange).toHaveBeenCalledWith(901, [
        expect.objectContaining({
          subagentId: "sub-summary",
          status: "running",
          latestSummary: "cargo check --lib",
        }),
      ]);
    });
  });
});
