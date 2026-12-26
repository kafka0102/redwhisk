import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentType } from "../agent-session-commands";
import type { AgentStreamEventEnvelope } from "../agent-stream-types";
import { turnStatusForComposer } from "../message-stream/output-source";
import { createInitialState } from "../message-stream/message-stream-reducer";
import { AgentSessionView } from "./agent-session-view";
import {
  clearMessageStreamReturnState,
  createMessageStreamReturnStateWriter,
  readMessageStreamReturnState,
  resetMessageStreamReturnStateCacheForTests,
  writeMessageStreamReturnState,
} from "../message-stream/message-stream-return-state";
import { clearAgentMessageStreamCacheForTest } from "../message-stream/use-agent-message-stream";
import { clearComposerDraftCacheForTest } from "../composer/use-agent-composer";
import { clearWorkspaceFileExistenceCacheForTest } from "../message-stream/use-workspace-file-existence";
import { clearAgentSkillsCacheForTesting } from "../../../shared/agent-skills/use-agent-skills";

// vi.hoisted 让 mock 工厂与测试体共享同一份可变 listeners，便于推送事件。
const mocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: AgentStreamEventEnvelope }) => void;
  }>,
  unlisten: vi.fn(),
}));

const windowMocks = vi.hoisted(() => ({
  focusListener: null as ((event: { payload: boolean }) => void) | null,
  isFocused: vi.fn(async () => true),
  unlisten: vi.fn(),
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
        if (index >= 0) {
          mocks.listeners.splice(index, 1);
        }
        mocks.unlisten();
      });
    },
  ),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: windowMocks.isFocused,
    onFocusChanged: (handler: (event: { payload: boolean }) => void) => {
      windowMocks.focusListener = handler;
      return Promise.resolve(windowMocks.unlisten);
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

const profileMocks = vi.hoisted(() => ({
  listVisibleEnabledAgentProfiles: vi.fn(),
}));

vi.mock("../session-create/standalone-session-commands", () => ({
  listVisibleEnabledAgentProfiles: profileMocks.listVisibleEnabledAgentProfiles,
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

vi.mock("@tauri-apps/api/path", () => ({
  homeDir: vi.fn().mockResolvedValue("/Users/tester"),
}));

const workspaceMocks = vi.hoisted(() => ({
  statProjectWorktreeFiles: vi.fn(
    async ({ filePaths }: { filePaths: string[] }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: false })),
    }),
  ),
  readSessionImagePreview: vi.fn(() => Promise.reject(new Error("not found"))),
  readProjectWorktreeFile: vi.fn(() => Promise.reject(new Error("not found"))),
}));

const skillCommandMocks = vi.hoisted(() => ({
  listAgentSkills: vi.fn(),
  refreshAgentSkills: vi.fn(),
  subscribeAgentSkillsUpdated: vi.fn(() => () => {}),
  listAgentSlashCommands: vi.fn(),
}));

vi.mock("../../../shared/agent-skills/agent-skill-commands", () => ({
  AGENT_SKILLS_UPDATED_EVENT: "agent-skills-updated",
  listAgentSkills: skillCommandMocks.listAgentSkills,
  refreshAgentSkills: skillCommandMocks.refreshAgentSkills,
  reconcileSavedAgentSkills: vi.fn(),
  subscribeAgentSkillsUpdated: skillCommandMocks.subscribeAgentSkillsUpdated,
}));

vi.mock("../agent-slash-commands", () => ({
  listAgentSlashCommands: skillCommandMocks.listAgentSlashCommands,
}));

vi.mock("../../../shared/workspace/workspace-commands", () => ({
  statProjectWorktreeFiles: workspaceMocks.statProjectWorktreeFiles,
  readSessionImagePreview: workspaceMocks.readSessionImagePreview,
  readProjectWorktreeFile: workspaceMocks.readProjectWorktreeFile,
}));

const {
  readAgentTimeline,
  readTimelineItemAtOffset,
  resumeAgentSession,
  sendAgentMessage,
  steerAgentTurn,
  setAgentModel,
  setAgentThinking,
  listAgentModels,
  listAgentProfileModels,
} = await import("../agent-session-commands");
const readAgentTimelineMock = vi.mocked(readAgentTimeline);
const readTimelineItemAtOffsetMock = vi.mocked(readTimelineItemAtOffset);
const resumeAgentSessionMock = vi.mocked(resumeAgentSession);
const sendAgentMessageMock = vi.mocked(sendAgentMessage);
const steerAgentTurnMock = vi.mocked(steerAgentTurn);
const setAgentModelMock = vi.mocked(setAgentModel);
const setAgentThinkingMock = vi.mocked(setAgentThinking);
const listAgentModelsMock = vi.mocked(listAgentModels);
const listAgentProfileModelsMock = vi.mocked(listAgentProfileModels);

function setupTimeline(items: AgentStreamEventEnvelope["event"][]) {
  // readAgentTimeline 返回 AgentTimelineItem[]；测试用 user_message / assistant_message。
  readAgentTimelineMock.mockReset();
  readAgentTimelineMock.mockResolvedValue({
    items: items as never,
    effort: null,
    model: null,
  });
  readTimelineItemAtOffsetMock.mockReset();
  resumeAgentSessionMock.mockReset();
  resumeAgentSessionMock.mockResolvedValue({
    sessionId: 10,
    threadId: "thread-10",
  });
  sendAgentMessageMock.mockReset();
  sendAgentMessageMock.mockResolvedValue(undefined);
  steerAgentTurnMock.mockReset();
  steerAgentTurnMock.mockResolvedValue(undefined);
  setAgentModelMock.mockReset();
  setAgentModelMock.mockResolvedValue(undefined);
  setAgentThinkingMock.mockReset();
  setAgentThinkingMock.mockResolvedValue(undefined);
  listAgentModelsMock.mockReset();
  listAgentModelsMock.mockResolvedValue({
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
  listAgentProfileModelsMock.mockReset();
  profileMocks.listVisibleEnabledAgentProfiles.mockReset();
  profileMocks.listVisibleEnabledAgentProfiles.mockResolvedValue([]);
  mocks.listeners.length = 0;
}

function writeReturnStateForTest(
  sessionId: number,
  scrollOffset: number,
  wasTurnRunning = false,
): void {
  writeMessageStreamReturnState(
    createMessageStreamReturnStateWriter(sessionId),
    { scrollOffset, wasTurnRunning },
  );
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

function withScrollLayout<T>(
  metrics: { clientHeight: number; scrollHeight: number },
  run: () => T,
): T {
  const host = HTMLElement.prototype;
  const previousClientHeight = Object.getOwnPropertyDescriptor(
    host,
    "clientHeight",
  );
  const previousScrollHeight = Object.getOwnPropertyDescriptor(
    host,
    "scrollHeight",
  );
  const previousScrollTop = Object.getOwnPropertyDescriptor(host, "scrollTop");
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
    return run();
  } finally {
    if (previousClientHeight) {
      Object.defineProperty(host, "clientHeight", previousClientHeight);
    } else {
      delete (host as { clientHeight?: number }).clientHeight;
    }
    if (previousScrollHeight) {
      Object.defineProperty(host, "scrollHeight", previousScrollHeight);
    } else {
      delete (host as { scrollHeight?: number }).scrollHeight;
    }
    if (previousScrollTop) {
      Object.defineProperty(host, "scrollTop", previousScrollTop);
    } else {
      delete (host as { scrollTop?: number }).scrollTop;
    }
  }
}

beforeEach(() => {
  clearAgentMessageStreamCacheForTest();
  clearAgentSkillsCacheForTesting();
  clearWorkspaceFileExistenceCacheForTest();
  resetMessageStreamReturnStateCacheForTests();
  skillCommandMocks.listAgentSkills.mockReset();
  skillCommandMocks.listAgentSkills.mockResolvedValue({
    skills: [],
    globalStatus: "ready",
    projectStatus: "ready",
    lastError: null,
  });
  skillCommandMocks.refreshAgentSkills.mockReset();
  skillCommandMocks.refreshAgentSkills.mockResolvedValue({ changedCount: 0 });
  skillCommandMocks.subscribeAgentSkillsUpdated.mockReset();
  skillCommandMocks.subscribeAgentSkillsUpdated.mockReturnValue(() => {});
  skillCommandMocks.listAgentSlashCommands.mockReset();
  skillCommandMocks.listAgentSlashCommands.mockResolvedValue({
    commands: [],
    availability: "pending_connection",
  });
  workspaceMocks.statProjectWorktreeFiles.mockReset();
  workspaceMocks.statProjectWorktreeFiles.mockImplementation(
    async ({ filePaths }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: false })),
    }),
  );
  workspaceMocks.readSessionImagePreview.mockReset();
  workspaceMocks.readSessionImagePreview.mockImplementation(() =>
    Promise.reject(new Error("not found")),
  );
  workspaceMocks.readProjectWorktreeFile.mockReset();
  workspaceMocks.readProjectWorktreeFile.mockImplementation(() =>
    Promise.reject(new Error("not found")),
  );
  windowMocks.focusListener = null;
  windowMocks.isFocused.mockReset();
  windowMocks.isFocused.mockResolvedValue(true);
  windowMocks.unlisten.mockClear();
});

afterEach(() => {
  clearAgentMessageStreamCacheForTest();
  clearAgentSkillsCacheForTesting();
  clearComposerDraftCacheForTest();
  resetMessageStreamReturnStateCacheForTests();
});

