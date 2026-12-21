import { createElement, useRef, useState, type ReactNode } from "react";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  listAgentSessions,
  type AgentSessionListItem,
} from "../../features/agents/agent-session-commands";
import {
  AGENT_SESSION_LIST_CHANGED_EVENT,
  type AgentSessionListChangedEvent,
} from "../../features/agents/agent-session-events";
import {
  initializeLocalData,
  listProjects,
} from "../../features/project/project-commands";
import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import { makeAgentSession } from "../../test/agent-session-fixture";
import { mergeSessionsWithStructuralSharing } from "./session-list-structural-sharing";
import { SingleWindowSidebarSessionRow } from "./single-window-sidebar-session-row";
import { makeSingleWindowProjectItem } from "./single-window-test-fixtures";
import type { SingleWindowProjectScope } from "./single-window-types";
import { useSingleWindowSessionLifecycle } from "./use-single-window-session-lifecycle";

const eventMock = vi.hoisted(() => ({
  handlers: new Map<string, Set<(payload: unknown) => void>>(),
  rowViewModelCalls: [] as number[],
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
        eventMock.rowViewModelCalls.push(args[0].session.sessionId);
        return actual.resolveExecutionCardViewModel(...args);
      },
    };
  },
);

vi.mock("../../shared/tauri-event/use-tauri-event", () => ({
  subscribeTauriEvent: vi.fn(
    (name: string, handler: (payload: unknown) => void) => {
      const existing = eventMock.handlers.get(name) ?? new Set();
      existing.add(handler);
      eventMock.handlers.set(name, existing);
      return () => {
        existing.delete(handler);
      };
    },
  ),
}));

vi.mock("../../features/project/project-commands", () => ({
  initializeLocalData: vi.fn(),
  listProjects: vi.fn(),
}));

vi.mock("../../features/agents/agent-session-commands", () => ({
  listAgentSessions: vi.fn(),
}));

const initializeLocalDataMock = vi.mocked(initializeLocalData);
const listProjectsMock = vi.mocked(listProjects);
const listAgentSessionsMock = vi.mocked(listAgentSessions);

function createWrapper() {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(I18nProvider, { fixedLocale: "zh", children });
  };
}

function makeFiveSessions(): AgentSessionListItem[] {
  return [1, 2, 3, 4, 5].map((id) =>
    makeAgentSession({
      sessionId: id,
      projectId: 1,
      title: `会话-${id}`,
      latestOutput: `输出-${id}`,
    }),
  );
}

function emitSessionListChanged(event: AgentSessionListChangedEvent) {
  for (const handler of eventMock.handlers.get(
    AGENT_SESSION_LIST_CHANGED_EVENT,
  ) ?? []) {
    handler(event);
  }
}

