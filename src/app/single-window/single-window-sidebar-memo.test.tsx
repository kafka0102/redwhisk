import { Profiler, type ReactNode } from "react";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  updateAgentSessionTitle,
  type AgentSessionListItem,
} from "../../features/agents/agent-session-commands";
import type { ExecutionAttentionContext } from "../../features/agents/single-window/execution-attention";
import type { ExecutionDisplayMeta } from "../../features/agents/single-window/execution-card-model";
import { I18nProvider } from "../../shared/i18n/i18n";
import { makeAgentSession } from "../../test/agent-session-fixture";
import { SingleWindowSidebar } from "./single-window-sidebar";
import {
  SingleWindowSidebarSessionRow,
  type SingleWindowSidebarSessionRowProps,
} from "./single-window-sidebar-session-row";
import {
  makeSingleWindowProjectItem,
  makeStandaloneSession,
} from "./single-window-test-fixtures";
import { toSingleWindowProjectSummary } from "./single-window-types";
import { useSingleWindowSessionRename } from "./use-single-window-session-rename";

const spies = vi.hoisted(() => ({
  rowViewModelCalls: [] as number[],
}));

vi.mock("../../features/agents/agent-session-commands", async (o) => ({
  ...(await o<typeof import("../../features/agents/agent-session-commands")>()),
  updateAgentSessionTitle: vi.fn(),
}));

vi.mock(
  "../../features/agents/single-window/execution-card-model",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../features/agents/single-window/execution-card-model")
      >();
    return {
      ...actual,
      resolveExecutionCardViewModel: (
        ...args: Parameters<typeof actual.resolveExecutionCardViewModel>
      ) => {
        spies.rowViewModelCalls.push(args[0].session.sessionId);
        return actual.resolveExecutionCardViewModel(...args);
      },
    };
  },
);

const updateAgentSessionTitleMock = vi.mocked(updateAgentSessionTitle);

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

function I18nWrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