describe("AgentSessionView", () => {
  it("渲染消息流历史与 composer 输入框", async () => {
    setupTimeline([
      { type: "user_message", text: "你好", messageId: "u1" } as never,
      { type: "assistant_message", text: "你好！", messageId: "a1" } as never,
    ]);

    render(<AgentSessionView projectId={1} sessionId={10} agentType="codex" />);

    await waitFor(() => {
      expect(screen.getByText("你好")).toBeInTheDocument();
    });
    expect(screen.getByText("你好！")).toBeInTheDocument();
    expect(
      screen.getByLabelText("Agent session message stream"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: "Message input" }),
    ).toBeInTheDocument();
  });

  it("发送消息后乐观插入用户消息", async () => {
    setupTimeline([]);
    sendAgentMessageMock.mockReset();
    sendAgentMessageMock.mockResolvedValue(undefined);
    const user = userEvent.setup();

    render(<AgentSessionView projectId={1} sessionId={10} agentType="codex" />);

    await waitFor(() => {
      expect(
        screen.getByRole("textbox", { name: "Message input" }),
      ).toBeInTheDocument();
    });

    await user.type(
      screen.getByRole("textbox", { name: "Message input" }),
      "测试消息",
    );
    await user.click(screen.getByRole("button", { name: "Send message" }));

    expect(sendAgentMessageMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
      message: "测试消息",
      attachments: [],
    });
    // 乐观插入：发送后立即在流中看到用户消息，不等后端回显。
    expect(screen.getByText("测试消息")).toBeInTheDocument();
  });

  it("收到配置中的 Think effort 后优先显示该值", async () => {
    setupTimeline([]);
    listAgentModelsMock.mockResolvedValueOnce({
      capabilities: {
        modelTypeLabel: "Codex",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: true,
        supportsModes: true,
        supportsTuiResume: false,
      },
      models: [
        {
          modelId: "gpt-5.5",
          displayName: "GPT-5.5",
          isDefault: true,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
        },
      ],
    });

    render(<AgentSessionView projectId={1} sessionId={10} agentType="codex" />);

    await screen.findByRole("combobox", { name: "Think mode" });
    emitEvent({
      projectId: 1,
      sessionId: 10,
      seq: 1,
      epoch: "epoch-1",
      event: { type: "effort_changed", effort: "high" } as never,
    });

    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "Think mode" }),
      ).toHaveTextContent("High");
    });
  });

  it("进入历史 session 时用 timeline 返回的 Think effort 初始化显示", async () => {
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [],
      effort: "high",
      model: null,
    });
    listAgentModelsMock.mockResolvedValueOnce({
      capabilities: {
        modelTypeLabel: "Codex",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: true,
        supportsModes: true,
        supportsTuiResume: false,
      },
      models: [
        {
          modelId: "gpt-5.5",
          displayName: "GPT-5.5",
          isDefault: true,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
        },
      ],
    });

    render(<AgentSessionView projectId={1} sessionId={10} agentType="codex" />);

    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "Think mode" }),
      ).toHaveTextContent("High");
    });
  });

  it("进入历史 session 时用 timeline 返回的 model 初始化显示，不跟列表 default", async () => {
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [],
      effort: null,
      model: "gpt-5.2",
    });
    listAgentModelsMock.mockResolvedValueOnce({
      capabilities: {
        modelTypeLabel: "Codex",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: true,
        supportsModes: true,
        supportsTuiResume: false,
      },
      models: [
        {
          modelId: "gpt-5.5",
          displayName: "GPT-5.5",
          isDefault: true,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
        },
        {
          modelId: "gpt-5.2",
          displayName: "GPT-5.2",
          isDefault: false,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
        },
      ],
    });

    render(<AgentSessionView projectId={1} sessionId={10} agentType="codex" />);

    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "Select model" }),
      ).toHaveTextContent("GPT-5.2");
    });
  });

  it("permission_requested 事件到达后渲染权限卡片", async () => {
    setupTimeline([]);

    render(<AgentSessionView projectId={1} sessionId={10} agentType="codex" />);

    await waitFor(() => {
      expect(
        screen.getByLabelText("Agent session message stream"),
      ).toBeInTheDocument();
    });

    emitEvent({
      projectId: 1,
      sessionId: 10,
      seq: 1,
      epoch: "epoch-1",
      event: {
        type: "permission_requested",
        request: {
          id: "permission-item-1",
          kind: "tool",
          title: "Run command: ls",
          actions: [
            { id: "accept", label: "允许", behavior: "allow" },
            { id: "decline", label: "拒绝", behavior: "deny" },
          ],
        },
      },
    });

    expect(
      await screen.findByLabelText("Agent permission approval card"),
    ).toBeInTheDocument();
    expect(screen.getByText("Run command: ls")).toBeInTheDocument();
  });

  it("turn_started 事件后 composer 切换为取消按钮", async () => {
    setupTimeline([]);

    render(<AgentSessionView projectId={1} sessionId={10} agentType="codex" />);

    await waitFor(() => {
      expect(
        screen.getByLabelText("Agent session message stream"),
      ).toBeInTheDocument();
    });

    emitEvent({
      projectId: 1,
      sessionId: 10,
      seq: 1,
      epoch: "epoch-1",
      event: { type: "turn_started", turnId: "t1" },
    });

    // turn_started 与 timeline 同序入队，按帧 flush 后才进入 running。
    expect(await screen.findByText("Thinking...")).toBeInTheDocument();
  });

  it("从 session 列表恢复运行中轮次时立即显示思考状态", async () => {
    setupTimeline([
      {
        type: "user_message",
        text: "北京今天天气如何？",
        messageId: "u1",
      } as never,
    ]);

    render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        isTurnRunning={true}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("北京今天天气如何？")).toBeInTheDocument();
    });
    expect(screen.getByText("Thinking...")).toBeInTheDocument();
  });

  it("已关闭或已完成的 session 不使用外部 isTurnRunning 强行显示运行态", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "最终结论",
        messageId: "a1",
      } as never,
    ]);

    render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="closed"
        issueStatus="completed"
        isTurnRunning={true}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("最终结论")).toBeInTheDocument();
    });
    expect(screen.queryByText("Thinking...")).not.toBeInTheDocument();
  });

  it("claude agentType 时 composer 也请求模型列表（展示模型区域）", async () => {
    setupTimeline([]);

    render(
      <AgentSessionView projectId={1} sessionId={10} agentType="claude" />,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("textbox", { name: "Message input" }),
      ).toBeInTheDocument();
    });

    // Claude 现在也会展示模型：canShowModel=true，会请求模型列表。
    expect(listAgentModelsMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
    });
  });

  it("已完成 Issue 的 session 不渲染底部输入框", async () => {
    setupTimeline([]);

    render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="closed"
        issueStatus="completed"
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByLabelText("Agent session message stream"),
      ).toBeInTheDocument();
    });
    expect(
      screen.queryByRole("textbox", { name: "Message input" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Completed Issues cannot be run again."),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Send message" }),
    ).not.toBeInTheDocument();
  });

  it("已完成 Issue 的 session 重挂载时恢复到记录的滚动位置", async () => {
    setupTimeline([
      { type: "assistant_message", text: "最终结论", messageId: "a1" } as never,
    ]);
    writeReturnStateForTest(10, 200);

    const { container } = render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="closed"
        issueStatus="completed"
      />,
    );
    // 在历史 timeline 到达前撑开滚动盒子，模拟真实布局。
    const scroll = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    mockScrollBox(scroll, { clientHeight: 100, scrollHeight: 500 });

    await waitFor(() => {
      expect(screen.getByText("最终结论")).toBeInTheDocument();
    });

    await waitFor(() => expect(scroll.scrollTop).toBe(200));
  });

  it("非运行态 session 切回时恢复记录位置，不定位到底部", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "已结束的结论",
        messageId: "a1",
      } as never,
    ]);
    writeReturnStateForTest(10, 200);

    const { container, rerender } = render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="closed"
        issueStatus="review"
        isActive={false}
      />,
    );
    const scroll = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    mockScrollBox(scroll, { clientHeight: 100, scrollHeight: 500 });

    await waitFor(() => {
      expect(screen.getByText("已结束的结论")).toBeInTheDocument();
    });

    rerender(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="closed"
        issueStatus="review"
        isActive
      />,
    );

    await waitFor(() => expect(scroll.scrollTop).toBe(200));
  });

  it("非运行态 closed 切走再回到 closed 时恢复原阅读位置", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "closed 状态的正文",
        messageId: "a1",
      } as never,
    ]);

    const viewProps = {
      projectId: 1 as const,
      sessionId: 10,
      agentType: "codex" as const,
      sessionStatus: "closed" as const,
      issueStatus: "review" as const,
      isTurnRunning: false,
    };
    const { container, rerender } = render(
      <AgentSessionView {...viewProps} isActive />,
    );
    const scroll = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    const metrics = { clientHeight: 100, scrollHeight: 500 };
    mockScrollBox(scroll, metrics);

    await waitFor(() => {
      expect(screen.getByText("closed 状态的正文")).toBeInTheDocument();
    });
    scroll.scrollTop = 180;
    fireEvent.scroll(scroll);
    expect(readMessageStreamReturnState(10)).toEqual({
      scrollOffset: 180,
      wasTurnRunning: false,
    });

    metrics.clientHeight = 0;
    scroll.scrollTop = 0;
    rerender(<AgentSessionView {...viewProps} isActive={false} />);
    metrics.clientHeight = 100;
    rerender(<AgentSessionView {...viewProps} isActive />);

    await waitFor(() => expect(scroll.scrollTop).toBe(180));
    expect(scroll.scrollTop).not.toBe(0);
    expect(scroll.scrollTop).not.toBe(400);
  });

  it("运行态 session 切回时仍定位到底部", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "运行中的输出",
        messageId: "a1",
      } as never,
    ]);
    writeReturnStateForTest(10, 200);

    const { container, rerender } = render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="running"
        issueStatus="review"
        isTurnRunning
        isActive={false}
      />,
    );
    const scroll = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    mockScrollBox(scroll, { clientHeight: 100, scrollHeight: 500 });

    await waitFor(() => {
      expect(screen.getByText("运行中的输出")).toBeInTheDocument();
    });

    rerender(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="running"
        issueStatus="review"
        isTurnRunning
      />,
    );

    await waitFor(() => expect(scroll.scrollTop).toBe(400));
  });

  it.each(["closed", "crashed", "stopped"] as const)(
    "运行态 session 切走期间变为 %s 后切回保持离开前位置",
    async (nextStatus) => {
      setupTimeline([
        {
          type: "assistant_message",
          text: "结束前已产生的输出",
          messageId: "a1",
        } as never,
      ]);

      const runningProps = {
        projectId: 1 as const,
        sessionId: 10,
        agentType: "codex" as const,
        sessionStatus: "running" as const,
        issueStatus: "review" as const,
        isTurnRunning: true,
      };
      const { container, rerender } = render(
        <AgentSessionView {...runningProps} isActive />,
      );
      const scroll = container.querySelector(
        ".agents-message-stream__scroll",
      ) as HTMLElement;
      const metrics = { clientHeight: 100, scrollHeight: 500 };
      mockScrollBox(scroll, metrics);

      await waitFor(() =>
        expect(screen.getByText("结束前已产生的输出")).toBeInTheDocument(),
      );
      await waitFor(() => expect(scroll.scrollTop).toBe(400));
      scroll.scrollTop = 200;
      fireEvent.scroll(scroll);

      metrics.clientHeight = 0;
      scroll.scrollTop = 0;
      fireEvent.scroll(scroll);
      rerender(<AgentSessionView {...runningProps} isActive={false} />);
      rerender(
        <AgentSessionView
          {...runningProps}
          sessionStatus={nextStatus}
          isTurnRunning={false}
          isActive={false}
        />,
      );
      metrics.clientHeight = 100;
      rerender(
        <AgentSessionView
          {...runningProps}
          sessionStatus={nextStatus}
          isTurnRunning={false}
          isActive
        />,
      );

      await waitFor(() => expect(scroll.scrollTop).toBe(200));
      expect(scroll.scrollTop).not.toBe(400);
    },
  );

  it("非运行态切走期间变成另一个非运行态后仍恢复原阅读位置", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "非运行态的正文",
        messageId: "a1",
      } as never,
    ]);

    const { container, rerender } = render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="closed"
        issueStatus="review"
        isTurnRunning={false}
        isActive
      />,
    );
    const scroll = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    const metrics = { clientHeight: 100, scrollHeight: 500 };
    mockScrollBox(scroll, metrics);

    await waitFor(() => {
      expect(screen.getByText("非运行态的正文")).toBeInTheDocument();
    });
    scroll.scrollTop = 180;
    fireEvent.scroll(scroll);

    metrics.clientHeight = 0;
    scroll.scrollTop = 0;
    rerender(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="closed"
        issueStatus="review"
        isTurnRunning={false}
        isActive={false}
      />,
    );
    rerender(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="stopped"
        issueStatus="review"
        isTurnRunning={false}
        isActive={false}
      />,
    );
    metrics.clientHeight = 100;
    rerender(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="stopped"
        issueStatus="review"
        isTurnRunning={false}
        isActive
      />,
    );

    await waitFor(() => expect(scroll.scrollTop).toBe(180));
    expect(scroll.scrollTop).not.toBe(400);
  });

  it("运行态 Session 卸载再以非运行态挂载时保持离开前位置", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "卸载前的运行输出",
        messageId: "a1",
      } as never,
    ]);

    const first = render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="running"
        issueStatus="review"
        isTurnRunning
        isActive
      />,
    );
    const firstScroll = first.container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    mockScrollBox(firstScroll, { clientHeight: 100, scrollHeight: 500 });

    await waitFor(() => {
      expect(screen.getByText("卸载前的运行输出")).toBeInTheDocument();
      expect(firstScroll.scrollTop).toBe(400);
    });
    firstScroll.scrollTop = 160;
    fireEvent.scroll(firstScroll);
    expect(readMessageStreamReturnState(10)).toEqual({
      scrollOffset: 160,
      wasTurnRunning: true,
    });
    first.unmount();

    const second = withScrollLayout(
      { clientHeight: 100, scrollHeight: 500 },
      () =>
        render(
          <AgentSessionView
            projectId={1}
            sessionId={10}
            agentType="codex"
            sessionStatus="closed"
            issueStatus="review"
            isTurnRunning={false}
            isActive
          />,
        ),
    );
    const secondScroll = second.container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    mockScrollBox(secondScroll, { clientHeight: 100, scrollHeight: 500 });

    await waitFor(() => {
      expect(screen.getByText("卸载前的运行输出")).toBeInTheDocument();
    });

    await waitFor(() => expect(secondScroll.scrollTop).toBe(160));
    expect(secondScroll.scrollTop).not.toBe(400);
  });

  it("删除清理后旧消息流卸载不回写，同一 id 新挂载仍可重新记录", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "待删除 Session 的输出",
        messageId: "a1",
      } as never,
    ]);

    const first = render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="running"
        issueStatus="review"
        isTurnRunning
        isActive
      />,
    );
    const firstScroll = first.container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    mockScrollBox(firstScroll, { clientHeight: 100, scrollHeight: 500 });

    await waitFor(() => {
      expect(screen.getByText("待删除 Session 的输出")).toBeInTheDocument();
      expect(firstScroll.scrollTop).toBe(400);
    });
    firstScroll.scrollTop = 180;
    fireEvent.scroll(firstScroll);
    expect(readMessageStreamReturnState(10)).toEqual({
      scrollOffset: 180,
      wasTurnRunning: true,
    });

    // AgentsActivity 删除成功后先清缓存；随后消息流卸载 cleanup 不能复活它。
    clearMessageStreamReturnState(10);
    first.unmount();
    expect(readMessageStreamReturnState(10)).toBeNull();

    clearAgentMessageStreamCacheForTest();
    setupTimeline([
      {
        type: "assistant_message",
        text: "复用 id 的新 Session 输出",
        messageId: "a2",
      } as never,
    ]);
    let second: ReturnType<typeof render> | undefined;
    withScrollLayout({ clientHeight: 100, scrollHeight: 500 }, () => {
      second = render(
        <AgentSessionView
          projectId={1}
          sessionId={10}
          agentType="codex"
          sessionStatus="closed"
          issueStatus="review"
          isTurnRunning={false}
          isActive
        />,
      );
    });
    if (!second) {
      throw new Error("reused session did not render");
    }
    const secondScroll = second.container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    mockScrollBox(secondScroll, { clientHeight: 100, scrollHeight: 500 });
    await waitFor(() => {
      expect(screen.getByText("复用 id 的新 Session 输出")).toBeInTheDocument();
    });
    secondScroll.scrollTop = 260;
    fireEvent.scroll(secondScroll);

    expect(readMessageStreamReturnState(10)).toEqual({
      scrollOffset: 260,
      wasTurnRunning: false,
    });
  });

  it("不在运行的 Session 切回时停在离开前的位置", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "停在中间的结论",
        messageId: "a1",
      } as never,
    ]);

    const viewProps = {
      projectId: 1 as const,
      sessionId: 10,
      agentType: "codex" as const,
      sessionStatus: "running" as const,
      issueStatus: "review" as const,
      isTurnRunning: false,
    };

    const { container, rerender } = render(
      <AgentSessionView {...viewProps} isActive />,
    );
    const scroll = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    const metrics = { clientHeight: 100, scrollHeight: 500 };
    mockScrollBox(scroll, metrics);

    await waitFor(() => {
      expect(screen.getByText("停在中间的结论")).toBeInTheDocument();
    });

    scroll.scrollTop = 200;
    fireEvent.scroll(scroll);
    expect(scroll.scrollTop).toBe(200);

    // 切到别的 Session 时视图不卸载，宿主 hidden 使滚动盒高度变为 0，
    // 浏览器把 scrollTop 读成 0。切回后高度恢复，位置必须回到离开前。
    metrics.clientHeight = 0;
    scroll.scrollTop = 0;
    rerender(<AgentSessionView {...viewProps} isActive={false} />);
    metrics.clientHeight = 100;
    rerender(<AgentSessionView {...viewProps} isActive />);

    await waitFor(() => expect(scroll.scrollTop).toBe(200));
    expect(scroll.scrollTop).not.toBe(0);
    expect(scroll.scrollTop).not.toBe(400);
  });

  it("不在运行的 Session 卸载再挂上时停在离开前的位置", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "切走前的结论",
        messageId: "a1",
      } as never,
    ]);

    const viewProps = {
      projectId: 1 as const,
      sessionId: 10,
      agentType: "codex" as const,
      sessionStatus: "running" as const,
      issueStatus: "review" as const,
      isTurnRunning: false,
    };

    const first = render(<AgentSessionView {...viewProps} isActive />);
    const firstScroll = first.container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    mockScrollBox(firstScroll, { clientHeight: 100, scrollHeight: 500 });

    await waitFor(() => {
      expect(screen.getByText("切走前的结论")).toBeInTheDocument();
    });

    firstScroll.scrollTop = 200;
    fireEvent.scroll(firstScroll);
    expect(firstScroll.scrollTop).toBe(200);

    first.unmount();

    const second = withScrollLayout(
      { clientHeight: 100, scrollHeight: 500 },
      () => render(<AgentSessionView {...viewProps} isActive />),
    );
    const secondScroll = second.container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    mockScrollBox(secondScroll, { clientHeight: 100, scrollHeight: 500 });

    await waitFor(() => {
      expect(screen.getByText("切走前的结论")).toBeInTheDocument();
    });

    await waitFor(() => expect(secondScroll.scrollTop).toBe(200));
    expect(secondScroll.scrollTop).not.toBe(0);
    expect(secondScroll.scrollTop).not.toBe(400);
  });

  it("不在运行的 Session 窗口失焦再聚焦时停在离开前的位置", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "失焦前的结论",
        messageId: "a1",
      } as never,
    ]);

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
    const metrics = { clientHeight: 100, scrollHeight: 500 };
    mockScrollBox(scroll, metrics);

    await waitFor(() => {
      expect(screen.getByText("失焦前的结论")).toBeInTheDocument();
    });
    await act(async () => {
      await Promise.resolve();
    });

    scroll.scrollTop = 200;
    fireEvent.scroll(scroll);
    expect(scroll.scrollTop).toBe(200);

    metrics.clientHeight = 0;
    scroll.scrollTop = 0;
    act(() => {
      windowMocks.focusListener?.({ payload: false });
    });
    metrics.clientHeight = 100;
    act(() => {
      windowMocks.focusListener?.({ payload: true });
    });

    await waitFor(() => expect(scroll.scrollTop).toBe(200));
    expect(scroll.scrollTop).not.toBe(0);
  });

  it("运行态 Session 在窗口失焦期间结束后，聚焦时保持离开前位置", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "失焦前仍在运行的输出",
        messageId: "a1",
      } as never,
    ]);

    const { container, rerender } = render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="running"
        issueStatus="review"
        isTurnRunning
        isActive
      />,
    );
    const scroll = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    const metrics = { clientHeight: 100, scrollHeight: 500 };
    mockScrollBox(scroll, metrics);

    await waitFor(() =>
      expect(screen.getByText("失焦前仍在运行的输出")).toBeInTheDocument(),
    );
    await waitFor(() => expect(scroll.scrollTop).toBe(400));
    scroll.scrollTop = 140;
    fireEvent.scroll(scroll);

    metrics.clientHeight = 0;
    scroll.scrollTop = 0;
    act(() => {
      windowMocks.focusListener?.({ payload: false });
    });
    fireEvent.scroll(scroll);
    rerender(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="closed"
        issueStatus="review"
        isTurnRunning={false}
        isActive
      />,
    );
    metrics.clientHeight = 100;
    act(() => {
      windowMocks.focusListener?.({ payload: true });
    });

    await waitFor(() => expect(scroll.scrollTop).toBe(140));
    expect(scroll.scrollTop).not.toBe(400);
  });

  it("不在运行的 Session 切到其它标签再回到日志时停在离开前的位置", async () => {
    const resizeCallbacks: ResizeObserverCallback[] = [];
    const originalResizeObserver = globalThis.ResizeObserver;
    class MockResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        resizeCallbacks.push(callback);
      }

      observe(): void {}

      unobserve(): void {}

      disconnect(): void {}
    }
    globalThis.ResizeObserver =
      MockResizeObserver as unknown as typeof ResizeObserver;

    try {
      setupTimeline([
        {
          type: "assistant_message",
          text: "切标签前的结论",
          messageId: "a1",
        } as never,
      ]);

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
      const metrics = { clientHeight: 100, scrollHeight: 500 };
      mockScrollBox(scroll, metrics);

      await waitFor(() => {
        expect(screen.getByText("切标签前的结论")).toBeInTheDocument();
      });

      scroll.scrollTop = 200;
      fireEvent.scroll(scroll);
      expect(scroll.scrollTop).toBe(200);

      metrics.clientHeight = 0;
      scroll.scrollTop = 0;
      act(() => {
        for (const callback of resizeCallbacks) {
          callback([], {} as ResizeObserver);
        }
      });
      metrics.clientHeight = 100;
      act(() => {
        for (const callback of resizeCallbacks) {
          callback([], {} as ResizeObserver);
        }
      });

      await waitFor(() => expect(scroll.scrollTop).toBe(200));
      expect(scroll.scrollTop).not.toBe(0);
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });

  it("运行态 Session 在其它标签隐藏期间结束后，回到日志时保持离开前位置", async () => {
    const resizeCallbacks: ResizeObserverCallback[] = [];
    const originalResizeObserver = globalThis.ResizeObserver;
    class MockResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        resizeCallbacks.push(callback);
      }

      observe(): void {}

      unobserve(): void {}

      disconnect(): void {}
    }
    globalThis.ResizeObserver =
      MockResizeObserver as unknown as typeof ResizeObserver;

    try {
      setupTimeline([
        {
          type: "assistant_message",
          text: "隐藏前仍在运行的输出",
          messageId: "a1",
        } as never,
      ]);

      const { container, rerender } = render(
        <AgentSessionView
          projectId={1}
          sessionId={10}
          agentType="codex"
          sessionStatus="running"
          issueStatus="review"
          isTurnRunning
          isActive
        />,
      );
      const scroll = container.querySelector(
        ".agents-message-stream__scroll",
      ) as HTMLElement;
      const metrics = { clientHeight: 100, scrollHeight: 500 };
      mockScrollBox(scroll, metrics);

      await waitFor(() =>
        expect(screen.getByText("隐藏前仍在运行的输出")).toBeInTheDocument(),
      );
      await waitFor(() => expect(scroll.scrollTop).toBe(400));
      scroll.scrollTop = 160;
      fireEvent.scroll(scroll);

      metrics.clientHeight = 0;
      scroll.scrollTop = 0;
      act(() => {
        for (const callback of resizeCallbacks) {
          callback([], {} as ResizeObserver);
        }
      });
      fireEvent.scroll(scroll);
      rerender(
        <AgentSessionView
          projectId={1}
          sessionId={10}
          agentType="codex"
          sessionStatus="crashed"
          issueStatus="review"
          isTurnRunning={false}
          isActive
        />,
      );
      metrics.clientHeight = 100;
      act(() => {
        for (const callback of resizeCallbacks) {
          callback([], {} as ResizeObserver);
        }
      });

      await waitFor(() => expect(scroll.scrollTop).toBe(160));
      expect(scroll.scrollTop).not.toBe(400);
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });

  it("正在运行的 Session 切到别的 Session 再回来时定位到底部", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "运行中的输出",
        messageId: "a1",
      } as never,
    ]);

    const viewProps = {
      projectId: 1 as const,
      sessionId: 10,
      agentType: "codex" as const,
      sessionStatus: "running" as const,
      issueStatus: "review" as const,
      isTurnRunning: true,
    };

    const { container, rerender } = render(
      <AgentSessionView {...viewProps} isActive />,
    );
    const scroll = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    const metrics = { clientHeight: 100, scrollHeight: 500 };
    mockScrollBox(scroll, metrics);

    await waitFor(() => {
      expect(screen.getByText("运行中的输出")).toBeInTheDocument();
    });

    scroll.scrollTop = 200;
    fireEvent.scroll(scroll);
    expect(scroll.scrollTop).toBe(200);

    metrics.clientHeight = 0;
    scroll.scrollTop = 0;
    rerender(<AgentSessionView {...viewProps} isActive={false} />);
    metrics.clientHeight = 100;
    rerender(<AgentSessionView {...viewProps} isActive />);

    await waitFor(() => expect(scroll.scrollTop).toBe(400));
    expect(scroll.scrollTop).not.toBe(200);
  });

  it("正在运行的 Session 卸载再挂上时定位到底部", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "运行中的输出",
        messageId: "a1",
      } as never,
    ]);

    const viewProps = {
      projectId: 1 as const,
      sessionId: 10,
      agentType: "codex" as const,
      sessionStatus: "running" as const,
      issueStatus: "review" as const,
      isTurnRunning: true,
    };

    const first = render(<AgentSessionView {...viewProps} isActive />);
    const firstScroll = first.container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    mockScrollBox(firstScroll, { clientHeight: 100, scrollHeight: 500 });

    await waitFor(() => {
      expect(screen.getByText("运行中的输出")).toBeInTheDocument();
    });
    firstScroll.scrollTop = 200;
    fireEvent.scroll(firstScroll);
    expect(firstScroll.scrollTop).toBe(200);
    first.unmount();

    const second = withScrollLayout(
      { clientHeight: 100, scrollHeight: 500 },
      () => render(<AgentSessionView {...viewProps} isActive />),
    );
    const secondScroll = second.container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    mockScrollBox(secondScroll, { clientHeight: 100, scrollHeight: 500 });

    await waitFor(() => {
      expect(screen.getByText("运行中的输出")).toBeInTheDocument();
    });

    await waitFor(() => expect(secondScroll.scrollTop).toBe(400));
    expect(secondScroll.scrollTop).not.toBe(200);
  });

  it("正在运行的 Session 窗口失焦再聚焦时定位到底部", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "运行中的输出",
        messageId: "a1",
      } as never,
    ]);

    const { container } = render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="running"
        issueStatus="review"
        isTurnRunning
        isActive
      />,
    );
    const scroll = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    const metrics = { clientHeight: 100, scrollHeight: 500 };
    mockScrollBox(scroll, metrics);

    await waitFor(() => {
      expect(screen.getByText("运行中的输出")).toBeInTheDocument();
    });
    await act(async () => {
      await Promise.resolve();
    });

    scroll.scrollTop = 200;
    fireEvent.scroll(scroll);
    expect(scroll.scrollTop).toBe(200);

    metrics.clientHeight = 0;
    scroll.scrollTop = 0;
    act(() => {
      windowMocks.focusListener?.({ payload: false });
    });
    metrics.clientHeight = 100;
    act(() => {
      windowMocks.focusListener?.({ payload: true });
    });

    await waitFor(() => expect(scroll.scrollTop).toBe(400));
    expect(scroll.scrollTop).not.toBe(200);
  });

  it("正在运行的 Session 切到其它标签再回到日志时定位到底部", async () => {
    const resizeCallbacks: ResizeObserverCallback[] = [];
    const originalResizeObserver = globalThis.ResizeObserver;
    class MockResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        resizeCallbacks.push(callback);
      }

      observe(): void {}

      unobserve(): void {}

      disconnect(): void {}
    }
    globalThis.ResizeObserver =
      MockResizeObserver as unknown as typeof ResizeObserver;

    try {
      setupTimeline([
        {
          type: "assistant_message",
          text: "运行中的输出",
          messageId: "a1",
        } as never,
      ]);

      const { container } = render(
        <AgentSessionView
          projectId={1}
          sessionId={10}
          agentType="codex"
          sessionStatus="running"
          issueStatus="review"
          isTurnRunning
          isActive
        />,
      );
      const scroll = container.querySelector(
        ".agents-message-stream__scroll",
      ) as HTMLElement;
      const metrics = { clientHeight: 100, scrollHeight: 500 };
      mockScrollBox(scroll, metrics);

      await waitFor(() => {
        expect(screen.getByText("运行中的输出")).toBeInTheDocument();
      });

      scroll.scrollTop = 200;
      fireEvent.scroll(scroll);
      expect(scroll.scrollTop).toBe(200);

      metrics.clientHeight = 0;
      scroll.scrollTop = 0;
      act(() => {
        for (const callback of resizeCallbacks) {
          callback([], {} as ResizeObserver);
        }
      });
      metrics.clientHeight = 100;
      act(() => {
        for (const callback of resizeCallbacks) {
          callback([], {} as ResizeObserver);
        }
      });

      await waitFor(() => expect(scroll.scrollTop).toBe(400));
      expect(scroll.scrollTop).not.toBe(200);
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });

  it("人还停在页面上时，不在运行的重渲染仍停在离开前的位置", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "停在中间的结论",
        messageId: "a1",
      } as never,
    ]);

    const viewProps = {
      projectId: 1 as const,
      sessionId: 10,
      agentType: "codex" as const,
      sessionStatus: "running" as const,
      issueStatus: "review" as const,
      isTurnRunning: false,
    };
    const { container, rerender } = render(
      <AgentSessionView {...viewProps} isActive />,
    );
    const scroll = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    mockScrollBox(scroll, { clientHeight: 100, scrollHeight: 500 });

    await waitFor(() => {
      expect(screen.getByText("停在中间的结论")).toBeInTheDocument();
    });
    scroll.scrollTop = 200;
    fireEvent.scroll(scroll);

    rerender(
      <AgentSessionView {...viewProps} isActive workspacePath="/tmp/repo" />,
    );

    expect(scroll.scrollTop).toBe(200);
    expect(scroll.scrollTop).not.toBe(0);
    expect(scroll.scrollTop).not.toBe(400);
  });

  it("人还停在页面上时，正在运行的新内容不把阅读位置拽到底部", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "运行中的输出",
        messageId: "a1",
      } as never,
    ]);

    const { container } = render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="running"
        issueStatus="review"
        isTurnRunning
        isActive
      />,
    );
    const scroll = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    const metrics = { clientHeight: 100, scrollHeight: 500 };
    mockScrollBox(scroll, metrics);

    await waitFor(() => {
      expect(screen.getByText("运行中的输出")).toBeInTheDocument();
      expect(scroll.scrollTop).toBe(400);
    });
    scroll.scrollTop = 200;
    fireEvent.scroll(scroll);
    expect(scroll.scrollTop).toBe(200);

    metrics.scrollHeight = 800;
    emitEvent({
      projectId: 1,
      sessionId: 10,
      seq: 2,
      epoch: "epoch-1",
      event: {
        type: "timeline",
        seq: 2,
        timestamp: 2,
        item: {
          type: "assistant_message",
          text: "新的一行",
          messageId: "a2",
        },
      } as never,
    });

    await waitFor(() => {
      expect(screen.getByText("新的一行")).toBeInTheDocument();
    });
    expect(scroll.scrollTop).toBe(200);
    expect(scroll.scrollTop).not.toBe(400);
  });

  it("不在运行时，容器高度为 0 的滚动不覆盖离开前的位置", async () => {
    const resizeCallbacks: ResizeObserverCallback[] = [];
    const originalResizeObserver = globalThis.ResizeObserver;
    class MockResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        resizeCallbacks.push(callback);
      }

      observe(): void {}

      unobserve(): void {}

      disconnect(): void {}
    }
    globalThis.ResizeObserver =
      MockResizeObserver as unknown as typeof ResizeObserver;

    try {
      setupTimeline([
        {
          type: "assistant_message",
          text: "停在中间的结论",
          messageId: "a1",
        } as never,
      ]);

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
      const metrics = { clientHeight: 100, scrollHeight: 500 };
      mockScrollBox(scroll, metrics);

      await waitFor(() => {
        expect(screen.getByText("停在中间的结论")).toBeInTheDocument();
      });
      scroll.scrollTop = 200;
      fireEvent.scroll(scroll);
      expect(scroll.scrollTop).toBe(200);

      metrics.clientHeight = 0;
      scroll.scrollTop = 0;
      fireEvent.scroll(scroll);
      act(() => {
        for (const callback of resizeCallbacks) {
          callback([], {} as ResizeObserver);
        }
      });
      metrics.clientHeight = 100;
      act(() => {
        for (const callback of resizeCallbacks) {
          callback([], {} as ResizeObserver);
        }
      });

      await waitFor(() => expect(scroll.scrollTop).toBe(200));
      expect(scroll.scrollTop).not.toBe(0);
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });

  it("不在运行时，内容增高后回到尚未到达的记录位置", async () => {
    writeReturnStateForTest(10, 900);
    setupTimeline([
      {
        type: "assistant_message",
        text: "先到的一段",
        messageId: "a1",
      } as never,
    ]);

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
    const metrics = { clientHeight: 100, scrollHeight: 500 };
    mockScrollBox(scroll, metrics);

    await waitFor(() => {
      expect(screen.getByText("先到的一段")).toBeInTheDocument();
    });
    await waitFor(() => expect(scroll.scrollTop).toBe(400));

    metrics.scrollHeight = 2000;
    emitEvent({
      projectId: 1,
      sessionId: 10,
      seq: 2,
      epoch: "epoch-1",
      event: {
        type: "timeline",
        seq: 2,
        timestamp: 2,
        item: {
          type: "assistant_message",
          text: "随后增高的正文",
          messageId: "a2",
        },
      } as never,
    });

    await waitFor(() => {
      expect(screen.getByText("随后增高的正文")).toBeInTheDocument();
    });
    await waitFor(() => expect(scroll.scrollTop).toBe(900));
    expect(scroll.scrollTop).not.toBe(400);
    expect(scroll.scrollTop).not.toBe(0);
  });

  it("运行态结束返回后，异步内容继续增高时仍保持离开前位置", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "先到的一段完成输出",
        messageId: "a1",
      } as never,
    ]);

    const runningProps = {
      projectId: 1 as const,
      sessionId: 10,
      agentType: "codex" as const,
      sessionStatus: "running" as const,
      issueStatus: "review" as const,
      isTurnRunning: true,
    };
    const { container, rerender } = render(
      <AgentSessionView {...runningProps} isActive />,
    );
    const scroll = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    const metrics = { clientHeight: 100, scrollHeight: 500 };
    mockScrollBox(scroll, metrics);

    await waitFor(() =>
      expect(screen.getByText("先到的一段完成输出")).toBeInTheDocument(),
    );
    await waitFor(() => expect(scroll.scrollTop).toBe(400));
    scroll.scrollTop = 180;
    fireEvent.scroll(scroll);

    metrics.clientHeight = 0;
    scroll.scrollTop = 0;
    rerender(<AgentSessionView {...runningProps} isActive={false} />);
    rerender(
      <AgentSessionView
        {...runningProps}
        sessionStatus="closed"
        isTurnRunning={false}
        isActive={false}
      />,
    );
    metrics.clientHeight = 100;
    rerender(
      <AgentSessionView
        {...runningProps}
        sessionStatus="closed"
        isTurnRunning={false}
        isActive
      />,
    );
    await waitFor(() => expect(scroll.scrollTop).toBe(180));

    metrics.scrollHeight = 2000;
    emitEvent({
      projectId: 1,
      sessionId: 10,
      seq: 2,
      epoch: "epoch-1",
      event: {
        type: "timeline",
        seq: 2,
        timestamp: 2,
        item: {
          type: "assistant_message",
          text: "随后补上的最终输出",
          messageId: "a2",
        },
      } as never,
    });

    await waitFor(() => {
      expect(screen.getByText("随后补上的最终输出")).toBeInTheDocument();
      expect(scroll.scrollTop).toBe(180);
    });
    expect(scroll.scrollTop).not.toBe(1900);
  });

  it("不在运行时，离开期间补上的正文不改变回来后的位置", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "离开前的正文",
        messageId: "a1",
      } as never,
    ]);

    const viewProps = {
      projectId: 1 as const,
      sessionId: 10,
      agentType: "codex" as const,
      sessionStatus: "running" as const,
      issueStatus: "review" as const,
      isTurnRunning: false,
    };
    const { container, rerender } = render(
      <AgentSessionView {...viewProps} isActive />,
    );
    const scroll = container.querySelector(
      ".agents-message-stream__scroll",
    ) as HTMLElement;
    const metrics = { clientHeight: 100, scrollHeight: 500 };
    mockScrollBox(scroll, metrics);

    await waitFor(() => {
      expect(screen.getByText("离开前的正文")).toBeInTheDocument();
    });
    scroll.scrollTop = 200;
    fireEvent.scroll(scroll);
    expect(scroll.scrollTop).toBe(200);

    metrics.clientHeight = 0;
    scroll.scrollTop = 0;
    rerender(<AgentSessionView {...viewProps} isActive={false} />);

    metrics.scrollHeight = 800;
    emitEvent({
      projectId: 1,
      sessionId: 10,
      seq: 2,
      epoch: "epoch-1",
      event: {
        type: "timeline",
        seq: 2,
        timestamp: 2,
        item: {
          type: "assistant_message",
          text: "离开期间的正文",
          messageId: "a2",
        },
      } as never,
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(screen.queryByText("离开期间的正文")).not.toBeInTheDocument();
    metrics.clientHeight = 100;
    rerender(<AgentSessionView {...viewProps} isActive />);
    await waitFor(() =>
      expect(screen.getByText("离开期间的正文")).toBeInTheDocument(),
    );
    await waitFor(() => expect(scroll.scrollTop).toBe(200));
    expect(scroll.scrollTop).not.toBe(0);
    expect(scroll.scrollTop).not.toBe(700);
  });

  it("切换 session 后不沿用上一个 session 的输入错误", async () => {
    setupTimeline([]);
    sendAgentMessageMock.mockRejectedValueOnce(new Error("A session failed"));
    const user = userEvent.setup();
    const { rerender } = render(
      <AgentSessionView projectId={1} sessionId={10} agentType="codex" />,
    );

    await user.type(
      await screen.findByRole("textbox", { name: "Message input" }),
      "失败",
    );
    await user.click(screen.getByRole("button", { name: "Send message" }));

    expect(await screen.findByText("A session failed")).toBeInTheDocument();

    setupTimeline([]);
    rerender(
      <AgentSessionView projectId={1} sessionId={11} agentType="codex" />,
    );

    await waitFor(() => {
      expect(screen.queryByText("A session failed")).not.toBeInTheDocument();
    });
    expect(screen.getByRole("textbox", { name: "Message input" })).toHaveValue(
      "",
    );
  });

  it("未完成的关闭 session 发送时先自动恢复再发送消息", async () => {
    setupTimeline([]);
    resumeAgentSessionMock.mockResolvedValueOnce({
      sessionId: 10,
      threadId: "thread-10",
    });
    const user = userEvent.setup();

    render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="closed"
        issueStatus="review"
      />,
    );

    await user.type(
      await screen.findByRole("textbox", { name: "Message input" }),
      "继续处理",
    );
    await user.click(screen.getByRole("button", { name: "Send message" }));

    await waitFor(() => {
      expect(resumeAgentSessionMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 10,
      });
    });
    expect(sendAgentMessageMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
      message: "继续处理",
      attachments: [],
    });
  });

  it("未完成的关闭 session 切换模型时先自动恢复再设置模型", async () => {
    setupTimeline([]);
    listAgentModelsMock.mockResolvedValueOnce({
      capabilities: {
        modelTypeLabel: "Codex",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: true,
        supportsModes: true,
        supportsTuiResume: false,
      },
      models: [
        {
          modelId: "gpt-5",
          displayName: "GPT-5",
          isDefault: true,
          supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
        },
        {
          modelId: "gpt-4o",
          displayName: "GPT-4o",
          supportedReasoningEfforts: [],
        },
      ],
    });
    resumeAgentSessionMock.mockResolvedValueOnce({
      sessionId: 10,
      threadId: "thread-10",
    });
    const user = userEvent.setup();

    render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="closed"
        issueStatus="review"
      />,
    );

    await user.click(
      await screen.findByRole("combobox", { name: "Select model" }),
    );
    await user.click(await screen.findByRole("option", { name: "GPT-4o" }));

    await waitFor(() => {
      expect(resumeAgentSessionMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 10,
      });
    });
    expect(setAgentModelMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
      modelId: "gpt-4o",
    });
  });

  it("未完成的关闭 session 切换 Think 时先自动恢复再设置 effort", async () => {
    setupTimeline([]);
    listAgentModelsMock.mockResolvedValueOnce({
      capabilities: {
        modelTypeLabel: "Codex",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: true,
        supportsModes: true,
        supportsTuiResume: false,
      },
      models: [
        {
          modelId: "gpt-5",
          displayName: "GPT-5",
          isDefault: true,
          supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
        },
      ],
    });
    resumeAgentSessionMock.mockResolvedValueOnce({
      sessionId: 10,
      threadId: "thread-10",
    });
    const user = userEvent.setup();

    render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="closed"
        issueStatus="review"
      />,
    );

    await user.click(
      await screen.findByRole("combobox", { name: "Think mode" }),
    );
    await user.click(await screen.findByRole("option", { name: "High" }));

    await waitFor(() => {
      expect(resumeAgentSessionMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 10,
      });
    });
    expect(setAgentThinkingMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
      effort: "high",
    });
  });
});

