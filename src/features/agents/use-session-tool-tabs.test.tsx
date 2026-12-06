import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { openOriginalAgentSession } from "./agent-session-commands";
import {
  clearSessionToolTabsCacheForTest,
  useSessionToolTabs,
} from "./use-session-tool-tabs";
import type { SessionWorkspaceTabKind } from "./session-workspace/session-workspace-types";
import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import { toast } from "../../shared/toast";
import { makeAgentSession } from "../../test/agent-session-fixture";

const projectTerminalCommandMocks = vi.hoisted(() => ({
  closeProjectTerminal: vi.fn(),
  createTemporaryProjectTerminal: vi.fn(),
}));

vi.mock("./agent-session-commands", () => ({
  openOriginalAgentSession: vi.fn(),
}));

vi.mock(
  "../terminals/project-terminal-commands",
  () => projectTerminalCommandMocks,
);

vi.mock("../../shared/toast", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
    update: vi.fn(),
  },
}));

const openOriginalAgentSessionMock = vi.mocked(openOriginalAgentSession);
const closeProjectTerminalMock =
  projectTerminalCommandMocks.closeProjectTerminal;
const createTemporaryProjectTerminalMock =
  projectTerminalCommandMocks.createTemporaryProjectTerminal;
const toastErrorMock = vi.mocked(toast.error);

