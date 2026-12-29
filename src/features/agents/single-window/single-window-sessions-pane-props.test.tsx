import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  switchAgentSessionDisplayMode,
  type AgentSessionListItem,
} from "../agent-session-commands";
import type { SessionWorkspaceMemberTab } from "../session-workspace/session-workspace-tabs";
import { clearSessionWorkspaceCacheForTest } from "../session-workspace/use-session-workspace-cache";
import { clearSessionToolTabsCacheForTest } from "../use-session-tool-tabs";
import { SingleWindowSessionsPane } from "./single-window-sessions-pane";
import {
  buildAgentsSessionPaneProps,
  resolveMemberTabSwitchMeta,
} from "./single-window-sessions-pane-props";

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    switchAgentSessionDisplayMode: vi.fn(),
  };
});

vi.mock("../session-pane/session-workspace-pane", () => ({
  SessionWorkspacePane: ({
    workspace,
    memberTabs = [],
    onSelectWorkspaceTab,
    onCloseWorkspaceTab,
  }: {
    workspace: { sessionId: number; activeWorkspaceTab?: string };
    memberTabs?: SessionWorkspaceMemberTab[];
    onSelectWorkspaceTab: (sessionId: number, tab: string) => void;
    onCloseWorkspaceTab: (sessionId: number, tab: string) => void;
  }) => (
    <div
      data-active-tab={workspace.activeWorkspaceTab ?? "session"}
      data-testid={`mock-workspace-${workspace.sessionId}`}
    >
      {memberTabs.map((tab) => (
        <div key={tab.id}>
          <button
            type="button"
            onClick={() => onSelectWorkspaceTab(workspace.sessionId, tab.id)}
          >
            {`select-${tab.id}`}
          </button>
          <button
            type="button"
            onClick={() => onCloseWorkspaceTab(workspace.sessionId, tab.id)}
          >
            {`close-${tab.id}`}
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => onCloseWorkspaceTab(workspace.sessionId, "browser:1")}
      >
        close-browser
      </button>
    </div>
  ),
}));

vi.mock("../session-side-panel/session-side-panel", () => ({
  SessionSidePanel: () => <div data-testid="mock-side-panel" />,
}));

vi.mock("../session-workspace/session-workspace-commands", () => ({
  getProjectWorktreeChanges: vi.fn().mockResolvedValue({
    signature: "empty",
    files: [],
  }),
  getProjectWorktreeCommitHistory: vi.fn().mockResolvedValue({
    signature: "empty",
    commits: [],
    isWorktree: false,
    hasMore: false,
  }),
  getProjectWorktreeFileTree: vi.fn().mockResolvedValue({
    signature: "empty",
    entries: [],
  }),
  readProjectWorktreeDiff: vi.fn(),
  readProjectWorktreeFile: vi.fn(),
}));

const switchDisplayModeMock = vi.mocked(switchAgentSessionDisplayMode);

function makeMemberTab(
  sessionId: number,
  label: string,
): SessionWorkspaceMemberTab {
  return {
    id: `member:${sessionId}`,
    sessionId,
    label,
    status: "running",
    content: <div data-testid={`member-content-${sessionId}`} />,
  };
}

describe("resolveMemberTabSwitchMeta", () => {
  function Probe({
    sessions,
    memberTabs,
    activeMemberSessionId,
    explicitLabel,
  }: {
    sessions: AgentSessionListItem[];
    memberTabs?: SessionWorkspaceMemberTab[];
    activeMemberSessionId: number | null;
    explicitLabel?: string | null;
  }) {
    const { t } = useI18n();
    const meta = resolveMemberTabSwitchMeta({
      activeMemberSessionId,
      explicitLabel,
      memberTabs,
      sessionsById: new Map(sessions.map((s) => [s.sessionId, s])),
      t,
    });
    return (
      <div>
        <span data-testid="label">{meta.label ?? "NONE"}</span>
        <span data-testid="target-session">
          {String(meta.memberSession?.sessionId ?? "NONE")}
        </span>
        <span data-testid="active-id">
          {String(meta.activeMemberId ?? "NONE")}
        </span>
      </div>
    );
  }

  it("按显式覆盖与成员状态/agentType 门控决定当前 Tab 展示切换元数据", () => {
    const jsonClaude = makeAgentSession({
      sessionId: 501,
      agentType: "claude",
      displayMode: "json",
      status: "running",
    });
    const tuiCodex = makeAgentSession({
      sessionId: 502,
      agentType: "codex",
      displayMode: "tui",
      status: "running",
    });
    const closedClaude = makeAgentSession({
      sessionId: 503,
      agentType: "claude",
      status: "closed",
    });
    const doneIssueClaude = makeAgentSession({
      sessionId: 504,
      agentType: "claude",
      issueStatus: "completed",
    });
    const nonSwitchable = makeAgentSession({
      sessionId: 505,
      agentType: "deepseek",
      status: "running",
    });
    const tabs = [501, 502, 503, 504, 505].map((id) =>
      makeMemberTab(id, `成员${id}`),
    );
    const sessions = [
      jsonClaude,
      tuiCodex,
      closedClaude,
      doneIssueClaude,
      nonSwitchable,
    ];

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <Probe
          activeMemberSessionId={501}
          explicitLabel="自定义切换"
          memberTabs={tabs}
          sessions={sessions}
        />
      </I18nProvider>,
    );
    expect(screen.getByTestId("label")).toHaveTextContent("自定义切换");
    expect(screen.getByTestId("active-id")).toHaveTextContent("501");

    rerender(
      <I18nProvider fixedLocale="zh">
        <Probe
          activeMemberSessionId={null}
          explicitLabel="缺失激活成员"
          memberTabs={tabs}
          sessions={sessions}
        />
      </I18nProvider>,
    );
    expect(screen.getByTestId("active-id")).toHaveTextContent("NONE");

    rerender(
      <I18nProvider fixedLocale="zh">
        <Probe
          activeMemberSessionId={501}
          explicitLabel={null}
          memberTabs={tabs}
          sessions={sessions}
        />
      </I18nProvider>,
    );
    expect(screen.getByTestId("label")).toHaveTextContent("NONE");
    expect(screen.getByTestId("active-id")).toHaveTextContent("NONE");
    expect(screen.getByTestId("target-session")).toHaveTextContent("NONE");

    rerender(
      <I18nProvider fixedLocale="zh">
        <Probe
          activeMemberSessionId={501}
          explicitLabel=""
          memberTabs={tabs}
          sessions={sessions}
        />
      </I18nProvider>,
    );
    expect(screen.getByTestId("label")).toHaveTextContent(/^$/);
    expect(screen.getByTestId("active-id")).toHaveTextContent("NONE");
    expect(screen.getByTestId("target-session")).toHaveTextContent("NONE");

    for (const [id, expected] of [
      [503, "NONE"],
      [504, "NONE"],
      [505, "NONE"],
      [999, "NONE"],
      [null, "NONE"],
    ] as const) {
      rerender(
        <I18nProvider fixedLocale="zh">
          <Probe
            activeMemberSessionId={id}
            memberTabs={tabs}
            sessions={sessions}
          />
        </I18nProvider>,
      );
      expect(screen.getByTestId("label")).toHaveTextContent(expected);
    }

    for (const missingTabs of [[makeMemberTab(502, "成员502")], undefined]) {
      rerender(
        <I18nProvider fixedLocale="zh">
          <Probe
            activeMemberSessionId={501}
            memberTabs={missingTabs}
            sessions={sessions}
          />
        </I18nProvider>,
      );
      expect(screen.getByTestId("label")).toHaveTextContent("NONE");
      expect(screen.getByTestId("target-session")).toHaveTextContent("NONE");
      expect(screen.getByTestId("active-id")).toHaveTextContent("NONE");
    }

    rerender(
      <I18nProvider fixedLocale="zh">
        <Probe
          activeMemberSessionId={501}
          memberTabs={tabs}
          sessions={sessions}
        />
      </I18nProvider>,
    );
    expect(screen.getByTestId("label")).toHaveTextContent("当前 Tab 切换 TUI");
    expect(screen.getByTestId("target-session")).toHaveTextContent("501");

    rerender(
      <I18nProvider fixedLocale="zh">
        <Probe
          activeMemberSessionId={502}
          memberTabs={tabs}
          sessions={sessions}
        />
      </I18nProvider>,
    );
    expect(screen.getByTestId("label")).toHaveTextContent(
      "当前 Tab 切换结构化",
    );
    expect(screen.getByTestId("target-session")).toHaveTextContent("502");
  });
});

describe("SingleWindowSessionsPane member tab wiring", () => {
  beforeEach(() => {
    clearSessionWorkspaceCacheForTest();
    clearSessionToolTabsCacheForTest();
    switchDisplayModeMock.mockReset();
  });

  it("顶栏切换当前成员 Tab 模式仅作用于激活成员，并透传关闭 member Tab 与门禁动作", async () => {
    const user = userEvent.setup();
    const rep = makeAgentSession({
      sessionId: 100,
      projectId: 7,
      agentType: "claude",
      displayMode: "json",
      status: "running",
    });
    const m1 = makeAgentSession({
      sessionId: 501,
      projectId: 7,
      agentType: "claude",
      displayMode: "json",
      status: "running",
    });
    const m2 = makeAgentSession({
      sessionId: 502,
      projectId: 7,
      agentType: "codex",
      displayMode: "tui",
      status: "running",
    });
    const refreshSessions = vi.fn().mockResolvedValue([rep, m1, m2]);
    const onCloseMemberTab = vi.fn();
    const onApproveTeamGate = vi.fn();
    const onRerunTeamUpstream = vi.fn();

    let resolveSwitch!: () => void;
    switchDisplayModeMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSwitch = () => resolve({} as never);
        }),
    );

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[rep, m1, m2]}
          executionMetaBySessionId={{
            100: {
              kind: "team",
              teamName: "核心小队",
              activeNodeStatus: "waiting_approval",
            },
          }}
          memberTabsBySessionId={{
            100: [makeMemberTab(501, "开发"), makeMemberTab(502, "审校")],
          }}
          refreshSessions={refreshSessions}
          selectedSession={rep}
          setAllSessions={vi.fn()}
          onApproveTeamGate={onApproveTeamGate}
          onCloseMemberTab={onCloseMemberTab}
          onRerunTeamUpstream={onRerunTeamUpstream}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "批准继续" }));
    expect(onApproveTeamGate).toHaveBeenCalledWith(100);

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(
      screen.queryByRole("menuitem", { name: /当前 Tab 切换/ }),
    ).toBeNull();
    await user.click(screen.getByRole("menuitem", { name: "退回阶段重跑…" }));
    expect(onRerunTeamUpstream).toHaveBeenCalledWith(100);

    await user.click(screen.getByRole("button", { name: "select-member:501" }));
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    const toTuiItem = await screen.findByRole("menuitem", {
      name: "当前 Tab 切换 TUI",
    });
    await user.click(toTuiItem);
    expect(switchDisplayModeMock).toHaveBeenCalledWith({
      projectId: 7,
      sessionId: 501,
    });

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "当前 Tab 切换 TUI" }),
    );
    expect(switchDisplayModeMock).toHaveBeenCalledTimes(1);

    resolveSwitch();
    await waitFor(() => expect(refreshSessions).toHaveBeenCalledTimes(1));

    switchDisplayModeMock.mockRejectedValueOnce(new Error("switch error"));
    await user.click(screen.getByRole("button", { name: "select-member:502" }));
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "当前 Tab 切换结构化" }),
    );
    const alert = await screen.findByRole("dialog");
    expect(alert).toHaveTextContent("switch error");
    await user.click(within(alert).getByRole("button"));

    await user.click(screen.getByRole("button", { name: "close-browser" }));
    expect(onCloseMemberTab).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "close-member:501" }));
    expect(onCloseMemberTab).toHaveBeenCalledWith(100, 501);
  });

  it("未传 onCloseMemberTab 时关闭成员 Tab 仍可正常回退且不报错，并支持显式 onToggleActiveMemberTabDisplayMode", async () => {
    const user = userEvent.setup();
    const rep = makeAgentSession({ sessionId: 101, projectId: 7 });
    const m601 = makeAgentSession({
      sessionId: 601,
      projectId: 7,
      agentType: "claude",
      displayMode: "json",
      status: "running",
    });
    const onExplicitToggle = vi.fn();
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          activeMemberTabSwitchLabel="显式切换"
          allSessions={[rep, m601]}
          memberTabsBySessionId={{ 101: [makeMemberTab(601, "开发")] }}
          refreshSessions={vi.fn().mockResolvedValue([rep, m601])}
          selectedSession={rep}
          setAllSessions={vi.fn()}
          onToggleActiveMemberTabDisplayMode={onExplicitToggle}
        />
      </I18nProvider>,
    );

    expect(screen.getByTestId("mock-workspace-101")).toHaveAttribute(
      "data-active-tab",
      "session",
    );
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(screen.queryByRole("menuitem", { name: "显式切换" })).toBeNull();
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "select-member:601" }));
    expect(screen.getByTestId("mock-workspace-101")).toHaveAttribute(
      "data-active-tab",
      "member:601",
    );
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(await screen.findByRole("menuitem", { name: "显式切换" }));
    expect(onExplicitToggle).toHaveBeenCalledWith(601);

    for (const suppressedLabel of [null, ""] as const) {
      rerender(
        <I18nProvider fixedLocale="zh">
          <SingleWindowSessionsPane
            activeMemberTabSwitchLabel={suppressedLabel}
            allSessions={[rep, m601]}
            memberTabsBySessionId={{ 101: [makeMemberTab(601, "开发")] }}
            refreshSessions={vi.fn().mockResolvedValue([rep, m601])}
            selectedSession={rep}
            setAllSessions={vi.fn()}
            onToggleActiveMemberTabDisplayMode={onExplicitToggle}
          />
        </I18nProvider>,
      );
      await user.click(screen.getByRole("button", { name: "打开状态选项" }));
      expect(
        screen.queryByRole("menuitem", { name: /当前 Tab 切换|显式切换/ }),
      ).toBeNull();
      await user.keyboard("{Escape}");
    }

    await user.click(screen.getByRole("button", { name: "close-member:601" }));
    expect(screen.getByTestId("mock-workspace-101")).toHaveAttribute(
      "data-active-tab",
      "session",
    );
  });
});