describe("AgentSessionView 主会话纯净流与 Subagent 卡片", () => {
  const rosterItems = [
    {
      type: "assistant_message",
      text: "主 Agent 汇报正文",
      messageId: "m-main",
    },
    {
      type: "tool_call",
      callId: "spawn",
      name: "collabAgentToolCall",
      status: "completed",
      detail: {
        type: "collab_agent",
        prompt: "检查日志",
        receiverThreadIds: ["thr_a"],
        senderThreadId: "thr_parent",
      },
    },
    {
      type: "assistant_message",
      text: "子路正文",
      messageId: "m1",
      subagentId: "thr_a",
    },
  ] as never[];

  it("不再渲染 Output source 下拉，即使存在子智能体也保持移除状态", async () => {
    setupTimeline(rosterItems);
    render(<AgentSessionView projectId={1} sessionId={10} agentType="codex" />);

    await screen.findByText("主 Agent 汇报正文");
    expect(
      screen.queryByRole("combobox", { name: "Output source" }),
    ).not.toBeInTheDocument();
    expect(document.getElementById("agent-composer-output-source")).toBeNull();
  });

  it("主消息流只渲染主 Agent 条目，带 subagentId 的消息、推理、工具与压缩条目绝不混入主视图", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "主路消息",
        messageId: "main-msg",
      } as never,
      {
        type: "reasoning",
        text: "子路推理内容",
        durationMs: 1000,
        subagentId: "thr_a",
      } as never,
      {
        type: "tool_call",
        callId: "sub-shell",
        name: "shell",
        status: "completed",
        detail: { type: "shell", command: "echo sub-only-cmd" },
        subagentId: "thr_a",
      } as never,
      {
        type: "assistant_message",
        text: "子路输出正文",
        messageId: "sub-msg",
        subagentId: "thr_a",
      } as never,
      {
        type: "compaction",
        status: "completed",
        subagentId: "thr_a",
      } as never,
    ]);

    render(<AgentSessionView projectId={1} sessionId={10} agentType="codex" />);

    await screen.findByText("主路消息");
    expect(screen.queryByText("子路输出正文")).not.toBeInTheDocument();
    expect(screen.queryByText("子路推理内容")).not.toBeInTheDocument();
    expect(screen.queryByText("echo sub-only-cmd")).not.toBeInTheDocument();
  });

  it("主消息流中的 collab_agent 与 sub_agent 连续块聚合成 Subagent 组卡片并支持点击触发 onOpenSubagentTab", async () => {
    setupTimeline([
      {
        type: "tool_call",
        callId: "call-collab",
        name: "spawn_agent",
        status: "running",
        detail: {
          type: "collab_agent",
          prompt: "检查类型",
          receiverThreadIds: ["thr_a"],
        },
      } as never,
      {
        type: "tool_call",
        callId: "call-sub",
        name: "Agent",
        status: "completed",
        detail: {
          type: "sub_agent",
          childSessionId: "child-2",
        },
      } as never,
    ]);
    const onOpenSubagentTab = vi.fn();
    const user = userEvent.setup();

    render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        agentProfileName="Codex Pro"
        sessionStatus="running"
        isTurnRunning
        onOpenSubagentTab={onOpenSubagentTab}
      />,
    );

    const collabBtn = await screen.findByRole("button", { name: /检查类型/i });
    const subBtn = screen.getByRole("button", {
      name: "Open Subagent Agent in tab",
    });
    expect(collabBtn).toHaveTextContent("Codex Pro");
    expect(subBtn).toHaveTextContent("Codex Pro");

    await user.click(collabBtn);
    expect(onOpenSubagentTab).toHaveBeenCalledWith("thr_a");
  });

  it("Antigravity 同名子智能体与实时 subagent_roster 事件驱动卡片运行中置顶并高亮 activeSubagentId", async () => {
    setupTimeline([
      {
        type: "tool_call",
        callId: "call-ag-1",
        name: "invoke_subagent",
        status: "completed",
        detail: {
          type: "collab_agent",
          prompt: "Researcher",
          receiverThreadIds: ["ag-child-1"],
        },
      } as never,
      {
        type: "tool_call",
        callId: "call-ag-2",
        name: "invoke_subagent",
        status: "completed",
        detail: {
          type: "collab_agent",
          prompt: "Researcher",
          receiverThreadIds: ["ag-child-2"],
        },
      } as never,
      {
        type: "subagent_roster",
        subagentId: "ag-child-1",
        status: "running",
      } as never,
      {
        type: "subagent_roster",
        subagentId: "ag-child-2",
        status: "ended",
      } as never,
    ]);

    render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="antigravity"
        sessionStatus="running"
        isTurnRunning
        activeSubagentId="ag-child-2"
        onOpenSubagentTab={vi.fn()}
      />,
    );

    const buttonsBefore = await screen.findAllByRole("button", {
      name: /Researcher/i,
    });
    expect(buttonsBefore).toHaveLength(2);
    expect(buttonsBefore[0]).toHaveTextContent("Running");
    expect(buttonsBefore[1]).toHaveClass("agents-subagent-row--selected");

    emitEvent({
      projectId: 1,
      sessionId: 10,
      seq: 1,
      epoch: "epoch-ag",
      event: {
        type: "timeline",
        seq: 1,
        timestamp: 1,
        item: {
          type: "subagent_roster",
          subagentId: "ag-child-1",
          status: "ended",
        },
      },
    });

    await waitFor(() => {
      const buttonsAfter = screen.getAllByRole("button", {
        name: /Researcher/i,
      });
      expect(buttonsAfter[0]).toHaveTextContent("Ended");
    });
  });

  it("省略 onOpenSubagentTab 或 sub_agent 无 childSessionId 时安全降级为只读行", async () => {
    setupTimeline([
      {
        type: "tool_call",
        callId: "call-collab",
        name: "spawn_agent",
        status: "completed",
        detail: {
          type: "collab_agent",
          prompt: "只读卡片任务",
          receiverThreadIds: ["thr_ro"],
        },
      } as never,
      {
        type: "tool_call",
        callId: "call-no-id",
        name: "Agent",
        status: "running",
        detail: {
          type: "sub_agent",
        },
      } as never,
    ]);

    const { rerender } = render(
      <AgentSessionView projectId={1} sessionId={10} agentType="claude" />,
    );

    await screen.findByText("只读卡片任务");
    expect(screen.queryByRole("button", { name: /只读卡片任务/i })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Open Subagent Agent in tab" }),
    ).toBeNull();

    const onOpenSubagentTab = vi.fn();
    rerender(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="claude"
        onOpenSubagentTab={onOpenSubagentTab}
      />,
    );

    expect(
      screen.getByRole("button", { name: /只读卡片任务/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Open Subagent Agent in tab" }),
    ).toBeNull();
  });

  it("省略 stream prop 时默认调用 readAgentTimeline 订阅消息流", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "自订阅主路消息",
        messageId: "m-self",
      } as never,
    ]);

    render(<AgentSessionView projectId={1} sessionId={10} agentType="codex" />);

    await screen.findByText("自订阅主路消息");
    expect(readAgentTimelineMock).toHaveBeenCalledTimes(1);
  });

  it("传入 stream prop 时直接复用注入流且不再重复调用 readAgentTimeline", async () => {
    setupTimeline([]);
    const dispatch = vi.fn();
    const state = {
      ...createInitialState(),
      isInitialized: true,
      entries: [
        {
          id: "injected-1",
          kind: "assistant_message" as const,
          item: {
            type: "assistant_message" as const,
            messageId: "injected-1",
            text: "外部注入的主路消息",
          },
        },
        {
          id: "injected-sub",
          kind: "assistant_message" as const,
          item: {
            type: "assistant_message" as const,
            messageId: "injected-sub",
            text: "外部注入的子路消息",
            subagentId: "sub-1",
          },
        },
      ],
    };

    render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        stream={{ state, dispatch }}
      />,
    );

    expect(screen.getByText("外部注入的主路消息")).toBeInTheDocument();
    expect(screen.queryByText("外部注入的子路消息")).not.toBeInTheDocument();
    expect(readAgentTimelineMock).not.toHaveBeenCalled();
  });
});

