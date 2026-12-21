import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { listAgentSessions } from "../../features/agents/agent-session-commands";
import type { SingleWindowCompletionPromptsRenderProps } from "../../features/agents/single-window/single-window-sessions-pane";
import {
  listProjectChangeRequests,
  syncProjectChangeRequests,
} from "../../features/issues/change-request-commands";
import { listIssues } from "../../features/issues/issue-commands";
import {
  initializeLocalData,
  listProjects,
} from "../../features/project/project-commands";
import { getProjectIssueSourceSettings } from "../../features/settings/issue-source-commands";
import {
  getDefaultProjectTerminalsActivityState,
  type ProjectTerminalCardState,
} from "../../features/terminals/project-terminals-activity-state";
import { I18nProvider } from "../../shared/i18n/i18n";
import type { ProjectSummary } from "../app";
import { SingleWindowQuickJumpDialog } from "./single-window-quick-jump-dialog";
import {
  DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
  makeEmptyChangeRequestListResponse,
  makeSingleWindowProjectItem,
  makeStandaloneSession,
} from "./single-window-test-fixtures";
import type {
  SingleWindowPrimaryView,
  SingleWindowProjectScope,
} from "./single-window-types";
import { SingleWindowWorkbenchApp } from "./single-window-workbench-app";
import {
  findScopedSelectedSession,
  isSelectedSessionOutOfScope,
  shouldMarkTerminalProjectOpened,
  updateProjectTerminalsStateMap,
} from "./single-window-workbench-helpers";
import { useSingleWindowIssueNavigation } from "./use-single-window-issue-navigation";
import { useSingleWindowWorkbench } from "./use-single-window-workbench";

