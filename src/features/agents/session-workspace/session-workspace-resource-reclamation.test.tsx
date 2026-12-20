import { act, render, renderHook, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { SessionWorkspacePane } from "../session-pane/session-workspace-pane";
import type { SessionWorkspaceEntry } from "../session-pane/agents-session-pane";
import { useSingleWindowSessionActions } from "../single-window/use-single-window-session-actions";
import {
  clearSessionToolTabsCacheForTest,
  useSessionToolTabs,
} from "../use-session-tool-tabs";
import { SessionBrowserTab } from "./session-browser-tab";
import { SessionTerminalTab } from "./session-terminal-tab";
import {
  SessionWorkspaceTabs,
  type SessionWorkspaceToolTab,
} from "./session-workspace-tabs";
import type {
  SessionWorkspaceChangeTab,
  SessionWorkspaceFileTab,
} from "./session-workspace-types";
import type { SessionWorkspaceTabState } from "./use-session-workspace-cache";

const spies = vi.hoisted(() => ({
  projectTerminalIsActive: undefined as boolean | undefined,
  agentSessionViewIsActive: undefined as boolean | undefined,
  agentTuiSessionViewIsActive: undefined as boolean | undefined,
  messageStreamIsActive: undefined as boolean | undefined,
  streamSubagentsOverride: [] as unknown,
  toastError: vi.fn(),
  monacoEditorMounts: 0,
  monacoDiffMounts: 0,
}));

vi.mock("../../../shared/toast", () => ({
  toast: {
    error: (...args: unknown[]) => spies.toastError(...args),
    success: vi.fn(),
  },
}));

vi.mock("../../../shared/use-monaco-editor-ready", () => ({
  useMonacoEditorReady: () => true,
}));

vi.mock("@monaco-editor/react", () => ({
  Editor: () => {
    spies.monacoEditorMounts += 1;
    return <div data-testid="probe-monaco-editor" />;
  },
  DiffEditor: () => {
    spies.monacoDiffMounts += 1;
    return <div data-testid="probe-monaco-diff-editor" />;
  },
}));

vi.mock("../../terminals/project-terminal", () => ({
  ProjectTerminal: ({ isActive }: { isActive?: boolean }) => {
    spies.projectTerminalIsActive = isActive;
    return (
      <div
        data-is-active={String(isActive)}
        data-testid="probe-project-terminal"
      />
    );
  },
}));

vi.mock("../message-stream/use-agent-message-stream", () => ({
  useAgentMessageStream: (opts: { isActive?: boolean }) => {
    spies.messageStreamIsActive = opts.isActive;
    return {
      state: {
        entries: [],
        turnStatus: "idle",
        usage: null,
        pendingPermissions: [],
        mode: null,
        model: null,
        effort: null,
        lastSeq: null,
        lastError: null,
        turnInterrupted: false,
        interruptedStopReason: null,
        subagentInterrupted: false,
        subagents: spies.streamSubagentsOverride,
        isInitialized: true,
        expandedEntryIds: [],
        entryLoadErrors: {},
        unclaimedUserEchoId: null,
      },
      dispatch: vi.fn(),
    };
  },
}));

vi.mock("../message-stream/use-expand-timeline-entry", () => ({
  useExpandTimelineEntry: () => vi.fn(),
}));

vi.mock("../session-pane/agent-session-view", () => ({
  AgentSessionView: ({ isActive }: { isActive?: boolean }) => {
    spies.agentSessionViewIsActive = isActive;
    return <div data-testid="probe-agent-session-view" />;
  },
}));

vi.mock("../session-pane/agent-tui-session-view", () => ({
  AgentTuiSessionView: ({ isActive }: { isActive?: boolean }) => {
    spies.agentTuiSessionViewIsActive = isActive;
    return <div data-testid="probe-agent-tui-session-view" />;
  },
}));

vi.mock("../session-pane/agent-tui-archive-markdown-view", () => ({
  AgentTuiArchiveMarkdownView: () => <div data-testid="probe-tui-archive" />,
}));

vi.mock("../agent-visuals", () => ({
  formatAgentTypeLabel: (agentType: string) => agentType,
  getAgentLogoSrc: (agentType: string) => `/logos/${agentType}.svg`,
}));

vi.mock("../use-standalone-session-delete", () => ({
  useStandaloneSessionDelete: () => ({
    isDeletingSession: false,
    deleteTargetSession: null,
    setDeleteTargetSession: vi.fn(),
    handleDeleteSession: vi.fn(),
    executeDeleteSession: vi.fn(),
  }),
}));

function makeFileTab(): SessionWorkspaceFileTab {
  return {
    fileName: "a.ts",
    filePath: "src/a.ts",
    content: {
      filePath: "src/a.ts",
      language: "typescript",
      content: "export const a = 1;\n",
      modifiedAt: 1,
      sizeBytes: 20,
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      previewBytesBase64: "",
    },
    isLoading: false,
    errorMessage: null,
  };
}

function makeChangeTab(): SessionWorkspaceChangeTab {
  return {
    mode: "file",
    fileName: "b.ts",
    filePath: "src/b.ts",
    commitHash: null,
    isLoading: false,
    errorMessage: null,
    change: {
      filePath: "src/b.ts",
      oldPath: null,
      fileName: "b.ts",
      kind: "modified",
      status: "M",
      additions: 1,
      deletions: 0,
      isBinary: false,
      contentHash: "h",
      metadataSignature: "s",
    },
    diff: {
      filePath: "src/b.ts",
      oldPath: null,
      kind: "modified",
      language: "typescript",
      originalContent: "old",
      modifiedContent: "new",
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      originalPreviewBytesBase64: "",
      modifiedPreviewBytesBase64: "",
    },
  };
}

describe("会话工作区与终端资源收敛（H1–H3）", () => {
  beforeEach(() => {
    spies.projectTerminalIsActive = undefined;
    spies.agentSessionViewIsActive = undefined;
    spies.agentTuiSessionViewIsActive = undefined;
    spies.messageStreamIsActive = undefined;
    spies.streamSubagentsOverride = [];
    spies.toastError.mockReset();
    spies.monacoEditorMounts = 0;
    spies.monacoDiffMounts = 0;
    clearSessionToolTabsCacheForTest();
  });

  it("H1: 连续访问 12 条空闲 running 会话时，实例池收敛至 <= 5", () => {
    const sessions = Array.from({ length: 12 }, (_, idx) =>
      makeAgentSession({
        sessionId: idx + 1,
        projectId: 1,
        status: "running",
        isTurnRunning: false,
      }),
    );
    const sessionsById = new Map(sessions.map((s) => [s.sessionId, s]));
    const emptyTabState: SessionWorkspaceTabState = {
      activeWorkspaceTab: "session",
      fileTab: null,
      changeTab: null,
      openSubagentIds: [],
    };
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );

    const { result, rerender } = renderHook(
      ({ selectedIndex }: { selectedIndex: number }) =>
        useSingleWindowSessionActions({
          sessionsById,
          selectedSession: sessions[selectedIndex] ?? null,
          setAllSessions: vi.fn(),
          refreshSessions: vi.fn().mockResolvedValue([]),
          onSelectSession: vi.fn(),
          setIsTransitionMenuOpen: vi.fn(),
          showCommandErrorAlert: vi.fn(),
          messages: {} as never,
          workspaceCacheVersion: 0,
          getWorkspaceTabState: () => emptyTabState,
          terminalPanelStateBySessionId: {},
          browserTabsBySessionId: {},
          clearToolTabsForSession: vi.fn(),
          clearSubagentsForSession: vi.fn(),
        }),
      { initialProps: { selectedIndex: 0 }, wrapper },
    );

    for (let i = 1; i < sessions.length; i += 1) {
      rerender({ selectedIndex: i });
    }

    expect(result.current.cachedSessionIds.length).toBeLessThanOrEqual(5);
    expect(result.current.cachedSessionIds).toContain(12);
  });

  it("H2: 后台会话（isHostVisible=false）卸载 Monaco 与 iframe，并保留浏览器 Tab 上限 5", async () => {
    const toolTabs: SessionWorkspaceToolTab[] = [
      {
        id: "browser:1",
        kind: "browser",
        label: "Browser",
        content: <SessionBrowserTab initialUrl="https://example.com" />,
      },
    ];

    const renderTabs = (isHostVisible: boolean) => (
      <I18nProvider fixedLocale="zh">
        <SessionWorkspaceTabs
          activeTab="file"
          changeTab={makeChangeTab()}
          fileTab={makeFileTab()}
          isHostVisible={isHostVisible}
          projectId={1}
          sessionAgentType="codex"
          sessionContent={<div />}
          sessionId={1}
          toolTabs={toolTabs}
          onCloseTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>
    );

    const { rerender, container } = render(renderTabs(true));
    expect(
      await screen.findByTestId("probe-monaco-editor"),
    ).toBeInTheDocument();
    expect(
      await screen.findByTestId("probe-monaco-diff-editor"),
    ).toBeInTheDocument();
    expect(container.querySelector("iframe")).not.toBeNull();

    rerender(renderTabs(false));

    expect(screen.queryByTestId("probe-monaco-editor")).toBeNull();
    expect(screen.queryByTestId("probe-monaco-diff-editor")).toBeNull();
    expect(container.querySelector("iframe")).toBeNull();

    const workspaceCacheMock = {
      getWorkspaceTabState: () => ({
        activeWorkspaceTab: "session" as const,
        fileTab: null,
        changeTab: null,
        openSubagentIds: [],
      }),
      selectWorkspaceTabForSession: vi.fn(),
      closeWorkspaceTabForSession: vi.fn(),
    };
    const { result } = renderHook(() =>
      useSessionToolTabs({
        projectId: 1,
        messages: {
          agentsFeature: { sessionTerminalLimit: "limit" },
        } as never,
        t: ((key: string) => key) as never,
        workspaceCache: workspaceCacheMock as never,
      }),
    );

    act(() => {
      for (let i = 0; i < 6; i += 1) {
        result.current.handleCreateBrowserTabForSession(7);
      }
    });

    expect(result.current.browserTabsBySessionId[7]).toHaveLength(5);
    expect(spies.toastError).toHaveBeenCalledTimes(1);

    // 关闭一个浏览器 Tab 后可再次创建；关闭无 browser Tab 的会话不抛错。
    act(() => {
      result.current.handleCloseWorkspaceTab(999, "browser:1");
    });
    expect(result.current.browserTabsBySessionId[999]).toBeUndefined();

    act(() => {
      result.current.handleCloseWorkspaceTab(7, "browser:1");
    });
    expect(result.current.browserTabsBySessionId[7]).toHaveLength(4);
    act(() => {
      result.current.handleCreateBrowserTabForSession(7);
    });
    expect(result.current.browserTabsBySessionId[7]).toHaveLength(5);

    // 关闭某会话唯一的浏览器 Tab 时清除该会话键。
    act(() => {
      result.current.handleCreateBrowserTabForSession(8);
    });
    const soleBrowserTab = result.current.browserTabsBySessionId[8]?.[0];
    expect(soleBrowserTab).toBeDefined();
    act(() => {
      result.current.handleCloseWorkspaceTab(
        8,
        `browser:${soleBrowserTab!.id}`,
      );
    });
    expect(result.current.browserTabsBySessionId[8]).toBeUndefined();

    act(() => {
      result.current.clearToolTabsForSession(7);
    });
    expect(result.current.browserTabsBySessionId[7]).toBeUndefined();
  });

  it("H1: useSingleWindowSessionActions 仅对 status=running 且 isTurnRunning=true 免疫软淘汰", () => {
    const activeTurnSessions = Array.from({ length: 6 }, (_, idx) =>
      makeAgentSession({
        sessionId: 20 + idx,
        projectId: 1,
        status: "running",
        isTurnRunning: true,
      }),
    );
    const sessionsById = new Map(
      activeTurnSessions.map((s) => [s.sessionId, s]),
    );
    const emptyTabState: SessionWorkspaceTabState = {
      activeWorkspaceTab: "session",
      fileTab: null,
      changeTab: null,
      openSubagentIds: [],
    };
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );

    const { result, rerender } = renderHook(
      ({ selectedIndex }: { selectedIndex: number }) =>
        useSingleWindowSessionActions({
          sessionsById,
          selectedSession: activeTurnSessions[selectedIndex] ?? null,
          setAllSessions: vi.fn(),
          refreshSessions: vi.fn().mockResolvedValue([]),
          onSelectSession: vi.fn(),
          setIsTransitionMenuOpen: vi.fn(),
          showCommandErrorAlert: vi.fn(),
          messages: {} as never,
          workspaceCacheVersion: 0,
          getWorkspaceTabState: () => emptyTabState,
          terminalPanelStateBySessionId: {},
          browserTabsBySessionId: {},
          clearToolTabsForSession: vi.fn(),
          clearSubagentsForSession: vi.fn(),
        }),
      { initialProps: { selectedIndex: 0 }, wrapper },
    );

    for (let i = 1; i < activeTurnSessions.length; i += 1) {
      rerender({ selectedIndex: i });
    }
    // 6 条活跃 Turn 会话全部保留（在硬上限 8 内）
    expect(result.current.cachedSessionIds).toHaveLength(6);
  });

  it("H3: SessionTerminalTab 将可见性透传给 ProjectTerminal，且非 session Tab 与 subagent Tab 正确控制 isActive", async () => {
    const terminalToolTabs: SessionWorkspaceToolTab[] = [
      {
        id: "terminal:99",
        kind: "terminal",
        label: "Terminal",
        content: <SessionTerminalTab projectId={1} sessionId={99} />,
      },
    ];
    const renderTerminalTabs = (
      activeTab: "terminal:99" | "file",
      isHostVisible: boolean,
    ) => (
      <I18nProvider fixedLocale="zh">
        <SessionWorkspaceTabs
          activeTab={activeTab}
          changeTab={null}
          fileTab={makeFileTab()}
          isHostVisible={isHostVisible}
          projectId={1}
          sessionAgentType="codex"
          sessionContent={<div />}
          sessionId={1}
          toolTabs={terminalToolTabs}
          onCloseTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>
    );
    const { rerender: rerenderTerminalTabs } = render(
      renderTerminalTabs("terminal:99", true),
    );
    expect(spies.projectTerminalIsActive).toBe(true);

    rerenderTerminalTabs(renderTerminalTabs("file", true));
    expect(spies.projectTerminalIsActive).toBe(false);

    rerenderTerminalTabs(renderTerminalTabs("terminal:99", false));
    expect(spies.projectTerminalIsActive).toBe(false);

    spies.streamSubagentsOverride = undefined as never;
    const jsonWorkspace: SessionWorkspaceEntry = {
      sessionId: 11,
      projectId: 1,
      agentType: "codex",
      sessionStatus: "running",
      issueStatus: "running",
      isTurnRunning: false,
      displayMode: "json",
      logPath: "/tmp/runtime.log",
      runtimeLogPath: "/tmp/runtime.log",
      activeWorkspaceTab: "file",
      changeTab: null,
      fileTab: makeFileTab(),
      toolTabs: [],
      workspacePath: "/tmp/wt",
    };

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SessionWorkspacePane
          isCurrent
          projectId={1}
          workspace={jsonWorkspace}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(spies.agentSessionViewIsActive).toBe(false);
    expect(spies.messageStreamIsActive).toBe(false);

    // 切到 subagent Tab 时，消息流保持激活而主会话视图处于非激活态。
    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionWorkspacePane
          isCurrent
          projectId={1}
          workspace={{
            ...jsonWorkspace,
            activeWorkspaceTab: "subagent:sub-1",
            openSubagentIds: ["sub-1"],
          }}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(spies.agentSessionViewIsActive).toBe(false);
    expect(spies.messageStreamIsActive).toBe(true);

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionWorkspacePane
          isCurrent={false}
          projectId={1}
          workspace={{
            ...jsonWorkspace,
            activeWorkspaceTab: "subagent:sub-1",
            openSubagentIds: ["sub-1"],
          }}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(spies.agentSessionViewIsActive).toBe(false);
    expect(spies.messageStreamIsActive).toBe(false);

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionWorkspacePane
          isCurrent
          projectId={1}
          workspace={{ ...jsonWorkspace, displayMode: "tui", sessionId: 12 }}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );

    await screen.findByTestId("probe-agent-tui-session-view");
    expect(spies.agentTuiSessionViewIsActive).toBe(false);
  });
});