describe("turnStatusForComposer", () => {
  it("父 Turn 已结束但子智能体仍在跑时保留停止按钮", () => {
    expect(
      turnStatusForComposer("idle", [
        { id: "thr_live", prompt: "/root/fact", ended: false, live: true },
      ]),
    ).toBe("running");
    expect(
      turnStatusForComposer("idle", [
        { id: "thr_done", prompt: null, ended: true, live: false },
      ]),
    ).toBe("idle");
    expect(turnStatusForComposer("canceled", [])).toBe("canceled");
  });
});

describe("AgentSessionView 本地文件链接", () => {
  it("助手消息里的工作区相对路径点击后带本 session id 调用 openFilePath", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "改动见 [a.ts](./src/app/a.ts)。",
        messageId: "a1",
      } as never,
    ]);
    const onOpenFilePath = vi.fn();
    const user = userEvent.setup();

    render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        onOpenFilePath={onOpenFilePath}
        workspacePath="/Users/tester/repo"
      />,
    );

    await user.click(
      await screen.findByRole("button", {
        name: "Open file src/app/a.ts",
      }),
    );

    expect(onOpenFilePath).toHaveBeenCalledWith(10, "src/app/a.ts");
  });

  it("~/ 路径用解析出的 home 目录收成工作区相对路径后再打开", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "改动见 [a.ts](~/repo/src/app/a.ts)。",
        messageId: "a1",
      } as never,
    ]);
    const onOpenFilePath = vi.fn();
    const user = userEvent.setup();

    render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        onOpenFilePath={onOpenFilePath}
        workspacePath="/Users/tester/repo"
      />,
    );

    await user.click(
      await screen.findByRole("button", {
        name: "Open file src/app/a.ts",
      }),
    );

    expect(onOpenFilePath).toHaveBeenCalledWith(10, "src/app/a.ts");
  });
});