function createFakeWorkspaceCache() {
  const tabsBySession = new Map<number, SessionWorkspaceTabKind>();
  const selectWorkspaceTabForSession = vi.fn(
    (sessionId: number, tab: SessionWorkspaceTabKind) => {
      tabsBySession.set(sessionId, tab);
    },
  );
  const getWorkspaceTabState = vi.fn((sessionId: number) => ({
    activeWorkspaceTab: tabsBySession.get(sessionId) ?? "session",
  }));
  const closeWorkspaceTabForSession = vi.fn();

  return {
    getWorkspaceTabState,
    selectWorkspaceTabForSession,
    closeWorkspaceTabForSession,
  } as unknown as Parameters<typeof useSessionToolTabs>[0]["workspaceCache"] & {
    selectWorkspaceTabForSession: ReturnType<typeof vi.fn>;
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useSessionToolTabs openOriginalSessionTab", () => {
  beforeEach(() => {
    clearSessionToolTabsCacheForTest();
    openOriginalAgentSessionMock.mockReset();
    closeProjectTerminalMock.mockReset();
    createTemporaryProjectTerminalMock.mockReset();
    toastErrorMock.mockReset();
    closeProjectTerminalMock.mockResolvedValue(undefined);
  });

  it("creates an original_session terminal tab with localized agent label and focuses it without reusing shell terminals", async () => {
    const workspaceCache = createFakeWorkspaceCache();
    createTemporaryProjectTerminalMock.mockResolvedValueOnce({
      sessionId: -10,
      name: "shell-1",
      workingDir: "/tmp/repo",
      launchCommand: "/bin/zsh",
    });
    openOriginalAgentSessionMock.mockResolvedValueOnce({
      terminalSessionId: -20,
      name: "Claude",
      workingDir: "/tmp/repo",
      launchCommand: "claude --resume c-1",
      usedFallbackDir: false,
    });

    const { result } = renderHook(
      () => {
        const { messages, t } = useI18n();
        return useSessionToolTabs({
          projectId: 1,
          messages,
          t,
          workspaceCache,
        });
      },
      {
        wrapper: ({ children }) => (
          <I18nProvider fixedLocale="zh">{children}</I18nProvider>
        ),
      },
    );

    // 先创建一个普通 shell terminal（不带 kind，省略时视为 "shell"）
    await act(async () => {
      result.current.handleOpenTerminalPanelForSession(12);
      await Promise.resolve();
    });
    expect(result.current.terminalPanelStateBySessionId[12]?.terminals).toEqual(
      [
        {
          terminalSessionId: -10,
          name: "shell-1",
          workingDir: "/tmp/repo",
          launchCommand: "/bin/zsh",
        },
      ],
    );

    const session = makeAgentSession({
      sessionId: 12,
      issueStatus: "completed",
      agentType: "claude_code",
      providerSessionId: "c-1",
    });

    // 普通 shell terminal 不能阻断打开原始会话
    await act(async () => {
      await result.current.openOriginalSessionTab(session);
    });

    expect(openOriginalAgentSessionMock).toHaveBeenCalledTimes(1);
    expect(openOriginalAgentSessionMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 12,
    });
    expect(result.current.terminalPanelStateBySessionId[12]?.terminals).toEqual(
      [
        {
          terminalSessionId: -10,
          name: "shell-1",
          workingDir: "/tmp/repo",
          launchCommand: "/bin/zsh",
        },
        {
          terminalSessionId: -20,
          name: "Claude · 原始会话",
          workingDir: "/tmp/repo",
          launchCommand: "claude --resume c-1",
          kind: "original_session",
        },
      ],
    );
    expect(
      workspaceCache.selectWorkspaceTabForSession,
    ).toHaveBeenLastCalledWith(12, "terminal:-20");

    // 已存在 original_session 终端时重复调用直接聚焦，不发后端请求
    await act(async () => {
      await result.current.openOriginalSessionTab(session);
    });
    expect(openOriginalAgentSessionMock).toHaveBeenCalledTimes(1);
    expect(
      workspaceCache.selectWorkspaceTabForSession,
    ).toHaveBeenLastCalledWith(12, "terminal:-20");
  });

  it("prevents concurrent duplicate requests via openingOriginalSessionSessionIds", async () => {
    const workspaceCache = createFakeWorkspaceCache();
    const pending =
      deferred<Awaited<ReturnType<typeof openOriginalAgentSession>>>();
    openOriginalAgentSessionMock.mockReturnValueOnce(pending.promise);

    const { result } = renderHook(
      () => {
        const { messages, t } = useI18n();
        return useSessionToolTabs({
          projectId: 1,
          messages,
          t,
          workspaceCache,
        });
      },
      {
        wrapper: ({ children }) => (
          <I18nProvider fixedLocale="en">{children}</I18nProvider>
        ),
      },
    );

    const session = makeAgentSession({
      sessionId: 12,
      issueStatus: "completed",
      agentType: "opencode",
      providerSessionId: "ses_1",
    });

    let firstCall!: Promise<void>;
    let secondCall!: Promise<void>;
    await act(async () => {
      firstCall = result.current.openOriginalSessionTab(session);
      secondCall = result.current.openOriginalSessionTab(session);
      await Promise.resolve();
    });

    expect(openOriginalAgentSessionMock).toHaveBeenCalledTimes(1);
    expect(result.current.openingOriginalSessionSessionIds).toEqual([12]);

    await act(async () => {
      pending.resolve({
        terminalSessionId: -21,
        name: "OpenCode",
        workingDir: "/tmp/repo",
        launchCommand: "opencode -s ses_1",
        usedFallbackDir: false,
      });
      await Promise.all([firstCall, secondCall]);
    });

    expect(result.current.openingOriginalSessionSessionIds).toEqual([]);
    expect(
      result.current.terminalPanelStateBySessionId[12]?.terminals[0]?.name,
    ).toBe("OpenCode · Original session");
  });

  it("routes open errors to onCommandError when provided, and falls back to toast.error when omitted", async () => {
    const workspaceCache = createFakeWorkspaceCache();
    const onCommandError = vi.fn();
    const failure = new Error("spawn failed");
    openOriginalAgentSessionMock
      .mockRejectedValueOnce(failure)
      .mockRejectedValueOnce(failure);

    const session = makeAgentSession({
      sessionId: 12,
      issueStatus: "completed",
      agentType: "codex",
      providerSessionId: "thread-1",
    });

    const withHandler = renderHook(
      () => {
        const { messages, t } = useI18n();
        return useSessionToolTabs({
          projectId: 1,
          messages,
          t,
          workspaceCache,
          onCommandError,
        });
      },
      {
        wrapper: ({ children }) => (
          <I18nProvider fixedLocale="zh">{children}</I18nProvider>
        ),
      },
    );

    await act(async () => {
      await withHandler.result.current.openOriginalSessionTab(session);
    });
    expect(onCommandError).toHaveBeenCalledWith(failure);
    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(
      withHandler.result.current.terminalPanelStateBySessionId[12],
    ).toBeUndefined();
    expect(withHandler.result.current.openingOriginalSessionSessionIds).toEqual(
      [],
    );

    const withoutHandler = renderHook(
      () => {
        const { messages, t } = useI18n();
        return useSessionToolTabs({
          projectId: 1,
          messages,
          t,
          workspaceCache,
        });
      },
      {
        wrapper: ({ children }) => (
          <I18nProvider fixedLocale="zh">{children}</I18nProvider>
        ),
      },
    );

    await act(async () => {
      await withoutHandler.result.current.openOriginalSessionTab(session);
    });
    expect(toastErrorMock).toHaveBeenCalledWith("spawn failed");
    expect(
      withoutHandler.result.current.terminalPanelStateBySessionId[12],
    ).toBeUndefined();
  });

  it("allows reopening original session tab after closing via handleCloseWorkspaceTab", async () => {
    const workspaceCache = createFakeWorkspaceCache();
    openOriginalAgentSessionMock
      .mockResolvedValueOnce({
        terminalSessionId: -31,
        name: "Codex",
        workingDir: "/tmp/repo",
        launchCommand: "codex resume t-1",
        usedFallbackDir: false,
      })
      .mockResolvedValueOnce({
        terminalSessionId: -32,
        name: "Codex",
        workingDir: "/tmp/repo",
        launchCommand: "codex resume t-1",
        usedFallbackDir: false,
      });

    const { result } = renderHook(
      () => {
        const { messages, t } = useI18n();
        return useSessionToolTabs({
          projectId: 1,
          messages,
          t,
          workspaceCache,
        });
      },
      {
        wrapper: ({ children }) => (
          <I18nProvider fixedLocale="zh">{children}</I18nProvider>
        ),
      },
    );

    const session = makeAgentSession({
      sessionId: 12,
      issueStatus: "completed",
      agentType: "codex",
      providerSessionId: "t-1",
    });

    await act(async () => {
      await result.current.openOriginalSessionTab(session);
    });
    expect(
      result.current.terminalPanelStateBySessionId[12]?.terminals,
    ).toHaveLength(1);

    await act(async () => {
      result.current.handleCloseWorkspaceTab(12, "terminal:-31");
      await Promise.resolve();
    });
    expect(closeProjectTerminalMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: -31,
    });
    expect(result.current.terminalPanelStateBySessionId[12]).toBeUndefined();
    expect(
      workspaceCache.selectWorkspaceTabForSession,
    ).toHaveBeenLastCalledWith(12, "session");

    await act(async () => {
      await result.current.openOriginalSessionTab(session);
    });
    expect(openOriginalAgentSessionMock).toHaveBeenCalledTimes(2);
    expect(
      result.current.terminalPanelStateBySessionId[12]?.terminals[0]
        ?.terminalSessionId,
    ).toBe(-32);
  });

  it("routes terminal creation, original session open, and terminal close through resolveProjectIdForSession when provided", async () => {
    const workspaceCache = createFakeWorkspaceCache();
    createTemporaryProjectTerminalMock.mockResolvedValueOnce({
      sessionId: -41,
      name: "shell-41",
      workingDir: "/tmp/repo-b",
      launchCommand: "/bin/zsh",
    });
    openOriginalAgentSessionMock.mockResolvedValueOnce({
      terminalSessionId: -42,
      name: "Codex",
      workingDir: "/tmp/repo-b",
      launchCommand: "codex resume t-2",
      usedFallbackDir: false,
    });

    const projectBySession: Record<number, number> = { 99: 202 };
    const { result } = renderHook(
      () => {
        const { messages, t } = useI18n();
        return useSessionToolTabs({
          projectId: 1,
          messages,
          t,
          workspaceCache,
          resolveProjectIdForSession: (sessionId) =>
            projectBySession[sessionId],
        });
      },
      {
        wrapper: ({ children }) => (
          <I18nProvider fixedLocale="zh">{children}</I18nProvider>
        ),
      },
    );

    const session = makeAgentSession({
      sessionId: 99,
      projectId: 202,
      issueStatus: "completed",
      agentType: "codex",
      providerSessionId: "t-2",
    });

    await act(async () => {
      result.current.handleOpenTerminalPanelForSession(99);
      await Promise.resolve();
    });
    expect(createTemporaryProjectTerminalMock).toHaveBeenCalledWith({
      projectId: 202,
      agentSessionId: 99,
    });

    await act(async () => {
      await result.current.openOriginalSessionTab(session);
    });
    expect(openOriginalAgentSessionMock).toHaveBeenCalledWith({
      projectId: 202,
      sessionId: 99,
    });

    await act(async () => {
      result.current.handleCloseWorkspaceTab(99, "terminal:-41");
      await Promise.resolve();
    });
    expect(closeProjectTerminalMock).toHaveBeenCalledWith({
      projectId: 202,
      sessionId: -41,
    });
  });

  it("clearShellTerminalsForSession clears shell tabs, preserves original_session, and switches active terminal tab back to session", async () => {
    const workspaceCache = createFakeWorkspaceCache();
    createTemporaryProjectTerminalMock.mockResolvedValueOnce({
      sessionId: -51,
      name: "shell-51",
      workingDir: "/tmp/repo",
      launchCommand: "/bin/zsh",
    });
    openOriginalAgentSessionMock.mockResolvedValueOnce({
      terminalSessionId: -52,
      name: "Codex",
      workingDir: "/tmp/repo",
      launchCommand: "codex resume t-52",
      usedFallbackDir: false,
    });

    const { result } = renderHook(
      () => {
        const { messages, t } = useI18n();
        return useSessionToolTabs({
          projectId: 1,
          messages,
          t,
          workspaceCache,
        });
      },
      {
        wrapper: ({ children }) => (
          <I18nProvider fixedLocale="zh">{children}</I18nProvider>
        ),
      },
    );

    const session = makeAgentSession({
      sessionId: 12,
      issueStatus: "completed",
      agentType: "codex",
      providerSessionId: "t-52",
    });

    // 先开 shell 终端，当前 activeWorkspaceTab 为 terminal:-51
    await act(async () => {
      result.current.handleOpenTerminalPanelForSession(12);
      await Promise.resolve();
    });
    expect(workspaceCache.getWorkspaceTabState(12).activeWorkspaceTab).toBe(
      "terminal:-51",
    );

    // 清理 shell 终端 -> 从 panel 中移除，activeWorkspaceTab 回退到 session
    act(() => {
      result.current.clearShellTerminalsForSession(12);
    });
    expect(result.current.terminalPanelStateBySessionId[12]).toBeUndefined();
    expect(workspaceCache.getWorkspaceTabState(12).activeWorkspaceTab).toBe(
      "session",
    );

    // 仅存在 original_session 时调用 clearShellTerminalsForSession 保持不变且不切换 tab
    await act(async () => {
      await result.current.openOriginalSessionTab(session);
    });
    expect(workspaceCache.getWorkspaceTabState(12).activeWorkspaceTab).toBe(
      "terminal:-52",
    );
    act(() => {
      result.current.clearShellTerminalsForSession(12);
    });
    expect(
      result.current.terminalPanelStateBySessionId[12]?.terminals,
    ).toHaveLength(1);
    expect(workspaceCache.getWorkspaceTabState(12).activeWorkspaceTab).toBe(
      "terminal:-52",
    );
  });
});
