import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { AgentsSessionPane } from "./agents-session-pane";
import { ExecutionTitlebar } from "./execution-titlebar";
import {
  SessionTopbarActions,
  type SessionTopbarActionsProps,
} from "./session-topbar-actions";

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    switchAgentSessionDisplayMode: vi.fn(),
  };
});

vi.mock("./session-workspace-pane", () => ({
  SessionWorkspacePane: ({
    isCurrent,
    singleRowTopbar,
    topbarRightActions,
    executionKind,
    teamCollabContent,
    memberTabs,
    workspace,
  }: {
    isCurrent: boolean;
    singleRowTopbar?: boolean;
    topbarRightActions?: unknown;
    executionKind?: string;
    teamCollabContent?: unknown;
    memberTabs?: Array<{ id: string }>;
    workspace: { sessionId: number };
  }) => (
    <div
      data-current={String(isCurrent)}
      data-execution-kind={executionKind ?? ""}
      data-has-team-collab={String(Boolean(teamCollabContent))}
      data-has-topbar-right-actions={String(Boolean(topbarRightActions))}
      data-member-tab-ids={(memberTabs ?? []).map((t) => t.id).join(",")}
      data-single-row-topbar={String(Boolean(singleRowTopbar))}
      data-testid={`stub-workspace-pane-${workspace.sessionId}`}
    />
  ),
}));

function buildTopbarActionsProps(
  overrides: Partial<SessionTopbarActionsProps> = {},
): SessionTopbarActionsProps {
  return {
    projectId: 1,
    sessionId: 10,
    agentType: "codex",
    displayMode: "json",
    sessionStatus: "running",
    canRenderTransitionButton: true,
    canRenderTransitionMenu: true,
    isTransitionPending: false,
    transitionButtonLabel: "移至待验收",
    transitionMenuOptions: [
      { action: "review", label: "移至待验收" },
      { action: "done", label: "标记完成" },
    ],
    transitionPhase: "running",
    isStandaloneSession: false,
    isDeletingSession: false,
    isRenamingSessionTitle: false,
    isSidePanelOpen: false,
    onTransitionAction: vi.fn(),
    onTransitionMainAction: vi.fn(),
    onCompleteStandaloneSession: vi.fn(),
    onRequestRenameSession: vi.fn(),
    onDeleteSession: vi.fn(),
    onDeleteLinkedIssue: vi.fn(),
    onToggleSidePanel: vi.fn(),
    ...overrides,
  };
}