describe("AgentSessionView 独立空 JSON 会话与 Grok/OpenCode 模型切换", () => {
  it("renders empty standalone JSON session ready, sends first message, and switches Grok model", async () => {
    setupTimeline([]);
    listAgentModelsMock.mockResolvedValue({
      isReadOnly: false,
      capabilities: {
        modelTypeLabel: "Grok",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: false,
        supportsModes: false,
        supportsTuiResume: true,
      },
      models: [
        {
          modelId: "grok-code",
          wireModel: "grok-code-fast-1",
          isDefault: true,
          supportedReasoningEfforts: [],
        },
        {
          modelId: "grok-4",
          wireModel: "grok-4",
          isDefault: false,
          supportedReasoningEfforts: [],
        },
      ],
    });
    const user = userEvent.setup();

    render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="grok"
        sessionStatus="running"
        issueStatus={null}
      />,
    );

    expect(
      await screen.findByText("Send a message to start the conversation."),
    ).toBeInTheDocument();
    const modelTrigger = await screen.findByRole("combobox", {
      name: "Select model",
    });
    expect(modelTrigger).toHaveTextContent("grok-code-fast-1");

    await user.click(modelTrigger);
    await user.click(await screen.findByRole("option", { name: "grok-4" }));
    await waitFor(() => {
      expect(setAgentModelMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 10,
        modelId: "grok-4",
      });
    });

    const input = screen.getByRole("textbox", { name: "Message input" });
    expect(input).toBeEnabled();
    await user.type(input, "Hello standalone session");
    await user.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => {
      expect(sendAgentMessageMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 10,
        message: "Hello standalone session",
        attachments: [],
      });
    });
    expect(resumeAgentSessionMock).not.toHaveBeenCalled();
  });
});

