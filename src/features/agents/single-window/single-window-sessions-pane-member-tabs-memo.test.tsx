import { Profiler, type ReactNode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import type { SessionWorkspaceMemberTab } from "../session-workspace/session-workspace-tabs";
import { makeMemberWorkspaceTab } from "../session-workspace/session-workspace-types";
import { clearSessionWorkspaceCacheForTest } from "../session-workspace/use-session-workspace-cache";
import { clearSessionToolTabsCacheForTest } from "../use-session-tool-tabs";
import { SingleWindowSessionsPane } from "./single-window-sessions-pane";
import {
  resolveMemberTabsForPane,
  type MemberTabRenderContext,
} from "./single-window-sessions-pane-props";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));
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
});