describe("mergeSessionsWithStructuralSharing", () => {
  it("5 条会话仅 1 条字段变更时保留其余 4 条原引用，外层与变更项为新引用", () => {
    const prev = makeFiveSessions();
    const next = prev.map((session) =>
      session.sessionId === 3
        ? { ...session, latestOutput: "更新后的输出-3" }
        : { ...session },
    );

    const merged = mergeSessionsWithStructuralSharing(prev, next);

    expect(merged).not.toBe(prev);
    expect(merged[0]).toBe(prev[0]);
    expect(merged[1]).toBe(prev[1]);
    expect(merged[2]).not.toBe(prev[2]);
    expect(merged[2]).toBe(next[2]);
    expect(merged[3]).toBe(prev[3]);
    expect(merged[4]).toBe(prev[4]);
  });

  it("全量字段一致且同序时返回原数组引用，相同数组引用与空数组也复用 prev", () => {
    const prev = makeFiveSessions();
    const clonedNext = prev.map((session) => ({ ...session }));
    expect(mergeSessionsWithStructuralSharing(prev, clonedNext)).toBe(prev);
    expect(mergeSessionsWithStructuralSharing(prev, prev)).toBe(prev);
    expect(mergeSessionsWithStructuralSharing(prev, [...prev])).toBe(prev);

    const empty: AgentSessionListItem[] = [];
    expect(mergeSessionsWithStructuralSharing(empty, [])).toBe(empty);
  });

  it("覆盖空到非空、非空到空、顺序变更、新增与删除会话", () => {
    const [s1, s2, s3] = makeFiveSessions();

    const fromEmpty = mergeSessionsWithStructuralSharing([], [s1, s2]);
    expect(fromEmpty).toEqual([s1, s2]);

    const toEmpty = mergeSessionsWithStructuralSharing([s1, s2], []);
    expect(toEmpty).toEqual([]);

    const prevOrder = [s1, s2];
    const reordered = mergeSessionsWithStructuralSharing(prevOrder, [
      { ...s2 },
      { ...s1 },
    ]);
    expect(reordered).not.toBe(prevOrder);
    expect(reordered[0]).toBe(s2);
    expect(reordered[1]).toBe(s1);

    const added = mergeSessionsWithStructuralSharing(
      [s1, s2],
      [{ ...s1 }, { ...s2 }, s3],
    );
    expect(added).toHaveLength(3);
    expect(added[0]).toBe(s1);
    expect(added[1]).toBe(s2);
    expect(added[2]).toBe(s3);

    const removed = mergeSessionsWithStructuralSharing([s1, s2], [{ ...s1 }]);
    expect(removed).toHaveLength(1);
    expect(removed[0]).toBe(s1);
  });

  it("覆盖键个数差异、同键数不同键名以及 Object.is 的 NaN 与 +0/-0 语义", () => {
    const base = makeAgentSession({ sessionId: 11, projectId: 1 });
    const withExtraKey = {
      ...base,
      extraOptional: undefined,
    } as unknown as AgentSessionListItem;
    const withDifferentKey = {
      ...base,
      otherOptional: undefined,
    } as unknown as AgentSessionListItem;

    const lengthDiff = mergeSessionsWithStructuralSharing(
      [base],
      [withExtraKey],
    );
    expect(lengthDiff[0]).not.toBe(base);
    expect(lengthDiff[0]).toBe(withExtraKey);

    const keyNameDiff = mergeSessionsWithStructuralSharing(
      [withExtraKey],
      [withDifferentKey],
    );
    expect(keyNameDiff[0]).not.toBe(withExtraKey);
    expect(keyNameDiff[0]).toBe(withDifferentKey);

    const withNaNPrev = makeAgentSession({
      sessionId: 12,
      tokenInput: Number.NaN,
    });
    const withNaNNext = { ...withNaNPrev, tokenInput: Number.NaN };
    const nanMerged = mergeSessionsWithStructuralSharing(
      [withNaNPrev],
      [withNaNNext],
    );
    expect(nanMerged[0]).toBe(withNaNPrev);

    const withPosZero = makeAgentSession({ sessionId: 13, tokenInput: +0 });
    const withNegZero = { ...withPosZero, tokenInput: -0 };
    const zeroMerged = mergeSessionsWithStructuralSharing(
      [withPosZero],
      [withNegZero],
    );
    expect(zeroMerged[0]).not.toBe(withPosZero);
    expect(Object.is(zeroMerged[0].tokenInput, -0)).toBe(true);
  });
});

