import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createElement, useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider, useAppPreferences } from "../../../shared/i18n/i18n";
import type { ContentFontSize } from "../../../shared/i18n/i18n-constants";
import {
  DiffViewer,
  type WorkspaceDiffTab,
} from "../../../shared/workspace/diff-viewer";
import type { MultiDiffViewState } from "../../../shared/workspace/multi-diff-types";
import type { AgentStreamEventEnvelope } from "../agent-stream-types";
import { AgentComposer } from "../composer/agent-composer";
import { clearComposerDraftCacheForTest } from "../composer/use-agent-composer";
import { createInitialState } from "../message-stream/message-stream-reducer";
import type { MessageStreamState } from "../message-stream/message-stream-types";
import { clearAgentMessageStreamCacheForTest } from "../message-stream/use-agent-message-stream";
import { SessionChangeDiff } from "../session-workspace/session-change-diff";
import { SessionFileViewer } from "../session-workspace/session-file-viewer";
import {
  ChangeDiffTabPane,
  FileViewerTabPane,
} from "../session-workspace/session-workspace-tab-panes";
import {
  SessionWorkspaceTabs,
  type SessionWorkspaceMemberTab,
  type SessionWorkspaceSubagentTab,
  type SessionWorkspaceToolTab,
} from "../session-workspace/session-workspace-tabs";
import type {
  SessionWorkspaceChangeTab,
  SessionWorkspaceFileTab,
  SessionWorkspaceSingleFileChangeTab,
} from "../session-workspace/session-workspace-types";
import { AgentSessionView } from "./agent-session-view";
import {
  SessionWorkspacePane,
  type SessionWorkspaceEntry,
} from "./session-workspace-pane";

const spies = vi.hoisted(() => ({
  editorRenderCount: 0,
  editorOptionsHistory: [] as Array<Record<string, unknown> | undefined>,
  diffEditorRenderCount: 0,
  diffOptionsHistory: [] as Array<Record<string, unknown> | undefined>,
  unifiedShellRenderCount: 0,
  streamViewStateProps: [] as MessageStreamState[],
  tabsReceivedProps: [] as Array<Record<string, unknown>>,
  getAgentLogoSrcCalls: 0,
  streamListeners: [] as Array<(envelope: AgentStreamEventEnvelope) => void>,
  sendAgentMessage: vi.fn(async () => undefined),
  readAgentTimeline: vi.fn(async () => ({
    items: [],
    effort: null,
    model: null,
    windowEndOffset: 0,
    pendingPermissions: [],
  })),
}));

vi.mock("../../../shared/use-monaco-editor-ready", () => ({
  useMonacoEditorReady: () => true,
}));

vi.mock("@monaco-editor/react", () => ({
  Editor: ({ options }: { options?: Record<string, unknown> }) => {
    spies.editorRenderCount += 1;
    spies.editorOptionsHistory.push(options);
    return <div data-testid="mock-monaco-editor" />;
  },
  DiffEditor: ({ options }: { options?: Record<string, unknown> }) => {
    spies.diffEditorRenderCount += 1;
    spies.diffOptionsHistory.push(options);
    return <div data-testid="mock-monaco-diff-editor" />;
  },
}));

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

vi.mock("../../../shared/paths/use-home-path", () => ({
  useHomePath: () => "/Users/test",
}));

vi.mock("../agent-visuals", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent-visuals")>();
  return {
    ...actual,
    getAgentLogoSrc: (
      agentType: Parameters<typeof actual.getAgentLogoSrc>[0],
    ) => {
      spies.getAgentLogoSrcCalls += 1;
      return actual.getAgentLogoSrc(agentType);
    },
  };
});

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    readAgentTimeline: spies.readAgentTimeline,
    resumeAgentSession: vi.fn(async () => undefined),
    sendAgentMessage: spies.sendAgentMessage,
    cancelAgentTurn: vi.fn(async () => undefined),
    setAgentModel: vi.fn(async () => undefined),
    saveAgentAttachment: vi.fn(),
    readAgentSessionTerminal: vi.fn(async () => ""),
    switchAgentSessionDisplayMode: vi.fn(),
  };
});

vi.mock("../session-create/standalone-session-commands", () => ({
  listVisibleEnabledAgentProfiles: vi.fn(async () => []),
}));

vi.mock("../composer/use-agent-models", () => ({
  SAFE_DEFAULT_CAPABILITIES: {
    modelTypeLabel: "Codex",
    canShowModel: false,
    supportsModelSwitching: false,
    supportsReasoningEffort: false,
    supportsModes: false,
    supportsTuiResume: false,
  },
  useAgentModels: () => ({
    capabilities: {
      modelTypeLabel: "Codex",
      canShowModel: false,
      supportsModelSwitching: false,
      supportsReasoningEffort: false,
      supportsModes: false,
      supportsTuiResume: false,
    },
    models: [],
    selectedModelId: null,
    isLoading: false,
    error: null,
    isReadOnly: false,
    selectModel: vi.fn(),
    refreshModels: vi.fn(),
  }),
}));

vi.mock("../composer/use-agent-slash-commands", () => ({
  useAgentSlashCommands: () => ({
    commands: [],
    isLoading: false,
  }),
}));

vi.mock("../composer/unified-composer-shell", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../composer/unified-composer-shell")>();
  const RealShell = actual.UnifiedComposerShell;
  return {
    ...actual,
    UnifiedComposerShell: (props: Parameters<typeof RealShell>[0]) => {
      spies.unifiedShellRenderCount += 1;
      return createElement(RealShell, props);
    },
  };
});

vi.mock("../message-stream/agent-message-stream", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../message-stream/agent-message-stream")
    >();
  const RealView = actual.AgentMessageStreamView;
  return {
    ...actual,
    AgentMessageStreamView: (props: Parameters<typeof RealView>[0]) => {
      spies.streamViewStateProps.push(props.state);
      return createElement(RealView, props);
    },
  };
});

