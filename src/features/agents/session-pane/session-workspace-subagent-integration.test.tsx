import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import type { AgentStreamEventEnvelope } from "../agent-stream-types";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import { clearAgentMessageStreamCacheForTest } from "../message-stream/use-agent-message-stream";
import {
  SessionWorkspacePane,
  type SessionWorkspaceEntry,
} from "./session-workspace-pane";

const streamMocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: AgentStreamEventEnvelope }) => void;
  }>,
  unlisten: vi.fn(),
  readAgentTimeline: vi.fn(),
  listAgentModels: vi.fn(),
  listAgentProfileModels: vi.fn(),
  listAgentModes: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (
      eventName: string,
      callback: (event: { payload: AgentStreamEventEnvelope }) => void,
    ) => {
      streamMocks.listeners.push({ eventName, callback });
      return Promise.resolve(streamMocks.unlisten);
    },
  ),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: vi.fn(async () => true),
    onFocusChanged: () => Promise.resolve(vi.fn()),
  }),
}));

vi.mock("@tauri-apps/api/path", () => ({
  homeDir: vi.fn(async () => "/Users/tester"),
}));

vi.mock("../agent-session-commands", () => ({
  readAgentTimeline: streamMocks.readAgentTimeline,
  readAgentTimelineEntry: vi.fn(),
  listAgentModels: streamMocks.listAgentModels,
  listAgentProfileModels: streamMocks.listAgentProfileModels,
  listAgentModes: streamMocks.listAgentModes,
  resumeAgentSession: vi.fn(),
  sendAgentMessage: vi.fn(),
  steerAgentTurn: vi.fn(),
  cancelAgentTurn: vi.fn(),
  respondAgentPermission: vi.fn(),
  setAgentModel: vi.fn(),
  setAgentThinking: vi.fn(),
  setAgentMode: vi.fn(),
  saveAgentAttachment: vi.fn(),
  switchAgentSessionDisplayMode: vi.fn(),
}));

vi.mock("../session-create/standalone-session-commands", () => ({
  listVisibleEnabledAgentProfiles: vi.fn(async () => []),
}));

vi.mock("./agent-tui-session-view", () => ({
  AgentTuiSessionView: ({ sessionId }: { sessionId: number }) => (
    <div data-testid={`agent-tui-session-view:${sessionId}`} />
  ),
}));

vi.mock("./agent-tui-archive-markdown-view", () => ({
  AgentTuiArchiveMarkdownView: ({ sessionId }: { sessionId: number }) => (
    <div data-testid={`agent-archive-view:${sessionId}`} />
  ),
}));

vi.mock("../agent-visuals", () => ({
  formatAgentTypeLabel: vi.fn(() => "Codex"),
  getAgentLogoSrc: vi.fn((agentType: string) => `/logos/${agentType}.svg`),
}));

function emitStreamEvent(envelope: AgentStreamEventEnvelope): void {
  act(() => {
    for (const listener of streamMocks.listeners) {
      listener.callback({ payload: envelope });
    }
  });
}

function buildWorkspace(
  overrides: Partial<SessionWorkspaceEntry> = {},
): SessionWorkspaceEntry {
  return {
    sessionId: 10,
    agentType: "codex",
    sessionStatus: "running",
    issueStatus: "running",
    isTurnRunning: true,
    displayMode: "json",
    logPath: "/tmp/session.log",
    runtimeLogPath: "/tmp/runtime.log",
    activeWorkspaceTab: "session",
    changeTab: null,
    fileTab: null,
    openSubagentIds: [],
    toolTabs: [],
    workspacePath: "/repo",
    ...overrides,
  };
}

