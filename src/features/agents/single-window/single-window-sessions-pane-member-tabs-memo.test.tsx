import { Profiler, memo, type ReactNode } from "react";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  WORKFLOW_RUN_UPDATED_EVENT,
  listWorkflowRuns,
  type WorkflowRunDetail,
  type WorkflowRunNodeRecord,
} from "../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  useSingleWindowWorkflowBridge,
  type UseSingleWindowWorkflowBridgeOptions,
} from "../workflow-run/use-single-window-workflow-bridge";
import type { SessionWorkspaceMemberTab } from "../session-workspace/session-workspace-tabs";
import { makeMemberWorkspaceTab } from "../session-workspace/session-workspace-types";
import { clearSessionWorkspaceCacheForTest } from "../session-workspace/use-session-workspace-cache";
import { clearSessionToolTabsCacheForTest } from "../use-session-tool-tabs";
import {
  resolveMemberTabsForPane,
  type MemberTabRenderContext,
} from "./resolve-member-tabs";
import { SingleWindowSessionsPane } from "./single-window-sessions-pane";

const workflowTestState = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    cb: (e: { payload: unknown }) => void;
  }>,
  workspacePaneRenderSpy: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((eventName: string, cb: (e: { payload: unknown }) => void) => {
    const entry = { eventName, cb };
    workflowTestState.listeners.push(entry);
    return Promise.resolve(() => {
      const idx = workflowTestState.listeners.indexOf(entry);
      if (idx >= 0) workflowTestState.listeners.splice(idx, 1);
    });
  }),
}));
vi.mock("../../../shared/commands/workflow-run-commands", async (original) => ({
  ...(await original<
    typeof import("../../../shared/commands/workflow-run-commands")
  >()),
  listWorkflowRuns: vi.fn(),
}));
vi.mock("../../../shared/commands/workflow-commands", () => ({
  listWorkflowDefinitions: vi.fn().mockResolvedValue({ workflows: [] }),
}));
vi.mock("../../../shared/commands/agent-team-commands", () => ({
  listAgentTeams: vi.fn().mockResolvedValue({ teams: [] }),
}));
vi.mock("../session-pane/session-workspace-pane", async (original) => {
  const actual =
    await original<typeof import("../session-pane/session-workspace-pane")>();
  type PaneProps = Parameters<typeof actual.SessionWorkspacePane>[0];
  return {
    ...actual,
    SessionWorkspacePane: memo(function SpySessionWorkspacePane(
      props: PaneProps,
    ) {
      workflowTestState.workspacePaneRenderSpy(
        props.workspace.sessionId,
        props.isCurrent,
      );
      return <actual.SessionWorkspacePane {...props} />;
    }),
  };
});
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: vi.fn().mockResolvedValue(true),
    onFocusChanged: () => Promise.resolve(() => undefined),
  }),
}));
vi.mock("../../../shared/agent-skills/managed-skill-commands", () => ({
  listSessionSkillReceipts: vi.fn().mockResolvedValue({ receipts: [] }),
}));
vi.mock("../session-workspace/session-workspace-commands", () => ({
  CODE_WORKSPACE_ROOTS_UPDATED_EVENT: "code-workspace-roots-updated",
  COMMIT_HISTORY_PAGE_SIZE: 50,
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
    nodes: [],
  }),
  listCodeWorkspaceRoots: vi.fn().mockResolvedValue({ roots: [] }),
  readProjectWorktreeDiff: vi.fn(),
  readProjectWorktreeFile: vi.fn(),
}));

function makeMemberTab(
  sessionId: number,
  label: string,
): SessionWorkspaceMemberTab {
  return {
    id: makeMemberWorkspaceTab(sessionId),
    sessionId,
    label,
    status: "running",
    content: null,
  };
}

function installManualRafQueue() {
  let nextId = 1;
  const callbacks = new Map<number, FrameRequestCallback>();

  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    callbacks.delete(id);
  });

  return {
    flushAll: () => {
      for (const [id, cb] of [...callbacks.entries()]) {
        callbacks.delete(id);
        cb(performance.now());
      }
    },
  };
}