describe("ExecutionTitlebar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("渲染三色类型图标、纯标题、可选 teamName 徽章与可点击 #issueNumber，且不显示模型名", async () => {
    const user = userEvent.setup();
    const onOpenIssue = vi.fn();

    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <ExecutionTitlebar
          actions={<div>actions-slot</div>}
          executionKind="team"
          linkedIssue={{ issueId: 516, issueNumber: 516 }}
          teamName="Core Team"
          title="修复多窗口切换闪烁"
          onOpenIssue={onOpenIssue}
        />
      </I18nProvider>,
    );

    expect(container.querySelector(".exec-titlebar")).not.toBeNull();
    expect(container.querySelector(".exec-kind-ico--team")).not.toBeNull();
    expect(screen.getByText("修复多窗口切换闪烁")).toBeInTheDocument();
    expect(screen.getByText("Core Team")).toBeInTheDocument();
    expect(screen.getByText("actions-slot")).toBeInTheDocument();

    const issueButton = screen.getByRole("button", { name: /#516/ });
    await user.click(issueButton);
    expect(onOpenIssue).toHaveBeenCalledWith(516);

    rerender(
      <I18nProvider fixedLocale="zh">
        <ExecutionTitlebar
          actions={<div>actions-slot</div>}
          executionKind="agent"
          linkedIssue={null}
          teamName={null}
          title="单 Agent 执行"
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".exec-kind-ico--agent")).not.toBeNull();
    expect(container.querySelector(".exec-titlebar__badge")).toBeNull();
    expect(screen.queryByRole("button", { name: /#516/ })).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <ExecutionTitlebar
          canRename
          executionKind="chat"
          title="临时自由对话"
          onRequestRename={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".exec-kind-ico--chat")).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "编辑会话标题" }),
    ).toBeInTheDocument();
  });

  it("ExecutionTitlebar：canRename 与 onRequestRename 缺一不可且 isRenaming 时禁用改名按钮", async () => {
    const user = userEvent.setup();
    const onRequestRename = vi.fn();

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <ExecutionTitlebar
          canRename
          executionKind="chat"
          title="缺少回调的独立会话"
        />
      </I18nProvider>,
    );
    expect(
      screen.queryByRole("button", { name: "编辑会话标题" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("缺少回调的独立会话")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <ExecutionTitlebar
          canRename={false}
          executionKind="chat"
          title="不可改名会话"
          onRequestRename={onRequestRename}
        />
      </I18nProvider>,
    );
    expect(
      screen.queryByRole("button", { name: "编辑会话标题" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("不可改名会话")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <ExecutionTitlebar
          canRename
          isRenaming
          executionKind="chat"
          title="改名提交中"
          onRequestRename={onRequestRename}
        />
      </I18nProvider>,
    );
    const renameBtn = screen.getByRole("button", { name: "编辑会话标题" });
    expect(renameBtn).toBeDisabled();
    await user.click(renameBtn);
    expect(onRequestRename).not.toHaveBeenCalled();
  });

  it("省略 onPromoteToWorkflow 时不渲染空壳转为工作流菜单项，传入时按形态渲染并可点击触发", async () => {
    const user = userEvent.setup();
    const onPromoteToWorkflow = vi.fn();

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <ExecutionTitlebar
          executionKind="agent"
          title="单 Agent 任务"
          actions={
            <SessionTopbarActions
              {...buildTopbarActionsProps({
                executionKind: "agent",
              })}
            />
          }
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(
      screen.queryByRole("menuitem", { name: /工作流/ }),
    ).not.toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <ExecutionTitlebar
          executionKind="agent"
          title="单 Agent 任务"
          actions={
            <SessionTopbarActions
              {...buildTopbarActionsProps({
                executionKind: "agent",
                canPromoteToWorkflow: false,
                onPromoteToWorkflow,
              })}
            />
          }
        />
      </I18nProvider>,
    );
    expect(
      screen.queryByRole("menuitem", { name: /工作流/ }),
    ).not.toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <ExecutionTitlebar
          executionKind="agent"
          title="单 Agent 任务"
          actions={
            <SessionTopbarActions
              {...buildTopbarActionsProps({
                executionKind: "agent",
                onPromoteToWorkflow,
              })}
            />
          }
        />
      </I18nProvider>,
    );

    const promoteItem = screen.getByRole("menuitem", {
      name: "升级为小队工作流",
    });
    await user.click(promoteItem);
    expect(onPromoteToWorkflow).toHaveBeenCalledTimes(1);

    // canPromoteToWorkflow={true} 但省略 onPromoteToWorkflow 时不渲染
    rerender(
      <I18nProvider fixedLocale="zh">
        <ExecutionTitlebar
          executionKind="agent"
          title="单 Agent 任务"
          actions={
            <SessionTopbarActions
              {...buildTopbarActionsProps({
                executionKind: "agent",
                canPromoteToWorkflow: true,
                onPromoteToWorkflow: undefined,
              })}
            />
          }
        />
      </I18nProvider>,
    );
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(
      screen.queryByRole("menuitem", { name: /工作流/ }),
    ).not.toBeInTheDocument();

    // isStandaloneSession={true} 下输出「转为工作流」
    rerender(
      <I18nProvider fixedLocale="zh">
        <ExecutionTitlebar
          executionKind="agent"
          title="独立会话任务"
          actions={
            <SessionTopbarActions
              {...buildTopbarActionsProps({
                executionKind: "agent",
                isStandaloneSession: true,
                transitionPhase: null,
                transitionButtonLabel: null,
                transitionMenuOptions: [],
                canPromoteToWorkflow: true,
                onPromoteToWorkflow,
              })}
            />
          }
        />
      </I18nProvider>,
    );
    await user.click(screen.getByRole("menuitem", { name: "转为工作流" }));
    expect(onPromoteToWorkflow).toHaveBeenCalledTimes(2);

    // executionKind="chat" 且非独立会话下同样输出「转为工作流」
    rerender(
      <I18nProvider fixedLocale="zh">
        <ExecutionTitlebar
          executionKind="chat"
          title="对话任务"
          actions={
            <SessionTopbarActions
              {...buildTopbarActionsProps({
                executionKind: "chat",
                isStandaloneSession: false,
                canPromoteToWorkflow: true,
                onPromoteToWorkflow,
              })}
            />
          }
        />
      </I18nProvider>,
    );
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "转为工作流" }));
    expect(onPromoteToWorkflow).toHaveBeenCalledTimes(3);
  });

  it("小队门禁等待态主动作显示批准继续，条件渲染退回上游、查看 Issue 详情与成员 Tab 视图切换", async () => {
    const user = userEvent.setup();
    const onApproveTeamGate = vi.fn();
    const onRerunTeamUpstream = vi.fn();
    const onOpenIssue = vi.fn();
    const onToggleActiveMemberTabDisplayMode = vi.fn();

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <ExecutionTitlebar
          executionKind="team"
          linkedIssue={{ issueId: 19, issueNumber: 19 }}
          teamName="研发小队"
          title="实现执行工作区"
          actions={
            <SessionTopbarActions
              {...buildTopbarActionsProps({
                executionKind: "team",
                hasWaitingApprovalGate: true,
                hasViewIssue: true,
                activeMemberTabSwitchLabel: "当前 Tab 切换 TUI",
                onApproveTeamGate,
                onRerunTeamUpstream,
                onOpenIssue,
                onToggleActiveMemberTabDisplayMode,
              })}
            />
          }
          onOpenIssue={onOpenIssue}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "批准继续" }));
    expect(onApproveTeamGate).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(
      screen.getByRole("menuitem", { name: "当前 Tab 切换 TUI" }),
    );
    expect(onToggleActiveMemberTabDisplayMode).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "退回阶段重跑…" }));
    expect(onRerunTeamUpstream).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "查看 Issue 详情" }));
    expect(onOpenIssue).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider fixedLocale="zh">
        <ExecutionTitlebar
          executionKind="team"
          title="实现执行工作区"
          actions={
            <SessionTopbarActions
              {...buildTopbarActionsProps({
                executionKind: "team",
                hasWaitingApprovalGate: true,
                hasViewIssue: false,
                onApproveTeamGate,
              })}
            />
          }
        />
      </I18nProvider>,
    );
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(
      screen.queryByRole("menuitem", { name: "退回阶段重跑…" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "查看 Issue 详情" }),
    ).not.toBeInTheDocument();

    // effectiveHasViewIssue 两侧反例：hasViewIssue=true 省略 onOpenIssue；hasViewIssue=false 传入 onOpenIssue
    rerender(
      <I18nProvider fixedLocale="zh">
        <ExecutionTitlebar
          executionKind="team"
          title="实现执行工作区"
          actions={
            <SessionTopbarActions
              {...buildTopbarActionsProps({
                executionKind: "team",
                hasViewIssue: true,
                onOpenIssue: undefined,
                activeMemberTabSwitchLabel: "当前 Tab 切换 TUI",
                onToggleActiveMemberTabDisplayMode: undefined,
              })}
            />
          }
        />
      </I18nProvider>,
    );
    expect(
      screen.queryByRole("menuitem", { name: "查看 Issue 详情" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "当前 Tab 切换 TUI" }),
    ).not.toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <ExecutionTitlebar
          executionKind="team"
          title="实现执行工作区"
          actions={
            <SessionTopbarActions
              {...buildTopbarActionsProps({
                executionKind: "team",
                hasViewIssue: false,
                onOpenIssue,
              })}
            />
          }
        />
      </I18nProvider>,
    );
    expect(
      screen.queryByRole("menuitem", { name: "查看 Issue 详情" }),
    ).not.toBeInTheDocument();
  });

  it("isTeamGateApprovalMain 三条反例：非等待门禁、非 team 形态、completed 阶段均不显示批准继续", async () => {
    const user = userEvent.setup();
    const onApproveTeamGate = vi.fn();
    const onTransitionMainAction = vi.fn();

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <ExecutionTitlebar
          executionKind="team"
          title="反例 1：team 无等待门禁"
          actions={
            <SessionTopbarActions
              {...buildTopbarActionsProps({
                executionKind: "team",
                hasWaitingApprovalGate: false,
                transitionPhase: "running",
                onApproveTeamGate,
                onTransitionMainAction,
              })}
            />
          }
        />
      </I18nProvider>,
    );
    expect(
      screen.queryByRole("button", { name: "批准继续" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "移至待验收" }));
    expect(onTransitionMainAction).toHaveBeenCalledWith("review");
    expect(onApproveTeamGate).not.toHaveBeenCalled();

    rerender(
      <I18nProvider fixedLocale="zh">
        <ExecutionTitlebar
          executionKind="agent"
          title="反例 2：agent 即使有等待门禁也不走批准继续"
          actions={
            <SessionTopbarActions
              {...buildTopbarActionsProps({
                executionKind: "agent",
                hasWaitingApprovalGate: true,
                transitionPhase: "running",
                onApproveTeamGate,
                onTransitionMainAction,
              })}
            />
          }
        />
      </I18nProvider>,
    );
    expect(
      screen.queryByRole("button", { name: "批准继续" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "移至待验收" }));
    expect(onTransitionMainAction).toHaveBeenCalledTimes(2);
    expect(onApproveTeamGate).not.toHaveBeenCalled();

    rerender(
      <I18nProvider fixedLocale="zh">
        <ExecutionTitlebar
          executionKind="team"
          title="反例 3：completed 阶段不显示批准继续也不显示流转主按钮"
          actions={
            <SessionTopbarActions
              {...buildTopbarActionsProps({
                executionKind: "team",
                hasWaitingApprovalGate: true,
                transitionPhase: "completed",
                onApproveTeamGate,
                onTransitionMainAction,
              })}
            />
          }
        />
      </I18nProvider>,
    );
    expect(
      screen.queryByRole("button", { name: "批准继续" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "移至待验收" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "更多会话操作" }),
    ).toBeInTheDocument();
  });

  it("AgentsSessionPane(layoutMode='single-row') 渲染 ExecutionTitlebar、透传团队/工作流/Issue 回调与 Tab 槽位且不显示模型名", async () => {
    const user = userEvent.setup();
    const onOpenIssue = vi.fn();
    const onApproveTeamGate = vi.fn();
    const onRerunTeamUpstream = vi.fn();
    const onPromoteToWorkflow = vi.fn();
    const onToggleActiveMemberTabDisplayMode = vi.fn();
    const session = makeAgentSession({
      sessionId: 71,
      projectId: 1,
      issueId: 88,
      issueNumber: 88,
      issueTitle: "对齐执行标题栏",
      issueStatus: "running",
      title: "对齐执行标题栏",
      agentProfileName: "Claude Sonnet 4.5",
      agentType: "claude_code",
      status: "running",
    });

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <AgentsSessionPane
          activeMemberTabSwitchLabel="当前 Tab 切换 TUI"
          cachedSessionIds={[71]}
          canRenderTransitionButton
          canRenderTransitionMenu
          executionKind="team"
          hasWaitingApprovalGate
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen={false}
          isTransitionPending={false}
          layoutMode="single-row"
          linkedIssue={{
            issueId: 88,
            issueNumber: 88,
            issueStatus: "running",
            issueTitle: "对齐执行标题栏",
          }}
          memberTabs={[
            {
              id: "member:301",
              sessionId: 301,
              label: "前端成员",
              status: "running",
              content: <div>Member</div>,
            },
          ]}
          projectId={1}
          selectedSession={session}
          sessionWorkspaces={[
            {
              sessionId: 71,
              projectId: 1,
              issueId: 88,
              agentType: "claude_code",
              agentProfileName: "Claude Sonnet 4.5",
              sessionStatus: "running",
              issueStatus: "running",
              isTurnRunning: true,
              displayMode: "json",
              logPath: "/tmp/s-71.log",
              runtimeLogPath: null,
              activeWorkspaceTab: "session",
              changeTab: null,
              fileTab: null,
              toolTabs: [],
              workspacePath: "/tmp/repo",
            },
          ]}
          teamCollabContent={<div>Collab</div>}
          teamName="核心研发小队"
          transitionButtonLabel="移至待验收"
          transitionMenuOptions={[{ action: "review", label: "移至待验收" }]}
          transitionPhase="running"
          onAcknowledgeSessionAttention={vi.fn()}
          onApproveTeamGate={onApproveTeamGate}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onDeleteSession={vi.fn()}
          onOpenFilePath={vi.fn()}
          onOpenIssue={onOpenIssue}
          onPromoteToWorkflow={onPromoteToWorkflow}
          onRenameSessionTitle={vi.fn()}
          onRerunTeamUpstream={onRerunTeamUpstream}
          onSelectWorkspaceTab={vi.fn()}
          onToggleActiveMemberTabDisplayMode={
            onToggleActiveMemberTabDisplayMode
          }
          onToggleSidePanel={vi.fn()}
          onTransitionAction={vi.fn()}
          onTransitionMainAction={vi.fn()}
        />
      </I18nProvider>,
    );

    const titlebar = document.querySelector(".exec-titlebar");
    expect(titlebar).not.toBeNull();
    expect(titlebar).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(screen.getByText("对齐执行标题栏")).toBeInTheDocument();
    expect(screen.getByText("核心研发小队")).toBeInTheDocument();
    expect(titlebar?.textContent).not.toContain("Claude Sonnet 4.5");

    const paneStub = screen.getByTestId("stub-workspace-pane-71");
    expect(paneStub).toHaveAttribute("data-execution-kind", "team");
    expect(paneStub).toHaveAttribute("data-has-team-collab", "true");
    expect(paneStub).toHaveAttribute("data-member-tab-ids", "member:301");
    expect(paneStub).toHaveAttribute("data-has-topbar-right-actions", "false");

    await user.click(screen.getByRole("button", { name: /#88/ }));
    expect(onOpenIssue).toHaveBeenCalledWith(88);

    await user.click(screen.getByRole("button", { name: "批准继续" }));
    expect(onApproveTeamGate).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "退回阶段重跑…" }));
    expect(onRerunTeamUpstream).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "查看 Issue 详情" }));
    expect(onOpenIssue).toHaveBeenCalledTimes(2);

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(
      screen.getByRole("menuitem", { name: "当前 Tab 切换 TUI" }),
    );
    expect(onToggleActiveMemberTabDisplayMode).toHaveBeenCalledTimes(1);

    // 独立会话在 single-row 下支持通过标题按钮触发重命名弹窗
    const standaloneSession = makeAgentSession({
      sessionId: 72,
      projectId: 1,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      sessionKind: "standalone",
      title: "独立会话标题",
      status: "stopped",
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentsSessionPane
          cachedSessionIds={[72]}
          canRenderTransitionButton={false}
          canRenderTransitionMenu={false}
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen={false}
          isTransitionPending={false}
          layoutMode="single-row"
          linkedIssue={null}
          projectId={1}
          selectedSession={standaloneSession}
          sessionWorkspaces={[
            {
              sessionId: 72,
              projectId: 1,
              issueId: null,
              agentType: "codex",
              sessionStatus: "stopped",
              issueStatus: null,
              isTurnRunning: false,
              displayMode: "json",
              logPath: "/tmp/s-72.log",
              runtimeLogPath: null,
              activeWorkspaceTab: "session",
              changeTab: null,
              fileTab: null,
              toolTabs: [],
              workspacePath: "/tmp/repo",
            },
          ]}
          transitionButtonLabel={null}
          transitionMenuOptions={[]}
          transitionPhase={null}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onDeleteSession={vi.fn()}
          onOpenFilePath={vi.fn()}
          onPromoteToWorkflow={onPromoteToWorkflow}
          onRenameSessionTitle={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
          onToggleSidePanel={vi.fn()}
          onTransitionAction={vi.fn()}
          onTransitionMainAction={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(document.querySelector(".exec-kind-ico--chat")).not.toBeNull();
    expect(screen.getByTestId("stub-workspace-pane-72")).toHaveAttribute(
      "data-execution-kind",
      "chat",
    );

    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "转为工作流" }));
    expect(onPromoteToWorkflow).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "编辑会话标题" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    // selectedSession 为 null 时不渲染标题栏
    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentsSessionPane
          cachedSessionIds={[]}
          canRenderTransitionButton={false}
          canRenderTransitionMenu={false}
          isDeletingSession={false}
          isRenamingSessionTitle={false}
          isSidePanelOpen={false}
          isTransitionPending={false}
          layoutMode="single-row"
          linkedIssue={null}
          projectId={1}
          selectedSession={null}
          sessionWorkspaces={[]}
          transitionButtonLabel={null}
          transitionMenuOptions={[]}
          transitionPhase={null}
          onAcknowledgeSessionAttention={vi.fn()}
          onCloseWorkspaceTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onDeleteSession={vi.fn()}
          onOpenFilePath={vi.fn()}
          onRenameSessionTitle={vi.fn()}
          onSelectWorkspaceTab={vi.fn()}
          onToggleSidePanel={vi.fn()}
          onTransitionAction={vi.fn()}
          onTransitionMainAction={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(document.querySelector(".exec-titlebar")).toBeNull();
  });
});
