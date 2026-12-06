import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentsActivity } from "./agents-activity";
import {
  agentsActivityRunningSession,
  defaultAgentsActivityIssues,
  fileNode,
  findSessionList,
  flushMicrotasks,
  getSessionRowByIssue,
} from "./agents-activity-test-support";
import { listAgentSessions } from "./agent-session-commands";
import { clearSessionReturnState } from "./session-pane/session-return-cache";
import {
  getProjectWorktreeChanges,
  getProjectWorktreeFileTree,
  readProjectWorktreeFile,
} from "./session-workspace/session-workspace-commands";
import { clearSessionWorkspaceCacheForTest } from "./session-workspace/use-session-workspace-cache";
import { clearSessionToolTabsCacheForTest } from "./use-session-tool-tabs";
import { resetActiveFileRefreshStateForTests } from "../../shared/workspace/use-active-file-refresh";
import {
  readProjectWorktreeFile as readSharedProjectWorktreeFile,
  statProjectWorktreeFile,
} from "../../shared/workspace/workspace-commands";

const issueCommandMocks = vi.hoisted(() => ({
  completeIssueClean: vi.fn(),
  completeIssueFlow: vi.fn(),
  completeIssueManual: vi.fn(),
  detectAgentCommitCompletion: vi.fn(),
  listIssues: vi.fn(),
  markIssueReview: vi.fn(),
  updateIssue: vi.fn(),
}));

const terminalCommandMocks = vi.hoisted(() => ({
  closeProjectTerminal: vi.fn(),
  createTemporaryProjectTerminal: vi.fn(),
}));

const eventMocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: unknown }) => void;
  }>,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    async (
      eventName: string,
      callback: (event: { payload: unknown }) => void,
    ) => {
      const listener = { eventName, callback };
      eventMocks.listeners.push(listener);
      return () => {
        const index = eventMocks.listeners.indexOf(listener);
        if (index >= 0) {
          eventMocks.listeners.splice(index, 1);
        }
      };
    },
  ),
}));

vi.mock("./session-pane/agent-session-view", () => ({
  AgentSessionView: ({
    isActive,
    sessionId,
  }: {
    isActive?: boolean;
    sessionId: number;
  }) =>
    createElement("div", {
      "aria-label": "Agent session message stream",
      "data-active": String(isActive),
      "data-session-id": String(sessionId),
      "data-testid": "agent-session-view",
    }),
}));

vi.mock("./session-pane/agent-tui-session-view", () => ({
  AgentTuiSessionView: ({
    agentType,
    isActive,
    sessionId,
  }: {
    agentType?: string;
    isActive?: boolean;
    sessionId: number;
  }) =>
    createElement("div", {
      "aria-label": "Agent TUI session view",
      "data-active": String(isActive),
      "data-agent-type": agentType ?? "",
      "data-session-id": String(sessionId),
      "data-testid": "agent-tui-session-view",
    }),
}));

vi.mock("@monaco-editor/react", () => ({
  DiffEditor: () => createElement("div", { "data-testid": "monaco-diff" }),
  Editor: ({
    options,
    value,
  }: {
    options?: { readOnly?: boolean };
    value: string;
  }) =>
    createElement("div", {
      "data-testid": "monaco-editor",
      "data-read-only": String(options?.readOnly ?? false),
      "data-value": value,
    }),
}));

vi.mock("../../shared/use-monaco-editor-ready", () => ({
  useMonacoEditorReady: () => true,
}));

vi.mock("./agent-session-commands", () => ({
  deleteAgentSession: vi.fn(),
  injectAgentSessionPrompt: vi.fn(),
  listAgentSessions: vi.fn(),
  openOriginalAgentSession: vi.fn(),
  resumeAgentSession: vi.fn(),
  setAgentSessionAttention: vi.fn(),
  updateAgentSessionTitle: vi.fn(),
  sendAgentMessage: vi.fn(),
}));