vi.mock("../message-stream/agent-stream-events", () => ({
  AGENT_SESSION_STREAM_EVENT: "agent-session-stream-event",
  subscribeAgentSessionStream: vi.fn(
    async (handler: (envelope: AgentStreamEventEnvelope) => void) => {
      spies.streamListeners.push(handler);
      return () => {
        spies.streamListeners = spies.streamListeners.filter(
          (item) => item !== handler,
        );
      };
    },
  ),
}));

vi.mock(
  "../session-workspace/session-workspace-tabs",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../session-workspace/session-workspace-tabs")
      >();
    const RealSessionWorkspaceTabs = actual.SessionWorkspaceTabs;
    return {
      ...actual,
      SessionWorkspaceTabs: (
        props: Parameters<typeof RealSessionWorkspaceTabs>[0],
      ) => {
        spies.tabsReceivedProps.push(
          props as unknown as Record<string, unknown>,
        );
        return createElement(RealSessionWorkspaceTabs, props);
      },
    };
  },
);

function makeFileTab(filePath = "src/example.ts"): SessionWorkspaceFileTab {
  return {
    fileName: filePath.split("/").pop() ?? filePath,
    filePath,
    content: {
      filePath,
      language: "typescript",
      content: "export const ok = true;\n",
      modifiedAt: null,
      sizeBytes: 24,
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      previewBytesBase64: "",
    },
    isLoading: false,
    errorMessage: null,
  };
}

function makeMarkdownChangeTab(
  filePath = "README.md",
): SessionWorkspaceChangeTab & { mode: "file" } {
  return {
    mode: "file",
    fileName: filePath,
    filePath,
    commitHash: null,
    isLoading: false,
    errorMessage: null,
    diff: {
      filePath,
      oldPath: null,
      kind: "modified",
      language: "markdown",
      originalContent: "# old",
      modifiedContent: "# new",
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      originalPreviewBytesBase64: "",
      modifiedPreviewBytesBase64: "",
    },
    change: {
      filePath,
      oldPath: null,
      fileName: filePath,
      kind: "modified",
      status: "M",
      additions: 1,
      deletions: 1,
      isBinary: false,
      contentHash: "h1",
      metadataSignature: "m1",
    },
  };
}

function makeWorkspaceDiffTab(filePath = "src/diff.ts"): WorkspaceDiffTab {
  return {
    fileName: filePath,
    filePath,
    isLoading: false,
    errorMessage: null,
    diff: {
      filePath,
      oldPath: null,
      kind: "modified",
      language: "typescript",
      originalContent: "const a = 1;",
      modifiedContent: "const a = 2;",
      isBinary: false,
      isTooLarge: false,
      previewKind: null,
      originalPreviewBytesBase64: "",
      modifiedPreviewBytesBase64: "",
    },
  };
}

function FontSizeControl({ nextSize }: { nextSize: ContentFontSize }) {
  const { setContentFontSize } = useAppPreferences();
  return (
    <button
      data-testid="set-font-size"
      type="button"
      onClick={() => setContentFontSize(nextSize)}
    />
  );
}