describe("resolveMemberTabsForPane 与 SingleWindowSessionsPane 渲染隔离", () => {
  beforeEach(() => {
    clearSessionWorkspaceCacheForTest();
    clearSessionToolTabsCacheForTest();
    window.document.body.style.cursor = "";
    window.document.body.style.userSelect = "";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.document.body.style.cursor = "";
    window.document.body.style.userSelect = "";
  });

  it("resolveMemberTabsForPane 对缺省条件直返，并缓存 onOpenFilePath 与未变更 tab 对象", () => {
    const openFilePathForSession = vi.fn();
    const tab1 = makeMemberTab(501, "开发");
    const tab2 = makeMemberTab(502, "测试");
    const tab3 = makeMemberTab(503, "审查");
    const initialTabs = [tab1, tab2, tab3];

    const capturedContexts = new Map<number, MemberTabRenderContext[]>();
    const renderMember = vi.fn(
      (memberId: number, context: MemberTabRenderContext): ReactNode => {
        const list = capturedContexts.get(memberId) ?? [];
        list.push(context);
        capturedContexts.set(memberId, list);
        return <div data-testid={`member-${memberId}`} />;
      },
    );

    // 1. 缺省边界：selectedSessionId === null、memberTabs === undefined、renderMemberTabContent === undefined
    expect(
      resolveMemberTabsForPane({
        selectedSessionId: null,
        memberTabs: initialTabs,
        activeMemberSessionId: 501,
        isActivityVisible: true,
        renderMemberTabContent: renderMember,
        openFilePathForSession,
      }),
    ).toBe(initialTabs);

    expect(
      resolveMemberTabsForPane({
        selectedSessionId: 10,
        memberTabs: undefined,
        activeMemberSessionId: 501,
        isActivityVisible: true,
        renderMemberTabContent: renderMember,
        openFilePathForSession,
      }),
    ).toBeUndefined();

    expect(
      resolveMemberTabsForPane({
        selectedSessionId: 10,
        memberTabs: initialTabs,
        activeMemberSessionId: 501,
        isActivityVisible: true,
        renderMemberTabContent: undefined,
        openFilePathForSession,
      }),
    ).toBe(initialTabs);
    expect(renderMember).not.toHaveBeenCalled();

    // 2. 首次解析与重复调用复用全部 tab 对象及稳定的 onOpenFilePath
    const firstResolved = resolveMemberTabsForPane({
      selectedSessionId: 10,
      memberTabs: initialTabs,
      activeMemberSessionId: 501,
      isActivityVisible: true,
      renderMemberTabContent: renderMember,
      openFilePathForSession,
    })!;
    expect(renderMember).toHaveBeenCalledTimes(3);
    expect(capturedContexts.get(501)?.[0].isActive).toBe(true);
    expect(capturedContexts.get(502)?.[0].isActive).toBe(false);
    expect(capturedContexts.get(503)?.[0].isActive).toBe(false);

    const stableOpenFn = capturedContexts.get(501)![0].onOpenFilePath;
    stableOpenFn(501, "src/main.ts");
    expect(openFilePathForSession).toHaveBeenCalledWith(10, "src/main.ts", 501);

    const repeatResolved = resolveMemberTabsForPane({
      selectedSessionId: 10,
      memberTabs: initialTabs,
      activeMemberSessionId: 501,
      isActivityVisible: true,
      renderMemberTabContent: renderMember,
      openFilePathForSession,
    })!;
    expect(renderMember).toHaveBeenCalledTimes(3);
    expect(repeatResolved[0]).toBe(firstResolved[0]);
    expect(repeatResolved[1]).toBe(firstResolved[1]);
    expect(repeatResolved[2]).toBe(firstResolved[2]);

    // 3. activeMemberSessionId 从 501 切到 502：仅 501 和 502 重建，503 复用原对象且不重调 renderMember
    const switchedResolved = resolveMemberTabsForPane({
      selectedSessionId: 10,
      memberTabs: initialTabs,
      activeMemberSessionId: 502,
      isActivityVisible: true,
      renderMemberTabContent: renderMember,
      openFilePathForSession,
    })!;
    expect(renderMember).toHaveBeenCalledTimes(5);
    expect(switchedResolved[0]).not.toBe(firstResolved[0]);
    expect(switchedResolved[1]).not.toBe(firstResolved[1]);
    expect(switchedResolved[2]).toBe(firstResolved[2]);
    expect(capturedContexts.get(502)?.[1].onOpenFilePath).toBe(stableOpenFn);

    // 4. isActivityVisible 变为 false：仅 502 的 isActive 变更，501 与 503 复用
    const hiddenResolved = resolveMemberTabsForPane({
      selectedSessionId: 10,
      memberTabs: initialTabs,
      activeMemberSessionId: 502,
      isActivityVisible: false,
      renderMemberTabContent: renderMember,
      openFilePathForSession,
    })!;
    expect(renderMember).toHaveBeenCalledTimes(6);
    expect(hiddenResolved[0]).toBe(switchedResolved[0]);
    expect(hiddenResolved[1]).not.toBe(switchedResolved[1]);
    expect(hiddenResolved[2]).toBe(firstResolved[2]);

    // 5. selectedSessionId 变更（同 tab 引用）触发 onOpenFilePath 失效并重新绑定
    const sessionChangedResolved = resolveMemberTabsForPane({
      selectedSessionId: 20,
      memberTabs: initialTabs,
      activeMemberSessionId: 502,
      isActivityVisible: false,
      renderMemberTabContent: renderMember,
      openFilePathForSession,
    })!;
    expect(renderMember).toHaveBeenCalledTimes(9);
    expect(sessionChangedResolved[2]).not.toBe(firstResolved[2]);
    const newSessionOpenFn = capturedContexts.get(503)?.[1].onOpenFilePath;
    expect(newSessionOpenFn).not.toBe(stableOpenFn);
    newSessionOpenFn?.(503, "src/review.ts");
    expect(openFilePathForSession).toHaveBeenLastCalledWith(
      20,
      "src/review.ts",
      503,
    );

    // 6. openFilePathForSession 变更触发 onOpenFilePath 失效
    const nextOpenFn = vi.fn();
    const openFnChangedResolved = resolveMemberTabsForPane({
      selectedSessionId: 20,
      memberTabs: initialTabs,
      activeMemberSessionId: 502,
      isActivityVisible: false,
      renderMemberTabContent: renderMember,
      openFilePathForSession: nextOpenFn,
    })!;
    expect(renderMember).toHaveBeenCalledTimes(12);
    expect(openFnChangedResolved[0]).not.toBe(sessionChangedResolved[0]);

    // 7. renderMemberTabContent 引用变更触发重建
    const nextRenderMember = vi.fn((memberId: number) => (
      <div data-testid={`member-v2-${memberId}`} />
    ));
    const rendererChangedResolved = resolveMemberTabsForPane({
      selectedSessionId: 20,
      memberTabs: initialTabs,
      activeMemberSessionId: 502,
      isActivityVisible: false,
      renderMemberTabContent: nextRenderMember,
      openFilePathForSession: nextOpenFn,
    })!;
    expect(nextRenderMember).toHaveBeenCalledTimes(3);
    expect(rendererChangedResolved[0]).not.toBe(openFnChangedResolved[0]);

    // 8. activeSubagentTarget 仅影响命中的成员 501，其他成员 502/503 复用原对象
    const sub1Resolved = resolveMemberTabsForPane({
      selectedSessionId: 20,
      memberTabs: initialTabs,
      activeMemberSessionId: 502,
      activeSubagentTarget: { sourceSessionId: 501, subagentId: "sub-1" },
      isActivityVisible: false,
      renderMemberTabContent: nextRenderMember,
      openFilePathForSession: nextOpenFn,
    })!;
    expect(nextRenderMember).toHaveBeenCalledTimes(4);
    expect(sub1Resolved[0]).not.toBe(rendererChangedResolved[0]);
    expect(sub1Resolved[1]).toBe(rendererChangedResolved[1]);
    expect(sub1Resolved[2]).toBe(rendererChangedResolved[2]);

    const sub2Resolved = resolveMemberTabsForPane({
      selectedSessionId: 20,
      memberTabs: initialTabs,
      activeMemberSessionId: 502,
      activeSubagentTarget: { sourceSessionId: 501, subagentId: "sub-2" },
      isActivityVisible: false,
      renderMemberTabContent: nextRenderMember,
      openFilePathForSession: nextOpenFn,
    })!;
    expect(nextRenderMember).toHaveBeenCalledTimes(5);
    expect(sub2Resolved[0]).not.toBe(sub1Resolved[0]);
    expect(sub2Resolved[1]).toBe(sub1Resolved[1]);
    expect(sub2Resolved[2]).toBe(sub1Resolved[2]);

    // 9. onOpenSubagentTab / onSessionSubagentsChange 引用变更触发重建
    const onOpenSubagentTab = vi.fn();
    const openSubChanged = resolveMemberTabsForPane({
      selectedSessionId: 20,
      memberTabs: initialTabs,
      activeMemberSessionId: 502,
      activeSubagentTarget: { sourceSessionId: 501, subagentId: "sub-2" },
      isActivityVisible: false,
      renderMemberTabContent: nextRenderMember,
      openFilePathForSession: nextOpenFn,
      onOpenSubagentTab,
    })!;
    expect(nextRenderMember).toHaveBeenCalledTimes(8);
    expect(openSubChanged[0]).not.toBe(sub2Resolved[0]);

    const onSessionSubagentsChange = vi.fn();
    const reportChanged = resolveMemberTabsForPane({
      selectedSessionId: 20,
      memberTabs: initialTabs,
      activeMemberSessionId: 502,
      activeSubagentTarget: { sourceSessionId: 501, subagentId: "sub-2" },
      isActivityVisible: false,
      renderMemberTabContent: nextRenderMember,
      openFilePathForSession: nextOpenFn,
      onOpenSubagentTab,
      onSessionSubagentsChange,
    })!;
    expect(nextRenderMember).toHaveBeenCalledTimes(11);
    expect(reportChanged[0]).not.toBe(openSubChanged[0]);
  });

  it("SingleWindowSessionsPane 在分栏拖拽提交与无关重渲染时保持 memberTabs 与下游 MemberTabPane 不重渲染，切 tab 不击穿其他成员", async () => {
    const user = userEvent.setup();
    const raf = installManualRafQueue();

    const host = makeAgentSession({
      sessionId: -30,
      projectId: 7,
      status: "running",
      title: "团队宿主",
    });
    const tab501 = makeMemberTab(501, "开发");
    const tab502 = makeMemberTab(502, "测试");
    const tab503 = makeMemberTab(503, "审查");
    const memberTabsBySessionId = {
      [-30]: [tab501, tab502, tab503],
    };

    const memberContentRenderSpy = vi.fn();
    function MemberContentBox({
      memberId,
      isActive,
    }: {
      memberId: number;
      isActive: boolean;
    }) {
      memberContentRenderSpy(memberId, isActive);
      return (
        <div
          data-active={String(isActive)}
          data-testid={`member-box-${memberId}`}
        />
      );
    }

    const renderMemberTabContent = vi.fn(
      (memberId: number, context: MemberTabRenderContext) => (
        <MemberContentBox memberId={memberId} isActive={context.isActive} />
      ),
    );
    const paneProfilerSpy = vi.fn();

    // 先验证 selectedSession === null 与省略 memberTabsBySessionId 分支
    const { rerender, container } = render(
      <I18nProvider fixedLocale="zh">
        <Profiler id="sessions-pane" onRender={paneProfilerSpy}>
          <SingleWindowSessionsPane
            allSessions={[host]}
            refreshSessions={vi.fn().mockResolvedValue([host])}
            selectedSession={null}
            setAllSessions={vi.fn()}
          />
        </Profiler>
      </I18nProvider>,
    );
    expect(
      screen.getByText("选择左侧会话，或新建一条会话开始工作。"),
    ).toBeInTheDocument();

    // 传入选中会话但省略 memberTabsBySessionId 与 renderMemberTabContent
    rerender(
      <I18nProvider fixedLocale="zh">
        <Profiler id="sessions-pane" onRender={paneProfilerSpy}>
          <SingleWindowSessionsPane
            allSessions={[host]}
            refreshSessions={vi.fn().mockResolvedValue([host])}
            selectedSession={host}
            setAllSessions={vi.fn()}
          />
        </Profiler>
      </I18nProvider>,
    );
    expect(screen.queryByRole("tab", { name: /开发/ })).toBeNull();

    // 传入静态 memberTabsBySessionId 但省略 renderMemberTabContent：直出自带 content
    rerender(
      <I18nProvider fixedLocale="zh">
        <Profiler id="sessions-pane" onRender={paneProfilerSpy}>
          <SingleWindowSessionsPane
            allSessions={[host]}
            memberTabsBySessionId={{
              [-30]: [
                {
                  ...tab501,
                  content: <div data-testid="static-member-content-501" />,
                },
              ],
            }}
            refreshSessions={vi.fn().mockResolvedValue([host])}
            selectedSession={host}
            setAllSessions={vi.fn()}
          />
        </Profiler>
      </I18nProvider>,
    );
    expect(screen.getByTestId("static-member-content-501")).toBeInTheDocument();

    // 传入完整 memberTabsBySessionId 与 renderMemberTabContent
    rerender(
      <I18nProvider fixedLocale="zh">
        <Profiler id="sessions-pane" onRender={paneProfilerSpy}>
          <SingleWindowSessionsPane
            allSessions={[host]}
            memberTabsBySessionId={memberTabsBySessionId}
            refreshSessions={vi.fn().mockResolvedValue([host])}
            renderMemberTabContent={renderMemberTabContent}
            selectedSession={host}
            setAllSessions={vi.fn()}
          />
        </Profiler>
      </I18nProvider>,
    );

    expect(renderMemberTabContent).toHaveBeenCalledTimes(3);
    expect(memberContentRenderSpy).toHaveBeenCalledTimes(3);

    // 打开右侧栏以渲染分栏 splitter
    await user.click(screen.getByRole("button", { name: "当前执行任务" }));
    const splitter = screen.getByRole("separator", {
      name: "调整会话侧边栏宽度",
    });
    const workspaceSection = container.querySelector(
      "section.agents-workspace",
    ) as HTMLElement;

    const rendersAfterDrawerOpen = paneProfilerSpy.mock.calls.length;
    const memberCallsBeforeDrag = memberContentRenderSpy.mock.calls.length;
    const renderCallbackCallsBeforeDrag =
      renderMemberTabContent.mock.calls.length;

    // 拖拽中：CSS 变量实时更新（rtl 方向），顶层 pane 与成员内容零重渲染
    fireEvent.mouseDown(splitter, { button: 0, clientX: 500 });
    fireEvent.mouseMove(window, { clientX: 430 });
    act(() => {
      raf.flushAll();
    });
    expect(
      workspaceSection.style.getPropertyValue("--session-side-panel-width"),
    ).toBe("470px");
    expect(splitter).toHaveAttribute("aria-valuenow", "400");
    expect(paneProfilerSpy.mock.calls.length).toBe(rendersAfterDrawerOpen);
    expect(memberContentRenderSpy.mock.calls.length).toBe(
      memberCallsBeforeDrag,
    );

    // mouseup 提交一次宽度：顶层提交 1 次且同步 aria-valuenow，但下游成员 Tab 零重建/零重渲染
    fireEvent.mouseUp(window);
    expect(splitter).toHaveAttribute("aria-valuenow", "470");
    expect(paneProfilerSpy.mock.calls.length).toBe(rendersAfterDrawerOpen + 1);
    expect(renderMemberTabContent.mock.calls.length).toBe(
      renderCallbackCallsBeforeDrag,
    );
    expect(memberContentRenderSpy.mock.calls.length).toBe(
      memberCallsBeforeDrag,
    );

    // 父组件以同 sessionId 的新 selectedSession 对象与新 emptyStateMessage 重渲染：不重建 memberTabs
    rerender(
      <I18nProvider fixedLocale="zh">
        <Profiler id="sessions-pane" onRender={paneProfilerSpy}>
          <SingleWindowSessionsPane
            allSessions={[host]}
            emptyStateMessage="无关更新"
            memberTabsBySessionId={memberTabsBySessionId}
            refreshSessions={vi.fn().mockResolvedValue([host])}
            renderMemberTabContent={renderMemberTabContent}
            selectedSession={{ ...host, lastActiveAt: host.lastActiveAt + 1 }}
            setAllSessions={vi.fn()}
          />
        </Profiler>
      </I18nProvider>,
    );
    expect(renderMemberTabContent.mock.calls.length).toBe(
      renderCallbackCallsBeforeDrag,
    );
    expect(memberContentRenderSpy.mock.calls.length).toBe(
      memberCallsBeforeDrag,
    );

    // 切换到成员 Tab 501，再切换到 502：仅受影响成员渲染，未变成员 503 不重渲染
    memberContentRenderSpy.mockClear();
    renderMemberTabContent.mockClear();

    await user.click(screen.getByRole("tab", { name: /开发/ }));
    expect(screen.getByTestId("member-box-501")).toHaveAttribute(
      "data-active",
      "true",
    );
    expect(memberContentRenderSpy.mock.calls.map(([id]) => id)).toEqual([501]);

    memberContentRenderSpy.mockClear();
    await user.click(screen.getByRole("tab", { name: /测试/ }));
    expect(screen.getByTestId("member-box-501")).toHaveAttribute(
      "data-active",
      "false",
    );
    expect(screen.getByTestId("member-box-502")).toHaveAttribute(
      "data-active",
      "true",
    );
    expect(memberContentRenderSpy.mock.calls.map(([id]) => id)).toEqual([
      501, 502,
    ]);
    expect(memberContentRenderSpy).not.toHaveBeenCalledWith(
      503,
      expect.anything(),
    );
  });

  it("小队模式下携带 renderMemberTabContent 时仅解析一次并完整透传 Subagent 上下文，无关重渲染命中 WeakMap 不击穿 SessionWorkspacePane memo", async () => {
    const host = makeAgentSession({ sessionId: -31, projectId: 1 });
    const member501 = makeAgentSession({ sessionId: 501, projectId: 1 });
    const tab501 = makeMemberTab(501, "开发");
    const memberTabsBySessionId = { [-31]: [tab501] };
    const executionMetaBySessionId = {
      [-31]: { kind: "team" as const, teamName: "核心小队" },
    };
    const teamMembersBySessionId = {
      [-31]: [
        {
          nodeId: "n-dev",
          name: "开发节点",
          memberName: "开发",
          status: "running" as const,
          sessionId: 501,
        },
      ],
    };
    const capturedContexts: MemberTabRenderContext[] = [];
    const contentRenderSpy = vi.fn();
    function TeamMemberContentBox({
      memberId,
      activeSubagentId,
    }: {
      memberId: number;
      activeSubagentId?: string | null;
    }) {
      contentRenderSpy(memberId, activeSubagentId);
      return (
        <div
          data-active-subagent={activeSubagentId ?? ""}
          data-testid={`team-member-box-${memberId}`}
        />
      );
    }
    const renderMemberTabContent = vi.fn(
      (memberId: number, context: MemberTabRenderContext) => {
        capturedContexts.push(context);
        return (
          <TeamMemberContentBox
            activeSubagentId={context.activeSubagentId}
            memberId={memberId}
          />
        );
      },
    );
    const refreshSessions = vi.fn().mockResolvedValue([host, member501]);
    const setAllSessions = vi.fn();
    const allSessions = [host, member501];

    workflowTestState.workspacePaneRenderSpy.mockClear();
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={allSessions}
          executionMetaBySessionId={executionMetaBySessionId}
          memberTabsBySessionId={memberTabsBySessionId}
          refreshSessions={refreshSessions}
          renderMemberTabContent={renderMemberTabContent}
          selectedSession={host}
          setAllSessions={setAllSessions}
          teamMembersBySessionId={teamMembersBySessionId}
        />
      </I18nProvider>,
    );

    expect(renderMemberTabContent).toHaveBeenCalledTimes(1);
    expect(capturedContexts[0]?.activeSubagentId).toBeNull();
    expect(capturedContexts[0]?.onOpenSubagentTab).toBeTypeOf("function");
    expect(capturedContexts[0]?.onSessionSubagentsChange).toBeTypeOf(
      "function",
    );
    const initialOpenSubagentTab = capturedContexts[0]!.onOpenSubagentTab!;
    const initialReportSubagents =
      capturedContexts[0]!.onSessionSubagentsChange!;

    const contentCallsBeforeRerender = contentRenderSpy.mock.calls.length;
    workflowTestState.workspacePaneRenderSpy.mockClear();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={allSessions}
          emptyStateMessage="无关提示变更"
          executionMetaBySessionId={executionMetaBySessionId}
          memberTabsBySessionId={memberTabsBySessionId}
          refreshSessions={refreshSessions}
          renderMemberTabContent={renderMemberTabContent}
          selectedSession={host}
          setAllSessions={setAllSessions}
          teamMembersBySessionId={teamMembersBySessionId}
        />
      </I18nProvider>,
    );

    expect(renderMemberTabContent).toHaveBeenCalledTimes(1);
    expect(contentRenderSpy.mock.calls.length).toBe(contentCallsBeforeRerender);
    expect(workflowTestState.workspacePaneRenderSpy).not.toHaveBeenCalled();

    // 通过完整透传的 Subagent 上下文打开子代理 Tab，再触发无关重渲染仍命中 WeakMap
    act(() => {
      initialOpenSubagentTab(501, "sub-1");
    });

    await waitFor(() =>
      expect(renderMemberTabContent).toHaveBeenCalledTimes(2),
    );
    expect(capturedContexts[1]?.activeSubagentId).toBe("sub-1");
    expect(capturedContexts[1]?.onOpenSubagentTab).toBe(initialOpenSubagentTab);
    expect(capturedContexts[1]?.onSessionSubagentsChange).toBe(
      initialReportSubagents,
    );

    const contentCallsAfterSubagentOpen = contentRenderSpy.mock.calls.length;
    workflowTestState.workspacePaneRenderSpy.mockClear();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={allSessions}
          emptyStateMessage="再次无关提示变更"
          executionMetaBySessionId={executionMetaBySessionId}
          memberTabsBySessionId={memberTabsBySessionId}
          refreshSessions={refreshSessions}
          renderMemberTabContent={renderMemberTabContent}
          selectedSession={host}
          setAllSessions={setAllSessions}
          teamMembersBySessionId={teamMembersBySessionId}
        />
      </I18nProvider>,
    );

    expect(renderMemberTabContent).toHaveBeenCalledTimes(2);
    expect(contentRenderSpy.mock.calls.length).toBe(
      contentCallsAfterSubagentOpen,
    );
    expect(workflowTestState.workspacePaneRenderSpy).not.toHaveBeenCalled();
  });
});