describe("AgentSessionView 运行中 Turn 插入门控与回落", () => {
  it.each<AgentType>(["codex", "antigravity", "grok"])(
    "%s 在 isTurnRunning 下提交消息时调用 steerAgentTurn、立即展示用户消息且不排队",
    async (agentType) => {
      setupTimeline([]);
      const user = userEvent.setup();
      const prompt = `steer-${agentType}-running`;

      const { container } = render(
        <AgentSessionView
          projectId={1}
          sessionId={10}
          agentType={agentType}
          sessionStatus="running"
          isTurnRunning
        />,
      );

      const input = await screen.findByRole("textbox", {
        name: "Message input",
      });
      await user.type(input, prompt);
      await user.click(screen.getByRole("button", { name: "Send message" }));

      await waitFor(() => {
        expect(steerAgentTurnMock).toHaveBeenCalledWith({
          projectId: 1,
          sessionId: 10,
          message: prompt,
          attachments: [],
        });
      });
      expect(sendAgentMessageMock).not.toHaveBeenCalled();
      expect(
        container.querySelector(".agents-message__entry--user"),
      ).toHaveTextContent(prompt);
      expect(screen.queryByText("Queued")).not.toBeInTheDocument();
    },
  );

  it("antigravity 遇 noSteerableTurn 时自动回落调用 sendAgentMessage 并立即渲染用户消息", async () => {
    setupTimeline([]);
    steerAgentTurnMock.mockRejectedValueOnce({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: "没有可插入的 Turn。",
      reason: "noSteerableTurn",
    });
    const user = userEvent.setup();
    const prompt = "antigravity-fallback-start";

    const { container } = render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="antigravity"
        sessionStatus="running"
        isTurnRunning
      />,
    );

    const input = await screen.findByRole("textbox", { name: "Message input" });
    await user.type(input, prompt);
    await user.click(screen.getByRole("button", { name: "Send message" }));

    await waitFor(() => {
      expect(steerAgentTurnMock).toHaveBeenCalledTimes(1);
      expect(sendAgentMessageMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 10,
        message: prompt,
        attachments: [],
      });
    });
    expect(
      container.querySelector(".agents-message__entry--user"),
    ).toHaveTextContent(prompt);
    expect(screen.queryByText("Queued")).not.toBeInTheDocument();
  });

  it("antigravity 遇 turnSteerRejected 时自动回落展示排队 chip", async () => {
    setupTimeline([]);
    steerAgentTurnMock.mockRejectedValueOnce({
      code: "AGENT_SESSION_STREAM_FAILED",
      message: "Turn 插入失败：Method not found",
      reason: "turnSteerRejected",
    });
    const user = userEvent.setup();
    const prompt = "antigravity-fallback-queue";

    const { container } = render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="antigravity"
        sessionStatus="running"
        isTurnRunning
      />,
    );

    const input = await screen.findByRole("textbox", { name: "Message input" });
    await user.type(input, prompt);
    await user.click(screen.getByRole("button", { name: "Send message" }));

    await waitFor(() => {
      expect(steerAgentTurnMock).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Queued")).toBeInTheDocument();
    });
    expect(sendAgentMessageMock).not.toHaveBeenCalled();
    expect(screen.getByText(prompt)).toBeInTheDocument();
    expect(
      container.querySelector(".agents-message__entry--user"),
    ).not.toBeInTheDocument();
  });

  it.each<AgentType>(["claude", "opencode", "deepseek"])(
    "%s 在 isTurnRunning 下提交消息时不调用 steerAgentTurn 而展示排队 chip",
    async (agentType) => {
      setupTimeline([]);
      const user = userEvent.setup();
      const prompt = `queued-${agentType}`;

      const { container } = render(
        <AgentSessionView
          projectId={1}
          sessionId={10}
          agentType={agentType}
          sessionStatus="running"
          isTurnRunning
        />,
      );

      const input = await screen.findByRole("textbox", {
        name: "Message input",
      });
      await user.type(input, prompt);
      await user.click(screen.getByRole("button", { name: "Send message" }));

      expect(await screen.findByText("Queued")).toBeInTheDocument();
      expect(screen.getByText(prompt)).toBeInTheDocument();
      expect(steerAgentTurnMock).not.toHaveBeenCalled();
      expect(sendAgentMessageMock).not.toHaveBeenCalled();
      expect(
        container.querySelector(".agents-message__entry--user"),
      ).not.toBeInTheDocument();
    },
  );

  it("透传 agentProfileId 与 agentProfileName 给 composer，触发器展示 Profile 名称且刷新调用 listAgentProfileModels", async () => {
    setupTimeline([]);
    listAgentModelsMock.mockResolvedValueOnce({
      capabilities: {
        modelTypeLabel: "Codex",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: true,
        supportsModes: true,
        supportsTuiResume: false,
      },
      models: [
        {
          modelId: "gpt-5.5",
          displayName: "GPT-5.5",
          isDefault: true,
          supportedReasoningEfforts: ["low", "medium", "high"],
        },
      ],
    });
    listAgentProfileModelsMock.mockResolvedValueOnce({
      capabilities: {
        modelTypeLabel: "Codex",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: true,
        supportsModes: true,
        supportsTuiResume: false,
      },
      models: [
        {
          modelId: "gpt-5.6",
          displayName: "GPT-5.6",
          isDefault: true,
          supportedReasoningEfforts: ["low", "medium", "high"],
        },
      ],
    });
    const user = userEvent.setup();

    render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        agentProfileId={42}
        agentProfileName="Codex Enterprise"
      />,
    );

    const trigger = await screen.findByRole("combobox", {
      name: "Select model",
    });
    expect(trigger).toHaveTextContent("Codex Enterprise");
    expect(trigger).toHaveTextContent("GPT-5.5");

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "Refresh models" }));

    await waitFor(() => {
      expect(listAgentProfileModelsMock).toHaveBeenCalledWith({
        projectId: 1,
        agentProfileId: 42,
        forceRefresh: true,
      });
    });
    await waitFor(() => {
      expect(trigger).toHaveTextContent("GPT-5.6");
    });
  });

  it("向 AgentMessageStreamView 透传完整 sourceEntries 以承接子智能体写入并按 turn_boundary 隔离", async () => {
    workspaceMocks.statProjectWorktreeFiles.mockResolvedValue({
      entries: [{ filePath: "docs/sub.html", exists: true }],
    });
    workspaceMocks.readProjectWorktreeFile.mockResolvedValue({
      filePath: "docs/sub.html",
      language: "html",
      content: "<div>Subagent Output</div>",
      modifiedAt: null,
      sizeBytes: 26,
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      previewBytesBase64: "",
    });
    readAgentTimelineMock.mockReset();
    readAgentTimelineMock.mockResolvedValue({
      items: [
        {
          turnId: "t1",
          item: {
            type: "tool_call",
            callId: "sub-w1",
            name: "write",
            detail: { type: "write", path: "docs/sub.html" },
            status: "completed",
            subagentId: "sub-1",
          },
        },
        {
          turnId: "t1",
          item: {
            type: "assistant_message",
            text: "Turn 1 主汇总：[proto-1](docs/sub.html)",
            messageId: "main-a1",
          },
        },
        {
          turnId: "t2",
          item: {
            type: "assistant_message",
            text: "Turn 2 总结：[proto-2](docs/sub.html)",
            messageId: "main-a2",
          },
        },
      ] as never,
      effort: null,
      model: null,
    });

    const { container } = render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        workspacePath="/repo/app"
        onOpenFilePath={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(container.querySelectorAll("iframe")).toHaveLength(1);
    });
    expect(workspaceMocks.readProjectWorktreeFile).toHaveBeenCalledTimes(1);
    expect(screen.getByText("proto-2")).toBeInTheDocument();
  });

  it("将 workspacePath 透传给 AgentComposer，使 listAgentSkills 与 listAgentSlashCommands 收到工作区路径", async () => {
    setupTimeline([]);
    const worktreePath = "/repo/.worktrees/issue-475";

    render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        agentProfileId={42}
        workspacePath={worktreePath}
      />,
    );

    await waitFor(() => {
      expect(skillCommandMocks.listAgentSkills).toHaveBeenCalledWith({
        agentType: "codex",
        projectId: 1,
        workspacePath: worktreePath,
      });
      expect(skillCommandMocks.listAgentSlashCommands).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 10,
        agentProfileId: 42,
        workspacePath: worktreePath,
      });
    });
  });
});