describe("buildAgentsSessionPaneProps memberTabs 透传", () => {
  function makeBaseInput(
    overrides: Partial<Parameters<typeof buildAgentsSessionPaneProps>[0]> = {},
  ): Parameters<typeof buildAgentsSessionPaneProps>[0] {
    return {
      selectedSession: makeAgentSession({ sessionId: -12, projectId: 7 }),
      executionMeta: undefined,
      linkedIssue: null,
      isActivityVisible: true,
      isSidePanelOpen: false,
      setIsSidePanelOpen: vi.fn(),
      isTransitionMenuOpen: false,
      setIsTransitionMenuOpen: vi.fn(),
      teamCollabContent: null,
      memberTabs: undefined,
      activeMemberTabSwitchLabel: null,
      transitionButtonLabel: null,
      subagents: {
        activeSubagentId: null,
        activeSubagents: [],
        clearSubagentsForSession: vi.fn(),
        effectiveSidePanelTab: "issue",
        handleOpenSubagentTab: vi.fn(),
        handleSessionSubagentsChange: vi.fn(),
      },
      workspaceCache: {
        openFilePathForSession: vi.fn(),
        openChangePathForSession: vi.fn(),
        setSidePanelTab: vi.fn(),
        selectWorkspaceTabForSession: vi.fn(),
      } as unknown as Parameters<
        typeof buildAgentsSessionPaneProps
      >[0]["workspaceCache"],
      toolTabs: {
        handleCreateBrowserTabForSession: vi.fn(),
        handleOpenTerminalPanelForSession: vi.fn(),
      } as unknown as Parameters<
        typeof buildAgentsSessionPaneProps
      >[0]["toolTabs"],
      actions: {
        cachedSessionIds: [-12],
        handleDeleteSession: vi.fn(),
        handleRenameSessionTitle: vi.fn(),
        isRenamingSessionTitle: false,
        sessionWorkspaces: [],
      } as unknown as Parameters<
        typeof buildAgentsSessionPaneProps
      >[0]["actions"],
      lifecycle: {
        acknowledgeSessionAttention: vi.fn(),
        canRenderTransitionButton: false,
        canRenderTransitionMenu: false,
        handleCompleteStandaloneSession: vi.fn(),
        handleRequestDeleteLinkedIssue: vi.fn(),
        handleTransitionAction: vi.fn(),
        handleTransitionMainAction: vi.fn(),
        isCompletingStandalone: false,
        isDeletingAnySession: false,
        isTransitionPending: false,
        sessionTransitionPhase: "idle",
        transitionMenuOptions: [],
      } as unknown as Parameters<
        typeof buildAgentsSessionPaneProps
      >[0]["lifecycle"],
      onCloseWorkspaceTab: vi.fn(),
      onDisplayModeSwitchError: vi.fn(),
      ...overrides,
    };
  }

  it("直接透传上游已解析的 memberTabs 引用且保留 content 引用不被覆写", () => {
    const prefilledContent = (
      <div data-active-subagent="sub-1" data-testid="upstream-member-content" />
    );
    const resolvedMemberTabs: SessionWorkspaceMemberTab[] = [
      {
        id: "member:501",
        sessionId: 501,
        label: "开发",
        status: "running",
        content: prefilledContent,
      },
    ];

    const props = buildAgentsSessionPaneProps(
      makeBaseInput({
        memberTabs: resolvedMemberTabs,
      }),
    );

    expect(props.memberTabs).toBe(resolvedMemberTabs);
    expect(props.memberTabs?.[0]?.content).toBe(prefilledContent);
  });

  it("memberTabs 为 undefined 时直接透传 undefined", () => {
    const props = buildAgentsSessionPaneProps(
      makeBaseInput({ memberTabs: undefined }),
    );

    expect(props.memberTabs).toBeUndefined();
  });
});