describe("A1/A2/A3 流式渲染隔离", () => {
  beforeEach(() => {
    window.localStorage.clear();
    clearAgentMessageStreamCacheForTest();
    clearComposerDraftCacheForTest();
    spies.editorRenderCount = 0;
    spies.editorOptionsHistory = [];
    spies.diffEditorRenderCount = 0;
    spies.diffOptionsHistory = [];
    spies.unifiedShellRenderCount = 0;
    spies.streamViewStateProps = [];
    spies.tabsReceivedProps = [];
    spies.getAgentLogoSrcCalls = 0;
    spies.streamListeners = [];
    spies.sendAgentMessage.mockClear();
    spies.readAgentTimeline.mockClear();
  });

  describe("A1: 编辑器 / Diff / Composer memo 化与 Monaco options 稳定", () => {
    it("SessionFileViewer 在同 props 父重渲染时零重渲染，仅 fontSize 变更时重建 Editor options", () => {
      const tab = makeFileTab();
      function Host({
        tick,
        workspacePath,
      }: {
        tick: number;
        workspacePath: string | null;
      }) {
        return (
          <I18nProvider fixedLocale="zh">
            <span data-tick={tick} />
            <FontSizeControl nextSize={16} />
            <SessionFileViewer
              projectId={1}
              sessionId={10}
              tab={tab}
              workspacePath={workspacePath}
            />
          </I18nProvider>
        );
      }

      const { rerender } = render(<Host tick={0} workspacePath={null} />);
      expect(spies.editorRenderCount).toBe(1);
      expect(spies.editorOptionsHistory).toHaveLength(1);
      const initialOptions = spies.editorOptionsHistory[0];

      // 父组件重渲染且 props 未变 -> SessionFileViewer 零重渲染
      rerender(<Host tick={1} workspacePath={null} />);
      expect(spies.editorRenderCount).toBe(1);

      // 仅 workspacePath 变更（contentFontSize 未变）-> 重渲染但 options 引用 === 上次
      rerender(<Host tick={2} workspacePath="/tmp/wt" />);
      expect(spies.editorRenderCount).toBe(2);
      expect(spies.editorOptionsHistory[1]).toBe(initialOptions);

      // contentFontSize 变更 -> 返回新 options 且 fontSize 更新
      fireEvent.click(screen.getByTestId("set-font-size"));
      expect(spies.editorRenderCount).toBe(3);
      expect(spies.editorOptionsHistory[2]).not.toBe(initialOptions);
      expect(spies.editorOptionsHistory[2]).toMatchObject({ fontSize: 16 });
    });

    it("SessionChangeDiff 在同 props 父重渲染时零重渲染，仅 tab 变更时更新", () => {
      const tab1 = makeMarkdownChangeTab("README.md");
      const tab2 = makeMarkdownChangeTab("CHANGELOG.md");
      function Host({
        tick,
        tab,
      }: {
        tick: number;
        tab: ReturnType<typeof makeMarkdownChangeTab>;
      }) {
        return (
          <I18nProvider fixedLocale="zh">
            <span data-tick={tick} />
            <SessionChangeDiff projectId={1} sessionId={10} tab={tab} />
          </I18nProvider>
        );
      }

      const { rerender } = render(<Host tick={0} tab={tab1} />);
      expect(spies.diffEditorRenderCount).toBe(1);

      // markdown tab 在 SessionChangeDiff 内每次会构造新 statusActions JSX；
      // 若 SessionChangeDiff 未包 memo，父重渲染会穿透到 DiffViewer -> DiffEditor。
      rerender(<Host tick={1} tab={tab1} />);
      expect(spies.diffEditorRenderCount).toBe(1);

      rerender(<Host tick={2} tab={tab2} />);
      expect(spies.diffEditorRenderCount).toBe(2);
    });

    it("DiffViewer 在同 props 时零重渲染，options 仅随 contentFontSize 或 heightMode 重建", () => {
      const tab = makeWorkspaceDiffTab();
      function Host({
        tick,
        showStatusBar,
        heightMode,
      }: {
        tick: number;
        showStatusBar: boolean;
        heightMode: "fill" | "content";
      }) {
        return (
          <I18nProvider fixedLocale="zh">
            <span data-tick={tick} />
            <FontSizeControl nextSize={18} />
            <DiffViewer
              heightMode={heightMode}
              showStatusBar={showStatusBar}
              tab={tab}
            />
          </I18nProvider>
        );
      }

      const { rerender } = render(
        <Host heightMode="fill" showStatusBar={true} tick={0} />,
      );
      expect(spies.diffEditorRenderCount).toBe(1);
      const initialOptions = spies.diffOptionsHistory[0];

      // 同 props 父重渲染 -> 零重渲染
      rerender(<Host heightMode="fill" showStatusBar={true} tick={1} />);
      expect(spies.diffEditorRenderCount).toBe(1);

      // showStatusBar 变更但 contentFontSize / heightMode 不变 -> options 引用 === 上次
      rerender(<Host heightMode="fill" showStatusBar={false} tick={2} />);
      expect(spies.diffEditorRenderCount).toBe(2);
      expect(spies.diffOptionsHistory[1]).toBe(initialOptions);

      // heightMode 变更 -> 新 options 引用且包含 content 模式滚动条配置
      rerender(<Host heightMode="content" showStatusBar={false} tick={3} />);
      expect(spies.diffEditorRenderCount).toBe(3);
      expect(spies.diffOptionsHistory[2]).not.toBe(initialOptions);
      expect(spies.diffOptionsHistory[2]).toMatchObject({
        overviewRulerLanes: 0,
        scrollbar: { vertical: "hidden", handleMouseWheel: false },
      });

      // contentFontSize 变更 -> 新 options 引用且 fontSize 更新
      const beforeFontSizeOptions = spies.diffOptionsHistory[2];
      fireEvent.click(screen.getByTestId("set-font-size"));
      expect(spies.diffEditorRenderCount).toBe(4);
      expect(spies.diffOptionsHistory[3]).not.toBe(beforeFontSizeOptions);
      expect(spies.diffOptionsHistory[3]).toMatchObject({ fontSize: 18 });
    });

    it("AgentComposer 在同 props 父重渲染时零重渲染，turnStatus 变化时立即更新", () => {
      function Host({
        tick,
        turnStatus,
      }: {
        tick: number;
        turnStatus: "idle" | "running";
      }) {
        return (
          <I18nProvider fixedLocale="zh">
            <span data-tick={tick} />
            <AgentComposer
              projectId={1}
              sessionId={20}
              turnStatus={turnStatus}
              usage={null}
            />
          </I18nProvider>
        );
      }

      const { rerender } = render(<Host tick={0} turnStatus="idle" />);
      expect(spies.unifiedShellRenderCount).toBe(1);

      rerender(<Host tick={1} turnStatus="idle" />);
      expect(spies.unifiedShellRenderCount).toBe(1);

      rerender(<Host tick={2} turnStatus="running" />);
      expect(spies.unifiedShellRenderCount).toBe(2);
    });
  });

  describe("A2: SessionWorkspaceTabs 槽位隔离与 JsonSessionWorkspaceHost 稳定回调", () => {
    it("sessionContent 连续流式替换时隐藏兄弟保活槽位零重渲染且不卸载，切 Tab 后正常显隐", async () => {
      let toolRenders = 0;
      let toolUnmounts = 0;
      let memberRenders = 0;
      let memberUnmounts = 0;
      let subagentRenders = 0;
      let subagentUnmounts = 0;

      function Probe({
        testId,
        onRender,
        onUnmount,
      }: {
        testId: string;
        onRender: () => void;
        onUnmount: () => void;
      }) {
        onRender();
        useEffect(() => onUnmount, [onUnmount]);
        return <div data-testid={testId} />;
      }

      const toolTabs: SessionWorkspaceToolTab[] = [
        {
          id: "terminal:1",
          kind: "terminal",
          label: "Terminal",
          content: (
            <Probe
              testId="tool-probe"
              onRender={() => {
                toolRenders += 1;
              }}
              onUnmount={() => {
                toolUnmounts += 1;
              }}
            />
          ),
        },
      ];
      const memberTabs: SessionWorkspaceMemberTab[] = [
        {
          id: "member:2",
          sessionId: 2,
          label: "Coder",
          status: "running",
          content: (
            <Probe
              testId="member-probe"
              onRender={() => {
                memberRenders += 1;
              }}
              onUnmount={() => {
                memberUnmounts += 1;
              }}
            />
          ),
        },
      ];
      const subagentTabs: SessionWorkspaceSubagentTab[] = [
        {
          id: "subagent:sub-1",
          subagentId: "sub-1",
          label: "Sub 1",
          isRunning: true,
          status: "running",
          content: (
            <Probe
              testId="subagent-probe"
              onRender={() => {
                subagentRenders += 1;
              }}
              onUnmount={() => {
                subagentUnmounts += 1;
              }}
            />
          ),
        },
      ];
      const fileTab = makeFileTab("src/kept.ts");
      const changeTab = makeMarkdownChangeTab("kept.md");
      const onCloseTab = vi.fn();
      const onCreateBrowserTab = vi.fn();
      const onCreateTerminalTab = vi.fn();
      const onSelectTab = vi.fn();
      const initialSessionNode = <div data-testid="stream-frame">frame-0</div>;

      const renderTabs = (
        activeTab: "session" | "file" | "changes" | "terminal:1" | "member:2",
        sessionContent: React.ReactNode,
        nextFileTab = fileTab,
      ) => (
        <I18nProvider fixedLocale="zh">
          <SessionWorkspaceTabs
            activeTab={activeTab}
            changeTab={changeTab}
            fileTab={nextFileTab}
            memberTabs={memberTabs}
            projectId={1}
            sessionAgentType="codex"
            sessionContent={sessionContent}
            sessionId={30}
            subagentTabs={subagentTabs}
            toolTabs={toolTabs}
            workspacePath="/tmp/wt"
            onCloseTab={onCloseTab}
            onCreateBrowserTab={onCreateBrowserTab}
            onCreateTerminalTab={onCreateTerminalTab}
            onSelectTab={onSelectTab}
          />
        </I18nProvider>
      );

      const { rerender } = render(renderTabs("session", initialSessionNode));

      await screen.findByTestId("mock-monaco-editor");
      await screen.findByTestId("mock-monaco-diff-editor");

      const sessionPaneInitial = screen
        .getByTestId("stream-frame")
        .closest(".session-workspace-tabs__pane");
      const filePaneInitial = screen
        .getByTestId("mock-monaco-editor")
        .closest(".session-workspace-tabs__pane");
      const changesPaneInitial = screen
        .getByTestId("mock-monaco-diff-editor")
        .closest(".session-workspace-tabs__pane");
      const toolPaneInitial = screen
        .getByTestId("tool-probe")
        .closest(".session-workspace-tabs__pane");
      const memberPaneInitial = screen
        .getByTestId("member-probe")
        .closest(".session-workspace-tabs__pane");

      expect(sessionPaneInitial).not.toHaveAttribute("hidden");
      expect(filePaneInitial).toHaveAttribute("hidden");
      expect(changesPaneInitial).toHaveAttribute("hidden");
      expect(toolPaneInitial).toHaveAttribute("hidden");
      expect(memberPaneInitial).toHaveAttribute("hidden");

      expect(toolRenders).toBe(1);
      expect(memberRenders).toBe(1);
      expect(subagentRenders).toBe(1);
      expect(spies.editorRenderCount).toBe(1);
      expect(spies.diffEditorRenderCount).toBe(1);
      const logoCallsAfterMount = spies.getAgentLogoSrcCalls;

      // 全部 props（含 sessionContent 引用）未变时，SessionWorkspaceTabs 自身 memo 跳过重渲染
      rerender(renderTabs("session", initialSessionNode));
      expect(spies.getAgentLogoSrcCalls).toBe(logoCallsAfterMount);

      // 连续 5 次流式替换 sessionContent，隐藏保活兄弟槽位零重渲染、零卸载
      for (let frame = 1; frame <= 5; frame += 1) {
        rerender(
          renderTabs(
            "session",
            <div data-testid="stream-frame">frame-{frame}</div>,
          ),
        );
      }

      expect(spies.getAgentLogoSrcCalls).toBe(logoCallsAfterMount + 5);
      expect(toolRenders).toBe(1);
      expect(memberRenders).toBe(1);
      expect(subagentRenders).toBe(1);
      expect(spies.editorRenderCount).toBe(1);
      expect(spies.diffEditorRenderCount).toBe(1);
      expect(toolUnmounts).toBe(0);
      expect(memberUnmounts).toBe(0);
      expect(subagentUnmounts).toBe(0);

      // 切换到 file Tab，目标槽位正常显示，session 槽位保活隐藏不卸载
      const frame5Node = <div data-testid="stream-frame">frame-5</div>;
      rerender(renderTabs("file", frame5Node));
      expect(filePaneInitial).not.toHaveAttribute("hidden");
      expect(sessionPaneInitial).toHaveAttribute("hidden");
      expect(
        screen
          .getByTestId("stream-frame")
          .closest(".session-workspace-tabs__pane"),
      ).toBe(sessionPaneInitial);
      expect(toolRenders).toBe(1);
      expect(memberRenders).toBe(1);

      // 切换到 changes / tool / member Tab 均正常显隐
      rerender(renderTabs("changes", frame5Node));
      expect(changesPaneInitial).not.toHaveAttribute("hidden");
      expect(filePaneInitial).toHaveAttribute("hidden");

      rerender(renderTabs("terminal:1", frame5Node));
      expect(toolPaneInitial).not.toHaveAttribute("hidden");
      expect(toolRenders).toBe(1);

      rerender(renderTabs("member:2", frame5Node));
      expect(memberPaneInitial).not.toHaveAttribute("hidden");
      expect(memberRenders).toBe(1);

      // fileTab 真实变更时目标查看器更新
      rerender(renderTabs("file", frame5Node, makeFileTab("src/next.ts")));
      expect(spies.editorRenderCount).toBe(2);
    });

    it("JsonSessionWorkspaceHost 在流式事件帧期间保持回调引用与 EMPTY_SUBAGENT_TABS 稳定", async () => {
      const workspace: SessionWorkspaceEntry = {
        sessionId: 40,
        agentType: "codex",
        sessionStatus: "running",
        issueStatus: "running",
        isTurnRunning: true,
        displayMode: "json",
        logPath: "/tmp/runtime.log",
        runtimeLogPath: "/tmp/runtime.log",
        activeWorkspaceTab: "session",
        changeTab: null,
        fileTab: null,
        openSubagentIds: [],
        toolTabs: [],
        workspacePath: "/tmp/wt",
      };

      const onCloseWorkspaceTab = vi.fn();
      const onCreateBrowserTab = vi.fn();
      const onCreateTerminalTab = vi.fn();
      const onOpenFilePath = vi.fn();
      const onSelectWorkspaceTab = vi.fn();
      const onAcknowledgeSessionAttention = vi.fn();

      const { rerender } = render(
        <I18nProvider fixedLocale="zh">
          <SessionWorkspacePane
            isCurrent={true}
            projectId={1}
            workspace={workspace}
            onAcknowledgeSessionAttention={onAcknowledgeSessionAttention}
            onCloseWorkspaceTab={onCloseWorkspaceTab}
            onCreateBrowserTab={onCreateBrowserTab}
            onCreateTerminalTab={onCreateTerminalTab}
            onOpenFilePath={onOpenFilePath}
            onSelectWorkspaceTab={onSelectWorkspaceTab}
          />
        </I18nProvider>,
      );

      await waitFor(() => {
        expect(spies.streamListeners.length).toBeGreaterThan(0);
      });

      const initialCount = spies.tabsReceivedProps.length;
      const firstTabsProps = spies.tabsReceivedProps[0];

      // 连续发送 3 帧流式增量事件并等待 rAF 合帧刷新
      for (const seq of [1, 2, 3]) {
        await act(async () => {
          for (const listener of spies.streamListeners) {
            listener({
              projectId: 1,
              sessionId: 40,
              seq,
              epoch: "ep-1",
              event: {
                type: "timeline",
                seq,
                timestamp: 1000 + seq,
                item: {
                  type: "assistant_message",
                  messageId: "msg-1",
                  text: "chunk-".repeat(seq),
                },
              },
            });
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
        });
      }

      await waitFor(() => {
        expect(spies.tabsReceivedProps.length).toBeGreaterThan(initialCount);
      });

      const latestTabsProps =
        spies.tabsReceivedProps[spies.tabsReceivedProps.length - 1];
      expect(latestTabsProps.onCloseTab).toBe(firstTabsProps.onCloseTab);
      expect(latestTabsProps.onCreateBrowserTab).toBe(
        firstTabsProps.onCreateBrowserTab,
      );
      expect(latestTabsProps.onCreateTerminalTab).toBe(
        firstTabsProps.onCreateTerminalTab,
      );
      expect(latestTabsProps.onSelectTab).toBe(firstTabsProps.onSelectTab);
      expect(latestTabsProps.subagentTabs).toBe(firstTabsProps.subagentTabs);
      expect(latestTabsProps.subagentTabs).toEqual([]);

      // openSubagentIds 省略（undefined）时也复用同一个 EMPTY_SUBAGENT_TABS 常量
      rerender(
        <I18nProvider fixedLocale="zh">
          <SessionWorkspacePane
            isCurrent={true}
            projectId={1}
            workspace={{ ...workspace, openSubagentIds: undefined }}
            onAcknowledgeSessionAttention={onAcknowledgeSessionAttention}
            onCloseWorkspaceTab={onCloseWorkspaceTab}
            onCreateBrowserTab={onCreateBrowserTab}
            onCreateTerminalTab={onCreateTerminalTab}
            onOpenFilePath={onOpenFilePath}
            onSelectWorkspaceTab={onSelectWorkspaceTab}
          />
        </I18nProvider>,
      );
      const afterUndefinedTabsProps =
        spies.tabsReceivedProps[spies.tabsReceivedProps.length - 1];
      expect(afterUndefinedTabsProps.subagentTabs).toBe(
        firstTabsProps.subagentTabs,
      );
    });

    it("JsonSessionWorkspaceHost 传给 SessionWorkspaceTabs 的稳定回调与返回主会话仍正确转发 sessionId", async () => {
      const workspace: SessionWorkspaceEntry = {
        sessionId: 41,
        agentType: "codex",
        sessionStatus: "running",
        issueStatus: "running",
        isTurnRunning: false,
        displayMode: "json",
        logPath: "/tmp/runtime.log",
        runtimeLogPath: "/tmp/runtime.log",
        activeWorkspaceTab: "subagent:sub-1",
        changeTab: null,
        fileTab: null,
        openSubagentIds: ["sub-1"],
        toolTabs: [],
        workspacePath: "/tmp/wt",
      };

      const onCloseWorkspaceTab = vi.fn();
      const onCreateBrowserTab = vi.fn();
      const onCreateTerminalTab = vi.fn();
      const onSelectWorkspaceTab = vi.fn();

      render(
        <I18nProvider fixedLocale="zh">
          <SessionWorkspacePane
            isCurrent={true}
            projectId={1}
            workspace={workspace}
            onAcknowledgeSessionAttention={vi.fn()}
            onCloseWorkspaceTab={onCloseWorkspaceTab}
            onCreateBrowserTab={onCreateBrowserTab}
            onCreateTerminalTab={onCreateTerminalTab}
            onOpenFilePath={vi.fn()}
            onSelectWorkspaceTab={onSelectWorkspaceTab}
          />
        </I18nProvider>,
      );

      await waitFor(() => {
        expect(spies.tabsReceivedProps.length).toBeGreaterThan(0);
      });

      const props = spies.tabsReceivedProps[
        spies.tabsReceivedProps.length - 1
      ] as {
        onCloseTab: (tab: "file") => void;
        onCreateBrowserTab: () => void;
        onCreateTerminalTab: () => void;
        onSelectTab: (tab: "session") => void;
      };
      props.onCloseTab("file");
      props.onCreateBrowserTab();
      props.onCreateTerminalTab();
      props.onSelectTab("session");

      expect(onCloseWorkspaceTab).toHaveBeenCalledWith(41, "file");
      expect(onCreateBrowserTab).toHaveBeenCalledWith(41);
      expect(onCreateTerminalTab).toHaveBeenCalledWith(41);
      expect(onSelectWorkspaceTab).toHaveBeenCalledWith(41, "session");

      const backButton = document.querySelector(".session-subagent-tab__back");
      expect(backButton).not.toBeNull();
      fireEvent.click(backButton!);
      expect(onSelectWorkspaceTab).toHaveBeenCalledTimes(2);
      expect(onSelectWorkspaceTab).toHaveBeenLastCalledWith(41, "session");
    });

    describe("SessionSubagentTabView isActive 复合门控（isCurrent && activeWorkspaceTab === tabId）", () => {
      async function flushMicrotasks(): Promise<void> {
        await act(async () => {
          for (let step = 0; step < 6; step += 1) {
            await Promise.resolve();
          }
        });
      }

      function buildSubagentWorkspace(
        sessionId: number,
        activeWorkspaceTab: SessionWorkspaceEntry["activeWorkspaceTab"],
      ): SessionWorkspaceEntry {
        return {
          sessionId,
          agentType: "codex",
          sessionStatus: "running",
          issueStatus: "running",
          isTurnRunning: true,
          displayMode: "json",
          logPath: "/tmp/runtime.log",
          runtimeLogPath: "/tmp/runtime.log",
          activeWorkspaceTab,
          changeTab: null,
          fileTab: null,
          openSubagentIds: ["sub-1"],
          toolTabs: [],
          workspacePath: "/tmp/wt",
        };
      }

      function makeWorkspaceCallbacks() {
        return {
          onAcknowledgeSessionAttention: vi.fn(),
          onCloseWorkspaceTab: vi.fn(),
          onCreateBrowserTab: vi.fn(),
          onCreateTerminalTab: vi.fn(),
          onOpenFilePath: vi.fn(),
          onSelectWorkspaceTab: vi.fn(),
        };
      }

      function renderGatePane(
        isCurrent: boolean,
        workspace: SessionWorkspaceEntry,
        callbacks: ReturnType<typeof makeWorkspaceCallbacks>,
      ) {
        return (
          <I18nProvider fixedLocale="zh">
            <SessionWorkspacePane
              isCurrent={isCurrent}
              projectId={1}
              workspace={workspace}
              {...callbacks}
            />
          </I18nProvider>
        );
      }

      function emitRunningSubagentEvent(
        sessionId: number,
        timestampMs: number,
      ): void {
        act(() => {
          for (const listener of spies.streamListeners) {
            listener({
              projectId: 1,
              sessionId,
              seq: 1,
              epoch: "ep-1",
              event: {
                type: "timeline",
                seq: 1,
                timestamp: timestampMs,
                item: {
                  type: "subagent_roster",
                  subagentId: "sub-1",
                  status: "running",
                },
              },
            });
          }
        });
        act(() => {
          vi.advanceTimersByTime(32);
        });
      }

      function assertInactiveThenActivateSubagentTimer({
        rerender,
        unmount,
        activateElement,
        setIntervalSpy,
        clearIntervalSpy,
      }: {
        rerender: (ui: React.ReactElement) => void;
        unmount: () => void;
        activateElement: React.ReactElement;
        setIntervalSpy: ReturnType<typeof vi.spyOn>;
        clearIntervalSpy: ReturnType<typeof vi.spyOn>;
      }): void {
        // 先排空初始化 rAF（如导航测量），确认 sub-1 为 running 且带有 startedAtMs，
        // 同时未启动任何 setInterval（仅剩消息流内置的长周期 stall setTimeout）
        act(() => {
          vi.advanceTimersByTime(32);
        });
        expect(
          document.querySelector(".session-subagent-tab__elapsed"),
        ).toHaveTextContent("<1s");
        expect(setIntervalSpy).not.toHaveBeenCalled();
        const baselineTimers = vi.getTimerCount();

        act(() => {
          vi.advanceTimersByTime(3_000);
        });
        expect(
          document.querySelector(".session-subagent-tab__elapsed"),
        ).toHaveTextContent("<1s");
        expect(setIntervalSpy).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(baselineTimers);

        // 基准态：满足复合门控后立即启动 1 个 1s 定时器并刷新计时
        rerender(activateElement);
        expect(setIntervalSpy).toHaveBeenCalledTimes(1);
        expect(setIntervalSpy).toHaveBeenLastCalledWith(
          expect.any(Function),
          1_000,
        );
        const timerId = setIntervalSpy.mock.results[0]?.value;
        expect(
          document.querySelector(".session-subagent-tab__elapsed"),
        ).toHaveTextContent("3s");

        act(() => {
          vi.advanceTimersByTime(2_000);
        });
        expect(
          document.querySelector(".session-subagent-tab__elapsed"),
        ).toHaveTextContent("5s");
        expect(vi.getTimerCount()).toBe(baselineTimers + 1);

        unmount();
        expect(clearIntervalSpy).toHaveBeenCalledWith(timerId);
        expect(vi.getTimerCount()).toBe(0);
      }

      it("反例 1：isCurrent=false 即使固定 activeWorkspaceTab='subagent:sub-1' 也不得启动 1s 定时器，切为 isCurrent=true 后立即启动并清理无泄漏", async () => {
        vi.useFakeTimers();
        try {
          vi.setSystemTime(100_000);
          const callbacks = makeWorkspaceCallbacks();

          // 先在非目标 Tab 注入运行中且含 startedAtMs 的 sub-1，落入缓存后再以全新 isCurrent=false 实例挂载
          const seedView = render(
            renderGatePane(
              true,
              buildSubagentWorkspace(42, "session"),
              callbacks,
            ),
          );
          await flushMicrotasks();
          expect(spies.streamListeners.length).toBeGreaterThan(0);
          emitRunningSubagentEvent(42, 100_000);
          expect(
            document.querySelector(".session-subagent-tab__elapsed"),
          ).toHaveTextContent("<1s");
          seedView.unmount();
          expect(vi.getTimerCount()).toBe(0);

          const setIntervalSpy = vi.spyOn(window, "setInterval");
          const clearIntervalSpy = vi.spyOn(window, "clearInterval");
          try {
            const { rerender, unmount } = render(
              renderGatePane(
                false,
                buildSubagentWorkspace(42, "subagent:sub-1"),
                callbacks,
              ),
            );
            await flushMicrotasks();

            assertInactiveThenActivateSubagentTimer({
              rerender,
              unmount,
              activateElement: renderGatePane(
                true,
                buildSubagentWorkspace(42, "subagent:sub-1"),
                callbacks,
              ),
              setIntervalSpy,
              clearIntervalSpy,
            });
          } finally {
            clearIntervalSpy.mockRestore();
            setIntervalSpy.mockRestore();
          }
        } finally {
          vi.useRealTimers();
        }
      });

      it("反例 2：isCurrent=true 但 activeWorkspaceTab='session' 时不得启动 1s 定时器，切到 'subagent:sub-1' 后立即启动 1 个 1s 定时器并清理无泄漏", async () => {
        vi.useFakeTimers();
        const setIntervalSpy = vi.spyOn(window, "setInterval");
        const clearIntervalSpy = vi.spyOn(window, "clearInterval");
        try {
          vi.setSystemTime(100_000);
          const callbacks = makeWorkspaceCallbacks();

          const { rerender, unmount } = render(
            renderGatePane(
              true,
              buildSubagentWorkspace(43, "session"),
              callbacks,
            ),
          );
          await flushMicrotasks();
          expect(spies.streamListeners.length).toBeGreaterThan(0);
          emitRunningSubagentEvent(43, 100_000);

          assertInactiveThenActivateSubagentTimer({
            rerender,
            unmount,
            activateElement: renderGatePane(
              true,
              buildSubagentWorkspace(43, "subagent:sub-1"),
              callbacks,
            ),
            setIntervalSpy,
            clearIntervalSpy,
          });
        } finally {
          clearIntervalSpy.mockRestore();
          setIntervalSpy.mockRestore();
          vi.useRealTimers();
        }
      });
    });

    describe("FileViewerTabPane 与 ChangeDiffTabPane 外层 memo 锁", () => {
      function assertTabPaneMemoIsolation({
        rerender,
        renderHost,
        testId,
        getCount,
        baseTick = 0,
      }: {
        rerender: (ui: React.ReactElement) => void;
        renderHost: (tick: number, selected: boolean) => React.ReactElement;
        testId: string;
        getCount: () => number;
        baseTick?: number;
      }): void {
        const pane = screen
          .getByTestId(testId)
          .closest(".session-workspace-tabs__pane");
        const initialCount = getCount();
        expect(pane).toHaveAttribute("hidden");

        rerender(renderHost(baseTick + 1, false));
        rerender(renderHost(baseTick + 2, false));
        expect(getCount()).toBe(initialCount);

        rerender(renderHost(baseTick + 3, true));
        expect(pane).not.toHaveAttribute("hidden");
        expect(getCount()).toBe(initialCount + 1);

        rerender(renderHost(baseTick + 4, true));
        expect(getCount()).toBe(initialCount + 1);
      }

      it("FileViewerTabPane 外层 memo 阻止未 memo 化 Viewer 在同 props 父重渲染时重渲染，selected 变化时正常显隐并更新", () => {
        const onViewerRender = vi.fn();
        function PlainViewer({
          tab,
        }: {
          projectId: number;
          sessionId: number;
          tab: SessionWorkspaceFileTab;
          workspacePath?: string | null;
        }) {
          onViewerRender();
          return (
            <div
              data-file-path={tab.filePath}
              data-testid="plain-file-viewer"
            />
          );
        }

        const fileTab = makeFileTab("src/memo-lock.ts");
        const renderHost = (tick: number, selected: boolean) => (
          <div data-tick={tick}>
            <FileViewerTabPane
              Viewer={PlainViewer}
              fileTab={fileTab}
              projectId={1}
              selected={selected}
              sessionId={10}
              workspacePath="/tmp/wt"
            />
          </div>
        );

        const { rerender } = render(renderHost(0, false));
        expect(onViewerRender).toHaveBeenCalledTimes(1);
        assertTabPaneMemoIsolation({
          rerender,
          renderHost,
          testId: "plain-file-viewer",
          getCount: () => onViewerRender.mock.calls.length,
        });
      });

      it("ChangeDiffTabPane 外层 memo 在 mode 为 multi 与 file 时均阻止未 memo 化查看器在同 props 父重渲染时重渲染，selected 变化时正常显隐并更新", () => {
        const onMultiViewerRender = vi.fn();
        const onSingleViewerRender = vi.fn();

        function PlainMultiViewer({
          state,
        }: {
          state: MultiDiffViewState | null;
        }) {
          onMultiViewerRender();
          return (
            <div
              data-commit={state?.commitHash ?? ""}
              data-testid="plain-multi-viewer"
            />
          );
        }

        function PlainSingleViewer({
          tab,
        }: {
          projectId: number;
          sessionId: number;
          tab: SessionWorkspaceSingleFileChangeTab;
          workspacePath?: string | null;
        }) {
          onSingleViewerRender();
          return (
            <div
              data-file-path={tab.filePath}
              data-testid="plain-single-viewer"
            />
          );
        }

        const multiChangeTab: SessionWorkspaceChangeTab = {
          mode: "multi",
          label: "abc1234 feat: memo lock",
          commitHash: "abc1234",
          multiDiff: {
            commitHash: "abc1234",
            mode: "details",
            files: [],
          },
        };
        const singleChangeTab = makeMarkdownChangeTab("MEMO.md");

        const renderHost = (
          changeTab: SessionWorkspaceChangeTab,
          tick: number,
          selected: boolean,
        ) => (
          <div data-tick={tick}>
            <ChangeDiffTabPane
              MultiViewer={PlainMultiViewer}
              SingleViewer={PlainSingleViewer}
              changeTab={changeTab}
              projectId={1}
              selected={selected}
              sessionId={10}
              workspacePath="/tmp/wt"
            />
          </div>
        );

        // mode: "multi"
        const { rerender } = render(renderHost(multiChangeTab, 0, false));
        expect(onMultiViewerRender).toHaveBeenCalledTimes(1);
        expect(onSingleViewerRender).not.toHaveBeenCalled();
        assertTabPaneMemoIsolation({
          rerender,
          renderHost: (tick, selected) =>
            renderHost(multiChangeTab, tick, selected),
          testId: "plain-multi-viewer",
          getCount: () => onMultiViewerRender.mock.calls.length,
        });

        // mode: "file"
        rerender(renderHost(singleChangeTab, 5, false));
        expect(onSingleViewerRender).toHaveBeenCalledTimes(1);
        expect(onMultiViewerRender).toHaveBeenCalledTimes(2);
        assertTabPaneMemoIsolation({
          rerender,
          renderHost: (tick, selected) =>
            renderHost(singleChangeTab, tick, selected),
          testId: "plain-single-viewer",
          getCount: () => onSingleViewerRender.mock.calls.length,
          baseTick: 5,
        });
      });
    });
  });

  describe("A3: AgentSessionViewInner 投影 state 与 onMessageSent 引用稳定", () => {
    function makeTurnBoundaryState(assistantText: string): MessageStreamState {
      return {
        ...createInitialState(),
        turnStatus: "running",
        entries: [
          {
            id: "tb-1",
            kind: "turn_boundary",
            item: {
              type: "assistant_message",
              text: "",
              messageId: "tb-item",
            },
          },
          {
            id: "msg-1",
            kind: "assistant_message",
            item: {
              type: "assistant_message",
              text: assistantText,
              messageId: "msg-1",
            },
          },
        ],
      };
    }

    it("含 turn_boundary 时流式增量期间 AgentComposer 零重渲染，且 state 未变时不换新对象", () => {
      const dispatch = vi.fn();
      const state0 = makeTurnBoundaryState("hello");

      const { rerender } = render(
        <I18nProvider fixedLocale="zh">
          <AgentSessionView
            agentProfileId={1}
            agentProfileName="Codex"
            agentType="codex"
            projectId={1}
            sessionId={50}
            sessionStatus="running"
            stream={{ state: state0, dispatch }}
          />
        </I18nProvider>,
      );

      expect(spies.streamViewStateProps).toHaveLength(1);
      expect(spies.unifiedShellRenderCount).toBe(1);
      const initialProjectedState = spies.streamViewStateProps[0];
      expect(initialProjectedState.entries).toHaveLength(1);

      // stream 外壳对象重建但 stream.state 引用未变 -> 传给 AgentMessageStreamView 的 state 保持 ===
      rerender(
        <I18nProvider fixedLocale="zh">
          <AgentSessionView
            agentProfileId={1}
            agentProfileName="Codex"
            agentType="codex"
            projectId={1}
            sessionId={50}
            sessionStatus="running"
            stream={{ state: state0, dispatch }}
          />
        </I18nProvider>,
      );
      expect(spies.streamViewStateProps).toHaveLength(2);
      expect(spies.streamViewStateProps[1]).toBe(initialProjectedState);
      expect(spies.unifiedShellRenderCount).toBe(1);

      // 连续流式更新 assistant_message 正文（turnStatus/usage/model/effort 不变）-> AgentComposer 零重渲染
      for (const chunk of ["hello world", "hello world!", "hello world!!"]) {
        const nextState = makeTurnBoundaryState(chunk);
        rerender(
          <I18nProvider fixedLocale="zh">
            <AgentSessionView
              agentProfileId={1}
              agentProfileName="Codex"
              agentType="codex"
              projectId={1}
              sessionId={50}
              sessionStatus="running"
              stream={{ state: nextState, dispatch }}
            />
          </I18nProvider>,
        );
      }

      expect(spies.streamViewStateProps).toHaveLength(5);
      expect(spies.streamViewStateProps[4].entries[0].item).toMatchObject({
        text: "hello world!!",
      });
      expect(spies.unifiedShellRenderCount).toBe(1);
    });

    it("触发发送消息时稳定的 onMessageSent 仍正确派发 OPTIMISTIC_USER_MESSAGE，无裁剪时直接复用 state", async () => {
      const dispatch = vi.fn();
      const idleState: MessageStreamState = {
        ...createInitialState(),
        turnStatus: "idle",
      };

      render(
        <I18nProvider fixedLocale="zh">
          <AgentSessionView
            agentProfileId={1}
            agentProfileName="Codex"
            agentType="codex"
            projectId={1}
            sessionId={51}
            sessionStatus="running"
            stream={{ state: idleState, dispatch }}
          />
        </I18nProvider>,
      );

      expect(spies.streamViewStateProps[0]).toBe(idleState);

      const textarea = screen.getByRole("textbox");
      fireEvent.change(textarea, { target: { value: "hi" } });
      fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

      await waitFor(() => {
        expect(spies.sendAgentMessage).toHaveBeenCalledWith({
          projectId: 1,
          sessionId: 51,
          message: "hi",
          attachments: [],
        });
        expect(dispatch).toHaveBeenCalledWith({
          type: "OPTIMISTIC_USER_MESSAGE",
          text: "hi",
        });
      });
    });
  });
});
