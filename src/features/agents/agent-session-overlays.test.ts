import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import { makeAgentSession } from "../../test/agent-session-fixture";
import type {
  AgentSessionListItem,
  IssueStatus,
} from "./agent-session-commands";
import { getSessionTransitionPhase } from "./agent-session-overlays";
import { useSessionLifecycleActions } from "./use-session-lifecycle-actions";

function wrapper({ children }: { children: ReactNode }) {
  return createElement(I18nProvider, { fixedLocale: "zh", children });
}

describe("getSessionTransitionPhase 与终态菜单复位", () => {
  it("显式覆盖全部 7 个 issueStatus 与缺失 issueId/issueStatus 分支", () => {
    expect(getSessionTransitionPhase(null)).toBeNull();
    expect(
      getSessionTransitionPhase(
        makeAgentSession({ issueId: null, issueStatus: null }),
      ),
    ).toBeNull();
    expect(
      getSessionTransitionPhase(
        makeAgentSession({ issueId: 8, issueStatus: null }),
      ),
    ).toBeNull();

    const expectedByStatus: Record<
      IssueStatus,
      "running" | "review" | "completed" | null
    > = {
      planning: null,
      backlog: null,
      running: "running",
      review: "review",
      blocked: null,
      completed: "completed",
      cancelled: "completed",
    };

    for (const [issueStatus, expectedPhase] of Object.entries(
      expectedByStatus,
    ) as Array<[IssueStatus, "running" | "review" | "completed" | null]>) {
      expect(
        getSessionTransitionPhase(
          makeAgentSession({ issueId: 8, issueStatus }),
        ),
      ).toBe(expectedPhase);
    }

    expect(() =>
      getSessionTransitionPhase(
        makeAgentSession({
          issueId: 8,
          issueStatus: "unexpected" as IssueStatus,
        }),
      ),
    ).toThrow("Unhandled issue stage: unexpected");
  });

  it("useSessionLifecycleActions 在关联 Issue 切入 cancelled 或独立会话归档完成时均触发 menuResetKey 收起菜单", () => {
    const runningSession = makeAgentSession({
      sessionId: 601,
      issueId: 61,
      issueStatus: "running",
      status: "running",
    });
    const cancelledSession: AgentSessionListItem = {
      ...runningSession,
      issueStatus: "cancelled",
      status: "closed",
    };
    const standaloneActive = makeAgentSession({
      sessionId: 602,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      status: "running",
      logPath: "/tmp/projects/demo/session-logs/runtime/project-1/s602.log",
    });
    const standaloneCompleted: AgentSessionListItem = {
      ...standaloneActive,
      status: "closed",
      logPath: "/tmp/projects/demo/session-logs/archive/project-1/s602.log",
    };

    const setIsTransitionMenuOpen = vi.fn();
    const { rerender } = renderHook(
      ({ selectedSession }: { selectedSession: AgentSessionListItem }) => {
        const { locale, messages, t } = useI18n();
        return useSessionLifecycleActions({
          projectId: 1,
          locale,
          messages,
          t,
          allSessions: [selectedSession],
          setAllSessions: vi.fn(),
          refreshSessions: vi.fn().mockResolvedValue([selectedSession]),
          selectedSession,
          linkedIssue: selectedSession.issueId
            ? {
                issueId: selectedSession.issueId,
                issueNumber: selectedSession.issueNumber ?? 0,
                issueTitle: selectedSession.issueTitle ?? "",
                issueStatus: selectedSession.issueStatus ?? null,
              }
            : null,
          currentSessionId: selectedSession.sessionId,
          confirm: vi.fn().mockResolvedValue(true),
          showAlert: vi.fn(),
          showCommandErrorAlert: vi.fn(),
          setIsTransitionMenuOpen,
          isDeletingStandaloneSession: false,
          reviewedIssueIdsRef: { current: new Set<number>() },
          completedIssueIdsRef: { current: new Set<number>() },
          closedSessionIdsRef: { current: new Set<number>() },
          clearShellTerminalsForSession: vi.fn(),
          clearToolTabsForSession: vi.fn(),
          clearSubagentsForSession: vi.fn(),
          removeCachedSession: vi.fn(),
        });
      },
      {
        wrapper,
        initialProps: { selectedSession: runningSession },
      },
    );

    expect(setIsTransitionMenuOpen).not.toHaveBeenCalled();

    act(() => {
      rerender({ selectedSession: cancelledSession });
    });
    expect(setIsTransitionMenuOpen).toHaveBeenCalledTimes(1);
    expect(setIsTransitionMenuOpen).toHaveBeenLastCalledWith(false);

    act(() => {
      rerender({ selectedSession: standaloneActive });
    });
    expect(setIsTransitionMenuOpen).toHaveBeenCalledTimes(2);
    expect(setIsTransitionMenuOpen).toHaveBeenLastCalledWith(false);

    act(() => {
      rerender({ selectedSession: standaloneCompleted });
    });
    expect(setIsTransitionMenuOpen).toHaveBeenCalledTimes(3);
    expect(setIsTransitionMenuOpen).toHaveBeenLastCalledWith(false);
  });
});
