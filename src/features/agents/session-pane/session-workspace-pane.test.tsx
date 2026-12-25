import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { resetArchiveReviewScrollStateForTests } from "./archive-review-scroll-state";
import {
  SessionWorkspacePane,
  type SessionWorkspaceEntry,
} from "./session-workspace-pane";

const commandMocks = vi.hoisted(() => ({
  readAgentSessionTerminal: vi.fn(),
  switchAgentSessionDisplayMode: vi.fn(),
}));

const tabsSpyMocks = vi.hoisted(() => ({
  onRender: vi.fn(),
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
        tabsSpyMocks.onRender({
          sessionId: props.sessionId,
          singleRowTopbar: props.singleRowTopbar,
          rightActions: props.rightActions,
          executionKind: props.executionKind,
          teamCollabContent: props.teamCollabContent,
          memberTabs: props.memberTabs,
        });
        return createElement(RealSessionWorkspaceTabs, props);
      },
    };
  },
);

vi.mock("../agent-session-commands", () => ({
  readAgentSessionTerminal: commandMocks.readAgentSessionTerminal,
  switchAgentSessionDisplayMode: commandMocks.switchAgentSessionDisplayMode,
}));

vi.mock("../agent-visuals", () => ({
  formatAgentTypeLabel: vi.fn((agentType: string) => agentType),
  getAgentLogoSrc: vi.fn((agentType: string) => `/logos/${agentType}.svg`),
}));

vi.mock("./agent-session-view", () => ({
  AgentSessionView: ({
    sessionId,
    agentProfileId,
    agentProfileName,
    readOnly,
    isCompletedSession,
  }: {
    sessionId: number;
    agentProfileId?: number;
    agentProfileName?: string;
    readOnly?: boolean;
    isCompletedSession?: boolean;
  }) =>
    createElement("div", {
      "data-testid": `agent-session-view:${sessionId}`,
      "data-agent-profile-id":
        agentProfileId !== undefined ? String(agentProfileId) : "",
      "data-agent-profile-name": agentProfileName ?? "",
      "data-read-only": String(readOnly ?? false),
      "data-completed-session": String(isCompletedSession ?? false),
    }),
}));

vi.mock("./agent-tui-session-view", () => ({
  AgentTuiSessionView: ({
    sessionId,
    issueStatus,
    readOnly,
  }: {
    sessionId: number;
    issueStatus?: string | null;
    readOnly?: boolean;
  }) =>
    createElement("div", {
      "data-testid": `agent-tui-session-view:${sessionId}`,
      "data-issue-status": issueStatus ?? "",
      "data-read-only": String(readOnly ?? false),
    }),
}));

vi.mock("../message-stream/agent-markdown", () => ({
  AgentMarkdown: ({ children }: { children: string }) => (
    <div data-testid="agent-markdown">{children}</div>
  ),
}));

const SURFACE_CLASS = "completed-session-review__surface";

function buildWorkspace(
  overrides: Partial<SessionWorkspaceEntry> = {},
): SessionWorkspaceEntry {
  return {
    sessionId: 9,
    agentType: "codex",
    sessionStatus: "closed",
    issueStatus: "completed",
    isTurnRunning: false,
    displayMode: "json",
    logPath: "/tmp/archive.log",
    runtimeLogPath: "/tmp/runtime.log",
    activeWorkspaceTab: "session",
    changeTab: null,
    fileTab: null,
    toolTabs: [],
    workspacePath: "/tmp/workspace",
    ...overrides,
  };
}

function renderPane(
  overrides: {
    isCurrent?: boolean;
    singleRowTopbar?: boolean;
    topbarRightActions?: React.ReactNode;
    workspace?: Partial<SessionWorkspaceEntry>;
  } = {},
) {
  commandMocks.readAgentSessionTerminal.mockResolvedValue({
    snapshot: "归档正文",
    isActive: false,
  });
  const optionalProps: {
    singleRowTopbar?: boolean;
    topbarRightActions?: React.ReactNode;
  } = {};
  if ("singleRowTopbar" in overrides) {
    optionalProps.singleRowTopbar = overrides.singleRowTopbar;
  }
  if ("topbarRightActions" in overrides) {
    optionalProps.topbarRightActions = overrides.topbarRightActions;
  }
  return render(
    <SessionWorkspacePane
      isCurrent={overrides.isCurrent ?? true}
      projectId={1}
      workspace={buildWorkspace(overrides.workspace)}
      onAcknowledgeSessionAttention={vi.fn()}
      onCloseWorkspaceTab={vi.fn()}
      onCreateBrowserTab={vi.fn()}
      onCreateTerminalTab={vi.fn()}
      onOpenFilePath={vi.fn()}
      onSelectWorkspaceTab={vi.fn()}
      {...optionalProps}
    />,
  );
}