describe("SessionWorkspacePane Subagent 集成", () => {
  beforeEach(() => {
    clearAgentMessageStreamCacheForTest();
    streamMocks.listeners = [];
    streamMocks.readAgentTimeline.mockReset();
    streamMocks.listAgentModels.mockReset();
    streamMocks.listAgentProfileModels.mockReset();
    streamMocks.listAgentModes.mockReset();

    streamMocks.listAgentModels.mockResolvedValue({
      capabilities: {
        modelTypeLabel: "Codex",
        canShowModel: false,
        supportsModelSwitching: false,
        supportsThinkingSwitching: false,
        supportsModeSwitching: false,
      },
      models: [],
    });
    streamMocks.listAgentProfileModels.mockResolvedValue({
      capabilities: {
        modelTypeLabel: "Codex",
        canShowModel: false,
        supportsModelSwitching: false,
        supportsThinkingSwitching: false,
        supportsModeSwitching: false,
      },
      models: [],
    });
    streamMocks.listAgentModes.mockResolvedValue({ modes: [] });

    streamMocks.readAgentTimeline.mockResolvedValue({
      items: [
        {
          type: "assistant_message",
          text: "主 Agent 正在派发任务",
        },
        {
          type: "tool_call",
          callId: "call-1",
          name: "spawn_agent",
          status: "completed",
          detail: {
            type: "collab_agent",
            prompt: "Sub One",
            receiverThreadIds: ["sub-1"],
          },
        },
        {
          type: "tool_call",
          callId: "call-2",
          name: "spawn_agent",
          status: "completed",
          detail: {
            type: "collab_agent",
            prompt: "Sub Two",
            receiverThreadIds: ["sub-2"],
          },
        },
        {
          type: "subagent_roster",
          subagentId: "sub-1",
          status: "running",
        },
        {
          type: "subagent_roster",
          subagentId: "sub-2",
          status: "running",
        },
        {
          type: "assistant_message",
          text: "Sub One 前序推理完成",
          subagentId: "sub-1",
        },
        {
          type: "assistant_message",
          text: "Sub One 执行详情",
          subagentId: "sub-1",
        },
        {
          type: "assistant_message",
          text: "Sub Two 前序推理完成",
          subagentId: "sub-2",
        },
        {
          type: "assistant_message",
          text: "Sub Two 执行详情",
          subagentId: "sub-2",
        },
      ],
      effort: null,
      model: null,
    });
  });

  it("仅调一次 readAgentTimeline 订阅，点击卡片触发 onOpenSubagentTab，且 running→ended 时保持激活 Tab 不跳回", async () => {
    const onOpenSubagentTab = vi.fn();
    const onSelectWorkspaceTab = vi.fn();
    const onCloseWorkspaceTab = vi.fn();
    const subagentUpdates: SubagentDisplayItem[][] = [];
    const onSessionSubagentsChange = vi.fn(
      (_sessionId: number, subagents: SubagentDisplayItem[]) => {
        subagentUpdates.push(subagents);
      },
    );

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <SessionWorkspacePane
          isCurrent={true}
          projectId={1}
          workspace={buildWorkspace()}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={onCloseWorkspaceTab}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onOpenSubagentTab={onOpenSubagentTab}
          onSelectWorkspaceTab={onSelectWorkspaceTab}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );

    await screen.findByText("主 Agent 正在派发任务");
    expect(streamMocks.readAgentTimeline).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Sub One 前序推理完成")).toBeNull();

    // 点击主消息流中的 Subagent 卡片打开独立 Tab
    fireEvent.click(screen.getByRole("button", { name: /Sub One/ }));
    expect(onOpenSubagentTab).toHaveBeenCalledWith(10, "sub-1");

    // 宿主更新 openSubagentIds 与 activeWorkspaceTab 为 subagent:sub-1
    rerender(
      <I18nProvider initialLocale="zh">
        <SessionWorkspacePane
          isCurrent={true}
          projectId={1}
          workspace={buildWorkspace({
            activeWorkspaceTab: "subagent:sub-1",
            openSubagentIds: ["sub-1"],
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={onCloseWorkspaceTab}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onOpenSubagentTab={onOpenSubagentTab}
          onSelectWorkspaceTab={onSelectWorkspaceTab}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );

    // 仍然只调用过一次 readAgentTimeline（无双订阅）
    expect(streamMocks.readAgentTimeline).toHaveBeenCalledTimes(1);

    const subTab = screen.getByRole("tab", { name: "Sub One" });
    expect(subTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Sub One 前序推理完成")).toBeInTheDocument();
    expect(screen.queryByText("Sub Two 前序推理完成")).toBeNull();

    // 主会话面板保活挂载且带 hidden
    const mainPane = screen
      .getByLabelText("智能体结构化会话视图")
      .closest(".session-workspace-tabs__pane");
    expect(mainPane).toHaveAttribute("hidden");

    // 实时事件：sub-1 从 running -> ended
    emitStreamEvent({
      projectId: 1,
      sessionId: 10,
      seq: 100,
      epoch: "epoch-1",
      event: {
        type: "timeline",
        seq: 100,
        timestamp: 20_000,
        item: {
          type: "subagent_roster",
          subagentId: "sub-1",
          status: "ended",
        },
      },
    });

    await waitFor(() => {
      const latest = subagentUpdates[subagentUpdates.length - 1] ?? [];
      expect(latest[0]?.subagentId).toBe("sub-2");
      expect(latest[0]?.status).toBe("running");
      expect(latest[1]?.subagentId).toBe("sub-1");
      expect(latest[1]?.status).toBe("ended");
    });

    // 焦点防跳动：中区 Sub One Tab 仍保持打开且选中，不调用切回或关闭回调
    expect(screen.getByRole("tab", { name: "Sub One" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(onSelectWorkspaceTab).not.toHaveBeenCalled();
    expect(onCloseWorkspaceTab).not.toHaveBeenCalled();

    // 点击「返回主会话」切回主会话 Tab
    fireEvent.click(screen.getByRole("button", { name: "返回主会话" }));
    expect(onSelectWorkspaceTab).toHaveBeenCalledWith(10, "session");
  });

  it("在 TUI 模式或已完成态非 JSON 激活会话下调用 onSessionSubagentsChange 清空花名册", async () => {
    const onSessionSubagentsChange = vi.fn();

    const { rerender, unmount } = render(
      <I18nProvider initialLocale="zh">
        <SessionWorkspacePane
          isCurrent={true}
          projectId={1}
          workspace={buildWorkspace({
            displayMode: "json",
            issueStatus: "running",
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );

    await screen.findByText("主 Agent 正在派发任务");
    await waitFor(() => {
      const latest =
        onSessionSubagentsChange.mock.calls[
          onSessionSubagentsChange.mock.calls.length - 1
        ];
      expect(latest?.[0]).toBe(10);
      expect(latest?.[1]?.length).toBeGreaterThan(0);
    });

    onSessionSubagentsChange.mockClear();
    rerender(
      <I18nProvider initialLocale="zh">
        <SessionWorkspacePane
          isCurrent={true}
          projectId={1}
          workspace={buildWorkspace({
            displayMode: "tui",
            issueStatus: "running",
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(onSessionSubagentsChange).toHaveBeenCalledWith(10, []);
    });
    expect(screen.getByTestId("agent-tui-session-view:10")).toBeInTheDocument();

    unmount();

    const onCompletedSubagentsChange = vi.fn();
    render(
      <I18nProvider initialLocale="zh">
        <SessionWorkspacePane
          isCurrent={true}
          projectId={1}
          workspace={buildWorkspace({
            displayMode: "json",
            issueStatus: "completed",
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
          onSessionSubagentsChange={onCompletedSubagentsChange}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(onCompletedSubagentsChange).toHaveBeenCalledWith(10, []);
    });
    expect(screen.getByTestId("agent-archive-view:10")).toBeInTheDocument();
  });

  it("省略 openSubagentIds、onOpenSubagentTab、onSessionSubagentsChange 时安全渲染且点击 Subagent 卡片不崩溃", async () => {
    const { openSubagentIds: _omittedOpenIds, ...workspaceWithoutOpenIds } =
      buildWorkspace();

    render(
      <I18nProvider initialLocale="zh">
        <SessionWorkspacePane
          isCurrent={true}
          projectId={1}
          workspace={workspaceWithoutOpenIds}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );

    await screen.findByText("主 Agent 正在派发任务");
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /Sub One/ })).toBeNull();

    const subOneTitle = screen.getByText("Sub One");
    expect(subOneTitle.closest(".agents-subagent-row")).toHaveClass(
      "agents-subagent-row--readonly",
    );
    expect(() => fireEvent.click(subOneTitle)).not.toThrow();
    expect(screen.getAllByRole("tab")).toHaveLength(1);
  });

  it("openSubagentIds 包含花名册中不存在的 subagentId 时渲染未找到提示与返回主会话按钮", async () => {
    const onSelectWorkspaceTab = vi.fn();

    render(
      <I18nProvider initialLocale="zh">
        <SessionWorkspacePane
          isCurrent={true}
          projectId={1}
          workspace={buildWorkspace({
            activeWorkspaceTab: "subagent:missing-sub",
            openSubagentIds: ["missing-sub"],
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={onSelectWorkspaceTab}
        />
      </I18nProvider>,
    );

    await screen.findByText("主 Agent 正在派发任务");

    const missingTab = screen.getByRole("tab", { name: "missing-sub" });
    expect(missingTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("未找到该 Subagent")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "返回主会话" }));
    expect(onSelectWorkspaceTab).toHaveBeenCalledWith(10, "session");
  });
});