vi.mock("./session-workspace/session-workspace-commands", () => ({
  COMMIT_HISTORY_PAGE_SIZE: 50,
  getProjectWorktreeChanges: vi.fn(),
  getProjectWorktreeCommitHistory: vi.fn().mockResolvedValue({
    signature: "commits",
    commits: [],
    isWorktree: false,
    hasMore: false,
  }),
  getProjectWorktreeFileTree: vi.fn(),
  listCodeWorkspaceRoots: vi.fn().mockResolvedValue({ roots: [] }),
  readProjectWorktreeDiff: vi.fn(),
  readProjectWorktreeFile: vi.fn(),
}));

vi.mock("../../shared/workspace/workspace-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../shared/workspace/workspace-commands")
    >();
  return {
    ...actual,
    readProjectWorktreeFile: vi.fn(),
    statProjectWorktreeFile: vi.fn(),
  };
});

vi.mock("../issues/issue-commands", () => issueCommandMocks);
vi.mock("../terminals/project-terminal-commands", () => terminalCommandMocks);

const listAgentSessionsMock = vi.mocked(listAgentSessions);
const getProjectWorktreeChangesMock = vi.mocked(getProjectWorktreeChanges);
const getProjectWorktreeFileTreeMock = vi.mocked(getProjectWorktreeFileTree);
const readProjectWorktreeFileMock = vi.mocked(readProjectWorktreeFile);
const readSharedProjectWorktreeFileMock = vi.mocked(
  readSharedProjectWorktreeFile,
);
const statProjectWorktreeFileMock = vi.mocked(statProjectWorktreeFile);