function makeWorkflowNode(
  runId: number,
  nodeId: string,
  status: WorkflowRunNodeRecord["status"],
  sessionId: number | null,
): WorkflowRunNodeRecord {
  return {
    id: runId * 10 + (sessionId ?? 0),
    runId,
    nodeId,
    nodeOrder: 0,
    name: `节点-${nodeId}`,
    nodeType: "agent",
    status,
    attempt: 1,
    reworkCount: 0,
    maxReworks: 1,
    memberNameSnapshot: `成员-${nodeId}`,
    agentTypeSnapshot: "claude",
    sessionId,
    waitingReason: null,
    startedAt: 1000,
    finishedAt: null,
    updatedAt: 2000,
  } as unknown as WorkflowRunNodeRecord;
}

function makeWorkflowRun(
  id: number,
  anchorSessionId: number,
  nodes: WorkflowRunNodeRecord[],
): WorkflowRunDetail {
  return {
    run: {
      id,
      projectId: 1,
      issueId: 40,
      workflowNameSnapshot: "交付流",
      teamNameSnapshot: "小队",
      snapshot: {
        execution: { workflow: {}, team: {}, members: [] },
        overrides: [],
        skippedNodeIds: [],
        workspaceMode: "worktree",
        targetBranch: "main",
      },
      status: "running",
      revision: 1,
      activeNodeId: nodes[0]?.nodeId ?? "n0",
      anchorSessionId,
      workspaceMode: "worktree",
      workspacePath: "/tmp/wt",
      targetBranch: "main",
      startedAt: 1000,
      updatedAt: 2000,
    },
    nodes,
  } as unknown as WorkflowRunDetail;
}

