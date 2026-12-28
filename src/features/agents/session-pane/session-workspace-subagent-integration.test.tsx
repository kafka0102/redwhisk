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
import { AGENT_SESSION_STREAM_EVENT } from "../message-stream/agent-stream-events";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import { clearAgentModelsCacheForTest } from "../composer/agent-models-cache";
import { clearAgentMessageStreamCacheForTest } from "../message-stream/use-agent-message-stream";
import { clearWorkspaceFileExistenceCacheForTest } from "../message-stream/use-workspace-file-existence";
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
  readTimelineItemAtOffset: vi.fn(),
  listAgentModels: vi.fn(),
  listAgentProfileModels: vi.fn(),
  listAgentModes: vi.fn(),
  statProjectWorktreeFile: vi.fn(),
  statProjectWorktreeFiles: vi.fn(),
  readSessionImagePreview: vi.fn(),
  readProjectWorktreeFile: vi.fn(),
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
  readTimelineItemAtOffset: streamMocks.readTimelineItemAtOffset,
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

vi.mock("../../../shared/workspace/workspace-commands", () => ({
  statProjectWorktreeFile: streamMocks.statProjectWorktreeFile,
  statProjectWorktreeFiles: streamMocks.statProjectWorktreeFiles,
  readSessionImagePreview: streamMocks.readSessionImagePreview,
  readProjectWorktreeFile: streamMocks.readProjectWorktreeFile,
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
    clearAgentModelsCacheForTest();
    clearWorkspaceFileExistenceCacheForTest();
    streamMocks.listeners = [];
    streamMocks.readAgentTimeline.mockReset();
    streamMocks.readTimelineItemAtOffset.mockReset();
    streamMocks.listAgentModels.mockReset();
    streamMocks.listAgentProfileModels.mockReset();
    streamMocks.listAgentModes.mockReset();
    streamMocks.statProjectWorktreeFile.mockReset();
    streamMocks.statProjectWorktreeFile.mockImplementation(() =>
      Promise.reject(new Error("not found")),
    );
    streamMocks.statProjectWorktreeFiles.mockReset();
    streamMocks.statProjectWorktreeFiles.mockImplementation(
      async ({ filePaths }: { filePaths: string[] }) => ({
        entries: filePaths.map((filePath) => ({ filePath, exists: false })),
      }),
    );
    streamMocks.readSessionImagePreview.mockReset();
    streamMocks.readSessionImagePreview.mockImplementation(() =>
      Promise.reject(new Error("not found")),
    );
    streamMocks.readProjectWorktreeFile.mockReset();
    streamMocks.readProjectWorktreeFile.mockImplementation(() =>
      Promise.reject(new Error("not found")),
    );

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

    // 主会话流订阅 1 次（viewScope: "main"），打开 Subagent Tab 按需独立订阅 1 次（viewScope: "subagent"）
    await waitFor(() => {
      expect(streamMocks.readAgentTimeline).toHaveBeenCalledTimes(2);
    });
    expect(streamMocks.readAgentTimeline).toHaveBeenNthCalledWith(1, {
      projectId: 1,
      sessionId: 10,
      viewScope: "main",
    });
    expect(streamMocks.readAgentTimeline).toHaveBeenNthCalledWith(2, {
      projectId: 1,
      sessionId: 10,
      viewScope: "subagent",
      subagentId: "sub-1",
    });

    const subTab = screen.getByRole("tab", { name: "Sub One" });
    expect(subTab).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByText("Sub One 前序推理完成")).toBeInTheDocument();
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

    // 点击「返回」切回主会话 Tab
    fireEvent.click(screen.getByRole("button", { name: "返回" }));
    expect(onSelectWorkspaceTab).toHaveBeenCalledWith(10, "session");
  });

  it("在 TUI 模式（运行中与已完成）下调用 onSessionSubagentsChange 清空花名册", async () => {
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
    expect(
      await screen.findByTestId("agent-tui-session-view:10"),
    ).toBeInTheDocument();

    unmount();

    const onCompletedSubagentsChange = vi.fn();
    render(
      <I18nProvider initialLocale="zh">
        <SessionWorkspacePane
          isCurrent={true}
          projectId={1}
          workspace={buildWorkspace({
            displayMode: "tui",
            issueStatus: "completed",
            sessionStatus: "closed",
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

  it("在 JSON 完成态（绑定 Issue completed 与已完成独立会话）下保留只读消息流、不清空 subagents 且支持打开只读 Subagent Tab 与懒展开", async () => {
    streamMocks.readAgentTimeline.mockResolvedValue({
      items: [
        {
          item: {
            type: "assistant_message",
            text: "归档主 Agent 回复",
            messageId: "arch-main-1",
          },
          logOffset: 10,
        },
        {
          item: {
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
          logOffset: 20,
        },
        {
          item: {
            type: "subagent_roster",
            subagentId: "sub-1",
            status: "ended",
          },
          logOffset: 30,
        },
        {
          item: {
            type: "tool_call",
            callId: "sub-read-1",
            name: "read",
            status: "completed",
            detail: { type: "read", path: "src/archived.ts" },
            subagentId: "sub-1",
          },
          logOffset: 45,
        },
      ],
      effort: null,
      model: null,
      pendingPermissions: [
        {
          id: "perm-ignored",
          kind: "tool",
          title: "Should stay hidden",
          actions: [{ id: "accept", label: "允许", behavior: "allow" }],
        },
      ],
    });
    streamMocks.readTimelineItemAtOffset.mockResolvedValue({
      type: "tool_call",
      callId: "sub-read-1",
      name: "read",
      status: "completed",
      detail: {
        type: "read",
        path: "src/archived.ts",
        content: "lazy archive body",
      },
      subagentId: "sub-1",
    });

    const cases = [
      {
        label: "绑定 Issue completed",
        workspace: buildWorkspace({
          sessionId: 10,
          displayMode: "json",
          issueId: 7,
          issueStatus: "completed",
          sessionStatus: "closed",
          isTurnRunning: true,
        }),
      },
      {
        label: "已完成独立归档会话",
        workspace: buildWorkspace({
          sessionId: 11,
          displayMode: "json",
          issueId: null,
          issueStatus: null,
          sessionStatus: "closed",
          isTurnRunning: true,
          logPath:
            "/tmp/data/session-logs/archive/project-1/archive-project-1-standalone-session-11.jsonl",
        }),
      },
    ];

    for (const item of cases) {
      clearAgentMessageStreamCacheForTest();
      streamMocks.listeners = [];
      const onSessionSubagentsChange = vi.fn();
      const onOpenSubagentTab = vi.fn();

      const { rerender, unmount } = render(
        <I18nProvider initialLocale="zh">
          <SessionWorkspacePane
            isCurrent={true}
            projectId={1}
            workspace={item.workspace}
            onAcknowledgeSessionAttention={vi.fn()}
            onCloseWorkspaceTab={vi.fn()}
            onCreateBrowserTab={vi.fn()}
            onCreateTerminalTab={vi.fn()}
            onOpenFilePath={vi.fn()}
            onOpenSubagentTab={onOpenSubagentTab}
            onSelectWorkspaceTab={vi.fn()}
            onSessionSubagentsChange={onSessionSubagentsChange}
          />
        </I18nProvider>,
      );

      await screen.findByText("归档主 Agent 回复");
      expect(
        screen.queryByTestId(`agent-archive-view:${item.workspace.sessionId}`),
      ).not.toBeInTheDocument();
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
      expect(screen.queryByText("Should stay hidden")).not.toBeInTheDocument();
      expect(
        streamMocks.listeners.filter(
          (listener) => listener.eventName === "agent-session-stream-event",
        ),
      ).toHaveLength(0);

      await waitFor(() => {
        const calls = onSessionSubagentsChange.mock.calls;
        const latest = calls[calls.length - 1];
        expect(latest?.[0]).toBe(item.workspace.sessionId);
        expect(latest?.[1]).toHaveLength(1);
        expect(latest?.[1]?.[0]).toMatchObject({
          subagentId: "sub-1",
          status: "ended",
          isRunning: false,
        });
      });

      fireEvent.click(screen.getByRole("button", { name: /Sub One/ }));
      expect(onOpenSubagentTab).toHaveBeenCalledWith(
        item.workspace.sessionId,
        "sub-1",
      );

      rerender(
        <I18nProvider initialLocale="zh">
          <SessionWorkspacePane
            isCurrent={true}
            projectId={1}
            workspace={{
              ...item.workspace,
              activeWorkspaceTab: "subagent:sub-1",
              openSubagentIds: ["sub-1"],
            }}
            onAcknowledgeSessionAttention={vi.fn()}
            onCloseWorkspaceTab={vi.fn()}
            onCreateBrowserTab={vi.fn()}
            onCreateTerminalTab={vi.fn()}
            onOpenFilePath={vi.fn()}
            onOpenSubagentTab={onOpenSubagentTab}
            onSelectWorkspaceTab={vi.fn()}
            onSessionSubagentsChange={onSessionSubagentsChange}
          />
        </I18nProvider>,
      );

      expect(screen.getByRole("tab", { name: "Sub One" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      fireEvent.click(await screen.findByText("src/archived.ts"));
      expect(await screen.findByText("lazy archive body")).toBeInTheDocument();
      expect(streamMocks.readTimelineItemAtOffset).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: item.workspace.sessionId,
        logOffset: 45,
      });

      unmount();
    }
  });

  it("JSON 完成态遇到脏外部态 sessionStatus=running 且 isTurnRunning=true 时将未闭合 sub-orphan 收口为 ended 且无运行中 spinner", async () => {
    streamMocks.readAgentTimeline.mockResolvedValue({
      items: [
        {
          type: "assistant_message",
          text: "归档主 Agent 完成输出",
          messageId: "arch-orphan-main",
        },
        {
          type: "tool_call",
          callId: "call-orphan",
          name: "spawn_agent",
          status: "completed",
          detail: {
            type: "collab_agent",
            prompt: "Sub Orphan",
            receiverThreadIds: ["sub-orphan"],
          },
        },
        {
          type: "assistant_message",
          text: "Sub Orphan 归档输出",
          messageId: "arch-orphan-sub",
          subagentId: "sub-orphan",
        },
      ],
      effort: null,
      model: null,
    });

    const onSessionSubagentsChange = vi.fn();
    const { container } = render(
      <I18nProvider initialLocale="zh">
        <SessionWorkspacePane
          isCurrent={true}
          projectId={1}
          workspace={buildWorkspace({
            sessionId: 12,
            displayMode: "json",
            issueId: 7,
            issueStatus: "completed",
            sessionStatus: "running",
            isTurnRunning: true,
            activeWorkspaceTab: "subagent:sub-orphan",
            openSubagentIds: ["sub-orphan"],
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onOpenSubagentTab={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );

    await screen.findByText("归档主 Agent 完成输出");
    expect(screen.getByRole("tab", { name: "Sub Orphan" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getAllByText("Sub Orphan 归档输出").length).toBeGreaterThan(
      0,
    );
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();

    await waitFor(() => {
      const calls = onSessionSubagentsChange.mock.calls;
      const latest = calls[calls.length - 1];
      expect(latest?.[0]).toBe(12);
      expect(latest?.[1]).toHaveLength(1);
      expect(latest?.[1]?.[0]).toMatchObject({
        subagentId: "sub-orphan",
        status: "ended",
        isRunning: false,
      });
    });

    expect(container.querySelector(".agents-message__spinner")).toBeNull();
    expect(container.querySelector(".agents-subagent-dot--running")).toBeNull();
  });

  it("JSON 未完成态且 sessionStatus=closed、isTurnRunning=true 时不采信外部 running，将未闭合子代理收口为 ended 且无运行中 spinner", async () => {
    streamMocks.readAgentTimeline.mockResolvedValue({
      items: [
        {
          type: "assistant_message",
          text: "未完成但已关闭会话输出",
          messageId: "closed-orphan-main",
        },
        {
          type: "tool_call",
          callId: "call-closed-orphan",
          name: "spawn_agent",
          status: "completed",
          detail: {
            type: "collab_agent",
            prompt: "Sub Closed Orphan",
            receiverThreadIds: ["sub-closed-orphan"],
          },
        },
        {
          type: "assistant_message",
          text: "Sub Closed Orphan 输出",
          messageId: "closed-orphan-sub",
          subagentId: "sub-closed-orphan",
        },
      ],
      effort: null,
      model: null,
    });

    const onSessionSubagentsChange = vi.fn();
    const { container } = render(
      <I18nProvider initialLocale="zh">
        <SessionWorkspacePane
          isCurrent={true}
          projectId={1}
          workspace={buildWorkspace({
            sessionId: 13,
            displayMode: "json",
            issueId: 7,
            issueStatus: "running",
            sessionStatus: "closed",
            isTurnRunning: true,
            activeWorkspaceTab: "subagent:sub-closed-orphan",
            openSubagentIds: ["sub-closed-orphan"],
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onOpenSubagentTab={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
          onSessionSubagentsChange={onSessionSubagentsChange}
        />
      </I18nProvider>,
    );

    await screen.findByText("未完成但已关闭会话输出");
    expect(
      screen.getByRole("tab", { name: "Sub Closed Orphan" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(
      screen.getAllByText("Sub Closed Orphan 输出").length,
    ).toBeGreaterThan(0);

    await waitFor(() => {
      const calls = onSessionSubagentsChange.mock.calls;
      const latest = calls[calls.length - 1];
      expect(latest?.[0]).toBe(13);
      expect(latest?.[1]).toHaveLength(1);
      expect(latest?.[1]?.[0]).toMatchObject({
        subagentId: "sub-closed-orphan",
        status: "ended",
        isRunning: false,
      });
    });

    expect(container.querySelector(".agents-message__spinner")).toBeNull();
    expect(container.querySelector(".agents-subagent-dot--running")).toBeNull();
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

    fireEvent.click(screen.getByRole("button", { name: "返回" }));
    expect(onSelectWorkspaceTab).toHaveBeenCalledWith(10, "session");
  });

  it("完成态下打开中区 SessionSubagentTabView 时，子代理消息流的文件链接、行内路径与 ToolPath 遵守 verifyFileLinks 降级与可点双分支；未完成态不拦截链接", async () => {
    const subagentTimeline = {
      items: [
        {
          type: "assistant_message",
          text: "主 Agent 分配任务",
          messageId: "m-main",
        },
        {
          type: "tool_call",
          callId: "call-sub",
          name: "spawn_agent",
          status: "completed",
          detail: {
            type: "collab_agent",
            prompt: "Sub Link Check",
            receiverThreadIds: ["sub-link"],
          },
        },
        {
          type: "subagent_roster",
          subagentId: "sub-link",
          status: "ended",
        },
        {
          type: "tool_call",
          callId: "sub-edit-1",
          name: "edit",
          status: "completed",
          detail: {
            type: "edit",
            path: "/repo/src/sub-tool.ts",
            diff: "@@ -1,1 +1,1 @@\n-a\n+b",
          },
          subagentId: "sub-link",
        },
        {
          type: "assistant_message",
          text: "子代理改动见 [sub-doc](src/sub-link.ts) 与 `src/sub-inline.ts`。",
          messageId: "sub-a1",
          subagentId: "sub-link",
        },
      ],
      effort: null,
      model: null,
    };

    // 1) 完成态 + worktree 已删（statProjectWorktreeFile 拒绝）→ 全部降级为纯文本
    streamMocks.readAgentTimeline.mockResolvedValue(subagentTimeline);
    const onOpenFilePath = vi.fn();
    const firstRender = render(
      <I18nProvider initialLocale="zh">
        <SessionWorkspacePane
          isCurrent={true}
          projectId={1}
          workspace={buildWorkspace({
            sessionId: 21,
            displayMode: "json",
            issueId: 8,
            issueStatus: "completed",
            sessionStatus: "closed",
            isTurnRunning: false,
            activeWorkspaceTab: "subagent:sub-link",
            openSubagentIds: ["sub-link"],
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={onOpenFilePath}
          onOpenSubagentTab={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );

    await screen.findByText("sub-doc");
    fireEvent.click(screen.getByText("/repo/src/sub-tool.ts"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(streamMocks.statProjectWorktreeFiles).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 21,
      filePaths: expect.arrayContaining([
        "src/sub-inline.ts",
        "src/sub-link.ts",
      ]),
    });
    expect(streamMocks.statProjectWorktreeFiles).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 21,
      filePaths: ["src/sub-tool.ts"],
    });
    expect(
      screen.queryByRole("button", { name: /^打开文件 / }),
    ).not.toBeInTheDocument();
    expect(
      firstRender.container.querySelectorAll(".agents-message__path--button"),
    ).toHaveLength(0);
    expect(screen.getByText("sub-doc").tagName).toBe("SPAN");
    expect(screen.getByText("src/sub-inline.ts").tagName).toBe("CODE");
    expect(
      firstRender.container.querySelector(".agents-message__path--details")
        ?.tagName,
    ).toBe("CODE");

    firstRender.unmount();

    // 2) 完成态 + worktree 仍在（statProjectWorktreeFile 成功）→ 全部保持可点击
    clearAgentMessageStreamCacheForTest();
    clearWorkspaceFileExistenceCacheForTest();
    streamMocks.statProjectWorktreeFiles.mockImplementation(
      async ({ filePaths }: { filePaths: string[] }) => ({
        entries: filePaths.map((filePath) => ({ filePath, exists: true })),
      }),
    );

    const secondRender = render(
      <I18nProvider initialLocale="zh">
        <SessionWorkspacePane
          isCurrent={true}
          projectId={1}
          workspace={buildWorkspace({
            sessionId: 22,
            displayMode: "json",
            issueId: 8,
            issueStatus: "completed",
            sessionStatus: "closed",
            isTurnRunning: false,
            activeWorkspaceTab: "subagent:sub-link",
            openSubagentIds: ["sub-link"],
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={onOpenFilePath}
          onOpenSubagentTab={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );

    await screen.findByText("sub-doc");
    fireEvent.click(screen.getByText("/repo/src/sub-tool.ts"));

    for (const expectedPath of [
      "src/sub-tool.ts",
      "src/sub-link.ts",
      "src/sub-inline.ts",
    ]) {
      const btn = await screen.findByRole("button", {
        name: `打开文件 ${expectedPath}`,
      });
      fireEvent.click(btn);
      expect(onOpenFilePath).toHaveBeenCalledWith(22, expectedPath);
    }

    secondRender.unmount();

    // 3) 未完成态（verifyFileLinks: false）→ 工具路径与 Markdown 链接不走 stat 且保持可点
    clearAgentMessageStreamCacheForTest();
    clearWorkspaceFileExistenceCacheForTest();
    streamMocks.statProjectWorktreeFiles.mockReset();
    streamMocks.statProjectWorktreeFiles.mockImplementation(
      async ({ filePaths }: { filePaths: string[] }) => ({
        entries: filePaths.map((filePath) => ({ filePath, exists: false })),
      }),
    );
    onOpenFilePath.mockClear();

    render(
      <I18nProvider initialLocale="zh">
        <SessionWorkspacePane
          isCurrent={true}
          projectId={1}
          workspace={buildWorkspace({
            sessionId: 23,
            displayMode: "json",
            issueId: 8,
            issueStatus: "running",
            sessionStatus: "running",
            isTurnRunning: true,
            activeWorkspaceTab: "subagent:sub-link",
            openSubagentIds: ["sub-link"],
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={onOpenFilePath}
          onOpenSubagentTab={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );

    await screen.findByText("sub-doc");
    fireEvent.click(screen.getByText("/repo/src/sub-tool.ts"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(streamMocks.statProjectWorktreeFiles).toHaveBeenCalledTimes(1);
    expect(streamMocks.statProjectWorktreeFiles).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 23,
      filePaths: ["src/sub-inline.ts"],
    });

    const runningToolBtn = screen.getByRole("button", {
      name: "打开文件 src/sub-tool.ts",
    });
    const runningLinkBtn = screen.getByRole("button", {
      name: "打开文件 src/sub-link.ts",
    });
    fireEvent.click(runningToolBtn);
    fireEvent.click(runningLinkBtn);
    expect(onOpenFilePath).toHaveBeenNthCalledWith(1, 23, "src/sub-tool.ts");
    expect(onOpenFilePath).toHaveBeenNthCalledWith(2, 23, "src/sub-link.ts");
  });

  it("cancelled Issue 的 JSON 宿主跳过实时流订阅且子代理启用 verifyFileLinks，blocked 保持实时订阅与未校验可点链接", async () => {
    const subagentTimeline = {
      items: [
        {
          type: "tool_call",
          callId: "call-sub",
          name: "spawn_agent",
          status: "completed",
          detail: {
            type: "collab_agent",
            prompt: "Sub Cancel Check",
            receiverThreadIds: ["sub-cancel"],
          },
        },
        {
          type: "assistant_message",
          text: "见 [cancel-doc](src/cancel-link.ts)",
          messageId: "sub-cancel-msg",
          subagentId: "sub-cancel",
        },
      ],
      effort: null,
      model: null,
    };

    streamMocks.readAgentTimeline.mockResolvedValue(subagentTimeline);
    streamMocks.statProjectWorktreeFiles.mockImplementation(
      async ({ filePaths }: { filePaths: string[] }) => ({
        entries: filePaths.map((filePath) => ({ filePath, exists: false })),
      }),
    );

    const cancelledView = render(
      <I18nProvider initialLocale="zh">
        <SessionWorkspacePane
          isCurrent={true}
          projectId={1}
          workspace={buildWorkspace({
            sessionId: 24,
            displayMode: "json",
            issueId: 8,
            issueStatus: "cancelled",
            sessionStatus: "running",
            isTurnRunning: true,
            activeWorkspaceTab: "subagent:sub-cancel",
            openSubagentIds: ["sub-cancel"],
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onOpenSubagentTab={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );

    await screen.findByText("cancel-doc");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(
      streamMocks.listeners.filter(
        (listener) => listener.eventName === AGENT_SESSION_STREAM_EVENT,
      ),
    ).toHaveLength(0);
    expect(
      cancelledView.container.querySelector(".session-subagent-tab__status"),
    ).toHaveTextContent("已结束");
    expect(streamMocks.statProjectWorktreeFiles).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 24,
      filePaths: ["src/cancel-link.ts"],
    });
    expect(screen.getByText("cancel-doc").tagName).toBe("SPAN");
    cancelledView.unmount();

    streamMocks.listeners.length = 0;
    streamMocks.statProjectWorktreeFiles.mockClear();
    clearAgentMessageStreamCacheForTest();
    clearWorkspaceFileExistenceCacheForTest();

    render(
      <I18nProvider initialLocale="zh">
        <SessionWorkspacePane
          isCurrent={true}
          projectId={1}
          workspace={buildWorkspace({
            sessionId: 25,
            displayMode: "json",
            issueId: 8,
            issueStatus: "blocked",
            sessionStatus: "stopped",
            isTurnRunning: false,
            activeWorkspaceTab: "subagent:sub-cancel",
            openSubagentIds: ["sub-cancel"],
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onOpenSubagentTab={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );

    await screen.findByText("cancel-doc");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(
      streamMocks.listeners.filter(
        (listener) => listener.eventName === AGENT_SESSION_STREAM_EVENT,
      ).length,
    ).toBeGreaterThan(0);
    expect(streamMocks.statProjectWorktreeFiles).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "打开文件 src/cancel-link.ts" }),
    ).toBeInTheDocument();
  });
});