describe("AgentSessionView 已完成独立 Session 只读与 resumeBeforeSend 门控", () => {
  it("省略 isCompletedSession 时保持可输入，且非运行态发送仍触发 resumeAgentSession", async () => {
    setupTimeline([]);
    const user = userEvent.setup();

    render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="stopped"
        issueStatus={null}
      />,
    );

    const input = await screen.findByRole("textbox", { name: "Message input" });
    await user.type(input, "resume standalone");
    await user.click(screen.getByRole("button", { name: "Send message" }));

    await waitFor(() => {
      expect(resumeAgentSessionMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 10,
      });
    });
  });

  it("传入 isCompletedSession={true} 时（即便 issueStatus 为 null）隐藏输入框并压制运行中思考指示", async () => {
    setupTimeline([
      {
        type: "assistant_message",
        text: "独立归档结论",
        messageId: "a1",
      } as never,
    ]);

    render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="running"
        issueStatus={null}
        isCompletedSession
        isTurnRunning
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("独立归档结论")).toBeInTheDocument();
    });
    expect(
      screen.queryByRole("textbox", { name: "Message input" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Thinking...")).not.toBeInTheDocument();
  });

  it("readOnly={true} 时隐藏输入框且不触发 resumeBeforeSend", async () => {
    setupTimeline([]);

    render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="stopped"
        issueStatus={null}
        readOnly
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByLabelText("Agent session message stream"),
      ).toBeInTheDocument();
    });
    expect(
      screen.queryByRole("textbox", { name: "Message input" }),
    ).not.toBeInTheDocument();
    expect(resumeAgentSessionMock).not.toHaveBeenCalled();
  });

  it("独立渲染只读完成态 AgentSessionView 时自动开启 verifyFileLinks，worktree 文件缺失降级为纯文本、存在保持可点；非只读态不拦截链接", async () => {
    const timelineItems = [
      {
        type: "assistant_message",
        text: "见 [done-link](src/app/done.ts)。",
        messageId: "a-done",
      } as never,
      {
        type: "tool_call",
        callId: "t-done-read",
        name: "read",
        status: "completed",
        detail: {
          type: "read",
          path: "/Users/tester/repo/src/app/done-read.ts",
          content: "export const ok = true;",
        },
      } as never,
    ];
    setupTimeline(timelineItems);
    const onOpenFilePath = vi.fn();

    // 1) isCompletedSession={true} + stat 拒绝 → 链接与 Read 路径均降级为纯文本
    const first = render(
      <AgentSessionView
        projectId={1}
        sessionId={41}
        agentType="codex"
        sessionStatus="closed"
        issueStatus={null}
        isCompletedSession
        workspacePath="/Users/tester/repo"
        onOpenFilePath={onOpenFilePath}
      />,
    );

    await screen.findByText("done-link");
    fireEvent.click(screen.getByText("Read"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const calls = workspaceMocks.statProjectWorktreeFiles.mock.calls;
    expect(calls).toEqual([
      [{ projectId: 1, sessionId: 41, filePaths: ["src/app/done.ts"] }],
      [{ projectId: 1, sessionId: 41, filePaths: ["src/app/done-read.ts"] }],
    ]);
    expect(
      screen.queryByRole("button", { name: /^Open file / }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("done-link").tagName).toBe("SPAN");
    first.unmount();

    // 2) readOnly={true} + stat 成功 → 均恢复可点击并回传 openFilePath
    clearAgentMessageStreamCacheForTest();
    clearWorkspaceFileExistenceCacheForTest();
    workspaceMocks.statProjectWorktreeFiles.mockImplementation(
      async ({ filePaths }) => ({
        entries: filePaths.map((filePath) => ({ filePath, exists: true })),
      }),
    );

    const second = render(
      <AgentSessionView
        projectId={1}
        sessionId={42}
        agentType="codex"
        sessionStatus="stopped"
        issueStatus={null}
        readOnly
        workspacePath="/Users/tester/repo"
        onOpenFilePath={onOpenFilePath}
      />,
    );

    await screen.findByText("done-link");
    fireEvent.click(screen.getByText("Read"));

    const linkBtn = await screen.findByRole("button", {
      name: "Open file src/app/done.ts",
    });
    const toolBtn = await screen.findByRole("button", {
      name: "Open file src/app/done-read.ts",
    });
    fireEvent.click(linkBtn);
    fireEvent.click(toolBtn);
    expect(onOpenFilePath).toHaveBeenNthCalledWith(1, 42, "src/app/done.ts");
    expect(onOpenFilePath).toHaveBeenNthCalledWith(
      2,
      42,
      "src/app/done-read.ts",
    );
    second.unmount();

    // 3) 非只读运行态（默认 isReadOnly=false）→ 不触发 statProjectWorktreeFile 且直接可点
    clearAgentMessageStreamCacheForTest();
    clearWorkspaceFileExistenceCacheForTest();
    workspaceMocks.statProjectWorktreeFiles.mockReset();
    workspaceMocks.statProjectWorktreeFiles.mockImplementation(
      async ({ filePaths }) => ({
        entries: filePaths.map((filePath) => ({ filePath, exists: false })),
      }),
    );
    onOpenFilePath.mockClear();

    render(
      <AgentSessionView
        projectId={1}
        sessionId={43}
        agentType="codex"
        sessionStatus="running"
        issueStatus={null}
        workspacePath="/Users/tester/repo"
        onOpenFilePath={onOpenFilePath}
      />,
    );

    await screen.findByText("done-link");
    fireEvent.click(screen.getByText("Read"));
    fireEvent.click(
      screen.getByRole("button", { name: "Open file src/app/done.ts" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Open file src/app/done-read.ts" }),
    );

    expect(workspaceMocks.statProjectWorktreeFiles).not.toHaveBeenCalled();
    expect(onOpenFilePath).toHaveBeenNthCalledWith(1, 43, "src/app/done.ts");
    expect(onOpenFilePath).toHaveBeenNthCalledWith(
      2,
      43,
      "src/app/done-read.ts",
    );
  });

  it("主会话等待子代理时将其输出纳入 5 分钟停滞计时且不在主区渲染子代理条目", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-10-28T16:01:50Z"));
      const dispatch = vi.fn();
      const base = createInitialState();
      const initialEntries = [
        {
          id: "u1",
          kind: "user_message" as const,
          item: { type: "user_message" as const, text: "u1", messageId: "u1" },
        },
        {
          id: "main-a1",
          kind: "assistant_message" as const,
          item: {
            type: "assistant_message" as const,
            text: "已派发子代理执行",
            messageId: "main-a1",
          },
        },
      ];
      const { rerender } = render(
        <AgentSessionView
          projectId={1}
          sessionId={10}
          agentType="codex"
          stream={{
            state: {
              ...base,
              isInitialized: true,
              turnStatus: "running",
              entries: initialEntries,
            },
            dispatch,
          }}
        />,
      );
      expect(screen.getByText("Thinking...")).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(4 * 60 * 1000);
      });
      rerender(
        <AgentSessionView
          projectId={1}
          sessionId={10}
          agentType="codex"
          stream={{
            state: {
              ...base,
              isInitialized: true,
              turnStatus: "running",
              entries: [
                ...initialEntries,
                {
                  id: "sub-tool-1",
                  kind: "tool_call",
                  item: {
                    type: "tool_call",
                    callId: "sub-tool-1",
                    name: "read",
                    status: "completed",
                    detail: { type: "read", path: "src/app.ts", content: "ok" },
                    subagentId: "sub-1",
                  },
                },
                {
                  id: "sub-a1",
                  kind: "assistant_message",
                  item: {
                    type: "assistant_message",
                    text: "子代理持续输出",
                    messageId: "sub-a1",
                    subagentId: "sub-1",
                  },
                },
              ],
            },
            dispatch,
          }}
        />,
      );
      expect(screen.queryByText("子代理持续输出")).not.toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(4 * 60 * 1000);
      });
      expect(screen.getByText("Thinking...")).toBeInTheDocument();
      expect(
        screen.queryByText("No new output for 5 minutes"),
      ).not.toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(60 * 1000);
      });
      expect(
        screen.getByText("No new output for 5 minutes"),
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("AgentSessionView 只读门控隔离、审批卡隐藏与历史 3 类 JSON 归档回放", () => {
  function setupPendingPermissionSnapshot() {
    setupTimeline([
      {
        type: "assistant_message",
        text: "等待审批中的消息",
        messageId: "perm-msg-1",
      } as never,
    ]);
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [
        {
          type: "assistant_message",
          text: "等待审批中的消息",
          messageId: "perm-msg-1",
        } as never,
      ],
      effort: null,
      model: null,
      pendingPermissions: [
        {
          id: "perm-stale-1",
          kind: "tool",
          title: "Run command: git status",
          actions: [{ id: "accept", label: "允许", behavior: "allow" }],
        },
      ],
    });
  }

  it.each([
    { label: "省略 readOnly / isCompletedSession / issueStatus", props: {} },
    {
      label: "显式 issueStatus='open' 且省略 readOnly / isCompletedSession",
      props: { issueStatus: "open" as const },
    },
  ])("默认非完成态（$label）显示输入框、审批卡且订阅流", async ({ props }) => {
    setupPendingPermissionSnapshot();

    const { container } = render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="running"
        {...props}
      />,
    );

    expect(
      await screen.findByLabelText("Agent permission approval card"),
    ).toBeInTheDocument();
    expect(
      container.querySelector(".agents-session-view__permissions"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: "Message input" }),
    ).toBeInTheDocument();
    expect(mocks.listeners.length).toBeGreaterThan(0);
  });

  it.each([
    {
      label: "仅传 readOnly={true}",
      props: { readOnly: true, issueStatus: null },
    },
    {
      label: "仅传 isCompletedSession={true}",
      props: { isCompletedSession: true, issueStatus: null },
    },
    {
      label: "仅传 issueStatus='completed'",
      props: { issueStatus: "completed" as const },
    },
  ])(
    "只读单条件隔离（$label）：隐藏审批卡与输入框、不订阅流、压制思考指示且零只读横幅",
    async ({ props }) => {
      setupPendingPermissionSnapshot();

      const { container } = render(
        <AgentSessionView
          projectId={1}
          sessionId={10}
          agentType="codex"
          sessionStatus="running"
          isTurnRunning
          {...props}
        />,
      );

      await waitFor(() => {
        expect(screen.getByText("等待审批中的消息")).toBeInTheDocument();
      });
      expect(
        screen.queryByLabelText("Agent permission approval card"),
      ).not.toBeInTheDocument();
      expect(
        container.querySelector(".agents-session-view__permissions"),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("textbox", { name: "Message input" }),
      ).not.toBeInTheDocument();
      expect(screen.queryByText("Thinking...")).not.toBeInTheDocument();
      expect(screen.queryByText(/只读|read[- ]?only/i)).not.toBeInTheDocument();
      expect(mocks.listeners).toHaveLength(0);
    },
  );

  it("兼容历史 3 类旧版 JSON 归档（user_message / assistant_message / error）并保留用户气泡复制", async () => {
    setupTimeline([
      {
        type: "user_message",
        text: "历史用户问题",
        messageId: "legacy-u1",
      } as never,
      {
        type: "assistant_message",
        text: "历史助手结论",
        messageId: "legacy-a1",
      } as never,
      {
        type: "error",
        message: "历史归档错误记录",
      } as never,
    ]);

    render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="stopped"
        issueStatus="completed"
        readOnly
        isCompletedSession
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("历史用户问题")).toBeInTheDocument();
    });
    expect(screen.getByText("历史助手结论")).toBeInTheDocument();
    expect(screen.getByText("历史归档错误记录")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Copy user message" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "Message input" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText("Agent permission approval card"),
    ).not.toBeInTheDocument();
    expect(mocks.listeners).toHaveLength(0);
  });

  it("只读完成态遇到空归档条目时渲染空态且不显示输入框", async () => {
    setupTimeline([]);

    render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="stopped"
        issueStatus="completed"
        readOnly
        isCompletedSession
      />,
    );

    expect(
      await screen.findByText("Send a message to start the conversation."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "Message input" }),
    ).not.toBeInTheDocument();
  });

  it("只读完成态读取归档拒绝时展示明确错误态", async () => {
    setupTimeline([]);
    readAgentTimelineMock.mockRejectedValueOnce(
      new Error("archive read rejected"),
    );

    render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="stopped"
        issueStatus="completed"
        readOnly
        isCompletedSession
      />,
    );

    expect(
      await screen.findByText("archive read rejected"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "Message input" }),
    ).not.toBeInTheDocument();
  });

  it("只读完成态保留 WorkLog 折叠与按 logOffset 懒展开详情、思考块展开及 Subagent 点击跳转", async () => {
    const user = userEvent.setup();
    const onOpenSubagentTab = vi.fn();
    setupTimeline([]);
    readAgentTimelineMock.mockResolvedValueOnce({
      items: [
        {
          item: {
            type: "reasoning",
            text: "详细归档推理步骤",
            durationMs: 2000,
          },
          logOffset: 10,
        },
        {
          item: {
            type: "tool_call",
            callId: "arch-w1",
            name: "read",
            status: "completed",
            detail: { type: "read", path: "src/arch-a.ts" },
          },
          logOffset: 25,
        },
        {
          item: {
            type: "tool_call",
            callId: "arch-w2",
            name: "shell",
            status: "completed",
            detail: { type: "shell", command: "pnpm lint", output: "ok" },
          },
          logOffset: 40,
        },
        {
          item: {
            type: "tool_call",
            callId: "arch-sub-call",
            name: "spawn_agent",
            status: "completed",
            detail: {
              type: "collab_agent",
              prompt: "Archived Sub",
              receiverThreadIds: ["sub-arch-1"],
            },
          },
          logOffset: 60,
        },
      ],
      effort: null,
      model: null,
    });
    readTimelineItemAtOffsetMock.mockResolvedValueOnce({
      type: "tool_call",
      callId: "arch-w1",
      name: "read",
      status: "completed",
      detail: {
        type: "read",
        path: "src/arch-a.ts",
        content: "archive tool content",
      },
    });

    const { container } = render(
      <AgentSessionView
        projectId={1}
        sessionId={10}
        agentType="codex"
        sessionStatus="closed"
        issueStatus="completed"
        readOnly
        isCompletedSession
        onOpenSubagentTab={onOpenSubagentTab}
      />,
    );

    const worklogToggle = await screen.findByRole("button", {
      name: /2 tool calls/,
    });
    expect(worklogToggle).toHaveAttribute("aria-expanded", "false");

    const reasoningSummary = container.querySelector(
      ".agents-message__reasoning-summary",
    ) as HTMLElement;
    await user.click(reasoningSummary);
    expect(screen.getByText("详细归档推理步骤")).toBeInTheDocument();

    await user.click(worklogToggle);
    expect(worklogToggle).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByText("src/arch-a.ts"));
    expect(await screen.findByText("archive tool content")).toBeInTheDocument();
    expect(readTimelineItemAtOffsetMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
      logOffset: 25,
    });

    await user.click(screen.getByRole("button", { name: /Archived Sub/ }));
    expect(onOpenSubagentTab).toHaveBeenCalledWith("sub-arch-1");
  });
});