function emitWorkflowRunUpdated(runId: number) {
  for (const entry of workflowTestState.listeners) {
    if (entry.eventName === WORKFLOW_RUN_UPDATED_EVENT) {
      entry.cb({ payload: { projectId: 1, issueId: 40, runId } });
    }
  }
}

describe("useSingleWindowWorkflowBridge 成员 Tab 回调稳定性与后台 SessionWorkspacePane 隔离", () => {
  const listWorkflowRunsMock = vi.mocked(listWorkflowRuns);

  beforeEach(() => {
    clearSessionWorkspaceCacheForTest();
    clearSessionToolTabsCacheForTest();
    workflowTestState.listeners.length = 0;
    workflowTestState.workspacePaneRenderSpy.mockClear();
    listWorkflowRunsMock.mockReset().mockResolvedValue({ runs: [] });
  });

  it("runsByDisplaySessionId 变更后 handleOpenMemberTab 与 handleCloseMemberTab 引用稳定并读取最新 detail.run.id", async () => {
    const anchor = makeAgentSession({
      sessionId: 100,
      projectId: 1,
      issueId: 40,
      status: "running",
      workflowRunNodeId: "run:30:node:n0:attempt:1",
    });
    const member501 = makeAgentSession({
      sessionId: 501,
      projectId: 1,
      issueId: 40,
      status: "running",
      title: "成员-501",
      workflowRunNodeId: "run:30:node:n1:attempt:1",
    });
    const member502 = makeAgentSession({
      sessionId: 502,
      projectId: 1,
      issueId: 40,
      status: "running",
      title: "成员-502",
      workflowRunNodeId: "run:31:node:n1:attempt:1",
    });
    const run30 = makeWorkflowRun(30, 100, [
      makeWorkflowNode(30, "n0", "running", 100),
      makeWorkflowNode(30, "n1", "running", 501),
    ]);
    const run31 = makeWorkflowRun(31, 100, [
      makeWorkflowNode(31, "n0", "running", 100),
      makeWorkflowNode(31, "n1", "running", 502),
    ]);
    listWorkflowRunsMock.mockResolvedValue({ runs: [run30] });

    const options: UseSingleWindowWorkflowBridgeOptions = {
      projects: [{ id: 1, hiddenInAll: false }],
      allSessions: [anchor, member501, member502],
      selectedSessionId: 100,
      activeView: "sessions",
      isDraftActive: false,
      projectScope: "all",
      unreadAttentionSessionIds: new Set(),
      attentionBadgeCount: 0,
      setSelectedSessionId: vi.fn(),
      onSelectRealSession: vi.fn(),
      onOpenRealSessionById: vi.fn().mockResolvedValue(undefined),
      onActivateSessionsView: vi.fn(),
      onTouchProjectMru: vi.fn(),
      refreshSessions: vi.fn().mockResolvedValue([]),
      loadLocalIssues: vi.fn().mockResolvedValue([]),
      onNoticeError: vi.fn(),
    };
    const wrapper = ({ children }: { children: ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );

    const { result } = renderHook(
      (props: UseSingleWindowWorkflowBridgeOptions) =>
        useSingleWindowWorkflowBridge(props),
      { initialProps: options, wrapper },
    );

    await waitFor(() =>
      expect(result.current.hiddenSessionIds.has(501)).toBe(true),
    );
    const initialOpen = result.current.sessionsPaneProps.onOpenMemberTab;
    const initialClose = result.current.sessionsPaneProps.onCloseMemberTab;

    act(() => {
      initialOpen(100, 501);
    });
    expect(
      result.current.sessionsPaneProps.memberTabsBySessionId[100]?.map(
        (tab) => tab.sessionId,
      ),
    ).toEqual([501]);

    // 切换 runsByDisplaySessionId[100] 指向新 Run 31，校验回调引用严格相等且读写最新 detail.run.id
    listWorkflowRunsMock.mockResolvedValue({ runs: [run31] });
    act(() => {
      emitWorkflowRunUpdated(31);
    });
    await waitFor(() =>
      expect(result.current.sessionsPaneProps.memberTabsBySessionId[100]).toBe(
        undefined,
      ),
    );
    expect(result.current.sessionsPaneProps.onOpenMemberTab).toBe(initialOpen);
    expect(result.current.sessionsPaneProps.onCloseMemberTab).toBe(
      initialClose,
    );

    act(() => {
      initialOpen(100, 502);
    });
    expect(
      result.current.sessionsPaneProps.memberTabsBySessionId[100]?.map(
        (tab) => tab.sessionId,
      ),
    ).toEqual([502]);

    act(() => {
      initialClose(9999, 502);
      initialClose(100, 502);
    });
    expect(result.current.sessionsPaneProps.memberTabsBySessionId[100]).toBe(
      undefined,
    );
  });

  it("runsByDisplaySessionId 更新且仅变更当前会话时，后台保活 SessionWorkspacePane 零额外重渲染", async () => {
    const bgSession = makeAgentSession({
      sessionId: 201,
      projectId: 1,
      issueId: 41,
      status: "running",
      title: "后台会话",
    });
    const activeSession = makeAgentSession({
      sessionId: 202,
      projectId: 1,
      issueId: 40,
      status: "running",
      title: "当前会话",
      workflowRunNodeId: "run:40:node:n0:attempt:1",
    });
    const run40Member = makeAgentSession({
      sessionId: 502,
      projectId: 1,
      issueId: 40,
      status: "running",
      workflowRunNodeId: "run:40:node:n1:attempt:1",
    });
    const run41Member = makeAgentSession({
      sessionId: 503,
      projectId: 1,
      issueId: 40,
      status: "running",
      workflowRunNodeId: "run:41:node:n1:attempt:1",
    });
    const run40 = makeWorkflowRun(40, 202, [
      makeWorkflowNode(40, "n0", "running", 202),
      makeWorkflowNode(40, "n1", "running", 502),
    ]);
    const run41 = makeWorkflowRun(41, 202, [
      makeWorkflowNode(41, "n0", "running", 202),
      makeWorkflowNode(41, "n1", "running", 503),
    ]);
    listWorkflowRunsMock.mockResolvedValue({ runs: [run40] });

    const refreshSessions = vi.fn().mockResolvedValue([]);
    const setAllSessions = vi.fn();
    const setSelectedSessionId = vi.fn();
    const onSelectRealSession = vi.fn();
    const onOpenRealSessionById = vi.fn().mockResolvedValue(undefined);
    const onActivateSessionsView = vi.fn();
    const onTouchProjectMru = vi.fn();
    const loadLocalIssues = vi.fn().mockResolvedValue([]);
    const onNoticeError = vi.fn();
    const projects = [{ id: 1, hiddenInAll: false }];
    const unreadAttentionSessionIds = new Set<number>();

    function Harness({
      allSessions,
      selectedSessionId,
    }: {
      allSessions: ReturnType<typeof makeAgentSession>[];
      selectedSessionId: number;
    }) {
      const bridge = useSingleWindowWorkflowBridge({
        projects,
        allSessions,
        selectedSessionId,
        activeView: "sessions",
        isDraftActive: false,
        projectScope: "all",
        unreadAttentionSessionIds,
        attentionBadgeCount: 0,
        setSelectedSessionId,
        onSelectRealSession,
        onOpenRealSessionById,
        onActivateSessionsView,
        onTouchProjectMru,
        refreshSessions,
        loadLocalIssues,
        onNoticeError,
      });
      return (
        <I18nProvider fixedLocale="zh">
          <div data-testid="run40-settled">
            {String(bridge.hiddenSessionIds.has(502))}
          </div>
          <div data-testid="run41-settled">
            {String(bridge.hiddenSessionIds.has(503))}
          </div>
          <SingleWindowSessionsPane
            {...bridge.sessionsPaneProps}
            refreshSessions={refreshSessions}
            setAllSessions={setAllSessions}
          />
        </I18nProvider>
      );
    }

    const initialSessions = [
      bgSession,
      activeSession,
      run40Member,
      run41Member,
    ];
    const { rerender } = render(
      <Harness allSessions={initialSessions} selectedSessionId={201} />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("run40-settled")).toHaveTextContent("true"),
    );

    // 切到 202，使 201 转为后台保活（isCurrent=false）
    rerender(<Harness allSessions={initialSessions} selectedSessionId={202} />);
    workflowTestState.workspacePaneRenderSpy.mockClear();

    // 触发工作流运行态变更（runsByDisplaySessionId 换新对象）并仅更新 202
    const nextSessions = [
      bgSession,
      { ...activeSession, latestOutput: "新流式输出" },
      run40Member,
      run41Member,
    ];
    listWorkflowRunsMock.mockResolvedValue({ runs: [run41] });
    act(() => {
      emitWorkflowRunUpdated(41);
    });
    rerender(<Harness allSessions={nextSessions} selectedSessionId={202} />);
    await waitFor(() =>
      expect(screen.getByTestId("run41-settled")).toHaveTextContent("true"),
    );

    expect(
      workflowTestState.workspacePaneRenderSpy.mock.calls.filter(
        ([sessionId]) => sessionId === 201,
      ),
    ).toHaveLength(0);
  });
});
