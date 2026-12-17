import { render, renderHook, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import type { AgentSessionListItem } from "../agent-session-commands";
import {
  createDefaultSessionInlineTerminalPanelState,
  type SessionInlineTerminal,
  type SessionInlineTerminalPanelState,
} from "../session-workspace/session-inline-terminal-panel-state";
import type { SessionWorkspaceTabState } from "../session-workspace/use-session-workspace-cache";
import type { SessionBrowserToolTab } from "../use-session-tool-tabs";
import { useSingleWindowSessionActions } from "./use-single-window-session-actions";

const terminalTabSpy = vi.hoisted(() => ({
  moduleEvaluations: 0,
}));

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    updateAgentSessionTitle: vi.fn(),
  };
});

vi.mock("../session-workspace/session-browser-tab", () => ({
  SessionBrowserTab: () => <div data-testid="mock-session-browser-tab" />,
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

vi.mock("../session-workspace/session-terminal-tab", () => {
  terminalTabSpy.moduleEvaluations += 1;
  return {
    SessionTerminalTab: (props: { projectId: number; sessionId: number }) => (
      <div
        data-project-id={String(props.projectId)}
        data-session-id={String(props.sessionId)}
        data-testid="mock-session-terminal-tab"
      />
    ),
  };
});

function useActionsTestHarness(props: {
  session: AgentSessionListItem;
  terminalPanelStateBySessionId: Record<
    number,
    SessionInlineTerminalPanelState
  >;
  browserTabsBySessionId: Record<number, SessionBrowserToolTab[]>;
  workspaceCacheVersion?: number;
}) {
  const { messages } = useI18n();
  const sessionsById = new Map([[props.session.sessionId, props.session]]);
  return useSingleWindowSessionActions({
    sessionsById,
    selectedSession: props.session,
    setAllSessions: vi.fn(),
    refreshSessions: vi.fn().mockResolvedValue([]),
    onSelectSession: vi.fn(),
    setIsTransitionMenuOpen: vi.fn(),
    showCommandErrorAlert: vi.fn(),
    messages,
    workspaceCacheVersion: props.workspaceCacheVersion ?? 0,
    getWorkspaceTabState: (): SessionWorkspaceTabState => ({
      activeWorkspaceTab: "session",
      fileTab: null,
      changeTab: null,
      openSubagentIds: [],
    }),
    terminalPanelStateBySessionId: props.terminalPanelStateBySessionId,
    browserTabsBySessionId: props.browserTabsBySessionId,
    clearToolTabsForSession: vi.fn(),
    clearSubagentsForSession: vi.fn(),
  });
}

describe("useSingleWindowSessionActions SessionTerminalTab 懒加载隔离", () => {
  it("无内联终端时不解析 SessionTerminalTab，且仅有浏览器 Tab 时同样保持 0 加载", () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );
    const session = makeAgentSession({ sessionId: 101, projectId: 4 });

    const { result, rerender } = renderHook(
      (props: {
        browserTabsBySessionId: Record<number, SessionBrowserToolTab[]>;
      }) =>
        useActionsTestHarness({
          session,
          terminalPanelStateBySessionId: {},
          browserTabsBySessionId: props.browserTabsBySessionId,
        }),
      {
        initialProps: { browserTabsBySessionId: {} },
        wrapper,
      },
    );

    expect(result.current.sessionWorkspaces[0]?.toolTabs).toEqual([]);
    expect(terminalTabSpy.moduleEvaluations).toBe(0);

    rerender({ browserTabsBySessionId: { 101: [{ id: 1 }] } });
    expect(result.current.sessionWorkspaces[0]?.toolTabs).toHaveLength(1);
    expect(terminalTabSpy.moduleEvaluations).toBe(0);
  });

  it("存在内联终端时保留 canReuseToolTabs 引用稳定语义并在渲染时经 Suspense 加载 SessionTerminalTab", async () => {
    expect(terminalTabSpy.moduleEvaluations).toBe(0);

    const wrapper = ({ children }: { children: ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );
    const terminals: SessionInlineTerminal[] = [
      {
        terminalSessionId: 88,
        name: "Terminal 1",
        workingDir: "/tmp/repo",
        launchCommand: "zsh",
      },
    ];
    const terminalPanelStateBySessionId = {
      101: {
        ...createDefaultSessionInlineTerminalPanelState(),
        terminals,
      },
    };
    const browserTabsBySessionId = { 101: [{ id: 1 }] };

    const { result, rerender } = renderHook(
      (props: { session: AgentSessionListItem; version: number }) =>
        useActionsTestHarness({
          session: props.session,
          terminalPanelStateBySessionId,
          browserTabsBySessionId,
          workspaceCacheVersion: props.version,
        }),
      {
        initialProps: {
          session: makeAgentSession({
            sessionId: 101,
            projectId: 4,
            title: "First",
          }),
          version: 0,
        },
        wrapper,
      },
    );

    const firstToolTabs = result.current.sessionWorkspaces[0]?.toolTabs;
    expect(firstToolTabs).toHaveLength(2);
    expect(terminalTabSpy.moduleEvaluations).toBe(0);

    // 同一 terminals / browserTabs / projectId 下仅变更无关字段，toolTabs 必须保持引用稳定
    rerender({
      session: makeAgentSession({
        sessionId: 101,
        projectId: 4,
        title: "Updated",
      }),
      version: 1,
    });
    expect(result.current.sessionWorkspaces[0]?.toolTabs).toBe(firstToolTabs);
    expect(terminalTabSpy.moduleEvaluations).toBe(0);

    render(
      <I18nProvider fixedLocale="zh">
        {firstToolTabs?.[0]?.content}
      </I18nProvider>,
    );

    const terminalTab = await screen.findByTestId("mock-session-terminal-tab");
    expect(terminalTabSpy.moduleEvaluations).toBe(1);
    expect(terminalTab).toHaveAttribute("data-project-id", "4");
    expect(terminalTab).toHaveAttribute("data-session-id", "88");
  });
});
