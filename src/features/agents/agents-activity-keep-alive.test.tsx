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

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => undefined),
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
});