describe("useSingleWindowSessionLifecycle 结构共享与侧栏行渲染隔离", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    eventMock.handlers.clear();
    initializeLocalDataMock.mockResolvedValue({
      databaseExists: true,
      currentVersion: "1",
      appliedVersions: ["1"],
    });
    listProjectsMock.mockResolvedValue({
      projects: [makeSingleWindowProjectItem(1, "redwhisk")],
    });
  });

  it("listAgentSessions(null) 刷新后未变会话保留原引用，全量未变保留原数组引用", async () => {
    const initial = makeFiveSessions().slice(0, 3);
    listAgentSessionsMock.mockResolvedValueOnce({ sessions: initial });
    const applyProjectList = vi.fn();
    const setProjectScope = vi.fn();
    const setActiveView = vi.fn();
    const setDraftSession = vi.fn();
    const setStatusTab = vi.fn();
    const setSelectedSessionId = vi.fn();
    const setNoticeError = vi.fn();
    const onTouchProjectMru = vi.fn();

    const { result } = renderHook(
      () => {
        const { t } = useI18n();
        const tRef = useRef(t);
        tRef.current = t;
        const [allSessions, setAllSessions] = useState<AgentSessionListItem[]>(
          [],
        );
        const allSessionsRef = useRef(allSessions);
        allSessionsRef.current = allSessions;
        const projectScopeRef = useRef<SingleWindowProjectScope>("all");

        useSingleWindowSessionLifecycle({
          allSessions,
          setAllSessions,
          allSessionsRef,
          projectScopeRef,
          tRef,
          refreshSessions: async () => allSessionsRef.current,
          applyProjectList,
          setProjectScope,
          setActiveView,
          setDraftSession,
          setStatusTab,
          setSelectedSessionId,
          setNoticeError,
          onTouchProjectMru,
        });

        return allSessions;
      },
      { wrapper: createWrapper() },
    );

    await waitFor(() => {
      expect(result.current).toHaveLength(3);
    });
    const afterInit = result.current;

    const oneChanged = afterInit.map((session) =>
      session.sessionId === 2
        ? { ...session, latestOutput: "新流式输出" }
        : { ...session },
    );
    listAgentSessionsMock.mockResolvedValueOnce({ sessions: oneChanged });
    await act(async () => {
      emitSessionListChanged({
        projectId: 1,
        sessionId: 2,
        reason: "session_started",
      });
    });

    await waitFor(() => {
      expect(result.current[1]?.latestOutput).toBe("新流式输出");
    });
    const afterSingleChange = result.current;
    expect(afterSingleChange).not.toBe(afterInit);
    expect(afterSingleChange[0]).toBe(afterInit[0]);
    expect(afterSingleChange[1]).not.toBe(afterInit[1]);
    expect(afterSingleChange[2]).toBe(afterInit[2]);

    const identicalClone = afterSingleChange.map((session) => ({ ...session }));
    let resolveIdentical!: (value: {
      sessions: AgentSessionListItem[];
    }) => void;
    const identicalPromise = new Promise<{ sessions: AgentSessionListItem[] }>(
      (resolve) => {
        resolveIdentical = resolve;
      },
    );
    listAgentSessionsMock.mockReturnValueOnce(identicalPromise);
    await act(async () => {
      emitSessionListChanged({
        projectId: 1,
        sessionId: 2,
        reason: "session_started",
      });
    });
    await act(async () => {
      resolveIdentical({ sessions: identicalClone });
      await identicalPromise;
    });
    expect(result.current).toBe(afterSingleChange);
  });

  it("单条会话变更经 mergeSessionsWithStructuralSharing 合并后未变侧栏行零额外重渲染", () => {
    const initial = makeFiveSessions().slice(0, 3);
    const onSelectSession = vi.fn();
    eventMock.rowViewModelCalls = [];

    const renderRows = (sessions: AgentSessionListItem[]) =>
      createElement(
        "div",
        null,
        sessions.map((session) =>
          createElement(SingleWindowSidebarSessionRow, {
            key: session.sessionId,
            session,
            isActive: session.sessionId === 1,
            onSelectSession,
          }),
        ),
      );

    const { rerender } = render(renderRows(initial), {
      wrapper: createWrapper(),
    });
    expect(eventMock.rowViewModelCalls).toEqual([1, 2, 3]);
    eventMock.rowViewModelCalls = [];

    const nextRaw = initial.map((session) =>
      session.sessionId === 2
        ? { ...session, latestOutput: "侧栏刷新输出" }
        : { ...session },
    );
    const merged = mergeSessionsWithStructuralSharing(initial, nextRaw);
    rerender(renderRows(merged));

    expect(eventMock.rowViewModelCalls).toEqual([2]);

    // 反例对照：跳过结构共享直接传入浅克隆数组时，未变行 1、3 也会被击穿重渲染（行 2 已指向 nextRaw[1]）
    eventMock.rowViewModelCalls = [];
    rerender(renderRows(nextRaw));
    expect(eventMock.rowViewModelCalls).toEqual([1, 3]);
  });
});