const renderSpies = vi.hoisted(() => ({
  headerRenders: 0,
  activityBarRenders: 0,
  terminalsHostRenders: 0,
  sidebarRenders: 0,
  i18nCalls: 0,
  dialogCalls: 0,
  rowViewModelCounts: new Map<number, number>(),
  capturedRenderCompletionPrompts: [] as Array<
    ((props: SingleWindowCompletionPromptsRenderProps) => unknown) | undefined
  >,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(vi.fn())),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../../shared/i18n/i18n", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../shared/i18n/i18n")>();
  const wrappedByOriginal = new WeakMap<
    ReturnType<typeof actual.useI18n>["t"],
    ReturnType<typeof actual.useI18n>["t"]
  >();
  return {
    ...actual,
    useI18n: () => {
      renderSpies.i18nCalls += 1;
      const result = actual.useI18n();
      let wrappedT = wrappedByOriginal.get(result.t);
      if (!wrappedT) {
        const origT = result.t;
        wrappedT = ((...args: Parameters<typeof origT>) => {
          if (args[0] === "singleWindow.primaryNavAriaLabel") {
            renderSpies.activityBarRenders += 1;
          }
          return origT(...args);
        }) as typeof origT;
        wrappedByOriginal.set(origT, wrappedT);
      }
      return { ...result, t: wrappedT };
    },
  };
});
vi.mock("../../features/app-update/use-update-status", () => ({
  useUpdateStatus: () => {
    renderSpies.headerRenders += 1;
    return { status: null, dismiss: vi.fn() };
  },
}));
vi.mock(
  "../../features/agents/session-workspace/session-terminal-panels-store",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../features/agents/session-workspace/session-terminal-panels-store")
      >();
    return {
      ...actual,
      useSessionTerminalPanelsSnapshot: () => {
        renderSpies.terminalsHostRenders += 1;
        return actual.useSessionTerminalPanelsSnapshot();
      },
    };
  },
);
vi.mock(
  "../../shared/layout/use-css-var-splitter-drag",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../shared/layout/use-css-var-splitter-drag")
      >();
    return {
      ...actual,
      useCssVarSplitterDrag: (
        ...args: Parameters<typeof actual.useCssVarSplitterDrag>
      ) => {
        renderSpies.sidebarRenders += 1;
        return actual.useCssVarSplitterDrag(...args);
      },
    };
  },
);
vi.mock("@/components/ui/dialog", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/ui/dialog")>();
  return {
    ...actual,
    Dialog: (props: Parameters<typeof actual.Dialog>[0]) => {
      renderSpies.dialogCalls += 1;
      return <actual.Dialog {...props} />;
    },
  };
});
vi.mock("../../features/agents/agent-session-commands", () => ({
  listAgentSessions: vi.fn(),
  updateAgentSessionTitle: vi.fn(),
}));
vi.mock("../../features/issues/issue-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../features/issues/issue-commands")
    >();
  return {
    ...actual,
    listIssues: vi.fn(),
  };
});
vi.mock("../../features/issues/change-request-commands", () => ({
  CHANGE_REQUEST_SYNC_CHANGED_EVENT: "change-request-sync-changed",
  listProjectChangeRequests: vi.fn(),
  syncProjectChangeRequests: vi.fn(),
}));
vi.mock("../../features/settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings: vi.fn(),
}));
vi.mock("../../features/project/project-commands", () => ({
  createProject: vi.fn(),
  getProjectIcon: vi.fn(async ({ projectId }: { projectId: number }) => ({
    projectId,
    dataUri: null,
  })),
  initializeLocalData: vi.fn(),
  listProjects: vi.fn(),
  validateProjectRepoPath: vi.fn(),
}));
vi.mock("../../features/terminals/project-terminals-activity", () => ({
  ProjectTerminalsActivity: () => <div data-testid="mock-terminals-activity" />,
}));
vi.mock(
  "../../features/agents/single-window/single-window-sessions-pane",
  () => ({
    SingleWindowSessionsPane: ({
      selectedSession,
      renderCompletionPrompts,
    }: {
      selectedSession: { sessionId: number } | null;
      renderCompletionPrompts?: (
        props: SingleWindowCompletionPromptsRenderProps,
      ) => unknown;
    }) => {
      renderSpies.capturedRenderCompletionPrompts.push(renderCompletionPrompts);
      return (
        <div data-testid="mock-sessions-pane">
          {selectedSession ? `session:${selectedSession.sessionId}` : "none"}
        </div>
      );
    },
  }),
);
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
        const id = args[0].session.sessionId;
        renderSpies.rowViewModelCounts.set(
          id,
          (renderSpies.rowViewModelCounts.get(id) ?? 0) + 1,
        );
        return actual.resolveExecutionCardViewModel(...args);
      },
    };
  },
);

const initializeLocalDataMock = vi.mocked(initializeLocalData);
const listProjectsMock = vi.mocked(listProjects);
const listAgentSessionsMock = vi.mocked(listAgentSessions);
const listIssuesMock = vi.mocked(listIssues);
const listProjectChangeRequestsMock = vi.mocked(listProjectChangeRequests);
const syncProjectChangeRequestsMock = vi.mocked(syncProjectChangeRequests);
const getProjectIssueSourceSettingsMock = vi.mocked(
  getProjectIssueSourceSettings,
);

const PROJECT_1 = makeSingleWindowProjectItem(1, "proj-a");
const PROJECT_2 = makeSingleWindowProjectItem(2, "proj-b");

const SESSION_S1_P1 = makeStandaloneSession({
  sessionId: 101,
  projectId: 1,
  projectName: "proj-a",
  title: "S1-P1",
});
const SESSION_S2_P1 = makeStandaloneSession({
  sessionId: 102,
  projectId: 1,
  projectName: "proj-a",
  title: "S2-P1",
});
const SESSION_S3_P2 = makeStandaloneSession({
  sessionId: 201,
  projectId: 2,
  projectName: "proj-b",
  title: "S3-P2",
});
const SESSION_S4_P2 = makeStandaloneSession({
  sessionId: 202,
  projectId: 2,
  projectName: "proj-b",
  title: "S4-P2",
});