describe("SingleWindowSidebar 分栏拖拽与 SessionRow memo 隔离", () => {
  beforeEach(() => {
    spies.rowViewModelCalls = [];
    updateAgentSessionTitleMock.mockReset();
    window.document.body.style.cursor = "";
    window.document.body.style.userSelect = "";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.document.body.style.cursor = "";
    window.document.body.style.userSelect = "";
  });

  it("SingleWindowSidebar 拖拽期间写 CSS 变量且零顶层重渲染，mouseup 与 blur 提交一次并同步 aria-valuenow", () => {
    const raf = installManualRafQueue();
    const project = toSingleWindowProjectSummary(
      makeSingleWindowProjectItem(1, "redwhisk"),
    );
    const session = makeStandaloneSession({
      sessionId: 101,
      projectId: 1,
      projectName: "redwhisk",
      title: "会话 A",
    });
    const onRender = vi.fn();

    const { container } = render(
      <Profiler id="sw-sidebar" onRender={onRender}>
        <SingleWindowSidebar
          projects={[project]}
          allSessions={[session]}
          projectScope="all"
          selectedSessionId={101}
          isDraftActive={false}
          onStartDraft={vi.fn()}
          onSelectSession={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </Profiler>,
      { wrapper: I18nWrapper },
    );

    const sidebarContainer = container.querySelector(
      ".sw-sidebar-container",
    ) as HTMLElement;
    const splitter = screen.getByRole("separator", { name: "调整侧边栏宽度" });
    const rendersBeforeDrag = onRender.mock.calls.length;
    spies.rowViewModelCalls = [];

    // 非左键忽略
    fireEvent.mouseDown(splitter, { button: 2, clientX: 230 });
    fireEvent.mouseMove(window, { clientX: 300 });
    act(() => {
      raf.flushAll();
    });
    expect(sidebarContainer.style.getPropertyValue("--sw-sidebar-width")).toBe(
      "230px",
    );
    expect(splitter).toHaveAttribute("aria-valuenow", "230");
    expect(onRender.mock.calls.length).toBe(rendersBeforeDrag);
    expect(spies.rowViewModelCalls).toEqual([]);

    // 左键拖拽期间更新 CSS 变量且不重渲染
    fireEvent.mouseDown(splitter, { button: 0, clientX: 230 });
    fireEvent.mouseMove(window, { clientX: 290 });
    act(() => {
      raf.flushAll();
    });
    fireEvent.mouseMove(window, { clientX: 320 });
    act(() => {
      raf.flushAll();
    });

    expect(sidebarContainer.style.getPropertyValue("--sw-sidebar-width")).toBe(
      "320px",
    );
    expect(splitter).toHaveAttribute("aria-valuenow", "230");
    expect(onRender.mock.calls.length).toBe(rendersBeforeDrag);
    expect(spies.rowViewModelCalls).toEqual([]);

    // mouseup 提交一次宽度并同步 aria-valuenow，且行组件由于 memo 不重渲染
    fireEvent.mouseUp(window);
    expect(splitter).toHaveAttribute("aria-valuenow", "320");
    expect(onRender.mock.calls.length).toBe(rendersBeforeDrag + 1);
    expect(spies.rowViewModelCalls).toEqual([]);

    // 再次拖拽通过 window.blur 提交
    fireEvent.mouseDown(splitter, { button: 0, clientX: 320 });
    fireEvent.mouseMove(window, { clientX: 260 });
    fireEvent(window, new Event("blur"));
    expect(splitter).toHaveAttribute("aria-valuenow", "260");
    expect(sidebarContainer.style.getPropertyValue("--sw-sidebar-width")).toBe(
      "260px",
    );
    expect(onRender.mock.calls.length).toBe(rendersBeforeDrag + 2);
    expect(spies.rowViewModelCalls).toEqual([]);
  });

  it("SingleWindowSidebarSessionRow 仅在自身关注集合成员或自身 props 变更时重渲染", () => {
    const projectA = toSingleWindowProjectSummary(
      makeSingleWindowProjectItem(1, "alpha"),
    );
    const projectB = toSingleWindowProjectSummary(
      makeSingleWindowProjectItem(2, "beta"),
    );
    const session101 = makeAgentSession({
      sessionId: 101,
      projectId: 1,
      projectName: "alpha",
      issueId: null,
      title: "Row 101",
      status: "running",
      isTurnRunning: false,
    });
    const onSelectSession = vi.fn();
    const onRenameSession = vi.fn().mockResolvedValue(undefined);
    const initialMeta: ExecutionDisplayMeta = { kind: "chat" };

    const baseAttention: ExecutionAttentionContext = {
      pendingPermissionSessionIds: new Set<number>(),
      externalWaitingConfirmSessionIds: new Set<number>(),
      unreadSoftConfirmSessionIds: new Set<number>(),
    };

    const baseProps: SingleWindowSidebarSessionRowProps = {
      session: session101,
      project: projectA,
      executionMeta: initialMeta,
      attentionContext: baseAttention,
      hasUnreadAttention: undefined,
      isActive: false,
      onSelectSession,
      onRenameSession,
    };

    const { rerender } = render(
      <SingleWindowSidebarSessionRow {...baseProps} />,
      {
        wrapper: I18nWrapper,
      },
    );
    expect(spies.rowViewModelCalls.length).toBeGreaterThanOrEqual(1);
    spies.rowViewModelCalls = [];

    // 1. 仅其他会话进入三个 Set：不触发 101 重渲染
    rerender(
      <SingleWindowSidebarSessionRow
        {...baseProps}
        attentionContext={{
          pendingPermissionSessionIds: new Set([202]),
          externalWaitingConfirmSessionIds: new Set([202]),
          unreadSoftConfirmSessionIds: new Set([202]),
        }}
      />,
    );
    expect(spies.rowViewModelCalls).toEqual([]);

    // 2. hasUnreadAttention 从 undefined 变为 false：等价布尔态，不重渲染
    rerender(
      <SingleWindowSidebarSessionRow
        {...baseProps}
        hasUnreadAttention={false}
      />,
    );
    expect(spies.rowViewModelCalls).toEqual([]);

    // 3. 101 进入 pendingPermissionSessionIds：触发重渲染
    rerender(
      <SingleWindowSidebarSessionRow
        {...baseProps}
        hasUnreadAttention={false}
        attentionContext={{
          ...baseAttention,
          pendingPermissionSessionIds: new Set([101]),
        }}
      />,
    );
    expect(spies.rowViewModelCalls).toEqual([101]);
    spies.rowViewModelCalls = [];

    // 4. 101 进入 externalWaitingConfirmSessionIds：触发重渲染
    rerender(
      <SingleWindowSidebarSessionRow
        {...baseProps}
        hasUnreadAttention={false}
        attentionContext={{
          pendingPermissionSessionIds: new Set([101]),
          externalWaitingConfirmSessionIds: new Set([101]),
          unreadSoftConfirmSessionIds: new Set(),
        }}
      />,
    );
    expect(spies.rowViewModelCalls).toEqual([101]);
    spies.rowViewModelCalls = [];

    // 5. externalWaitingConfirmSessionIds 与 unreadSoftConfirmSessionIds 省略时再次传同缺失态不重渲染
    const omittedProps: SingleWindowSidebarSessionRowProps = {
      ...baseProps,
      hasUnreadAttention: false,
      attentionContext: {
        pendingPermissionSessionIds: new Set(),
      },
    };
    rerender(<SingleWindowSidebarSessionRow {...omittedProps} />);
    expect(spies.rowViewModelCalls).toEqual([101]);
    spies.rowViewModelCalls = [];

    rerender(
      <SingleWindowSidebarSessionRow
        {...omittedProps}
        attentionContext={{
          pendingPermissionSessionIds: new Set([999]),
        }}
      />,
    );
    expect(spies.rowViewModelCalls).toEqual([]);

    // unreadSoftConfirmSessionIds 从 undefined 变成 new Set()（影响 review 空闲待确认）：触发重渲染
    rerender(
      <SingleWindowSidebarSessionRow
        {...omittedProps}
        attentionContext={{
          pendingPermissionSessionIds: new Set(),
          unreadSoftConfirmSessionIds: new Set(),
        }}
      />,
    );
    expect(spies.rowViewModelCalls).toEqual([101]);
    spies.rowViewModelCalls = [];

    // 101 进入 unreadSoftConfirmSessionIds（其余 Set 不变）：触发重渲染
    rerender(
      <SingleWindowSidebarSessionRow
        {...omittedProps}
        attentionContext={{
          pendingPermissionSessionIds: new Set(),
          unreadSoftConfirmSessionIds: new Set([101]),
        }}
      />,
    );
    expect(spies.rowViewModelCalls).toEqual([101]);
    spies.rowViewModelCalls = [];

    // 省略整个 attentionContext prop 与 hasUnreadAttention：默认不处于待确认或未读高亮态，且连续两次不重渲染
    const noAttentionProps: SingleWindowSidebarSessionRowProps = {
      session: session101,
      project: projectA,
      executionMeta: initialMeta,
      isActive: false,
      onSelectSession,
      onRenameSession,
    };
    rerender(<SingleWindowSidebarSessionRow {...noAttentionProps} />);
    expect(spies.rowViewModelCalls).toEqual([101]);
    expect(screen.getByRole("button")).not.toHaveClass("exec-item--attention");
    expect(
      screen.getByRole("button").querySelector(".exec-dot--in-progress"),
    ).not.toBeNull();
    spies.rowViewModelCalls = [];

    rerender(<SingleWindowSidebarSessionRow {...noAttentionProps} />);
    expect(spies.rowViewModelCalls).toEqual([]);

    // 6. 其余每个独立 prop 变更均能触发重渲染
    const updatedSession = { ...session101, title: "Row 101 v2" };
    rerender(
      <SingleWindowSidebarSessionRow
        {...noAttentionProps}
        session={updatedSession}
      />,
    );
    expect(spies.rowViewModelCalls).toEqual([101]);
    spies.rowViewModelCalls = [];

    rerender(
      <SingleWindowSidebarSessionRow
        {...noAttentionProps}
        session={updatedSession}
        project={projectB}
      />,
    );
    expect(spies.rowViewModelCalls).toEqual([101]);
    spies.rowViewModelCalls = [];

    const nextMeta: ExecutionDisplayMeta = { kind: "agent" };
    rerender(
      <SingleWindowSidebarSessionRow
        {...noAttentionProps}
        session={updatedSession}
        project={projectB}
        executionMeta={nextMeta}
      />,
    );
    expect(spies.rowViewModelCalls).toEqual([101]);
    spies.rowViewModelCalls = [];

    rerender(
      <SingleWindowSidebarSessionRow
        {...noAttentionProps}
        session={updatedSession}
        project={projectB}
        executionMeta={nextMeta}
        hasUnreadAttention={true}
      />,
    );
    expect(spies.rowViewModelCalls).toEqual([101]);
    expect(screen.getByRole("button")).toHaveClass("exec-item--attention");
    spies.rowViewModelCalls = [];

    rerender(
      <SingleWindowSidebarSessionRow
        {...noAttentionProps}
        session={updatedSession}
        project={projectB}
        executionMeta={nextMeta}
        hasUnreadAttention={true}
        isActive={true}
      />,
    );
    expect(spies.rowViewModelCalls).toEqual([101]);
    spies.rowViewModelCalls = [];

    const nextSelect = vi.fn();
    rerender(
      <SingleWindowSidebarSessionRow
        {...noAttentionProps}
        session={updatedSession}
        project={projectB}
        executionMeta={nextMeta}
        hasUnreadAttention={true}
        isActive={true}
        onSelectSession={nextSelect}
      />,
    );
    expect(spies.rowViewModelCalls).toEqual([101]);
    spies.rowViewModelCalls = [];

    rerender(
      <SingleWindowSidebarSessionRow
        {...noAttentionProps}
        session={updatedSession}
        project={projectB}
        executionMeta={nextMeta}
        hasUnreadAttention={true}
        isActive={true}
        onSelectSession={nextSelect}
        onRenameSession={vi.fn()}
      />,
    );
    expect(spies.rowViewModelCalls).toEqual([101]);
  });

  it("useSingleWindowSessionRename 在 allSessions 变更时保持回调引用稳定且读取最新列表，并与 SidebarRow memo 协同隔离无关行", async () => {
    const setAllSessions = vi.fn();
    const refreshSessions = vi.fn().mockResolvedValue([]);
    updateAgentSessionTitleMock.mockResolvedValue({
      sessionId: 102,
      title: "新标题",
    });

    const session101 = makeStandaloneSession({
      sessionId: 101,
      projectId: 1,
      projectName: "redwhisk",
      title: "会话 101",
    });
    const session102 = makeStandaloneSession({
      sessionId: 102,
      projectId: 1,
      projectName: "redwhisk",
      title: "会话 102",
    });

    const { result, rerender } = renderHook(
      ({ sessions }: { sessions: AgentSessionListItem[] }) =>
        useSingleWindowSessionRename({
          allSessions: sessions,
          setAllSessions,
          refreshSessions,
        }),
      {
        initialProps: { sessions: [session101] },
        wrapper: I18nWrapper,
      },
    );

    const stableRenameRef = result.current;
    const onSelectSession = vi.fn();

    const rowView = render(
      <SingleWindowSidebarSessionRow
        session={session101}
        isActive={false}
        onSelectSession={onSelectSession}
        onRenameSession={stableRenameRef}
      />,
      { wrapper: I18nWrapper },
    );
    expect(spies.rowViewModelCalls).toContain(101);
    spies.rowViewModelCalls = [];

    // allSessions 新增 102 后，onRenameSession 引用保持不变，未变更行 101 不重渲染
    rerender({ sessions: [session101, session102] });
    expect(result.current).toBe(stableRenameRef);

    rowView.rerender(
      <SingleWindowSidebarSessionRow
        session={session101}
        isActive={false}
        onSelectSession={onSelectSession}
        onRenameSession={result.current}
      />,
    );
    expect(spies.rowViewModelCalls).toEqual([]);

    // 使用稳定引用重命名新加入的会话 102，仍能命中最新 allSessionsRef
    await act(async () => {
      await stableRenameRef(102, "  新标题  ");
    });
    expect(updateAgentSessionTitleMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 102,
      title: "新标题",
    });
  });
});