beforeEach(() => {
  resetArchiveReviewScrollStateForTests();
  commandMocks.readAgentSessionTerminal.mockReset();
  tabsSpyMocks.onRender.mockReset();
});

// 归档 Markdown 靠父级 `.completed-session-review__surface` 把自身的 `height: 100%`
// 解析成确定值；若退回成裸 div 包裹，滚动容器会退化为内容高度，其 `overflow: auto`
// 永不触发，超出一屏的部分被 pane 的 `overflow: hidden` 直接裁掉。
describe("SessionWorkspacePane", () => {
  it("完成态默认在 .completed-session-review__surface 中渲染 TUI 归档视图，JSON 完成态渲染只读 AgentSessionView 且均无只读切换按钮", async () => {
    const { container, rerender } = renderPane({
      workspace: { displayMode: "tui" },
    });
    const archiveSurface = container.querySelector(`.${SURFACE_CLASS}`);

    expect(archiveSurface).not.toBeNull();
    expect(archiveSurface).toHaveAttribute(
      "aria-label",
      "Completed issue archive",
    );
    expect(archiveSurface?.hasAttribute("hidden")).toBe(false);
    expect(
      archiveSurface?.querySelector(".agent-tui-archive-markdown"),
    ).not.toBeNull();
    expect(await screen.findByTestId("agent-markdown")).toBeInTheDocument();

    expect(
      screen.queryByRole("button", { name: "Switch to messages" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Switch to terminal" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Back to archive" }),
    ).not.toBeInTheDocument();

    rerender(
      <SessionWorkspacePane
        isCurrent
        projectId={1}
        workspace={buildWorkspace({ sessionId: 10, displayMode: "json" })}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
      />,
    );

    expect(container.querySelector(`.${SURFACE_CLASS}`)).toBeNull();
    expect(screen.queryByTestId("agent-markdown")).not.toBeInTheDocument();
    const jsonView = screen.getByTestId("agent-session-view:10");
    expect(jsonView).toHaveAttribute("data-read-only", "true");
    expect(jsonView).toHaveAttribute("data-completed-session", "true");
  });

  it("高度约束定义在 session-shell.css：撑满 pane 而不是内容高度", () => {
    const css = readFileSync(
      resolve(process.cwd(), "src/shared/styles/session-shell.css"),
      "utf8",
    );
    const rule = css.match(
      /\.completed-session-review__surface\s*\{[^}]+\}/,
    )?.[0];

    expect(rule).toBeDefined();
    expect(rule).toMatch(/height:\s*100%/);
    expect(rule).toMatch(/min-height:\s*0/);
    expect(rule).toMatch(/overflow:\s*hidden/);
  });

  it("完成态 isCurrent 切离再切回后恢复归档滚动容器位置", async () => {
    const { container, rerender } = renderPane({
      isCurrent: true,
      workspace: { displayMode: "tui" },
    });
    await screen.findByTestId("agent-markdown");

    const scroller = container.querySelector(
      ".agent-tui-archive-markdown__scroll",
    ) as HTMLElement;
    Object.defineProperty(scroller, "clientHeight", {
      configurable: true,
      get: () => 400,
    });
    Object.defineProperty(scroller, "scrollHeight", {
      configurable: true,
      get: () => 1200,
    });
    scroller.scrollTop = 220;
    fireEvent.scroll(scroller);

    rerender(
      <SessionWorkspacePane
        isCurrent={false}
        projectId={1}
        workspace={buildWorkspace({ displayMode: "tui" })}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
      />,
    );
    scroller.scrollTop = 0;

    expect(scroller.scrollTop).toBe(0);

    rerender(
      <SessionWorkspacePane
        isCurrent
        projectId={1}
        workspace={buildWorkspace({ displayMode: "tui" })}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
      />,
    );
    await waitFor(() => expect(scroller.scrollTop).toBe(220));
  });

  it("结构化会话将 agentProfileId 与 agentProfileName 透传给 AgentSessionView", () => {
    renderPane({
      workspace: {
        sessionId: 12,
        issueStatus: "running",
        sessionStatus: "running",
        displayMode: "json",
        agentProfileId: 42,
        agentProfileName: "Codex Pro",
      },
    });

    const view = screen.getByTestId("agent-session-view:12");
    expect(view).toHaveAttribute("data-agent-profile-id", "42");
    expect(view).toHaveAttribute("data-agent-profile-name", "Codex Pro");
  });

  it("省略 singleRowTopbar 与 topbarRightActions 时默认按 false 与 undefined 透传给 SessionWorkspaceTabs", () => {
    const { container, rerender } = renderPane({
      workspace: {
        sessionId: 21,
        issueStatus: "running",
        sessionStatus: "running",
        displayMode: "json",
      },
    });

    expect(tabsSpyMocks.onRender).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: 21,
        singleRowTopbar: false,
        rightActions: undefined,
      }),
    );
    expect(
      container.querySelector(".session-workspace-tabs--single-row"),
    ).toBeNull();

    rerender(
      <SessionWorkspacePane
        isCurrent
        projectId={1}
        workspace={buildWorkspace({
          sessionId: 22,
          issueStatus: "running",
          sessionStatus: "running",
          displayMode: "tui",
        })}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
      />,
    );

    expect(tabsSpyMocks.onRender).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: 22,
        singleRowTopbar: false,
        rightActions: undefined,
      }),
    );
    expect(
      container.querySelector(".session-workspace-tabs--single-row"),
    ).toBeNull();
  });

  it("传入 singleRowTopbar={true} 与 topbarRightActions 时在 JSON 激活态、TUI 模式与完成态归档均透传给 SessionWorkspaceTabs", async () => {
    const jsonRightActions = (
      <button data-testid="topbar-right-action" type="button">
        操作区
      </button>
    );
    const { container, rerender } = renderPane({
      singleRowTopbar: true,
      topbarRightActions: jsonRightActions,
      workspace: {
        sessionId: 31,
        issueStatus: "running",
        sessionStatus: "running",
        displayMode: "json",
      },
    });

    expect(tabsSpyMocks.onRender).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: 31,
        singleRowTopbar: true,
        rightActions: jsonRightActions,
      }),
    );
    expect(
      container.querySelector(".session-workspace-tabs--single-row"),
    ).not.toBeNull();
    expect(screen.getByTestId("topbar-right-action")).toBeInTheDocument();

    const tuiRightActions = (
      <button data-testid="topbar-right-action-tui" type="button">
        TUI 操作
      </button>
    );
    rerender(
      <SessionWorkspacePane
        isCurrent
        projectId={1}
        singleRowTopbar
        topbarRightActions={tuiRightActions}
        workspace={buildWorkspace({
          sessionId: 32,
          issueStatus: "running",
          sessionStatus: "running",
          displayMode: "tui",
        })}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
      />,
    );

    expect(tabsSpyMocks.onRender).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: 32,
        singleRowTopbar: true,
        rightActions: tuiRightActions,
      }),
    );
    expect(
      container.querySelector(".session-workspace-tabs--single-row"),
    ).not.toBeNull();
    expect(screen.getByTestId("topbar-right-action-tui")).toBeInTheDocument();

    const completedRightActions = (
      <button data-testid="topbar-right-action-completed" type="button">
        归档操作
      </button>
    );
    rerender(
      <SessionWorkspacePane
        isCurrent
        projectId={1}
        singleRowTopbar
        topbarRightActions={completedRightActions}
        workspace={buildWorkspace({
          sessionId: 33,
          issueStatus: "completed",
          sessionStatus: "closed",
          displayMode: "tui",
        })}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
      />,
    );

    expect(await screen.findByTestId("agent-markdown")).toBeInTheDocument();
    expect(tabsSpyMocks.onRender).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: 33,
        singleRowTopbar: true,
        rightActions: completedRightActions,
      }),
    );
    expect(
      container.querySelector(".session-workspace-tabs--single-row"),
    ).not.toBeNull();
    expect(
      screen.getByTestId("topbar-right-action-completed"),
    ).toBeInTheDocument();

    const jsonCompletedActions = (
      <button data-testid="topbar-right-action-json-completed" type="button">
        JSON 归档操作
      </button>
    );
    rerender(
      <SessionWorkspacePane
        isCurrent
        projectId={1}
        singleRowTopbar
        topbarRightActions={jsonCompletedActions}
        workspace={buildWorkspace({
          sessionId: 34,
          issueStatus: "completed",
          sessionStatus: "closed",
          displayMode: "json",
        })}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
      />,
    );

    expect(screen.getByTestId("agent-session-view:34")).toHaveAttribute(
      "data-read-only",
      "true",
    );
    expect(tabsSpyMocks.onRender).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: 34,
        singleRowTopbar: true,
        rightActions: jsonCompletedActions,
      }),
    );
    expect(
      screen.getByTestId("topbar-right-action-json-completed"),
    ).toBeInTheDocument();
  });

  it("已完成归档的独立 Session 按模式分流：JSON 走只读 AgentSessionView、TUI 走归档 Markdown 视图，未归档 closed / stopped / crashed 或带 issueId 的未完成会话保持交互视图", async () => {
    const archivePath =
      "/tmp/data/session-logs/archive/project-1/archive-project-1-standalone-session-51.log";
    const runtimePath =
      "/tmp/data/session-logs/runtime/project-1/standalone-session-52.log";

    const { container, rerender } = renderPane({
      workspace: {
        sessionId: 51,
        issueId: null,
        issueStatus: null,
        sessionStatus: "closed",
        displayMode: "json",
        logPath: archivePath,
      },
    });
    expect(container.querySelector(`.${SURFACE_CLASS}`)).toBeNull();
    expect(screen.queryByTestId("agent-markdown")).not.toBeInTheDocument();
    const archivedJsonView = screen.getByTestId("agent-session-view:51");
    expect(archivedJsonView).toBeInTheDocument();
    expect(archivedJsonView).toHaveAttribute("data-read-only", "true");
    expect(archivedJsonView).toHaveAttribute("data-completed-session", "true");

    rerender(
      <SessionWorkspacePane
        isCurrent
        projectId={1}
        workspace={buildWorkspace({
          sessionId: 52,
          issueId: null,
          issueStatus: null,
          sessionStatus: "closed",
          displayMode: "tui",
          logPath: archivePath,
        })}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
      />,
    );
    expect(container.querySelector(`.${SURFACE_CLASS}`)).not.toBeNull();
    expect(
      screen.queryByTestId("agent-tui-session-view:52"),
    ).not.toBeInTheDocument();

    // runtime 目录下的 closed 独立会话（如 TUI /exit）不得切到只读归档。
    rerender(
      <SessionWorkspacePane
        isCurrent
        projectId={1}
        workspace={buildWorkspace({
          sessionId: 53,
          issueId: null,
          issueStatus: null,
          sessionStatus: "closed",
          displayMode: "tui",
          logPath: runtimePath,
        })}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
      />,
    );
    expect(container.querySelector(`.${SURFACE_CLASS}`)).toBeNull();
    expect(screen.getByTestId("agent-tui-session-view:53")).toBeInTheDocument();

    // stopped / crashed 独立 JSON 会话保留交互视图并透传 readOnly=false / isCompletedSession=false。
    for (const sessionStatus of ["stopped", "crashed"] as const) {
      rerender(
        <SessionWorkspacePane
          isCurrent
          projectId={1}
          workspace={buildWorkspace({
            sessionId: 54,
            issueId: null,
            issueStatus: null,
            sessionStatus,
            displayMode: "json",
            logPath: archivePath,
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />,
      );
      const view = screen.getByTestId("agent-session-view:54");
      expect(view).toHaveAttribute("data-read-only", "false");
      expect(view).toHaveAttribute("data-completed-session", "false");
    }

    // 关联运行中 Issue 时即使 logPath 出现 archive 也不误判独立完成。
    rerender(
      <SessionWorkspacePane
        isCurrent
        projectId={1}
        workspace={buildWorkspace({
          sessionId: 55,
          issueId: 8,
          issueStatus: "running",
          sessionStatus: "closed",
          displayMode: "json",
          logPath: archivePath,
        })}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
      />,
    );
    expect(screen.getByTestId("agent-session-view:55")).toHaveAttribute(
      "data-completed-session",
      "false",
    );
  });

  it("省略 issueId（undefined）时即使 issueStatus 为 null、sessionStatus 为 closed 且 logPath 在 archive 下也不得进入只读归档视图", () => {
    const archivePath =
      "/tmp/data/session-logs/archive/project-1/archive-project-1-standalone-session-56.log";

    const { container, rerender } = renderPane({
      workspace: {
        sessionId: 56,
        issueStatus: null,
        sessionStatus: "closed",
        displayMode: "json",
        logPath: archivePath,
      },
    });
    expect(container.querySelector(`.${SURFACE_CLASS}`)).toBeNull();
    const jsonView = screen.getByTestId("agent-session-view:56");
    expect(jsonView).toBeInTheDocument();
    expect(jsonView).toHaveAttribute("data-read-only", "false");
    expect(jsonView).toHaveAttribute("data-completed-session", "false");

    rerender(
      <SessionWorkspacePane
        isCurrent
        projectId={1}
        workspace={buildWorkspace({
          sessionId: 57,
          issueStatus: null,
          sessionStatus: "closed",
          displayMode: "tui",
          logPath: archivePath,
        })}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
      />,
    );
    expect(container.querySelector(`.${SURFACE_CLASS}`)).toBeNull();
    expect(screen.getByTestId("agent-tui-session-view:57")).toBeInTheDocument();
  });

  it("cancelled Issue 的 JSON 与 TUI 会话透传只读门控，blocked Issue 保持可交互", () => {
    const { container, rerender } = renderPane({
      workspace: {
        sessionId: 58,
        issueId: 8,
        issueStatus: "cancelled",
        sessionStatus: "closed",
        displayMode: "json",
      },
    });

    expect(container.querySelector(`.${SURFACE_CLASS}`)).toBeNull();
    const cancelledJsonView = screen.getByTestId("agent-session-view:58");
    expect(cancelledJsonView).toHaveAttribute("data-read-only", "true");
    expect(cancelledJsonView).toHaveAttribute(
      "data-completed-session",
      "false",
    );

    rerender(
      <SessionWorkspacePane
        isCurrent
        projectId={1}
        workspace={buildWorkspace({
          sessionId: 59,
          issueId: 8,
          issueStatus: "blocked",
          sessionStatus: "stopped",
          displayMode: "json",
        })}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
      />,
    );
    const blockedJsonView = screen.getByTestId("agent-session-view:59");
    expect(blockedJsonView).toHaveAttribute("data-read-only", "false");
    expect(blockedJsonView).toHaveAttribute("data-completed-session", "false");

    rerender(
      <SessionWorkspacePane
        isCurrent
        projectId={1}
        workspace={buildWorkspace({
          sessionId: 60,
          issueId: 8,
          issueStatus: "cancelled",
          sessionStatus: "closed",
          displayMode: "tui",
        })}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
      />,
    );
    expect(container.querySelector(`.${SURFACE_CLASS}`)).toBeNull();
    const cancelledTuiView = screen.getByTestId("agent-tui-session-view:60");
    expect(cancelledTuiView).toHaveAttribute("data-issue-status", "cancelled");
    expect(cancelledTuiView).toHaveAttribute("data-read-only", "false");
  });

  it("透传 executionKind、teamCollabContent 与 memberTabs 给 SessionWorkspaceTabs，并在省略时保持 undefined", () => {
    const teamCollabContent = <div data-testid="pane-team-collab">Team</div>;
    const memberTabs = [
      {
        id: "member:201" as const,
        sessionId: 201,
        label: "架构师",
        status: "running" as const,
        content: <div data-testid="pane-member-201">Arch</div>,
      },
    ];

    const { rerender } = renderPane({
      workspace: {
        sessionId: 61,
        displayMode: "json",
      },
    });
    expect(tabsSpyMocks.onRender).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: 61,
        executionKind: undefined,
        teamCollabContent: undefined,
        memberTabs: undefined,
      }),
    );

    rerender(
      <SessionWorkspacePane
        executionKind="team"
        isCurrent
        memberTabs={memberTabs}
        projectId={1}
        singleRowTopbar
        teamCollabContent={teamCollabContent}
        workspace={buildWorkspace({
          sessionId: 62,
          displayMode: "tui",
        })}
        onAcknowledgeSessionAttention={vi.fn()}
        onCloseWorkspaceTab={vi.fn()}
        onCreateBrowserTab={vi.fn()}
        onCreateTerminalTab={vi.fn()}
        onOpenFilePath={vi.fn()}
        onSelectWorkspaceTab={vi.fn()}
      />,
    );

    expect(tabsSpyMocks.onRender).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: 62,
        executionKind: "team",
        teamCollabContent,
        memberTabs,
      }),
    );
    expect(screen.getByTestId("pane-team-collab")).toBeInTheDocument();
    expect(screen.getByTestId("pane-member-201")).toBeInTheDocument();
  });

  it("JSON 与 TUI 双模式下分别覆盖省略与传入 executionKind、teamCollabContent 与 memberTabs 的默认与透传渲染", () => {
    const teamCollabContent = (
      <div data-testid="pane-team-collab-dual">Team</div>
    );
    const memberTabs = [
      {
        id: "member:202" as const,
        sessionId: 202,
        label: "架构师",
        status: "running" as const,
        content: <div data-testid="pane-member-202">Arch</div>,
      },
    ];

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SessionWorkspacePane
          isCurrent
          projectId={1}
          singleRowTopbar
          workspace={buildWorkspace({
            sessionId: 63,
            issueStatus: "running",
            sessionStatus: "running",
            displayMode: "json",
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(tabsSpyMocks.onRender).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: 63,
        executionKind: undefined,
        teamCollabContent: undefined,
        memberTabs: undefined,
      }),
    );
    expect(screen.getByRole("tab", { name: "主会话" })).toBeInTheDocument();
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(screen.getByTestId("agent-session-view:63")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionWorkspacePane
          executionKind="team"
          isCurrent
          memberTabs={memberTabs}
          projectId={1}
          singleRowTopbar
          teamCollabContent={teamCollabContent}
          workspace={buildWorkspace({
            sessionId: 64,
            issueStatus: "running",
            sessionStatus: "running",
            displayMode: "json",
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(tabsSpyMocks.onRender).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: 64,
        executionKind: "team",
        teamCollabContent,
        memberTabs,
      }),
    );
    expect(screen.getByRole("tab", { name: "小队协作" })).toBeInTheDocument();
    expect(screen.getByTestId("pane-team-collab-dual")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "架构师" })).toBeInTheDocument();
    expect(screen.getByTestId("pane-member-202")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionWorkspacePane
          isCurrent
          projectId={1}
          singleRowTopbar
          workspace={buildWorkspace({
            sessionId: 65,
            issueStatus: "running",
            sessionStatus: "running",
            displayMode: "tui",
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(tabsSpyMocks.onRender).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: 65,
        executionKind: undefined,
        teamCollabContent: undefined,
        memberTabs: undefined,
      }),
    );
    expect(screen.getByRole("tab", { name: "主会话" })).toBeInTheDocument();
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(screen.getByTestId("agent-tui-session-view:65")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionWorkspacePane
          executionKind="team"
          isCurrent
          memberTabs={memberTabs}
          projectId={1}
          singleRowTopbar
          teamCollabContent={teamCollabContent}
          workspace={buildWorkspace({
            sessionId: 66,
            issueStatus: "running",
            sessionStatus: "running",
            displayMode: "tui",
          })}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onOpenFilePath={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(tabsSpyMocks.onRender).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionId: 66,
        executionKind: "team",
        teamCollabContent,
        memberTabs,
      }),
    );
    expect(screen.getByRole("tab", { name: "小队协作" })).toBeInTheDocument();
    expect(screen.getByTestId("pane-team-collab-dual")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "架构师" })).toBeInTheDocument();
    expect(screen.getByTestId("pane-member-202")).toBeInTheDocument();
  });
});