describe("AgentsActivity keep-alive 可见性与外部 activeSessionId 同步", () => {
  beforeEach(() => {
    eventMocks.listeners.length = 0;
    listAgentSessionsMock.mockReset();
    getProjectWorktreeChangesMock.mockReset();
    getProjectWorktreeFileTreeMock.mockReset();
    readProjectWorktreeFileMock.mockReset();
    readSharedProjectWorktreeFileMock.mockReset();
    readSharedProjectWorktreeFileMock.mockImplementation((input) =>
      readProjectWorktreeFileMock(input),
    );
    statProjectWorktreeFileMock.mockReset();
    issueCommandMocks.listIssues.mockReset();
    issueCommandMocks.listIssues.mockResolvedValue({
      issues: defaultAgentsActivityIssues(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    clearSessionToolTabsCacheForTest();
    clearSessionWorkspaceCacheForTest();
    resetActiveFileRefreshStateForTests();
  });

  it("省略 isActivityVisible 时默认可见；为 false 时暂停工作区轮询并将会话置为非活跃，恢复后同步新 activeSessionId", async () => {
    clearSessionReturnState(1);
    vi.useFakeTimers();
    getProjectWorktreeChangesMock.mockResolvedValue({
      signature: "changes",
      files: [],
    });
    getProjectWorktreeFileTreeMock.mockResolvedValue({
      signature: "tree",
      nodes: [],
    });
    listAgentSessionsMock.mockResolvedValue({
      sessions: [
        {
          ...agentsActivityRunningSession(301, "Session One"),
          displayMode: "tui",
          agentType: "claude",
          issueStatus: "running",
        },
        {
          ...agentsActivityRunningSession(302, "Session Two"),
          displayMode: "tui",
          agentType: "codex",
          issueStatus: "running",
        },
      ],
    });

    const { rerender } = render(
      <AgentsActivity activeSessionId={301} projectId={1} />,
    );
    await flushMicrotasks();

    const tuiView301 = screen
      .getAllByTestId("agent-tui-session-view")
      .find((el) => el.getAttribute("data-session-id") === "301");
    expect(tuiView301).toBeDefined();
    expect(tuiView301).toHaveAttribute("data-active", "true");
    expect(tuiView301).toHaveAttribute("data-agent-type", "claude");

    // 打开右侧栏并切到 Changes 标签，触发变更轮询（默认 isActivityVisible=true）
    fireEvent.click(screen.getByLabelText("Open session side panel"));
    fireEvent.click(screen.getByRole("tab", { name: "Changes" }));
    await flushMicrotasks();
    expect(getProjectWorktreeChangesMock).toHaveBeenCalled();

    // 切离 Agents 页面：isActivityVisible=false 暂停侧栏轮询并使终端视图进入非活跃
    getProjectWorktreeChangesMock.mockClear();
    rerender(
      <AgentsActivity
        activeSessionId={301}
        isActivityVisible={false}
        projectId={1}
      />,
    );
    await flushMicrotasks();

    expect(tuiView301).toHaveAttribute("data-active", "false");
    expect(tuiView301?.closest(".session-workspace-host")).toHaveAttribute(
      "hidden",
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    await flushMicrotasks();
    expect(getProjectWorktreeChangesMock).not.toHaveBeenCalled();

    // 切回页面并传入外部新 activeSessionId=302：常驻实例同步切换到 302 且恢复轮询
    rerender(
      <AgentsActivity activeSessionId={302} isActivityVisible projectId={1} />,
    );
    await flushMicrotasks();

    const tuiView302 = screen
      .getAllByTestId("agent-tui-session-view")
      .find((el) => el.getAttribute("data-session-id") === "302");
    expect(tuiView302).toBeDefined();
    expect(tuiView302).toHaveAttribute("data-active", "true");
    expect(tuiView301).toHaveAttribute("data-active", "false");
    expect(getProjectWorktreeChangesMock).toHaveBeenCalled();
  });

  it("未传 onSelectSession 时本地切换 session 不会在相同 activeSessionId 重渲染后被覆盖", async () => {
    clearSessionReturnState(1);
    listAgentSessionsMock.mockResolvedValue({
      sessions: [
        agentsActivityRunningSession(301, "Session One"),
        agentsActivityRunningSession(302, "Session Two"),
      ],
    });

    const { rerender } = render(
      <AgentsActivity activeSessionId={301} projectId={1} />,
    );

    const sessionList = await findSessionList();
    const row302 = getSessionRowByIssue(sessionList, 21, "Session Two");
    fireEvent.click(row302);

    expect(
      await screen.findByRole("heading", {
        level: 3,
        name: "#21 Session Two",
      }),
    ).toBeInTheDocument();

    // 相同 activeSessionId 重渲染（例如切换 isActivityVisible）不能回退本地选择
    rerender(
      <AgentsActivity
        activeSessionId={301}
        isActivityVisible={false}
        projectId={1}
      />,
    );
    rerender(
      <AgentsActivity activeSessionId={301} isActivityVisible projectId={1} />,
    );

    expect(
      screen.getByRole("heading", { level: 3, name: "#21 Session Two" }),
    ).toBeInTheDocument();
  });

  it("右侧栏关闭且打开工作区文件 Tab 时，isActivityVisible=false 暂停 statProjectWorktreeFile 轮询并在恢复后重新探测", async () => {
    clearSessionReturnState(1);
    vi.useFakeTimers();
    getProjectWorktreeChangesMock.mockResolvedValue({
      signature: "changes",
      files: [],
    });
    getProjectWorktreeFileTreeMock.mockResolvedValue({
      signature: "tree",
      nodes: [
        {
          id: "src",
          name: "src",
          path: "src",
          kind: "directory",
          isIgnored: false,
          children: [fileNode("src/file.ts")],
        },
      ],
    });
    let currentFile = {
      filePath: "src/file.ts",
      language: "typescript",
      content: "export const value = 1;",
      modifiedAt: 1,
      sizeBytes: 23,
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      previewBytesBase64: "",
    };
    readProjectWorktreeFileMock.mockImplementation(async () => currentFile);
    statProjectWorktreeFileMock.mockImplementation(async ({ filePath }) => ({
      filePath,
      sizeBytes: currentFile.sizeBytes,
      modifiedAt: currentFile.modifiedAt,
    }));
    listAgentSessionsMock.mockResolvedValue({
      sessions: [agentsActivityRunningSession(301)],
    });

    const { rerender } = render(
      <AgentsActivity activeSessionId={301} projectId={1} />,
    );
    await flushMicrotasks();

    fireEvent.click(screen.getByLabelText("Open session side panel"));
    fireEvent.click(screen.getByRole("tab", { name: "Files" }));
    await flushMicrotasks();
    fireEvent.click(screen.getByRole("button", { name: /src/ }));
    await flushMicrotasks();
    fireEvent.click(screen.getByRole("button", { name: /file.ts/ }));
    await flushMicrotasks();

    expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
      "data-value",
      "export const value = 1;",
    );

    // 关闭右侧栏后仅保留主区文件 Tab，默认 isActivityVisible 下按 3 秒轮询。
    const sidePanelToggle = screen.getByLabelText("Open session side panel");
    expect(sidePanelToggle).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(sidePanelToggle);
    await flushMicrotasks();
    expect(sidePanelToggle).toHaveAttribute("aria-pressed", "false");
    statProjectWorktreeFileMock.mockClear();

    currentFile = {
      ...currentFile,
      content: "export const value = 2;",
      modifiedAt: 2,
      sizeBytes: 23,
    };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    await flushMicrotasks();

    expect(statProjectWorktreeFileMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 301,
      filePath: "src/file.ts",
    });
    expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
      "data-value",
      "export const value = 2;",
    );

    // 切离 Agents 页面：isActivityVisible=false 通过 isWorkspaceVisible 暂停文件探测。
    statProjectWorktreeFileMock.mockClear();
    rerender(
      <AgentsActivity
        activeSessionId={301}
        isActivityVisible={false}
        projectId={1}
      />,
    );
    await flushMicrotasks();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    await flushMicrotasks();
    expect(statProjectWorktreeFileMock).not.toHaveBeenCalled();

    // 切回 Agents 页面：恢复 isActivityVisible={true} 后重新触发文件探测。
    currentFile = {
      ...currentFile,
      content: "export const value = 3;",
      modifiedAt: 3,
      sizeBytes: 23,
    };
    rerender(
      <AgentsActivity
        activeSessionId={301}
        isActivityVisible={true}
        projectId={1}
      />,
    );
    await flushMicrotasks();

    expect(statProjectWorktreeFileMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 301,
      filePath: "src/file.ts",
    });
    expect(screen.getByTestId("monaco-editor")).toHaveAttribute(
      "data-value",
      "export const value = 3;",
    );
  });

  it("保活实例恢复可见且外部 activeSessionId 不在缓存列表中时立即刷新并展示目标 TUI 会话", async () => {
    clearSessionReturnState(1);
    const session301 = {
      ...agentsActivityRunningSession(301, "Session One"),
      displayMode: "tui" as const,
      agentType: "antigravity" as const,
      issueStatus: "running" as const,
    };
    const session302 = {
      ...agentsActivityRunningSession(302, "Session Two"),
      issueId: 22,
      issueNumber: 22,
      displayMode: "tui" as const,
      agentType: "antigravity" as const,
      issueStatus: "running" as const,
    };

    listAgentSessionsMock.mockResolvedValueOnce({ sessions: [session301] });

    const { rerender } = render(
      <AgentsActivity activeSessionId={301} projectId={1} />,
    );
    await flushMicrotasks();

    expect(
      screen.getByRole("heading", { level: 3, name: "#20 Session One" }),
    ).toBeInTheDocument();

    // 切离 Agents（保活隐藏）期间后端新启动了 TUI 会话 302，此时尚未收到 list-changed 事件
    listAgentSessionsMock.mockResolvedValue({
      sessions: [session302, session301],
    });
    rerender(
      <AgentsActivity
        activeSessionId={301}
        isActivityVisible={false}
        projectId={1}
      />,
    );
    await flushMicrotasks();

    // 隐藏态下切换 activeSessionId 不会提前刷列表（隔离 isActivityVisible 门控）
    rerender(
      <AgentsActivity
        activeSessionId={302}
        isActivityVisible={false}
        projectId={1}
      />,
    );
    await flushMicrotasks();
    expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);

    // 切回 Agents 并聚焦新会话 302：立即刷新，卡片与 TUI 窗口无需等事件或防抖即出现
    rerender(
      <AgentsActivity activeSessionId={302} isActivityVisible projectId={1} />,
    );
    await flushMicrotasks();

    expect(listAgentSessionsMock).toHaveBeenCalledTimes(2);
    expect(
      screen.getByRole("heading", { level: 3, name: "#22 Session Two" }),
    ).toBeInTheDocument();
    const tuiView302 = screen
      .getAllByTestId("agent-tui-session-view")
      .find((el) => el.getAttribute("data-session-id") === "302");
    expect(tuiView302).toBeDefined();
    expect(tuiView302).toHaveAttribute("data-active", "true");
  });

  it("相同缺失 activeSessionId 再次从隐藏恢复可见时重新刷新一次；持续不存在时不死循环", async () => {
    clearSessionReturnState(1);
    const session301 = {
      ...agentsActivityRunningSession(301, "Session One"),
      displayMode: "tui" as const,
      agentType: "antigravity" as const,
      issueStatus: "running" as const,
    };
    const session302 = {
      ...agentsActivityRunningSession(302, "Session Two"),
      issueId: 22,
      issueNumber: 22,
      displayMode: "tui" as const,
      agentType: "antigravity" as const,
      issueStatus: "running" as const,
    };

    // 首次返回仅含 301；第二次（首次缺失补拉）仍只含 301（模拟短暂未查到或已删除）
    listAgentSessionsMock
      .mockResolvedValueOnce({ sessions: [session301] })
      .mockResolvedValueOnce({ sessions: [session301] })
      .mockResolvedValueOnce({ sessions: [session302, session301] });

    const { rerender } = render(
      <AgentsActivity activeSessionId={301} projectId={1} />,
    );
    await flushMicrotasks();

    rerender(
      <AgentsActivity
        activeSessionId={301}
        isActivityVisible={false}
        projectId={1}
      />,
    );
    await flushMicrotasks();

    // 首次进入 302：补拉一次，仍未命中但不会死循环
    rerender(
      <AgentsActivity activeSessionId={302} isActivityVisible projectId={1} />,
    );
    await flushMicrotasks();
    expect(listAgentSessionsMock).toHaveBeenCalledTimes(2);

    // 切去 Issues 后再次点击「查看会话」（同一 activeSessionId=302，仅可见性重新变 true）
    rerender(
      <AgentsActivity
        activeSessionId={302}
        isActivityVisible={false}
        projectId={1}
      />,
    );
    await flushMicrotasks();
    rerender(
      <AgentsActivity activeSessionId={302} isActivityVisible projectId={1} />,
    );
    await flushMicrotasks();

    expect(listAgentSessionsMock).toHaveBeenCalledTimes(3);
    expect(
      screen.getByRole("heading", { level: 3, name: "#22 Session Two" }),
    ).toBeInTheDocument();
  });

  it("收到 reason=session_started 的列表变更事件立即刷新，普通事件继续走 500ms 防抖", async () => {
    clearSessionReturnState(1);
    vi.useFakeTimers();
    const session301 = agentsActivityRunningSession(301, "Session One");
    const session302 = {
      ...agentsActivityRunningSession(302, "Session Two"),
      issueId: 22,
      issueNumber: 22,
    };

    listAgentSessionsMock
      .mockResolvedValueOnce({ sessions: [session301] })
      .mockResolvedValueOnce({ sessions: [session301] })
      .mockResolvedValueOnce({ sessions: [session302, session301] });

    render(<AgentsActivity activeSessionId={301} projectId={1} />);
    await flushMicrotasks();
    expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);

    // 普通事件：不立刻刷新，500ms 后才触发
    act(() => {
      for (const listener of eventMocks.listeners) {
        if (listener.eventName === "agent-session-list-changed") {
          listener.callback({
            payload: {
              projectId: 1,
              sessionId: 301,
              reason: "session_updated",
            },
          });
        }
      }
    });
    await flushMicrotasks();
    expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    await flushMicrotasks();
    expect(listAgentSessionsMock).toHaveBeenCalledTimes(2);

    // session_started 事件：无需等待 500ms，立即刷新
    act(() => {
      for (const listener of eventMocks.listeners) {
        if (listener.eventName === "agent-session-list-changed") {
          listener.callback({
            payload: {
              projectId: 1,
              sessionId: 302,
              reason: "session_started",
            },
          });
        }
      }
    });
    await flushMicrotasks();
    expect(listAgentSessionsMock).toHaveBeenCalledTimes(3);
  });

  it("session_started 在跨项目时忽略、取消未到期防抖并在刷新进行中触发立即续刷", async () => {
    clearSessionReturnState(1);
    vi.useFakeTimers();
    const session301 = agentsActivityRunningSession(301, "Session One");
    const session302 = {
      ...agentsActivityRunningSession(302, "Session Two"),
      issueId: 22,
      issueNumber: 22,
    };

    let resolveInFlight!: (value: { sessions: (typeof session301)[] }) => void;
    const inFlightPromise = new Promise<{ sessions: (typeof session301)[] }>(
      (resolve) => {
        resolveInFlight = resolve;
      },
    );

    listAgentSessionsMock
      .mockResolvedValueOnce({ sessions: [session301] })
      .mockReturnValueOnce(inFlightPromise)
      .mockResolvedValueOnce({ sessions: [session302, session301] });

    render(<AgentsActivity activeSessionId={301} projectId={1} />);
    await flushMicrotasks();
    expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);

    const emitListChanged = (payload: Record<string, unknown>) => {
      act(() => {
        for (const listener of eventMocks.listeners) {
          if (listener.eventName === "agent-session-list-changed") {
            listener.callback({ payload });
          }
        }
      });
    };

    // 其他项目的 session_started 必须忽略
    emitListChanged({
      projectId: 999,
      sessionId: 302,
      reason: "session_started",
    });
    await flushMicrotasks();
    expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);

    // 先排入一个普通防抖定时器，再到达 session_started：取消原定时器并立即发起第 2 次请求
    emitListChanged({
      projectId: 1,
      sessionId: 301,
      reason: "session_updated",
    });
    emitListChanged({
      projectId: 1,
      sessionId: 302,
      reason: "session_started",
    });
    await flushMicrotasks();
    expect(listAgentSessionsMock).toHaveBeenCalledTimes(2);

    // 第 2 次请求仍在 in-flight 时再次收到 session_started：完成后立即发起第 3 次，不等待 500ms
    emitListChanged({
      projectId: 1,
      sessionId: 302,
      reason: "session_started",
    });
    expect(listAgentSessionsMock).toHaveBeenCalledTimes(2);

    resolveInFlight({ sessions: [session301] });
    await flushMicrotasks();
    expect(listAgentSessionsMock).toHaveBeenCalledTimes(3);

    // 推进 500ms 确认原防抖定时器已被取消，不会多发一次请求
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    await flushMicrotasks();
    expect(listAgentSessionsMock).toHaveBeenCalledTimes(3);
  });

  it("首次挂载缺失 activeSessionId 不重复拉取；已有会话或 activeSessionId 为 null 恢复可见时不额外刷新", async () => {
    clearSessionReturnState(1);
    const session301 = agentsActivityRunningSession(301, "Session One");
    listAgentSessionsMock.mockResolvedValue({ sessions: [session301] });

    const { rerender } = render(
      <AgentsActivity activeSessionId={999} projectId={1} />,
    );
    await flushMicrotasks();
    expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);

    // 切离再切回且 activeSessionId 为 null：不触发补拉
    rerender(
      <AgentsActivity
        activeSessionId={null}
        isActivityVisible={false}
        projectId={1}
      />,
    );
    await flushMicrotasks();
    rerender(
      <AgentsActivity activeSessionId={null} isActivityVisible projectId={1} />,
    );
    await flushMicrotasks();
    expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);

    // 切离再切回且 activeSessionId=301 已存在于列表中：不触发补拉
    rerender(
      <AgentsActivity
        activeSessionId={301}
        isActivityVisible={false}
        projectId={1}
      />,
    );
    await flushMicrotasks();
    rerender(
      <AgentsActivity activeSessionId={301} isActivityVisible projectId={1} />,
    );
    await flushMicrotasks();
    expect(listAgentSessionsMock).toHaveBeenCalledTimes(1);
  });
});