const QUICK_JUMP_PROJECTS: ProjectSummary[] = [
  {
    id: 1,
    name: "Alpha",
    path: "/tmp/alpha",
    worktreeLocation: "repo_sibling",
    worktreeSetupCommand: "",
    recentOpenedAt: "Opened",
    status: "available",
  },
];

describe("AC-07 前端切卡 React.memo 隔离与隐藏弹窗早退", () => {
  beforeEach(() => {
    renderSpies.headerRenders = 0;
    renderSpies.activityBarRenders = 0;
    renderSpies.terminalsHostRenders = 0;
    renderSpies.sidebarRenders = 0;
    renderSpies.i18nCalls = 0;
    renderSpies.dialogCalls = 0;
    renderSpies.rowViewModelCounts.clear();
    renderSpies.capturedRenderCompletionPrompts = [];

    initializeLocalDataMock.mockReset().mockResolvedValue({
      databaseExists: true,
      currentVersion: "1",
      appliedVersions: ["1"],
    });
    listProjectsMock.mockReset().mockResolvedValue({
      projects: [PROJECT_1, PROJECT_2],
    });
    listAgentSessionsMock.mockReset().mockResolvedValue({
      sessions: [SESSION_S1_P1, SESSION_S2_P1, SESSION_S3_P2, SESSION_S4_P2],
    });
    listIssuesMock.mockReset().mockResolvedValue({ issues: [] });
    listProjectChangeRequestsMock
      .mockReset()
      .mockResolvedValue(makeEmptyChangeRequestListResponse());
    syncProjectChangeRequestsMock.mockReset().mockResolvedValue({
      outcome: "skipped",
      errorCode: null,
    });
    getProjectIssueSourceSettingsMock
      .mockReset()
      .mockResolvedValue(DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS);
  });

  it("SingleWindowQuickJumpDialog 在 open={false} 时返回 null 且不挂载 Dialog，open={true} 时渲染目标按钮，无关重渲染被 memo 跳过", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onSelectProjectTab = vi.fn();

    function Harness() {
      const [open, setOpen] = useState(false);
      const [tick, setTick] = useState(0);
      return (
        <I18nProvider fixedLocale="zh">
          <button type="button" onClick={() => setOpen((v) => !v)}>
            toggle-dialog
          </button>
          <button type="button" onClick={() => setTick((v) => v + 1)}>
            tick-{tick}
          </button>
          <SingleWindowQuickJumpDialog
            open={open}
            onOpenChange={onOpenChange}
            projects={QUICK_JUMP_PROJECTS}
            onSelectProjectTab={onSelectProjectTab}
          />
        </I18nProvider>
      );
    }

    const { container } = render(<Harness />);
    expect(renderSpies.dialogCalls).toBe(0);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Alpha/ }),
    ).not.toBeInTheDocument();
    expect(container.querySelector('[data-slot="dialog"]')).toBeNull();

    const rendersAfterClosedMount = renderSpies.i18nCalls;
    expect(rendersAfterClosedMount).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: /tick-/ }));
    expect(renderSpies.i18nCalls).toBe(rendersAfterClosedMount);

    await user.click(screen.getByRole("button", { name: "toggle-dialog" }));
    expect(
      await screen.findByRole("button", { name: /Alpha.*代码/ }),
    ).toBeInTheDocument();
    expect(renderSpies.dialogCalls).toBeGreaterThan(0);
  });

  it("useSingleWindowIssueNavigation 在状态未变化时返回严格 === 的稳定对象引用", () => {
    const { result, rerender } = renderHook(() => {
      const projectScopeRef = useRef<SingleWindowProjectScope>("all");
      const setProjectScope = useRef(vi.fn()).current;
      const onTouchProjectMru = useRef(vi.fn()).current;
      const setActiveView = useRef(
        vi.fn<(value: React.SetStateAction<SingleWindowPrimaryView>) => void>(),
      ).current;
      return useSingleWindowIssueNavigation({
        projectScopeRef,
        workspaceProjectId: 1,
        setProjectScope,
        onTouchProjectMru,
        setActiveView,
      });
    });

    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });

  it("useSingleWindowWorkbench 回调引用稳定且同帧与切卡后均读取最新 activeViewRef / selectedSessionIdRef", () => {
    const { result } = renderHook(() => useSingleWindowWorkbench(), {
      wrapper: ({ children }) => (
        <I18nProvider fixedLocale="zh">{children}</I18nProvider>
      ),
    });

    const initialSelectPrimaryView = result.current.handleSelectPrimaryView;
    const initialSelectProjectScope = result.current.handleSelectProjectScope;
    const initialJumpToProjectView = result.current.jumpToProjectView;

    act(() => {
      result.current.setAllSessions([SESSION_S1_P1, SESSION_S3_P2]);
    });

    act(() => {
      result.current.handleSelectPrimaryView("issues");
    });
    expect(result.current.issuesReturnSignal).toBe(1);
    expect(result.current.handleSelectPrimaryView).toBe(
      initialSelectPrimaryView,
    );
    expect(result.current.handleSelectProjectScope).toBe(
      initialSelectProjectScope,
    );
    expect(result.current.jumpToProjectView).toBe(initialJumpToProjectView);

    act(() => {
      result.current.handleSelectSession(SESSION_S1_P1);
    });
    expect(result.current.selectedSessionId).toBe(SESSION_S1_P1.sessionId);
    expect(result.current.handleSelectPrimaryView).toBe(
      initialSelectPrimaryView,
    );

    act(() => {
      result.current.handleSelectPrimaryView("issues");
      result.current.handleSelectPrimaryView("issues");
    });
    expect(result.current.issuesReturnSignal).toBe(2);

    act(() => {
      result.current.handleSelectProjectScope(1);
      result.current.handleSelectSession(SESSION_S3_P2);
    });
    act(() => {
      result.current.handleSelectPrimaryView("issues");
      result.current.handleSelectPrimaryView("sessions");
    });
    expect(result.current.selectedSessionId).toBeNull();
  });

  it("single-window-workbench-helpers 覆盖空值、未命中、范围内外、终端打开与状态映射分支", () => {
    const sessions = [SESSION_S1_P1, SESSION_S3_P2];

    expect(isSelectedSessionOutOfScope(sessions, null, 1)).toBe(false);
    expect(isSelectedSessionOutOfScope(sessions, 999, 1)).toBe(false);
    expect(isSelectedSessionOutOfScope(sessions, 101, 1)).toBe(false);
    expect(isSelectedSessionOutOfScope(sessions, 201, 1)).toBe(true);

    expect(findScopedSelectedSession(sessions, null, 1)).toBeNull();
    expect(findScopedSelectedSession(sessions, 999, 1)).toBeNull();
    expect(findScopedSelectedSession(sessions, 101, 1)).toBe(SESSION_S1_P1);
    expect(findScopedSelectedSession(sessions, 201, 1)).toBeNull();

    const baseState = {
      ...getDefaultProjectTerminalsActivityState(),
      hasHydrated: true,
    };
    const makeCard = (sessionId: number): ProjectTerminalCardState => ({
      configId: 1,
      launchCommand: "zsh",
      name: "shell",
      sessionId,
      workingDir: "/tmp/proj-a",
    });
    expect(shouldMarkTerminalProjectOpened(undefined)).toBe(true);
    expect(
      shouldMarkTerminalProjectOpened({ ...baseState, hasHydrated: false }),
    ).toBe(true);
    expect(
      shouldMarkTerminalProjectOpened({
        ...baseState,
        terminalCards: [makeCard(0)],
      }),
    ).toBe(false);
    expect(
      shouldMarkTerminalProjectOpened({
        ...baseState,
        terminalCards: [makeCard(101)],
      }),
    ).toBe(true);

    const updatedFromEmpty = updateProjectTerminalsStateMap({}, 1, {
      ...baseState,
      hasHydrated: true,
    });
    expect(updatedFromEmpty[1]?.hasHydrated).toBe(true);
    const updatedByFn = updateProjectTerminalsStateMap(
      updatedFromEmpty,
      1,
      (prev) => ({ ...prev, hasHydrated: false }),
    );
    expect(updatedByFn[1]?.hasHydrated).toBe(false);
  });

  it("同项目切卡（S1 → S2）与跨项目切卡（S2 → S3）隔离 Header / ActivityBar / TerminalsHost / 未变侧栏行重渲染", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowWorkbenchApp />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "执行" }));
    const s1Btn = await screen.findByRole("button", { name: /S1-P1/ });
    const s2Btn = screen.getByRole("button", { name: /S2-P1/ });
    const s3Btn = screen.getByRole("button", { name: /S3-P2/ });

    // 先选中 S1，使 P1 位于 MRU 队首并完成 lazy SessionsPane 首次挂载
    await user.click(s1Btn);
    await waitFor(() => {
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "session:101",
      );
    });

    const baselineSame = {
      header: renderSpies.headerRenders,
      activityBar: renderSpies.activityBarRenders,
      terminalsHost: renderSpies.terminalsHostRenders,
      s3: renderSpies.rowViewModelCounts.get(SESSION_S3_P2.sessionId) ?? 0,
      s4: renderSpies.rowViewModelCounts.get(SESSION_S4_P2.sessionId) ?? 0,
      promptFn:
        renderSpies.capturedRenderCompletionPrompts[
          renderSpies.capturedRenderCompletionPrompts.length - 1
        ],
    };

    // 1. 同项目切卡：S1 (P1) → S2 (P1)
    await user.click(s2Btn);
    await waitFor(() => {
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "session:102",
      );
    });

    expect(renderSpies.headerRenders).toBe(baselineSame.header);
    expect(renderSpies.activityBarRenders).toBe(baselineSame.activityBar);
    expect(renderSpies.terminalsHostRenders).toBe(baselineSame.terminalsHost);
    expect(renderSpies.rowViewModelCounts.get(SESSION_S3_P2.sessionId)).toBe(
      baselineSame.s3,
    );
    expect(renderSpies.rowViewModelCounts.get(SESSION_S4_P2.sessionId)).toBe(
      baselineSame.s4,
    );
    expect(
      renderSpies.capturedRenderCompletionPrompts[
        renderSpies.capturedRenderCompletionPrompts.length - 1
      ],
    ).toBe(baselineSame.promptFn);

    // 开关快速跳转弹窗不应触发 SingleWindowSidebar 重渲染
    const sidebarBeforeQuickJump = renderSpies.sidebarRenders;
    await user.keyboard("{Control>}k{/Control}");
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(renderSpies.sidebarRenders).toBe(sidebarBeforeQuickJump);

    // 2. 跨项目切卡：S2 (P1) → S3 (P2)
    const baselineCross = {
      header: renderSpies.headerRenders,
      activityBar: renderSpies.activityBarRenders,
      s1: renderSpies.rowViewModelCounts.get(SESSION_S1_P1.sessionId) ?? 0,
      s4: renderSpies.rowViewModelCounts.get(SESSION_S4_P2.sessionId) ?? 0,
    };

    await user.click(s3Btn);
    await waitFor(() => {
      expect(screen.getByTestId("mock-sessions-pane")).toHaveTextContent(
        "session:201",
      );
    });

    expect(renderSpies.headerRenders).toBe(baselineCross.header);
    expect(renderSpies.activityBarRenders).toBe(baselineCross.activityBar);
    expect(renderSpies.rowViewModelCounts.get(SESSION_S1_P1.sessionId)).toBe(
      baselineCross.s1,
    );
    expect(renderSpies.rowViewModelCounts.get(SESSION_S4_P2.sessionId)).toBe(
      baselineCross.s4,
    );
  });
});
