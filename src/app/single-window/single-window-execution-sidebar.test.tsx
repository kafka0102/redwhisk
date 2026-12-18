import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentSessionListItem } from "../../features/agents/agent-session-commands";
import type { AgentStreamEventEnvelope } from "../../features/agents/agent-stream-types";
import { AGENT_SESSION_STREAM_EVENT } from "../../features/agents/message-stream/agent-stream-events";
import { I18nProvider } from "../../shared/i18n/i18n";
import { makeAgentSession } from "../../test/agent-session-fixture";
import {
  openShadcnSelect,
  selectShadcnOption,
} from "../../test/select-helpers";
import { SingleWindowActivityBar } from "./single-window-activity-bar";
import { SingleWindowHeader } from "./single-window-header";
import { SingleWindowSidebar } from "./single-window-sidebar";
import { makeSingleWindowProjectItem } from "./single-window-test-fixtures";
import {
  toSingleWindowProjectSummary,
  type SingleWindowProjectScope,
} from "./single-window-types";
import { useExecutionAttention } from "./use-execution-attention";

const tauriEventMock = vi.hoisted(() => ({
  handlers: new Map<string, Set<(payload: unknown) => void>>(),
}));

vi.mock("../../shared/tauri-event/use-tauri-event", () => ({
  useTauriEvent: vi.fn(
    (eventName: string, handler: (payload: unknown) => void) => {
      const listeners = tauriEventMock.handlers.get(eventName) ?? new Set();
      listeners.add(handler);
      tauriEventMock.handlers.set(eventName, listeners);
    },
  ),
  subscribeTauriEvent: vi.fn(),
}));

vi.mock("../../features/app-update/use-update-status", () => ({
  useUpdateStatus: () => ({ status: null, dismiss: vi.fn() }),
}));

function emitStreamEvent(envelope: AgentStreamEventEnvelope) {
  const listeners = tauriEventMock.handlers.get(AGENT_SESSION_STREAM_EVENT);
  if (!listeners) {
    return;
  }
  for (const listener of listeners) {
    listener(envelope);
  }
}

function createI18nWrapper(locale: "zh" | "en" = "zh") {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(I18nProvider, { initialLocale: locale, children });
  };
}

describe("useExecutionAttention", () => {
  beforeEach(() => {
    tauriEventMock.handlers.clear();
  });

  it("非聚焦会话收到 permission_requested 累加未读，聚焦/点击或 permission_resolved 后消退", () => {
    const sessions: AgentSessionListItem[] = [
      makeAgentSession({
        sessionId: 101,
        projectId: 1,
        issueStatus: "running",
        status: "running",
        isTurnRunning: true,
      }),
      makeAgentSession({
        sessionId: 102,
        projectId: 1,
        issueStatus: "running",
        status: "running",
        isTurnRunning: true,
      }),
    ];

    const { result } = renderHook(
      (props: {
        activeView: "issues" | "sessions";
        selectedSessionId: number | null;
      }) =>
        useExecutionAttention({
          sessions,
          activeView: props.activeView,
          selectedSessionId: props.selectedSessionId,
          isDraftActive: false,
          projectScope: "all",
        }),
      {
        initialProps: { activeView: "sessions", selectedSessionId: 101 },
        wrapper: createI18nWrapper(),
      },
    );

    // 当前聚焦 101 收到 permission_requested：进入 pendingPermission，不扫光（unreadAttentionSessionIds 为空），但硬阻塞仍计入待确认角标 1
    act(() => {
      emitStreamEvent({
        projectId: 1,
        sessionId: 101,
        seq: 1,
        epoch: "epoch-1",
        event: {
          type: "permission_requested",
          request: {
            id: "req-1",
            kind: "tool",
            title: "Run check",
            description: "pnpm test",
            actions: [],
          },
        },
      });
    });
    expect(result.current.pendingPermissionSessionIds.has(101)).toBe(true);
    expect(result.current.unreadAttentionSessionIds.has(101)).toBe(false);
    expect(result.current.attentionBadgeCount).toBe(1);

    // 非聚焦 102 连续收到两条 permission_requested：开启扫光且角标升至 2
    act(() => {
      emitStreamEvent({
        projectId: 1,
        sessionId: 102,
        seq: 2,
        epoch: "epoch-1",
        event: {
          type: "permission_requested",
          request: {
            id: "req-2",
            kind: "tool",
            title: "Run build",
            description: "pnpm build",
            actions: [],
          },
        },
      });
      emitStreamEvent({
        projectId: 1,
        sessionId: 102,
        seq: 2.5,
        epoch: "epoch-1",
        event: {
          type: "permission_requested",
          request: {
            id: "req-2b",
            kind: "tool",
            title: "Run lint",
            description: "pnpm lint",
            actions: [],
          },
        },
      });
    });
    expect(result.current.pendingPermissionSessionIds.has(102)).toBe(true);
    expect(result.current.unreadAttentionSessionIds.has(102)).toBe(true);
    expect(result.current.attentionBadgeCount).toBe(2);

    // 点击 102 标记已读：仅停止扫光（unreadAttentionSessionIds 清出），硬阻塞仍保留角标 2
    act(() => {
      result.current.markSessionAttentionRead(102);
    });
    expect(result.current.unreadAttentionSessionIds.has(102)).toBe(false);
    expect(result.current.attentionBadgeCount).toBe(2);

    // 仅 resolve req-2，req-2b 仍在队列中，不清除 pendingPermission 与角标
    act(() => {
      emitStreamEvent({
        projectId: 1,
        sessionId: 102,
        seq: 3,
        epoch: "epoch-1",
        event: {
          type: "permission_resolved",
          requestId: "req-2",
          resolution: "approved",
        },
      });
    });
    expect(result.current.pendingPermissionSessionIds.has(102)).toBe(true);
    expect(result.current.attentionBadgeCount).toBe(2);

    // resolve 最后一个 req-2b 后消除 102 的待审批态，角标降为 1（仅剩 101）
    act(() => {
      emitStreamEvent({
        projectId: 1,
        sessionId: 102,
        seq: 4,
        epoch: "epoch-1",
        event: {
          type: "permission_resolved",
          requestId: "req-2b",
          resolution: "approved",
        },
      });
    });
    expect(result.current.pendingPermissionSessionIds.has(102)).toBe(false);
    expect(result.current.unreadAttentionSessionIds.has(102)).toBe(false);
    expect(result.current.attentionBadgeCount).toBe(1);

    // resolve 聚焦会话 101 的 req-1 后角标归零
    act(() => {
      emitStreamEvent({
        projectId: 1,
        sessionId: 101,
        seq: 5,
        epoch: "epoch-1",
        event: {
          type: "permission_resolved",
          requestId: "req-1",
          resolution: "approved",
        },
      });
    });
    expect(result.current.pendingPermissionSessionIds.has(101)).toBe(false);
    expect(result.current.attentionBadgeCount).toBe(0);
  });

  it("快照由运行态转入待确认或新出现 externalWaitingConfirmSessionIds 时累加，markSessionAttentionRead 消除", () => {
    const initialSessions = [
      makeAgentSession({
        sessionId: 201,
        projectId: 10,
        issueStatus: "running",
        status: "running",
        isTurnRunning: true,
      }),
      makeAgentSession({
        sessionId: 202,
        projectId: 20,
        issueStatus: "running",
        status: "running",
        isTurnRunning: false,
      }),
    ];

    const { result, rerender } = renderHook(
      (props: {
        sessions: AgentSessionListItem[];
        projectScope: "all" | number;
        hiddenProjectIds?: ReadonlySet<number>;
        externalWaitingConfirmSessionIds?: ReadonlySet<number>;
      }) =>
        useExecutionAttention({
          sessions: props.sessions,
          activeView: "issues",
          selectedSessionId: null,
          isDraftActive: false,
          projectScope: props.projectScope,
          hiddenProjectIds: props.hiddenProjectIds,
          externalWaitingConfirmSessionIds:
            props.externalWaitingConfirmSessionIds,
        }),
      {
        initialProps: {
          sessions: initialSessions,
          projectScope: "all" as SingleWindowProjectScope,
          hiddenProjectIds: new Set([20]),
          externalWaitingConfirmSessionIds: undefined as
            | ReadonlySet<number>
            | undefined,
        },
        wrapper: createI18nWrapper(),
      },
    );

    expect(result.current.attentionBadgeCount).toBe(0);

    // 201 转入 review，202 外部注入待确认（位于隐藏项目 20）
    const nextSessions = [
      makeAgentSession({
        sessionId: 201,
        projectId: 10,
        issueStatus: "review",
        status: "running",
        isTurnRunning: false,
      }),
      makeAgentSession({
        sessionId: 202,
        projectId: 20,
        issueStatus: "running",
        status: "running",
        isTurnRunning: false,
      }),
    ];
    rerender({
      sessions: nextSessions,
      projectScope: "all",
      hiddenProjectIds: new Set([20]),
      externalWaitingConfirmSessionIds: new Set([202]),
    });

    // All 视角排除隐藏项目 20，仅计 1 条
    expect(result.current.attentionBadgeCount).toBe(1);

    // 切入隐藏项目 20 单项目范围时精确统计该项目的 1 条
    rerender({
      sessions: nextSessions,
      projectScope: 20,
      hiddenProjectIds: new Set([20]),
      externalWaitingConfirmSessionIds: new Set([202]),
    });
    expect(result.current.attentionBadgeCount).toBe(1);

    // 切回 All 并点击标记已读 202：硬阻塞仅停扫光（unreadAttentionSessionIds 移除 202），项目 20 硬阻塞计数仍保持 1
    rerender({
      sessions: nextSessions,
      projectScope: "all",
      hiddenProjectIds: new Set([20]),
      externalWaitingConfirmSessionIds: new Set([202]),
    });
    expect(result.current.unreadAttentionSessionIds.has(202)).toBe(true);
    act(() => {
      result.current.markSessionAttentionRead(202);
    });
    expect(result.current.unreadAttentionSessionIds.has(202)).toBe(false);
    expect(result.current.attentionBadgeCount).toBe(1);

    // 切回项目 20 验证 202 硬阻塞点击停闪后角标仍保留 1
    rerender({
      sessions: nextSessions,
      projectScope: 20,
      hiddenProjectIds: new Set([20]),
      externalWaitingConfirmSessionIds: new Set([202]),
    });
    expect(result.current.attentionBadgeCount).toBe(1);

    rerender({
      sessions: [
        makeAgentSession({
          sessionId: 201,
          projectId: 10,
          issueStatus: "completed",
          status: "closed",
        }),
        makeAgentSession({
          sessionId: 202,
          projectId: 20,
          issueStatus: "completed",
          status: "closed",
        }),
        makeAgentSession({
          sessionId: 203,
          projectId: 20,
          issueStatus: "running",
          attention: "requested",
        }),
      ],
      projectScope: 20,
      hiddenProjectIds: new Set([20]),
      externalWaitingConfirmSessionIds: new Set([202]),
    });
    expect(result.current.attentionBadgeCount).toBe(1);

    act(() => {
      result.current.markSessionAttentionRead(203);
    });
    expect(result.current.attentionBadgeCount).toBe(0);

    // reconcileScopeFilter：在 completed 面板切到仅有活跃执行的项目时自动切回 active
    act(() => {
      result.current.setExecPanelFocus("completed");
    });
    expect(result.current.execPanelFocus).toBe("completed");
    act(() => {
      result.current.reconcileScopeFilter(
        [
          makeAgentSession({
            sessionId: 301,
            projectId: 99,
            issueStatus: "running",
            status: "running",
          }),
        ],
        99,
      );
    });
    expect(result.current.execPanelFocus).toBe("active");
  });

  it("applyOpenedSessionFocus 从 completed/confirm 打开非待确认活跃会话回到 active+all，且 reconcileScopeFilter 覆盖空项目保留分支", () => {
    const runningSession = makeAgentSession({
      sessionId: 401,
      projectId: 1,
      issueStatus: "running",
      status: "running",
      isTurnRunning: true,
    });
    const confirmSession = makeAgentSession({
      sessionId: 402,
      projectId: 1,
      issueStatus: "review",
      status: "running",
      isTurnRunning: false,
    });
    const completedSession = makeAgentSession({
      sessionId: 403,
      projectId: 2,
      issueStatus: "completed",
      status: "closed",
    });

    const { result } = renderHook(
      () =>
        useExecutionAttention({
          sessions: [runningSession, confirmSession, completedSession],
          activeView: "issues",
          selectedSessionId: null,
          isDraftActive: false,
          projectScope: "all",
        }),
      { wrapper: createI18nWrapper() },
    );

    // 此前停留在 completed + confirm 时打开非待确认活跃会话 → 复位为 active + all
    act(() => {
      result.current.setExecPanelFocus("completed");
      result.current.setExecActiveFilter("confirm");
    });
    act(() => {
      result.current.applyOpenedSessionFocus(runningSession);
    });
    expect(result.current.execPanelFocus).toBe("active");
    expect(result.current.execActiveFilter).toBe("all");

    // 此前停留在 confirm 时直接打开非待确认活跃会话 → execActiveFilter 同样复位为 all
    act(() => {
      result.current.setExecActiveFilter("confirm");
    });
    act(() => {
      result.current.applyOpenedSessionFocus(runningSession);
    });
    expect(result.current.execPanelFocus).toBe("active");
    expect(result.current.execActiveFilter).toBe("all");

    // 打开软待确认活跃会话回到 active+all；打开硬阻塞待确认会话锁定到 confirm；打开已完成锁定到 completed
    act(() => {
      result.current.setExecActiveFilter("confirm");
      result.current.applyOpenedSessionFocus(confirmSession);
    });
    expect(result.current.execPanelFocus).toBe("active");
    expect(result.current.execActiveFilter).toBe("all");

    act(() => {
      emitStreamEvent({
        projectId: 1,
        sessionId: 402,
        seq: 10,
        epoch: "epoch-open-hard",
        event: {
          type: "permission_requested",
          request: {
            id: "req-402",
            kind: "tool",
            title: "Approve",
            description: "approve",
            actions: [],
          },
        },
      });
    });
    act(() => {
      result.current.applyOpenedSessionFocus(confirmSession);
    });
    expect(result.current.execPanelFocus).toBe("active");
    expect(result.current.execActiveFilter).toBe("confirm");

    act(() => {
      result.current.applyOpenedSessionFocus(completedSession);
    });
    expect(result.current.execPanelFocus).toBe("completed");

    // reconcileScopeFilter：在 confirm 筛选下，目标项目 counts.all === 0 时保留 confirm 不强改
    act(() => {
      result.current.setExecPanelFocus("active");
      result.current.setExecActiveFilter("confirm");
    });
    act(() => {
      result.current.reconcileScopeFilter([completedSession], 2);
    });
    expect(result.current.execActiveFilter).toBe("confirm");

    // 目标项目无待确认但有运行中会话（counts.confirm === 0 && counts.all > 0）→ 回退 all
    act(() => {
      result.current.reconcileScopeFilter([runningSession], 1);
    });
    expect(result.current.execActiveFilter).toBe("all");
  });

  it("多后台会话 isTurnRunning true->false 累加角标 2 且 markSessionAttentionRead 依次清零，hiddenSessionIds 跳过跟踪与流事件扫光", () => {
    const s137Running = makeAgentSession({
      sessionId: 137,
      projectId: 1,
      issueStatus: "running",
      status: "running",
      isTurnRunning: true,
    });
    const s548Running = makeAgentSession({
      sessionId: 548,
      projectId: 1,
      issueStatus: "running",
      status: "running",
      isTurnRunning: true,
    });
    const s999Hidden = makeAgentSession({
      sessionId: 999,
      projectId: 1,
      issueStatus: "running",
      status: "running",
      isTurnRunning: true,
    });

    const { result, rerender } = renderHook(
      (props: {
        sessions: AgentSessionListItem[];
        hiddenSessionIds?: ReadonlySet<number>;
      }) =>
        useExecutionAttention({
          sessions: props.sessions,
          activeView: "issues",
          selectedSessionId: null,
          isDraftActive: false,
          projectScope: "all",
          hiddenSessionIds: props.hiddenSessionIds,
        }),
      {
        initialProps: {
          sessions: [s137Running, s548Running, s999Hidden],
          hiddenSessionIds: new Set<number>([999]),
        },
        wrapper: createI18nWrapper(),
      },
    );

    expect(result.current.attentionBadgeCount).toBe(0);

    // 隐藏子会话 999 收到 permission_requested：pendingPermission 记录以便上游归并，但自身不进扫光也不计入角标
    act(() => {
      emitStreamEvent({
        projectId: 1,
        sessionId: 999,
        seq: 1,
        epoch: "epoch-hidden",
        event: {
          type: "permission_requested",
          request: {
            id: "req-999",
            kind: "tool",
            title: "Hidden",
            description: "hidden",
            actions: [],
          },
        },
      });
    });
    expect(result.current.pendingPermissionSessionIds.has(999)).toBe(true);
    expect(result.current.unreadAttentionSessionIds.has(999)).toBe(false);
    expect(result.current.attentionBadgeCount).toBe(0);

    // 137、548 先后转空闲且 999 转空闲（被 hiddenSessionIds 跳过）
    rerender({
      sessions: [
        { ...s137Running, isTurnRunning: false },
        s548Running,
        { ...s999Hidden, isTurnRunning: false },
      ],
      hiddenSessionIds: new Set<number>([999]),
    });
    expect(result.current.attentionBadgeCount).toBe(1);

    rerender({
      sessions: [
        { ...s137Running, isTurnRunning: false },
        { ...s548Running, isTurnRunning: false },
        { ...s999Hidden, isTurnRunning: false },
      ],
      hiddenSessionIds: new Set<number>([999]),
    });
    expect(result.current.attentionBadgeCount).toBe(2);
    expect(result.current.unreadAttentionSessionIds.has(137)).toBe(true);
    expect(result.current.unreadAttentionSessionIds.has(548)).toBe(true);
    expect(
      result.current.attentionContext.unreadSoftConfirmSessionIds?.has(137),
    ).toBe(true);
    expect(
      result.current.attentionContext.unreadSoftConfirmSessionIds?.has(548),
    ).toBe(true);

    // 依次点击 137、548 标记已读 -> 角标 2 -> 1 -> 0
    act(() => {
      result.current.markSessionAttentionRead(137);
    });
    expect(result.current.attentionBadgeCount).toBe(1);
    expect(result.current.unreadAttentionSessionIds.has(137)).toBe(false);
    expect(
      result.current.attentionContext.unreadSoftConfirmSessionIds?.has(137),
    ).toBe(false);

    // 对已读会话再次调用 markSessionAttentionRead 为幂等 no-op
    act(() => {
      result.current.markSessionAttentionRead(137);
    });
    expect(result.current.attentionBadgeCount).toBe(1);

    // 548 在已处于 unread 期间如果还收到非聚焦 permission_requested，shimmer 保持且不重复 setState
    act(() => {
      emitStreamEvent({
        projectId: 1,
        sessionId: 548,
        seq: 2,
        epoch: "epoch-548",
        event: {
          type: "permission_requested",
          request: {
            id: "req-548",
            kind: "tool",
            title: "Perm",
            description: "perm",
            actions: [],
          },
        },
      });
    });
    // 解除 548 权限：由于 548 仍属 softConfirm，reconcile 后保持角标 1，最终点 548 归零
    act(() => {
      emitStreamEvent({
        projectId: 1,
        sessionId: 548,
        seq: 3,
        epoch: "epoch-548",
        event: {
          type: "permission_resolved",
          requestId: "req-548",
          resolution: "approved",
        },
      });
    });
    expect(result.current.attentionBadgeCount).toBe(1);

    act(() => {
      result.current.markSessionAttentionRead(548);
    });
    expect(result.current.attentionBadgeCount).toBe(0);

    // 空 hiddenSessionIds 传参且已有 pendingPermission 的运行会话转空闲 -> shimmer 不变仅 softConfirm 变更
    const s701Running = makeAgentSession({
      sessionId: 701,
      projectId: 1,
      issueStatus: "running",
      status: "running",
      isTurnRunning: true,
    });
    rerender({
      sessions: [s701Running],
      hiddenSessionIds: new Set<number>(),
    });
    act(() => {
      emitStreamEvent({
        projectId: 1,
        sessionId: 701,
        seq: 1,
        epoch: "epoch-701",
        event: {
          type: "permission_requested",
          request: {
            id: "req-701",
            kind: "tool",
            title: "Perm 701",
            description: "perm",
            actions: [],
          },
        },
      });
    });
    expect(result.current.unreadAttentionSessionIds.has(701)).toBe(true);
    expect(
      result.current.attentionContext.unreadSoftConfirmSessionIds?.has(701),
    ).toBe(false);
    rerender({
      sessions: [{ ...s701Running, isTurnRunning: false }],
      hiddenSessionIds: new Set<number>(),
    });
    expect(result.current.unreadAttentionSessionIds.has(701)).toBe(true);
    expect(
      result.current.attentionContext.unreadSoftConfirmSessionIds?.has(701),
    ).toBe(true);
  });

  it("onClearRequestedAttention 仅在聚焦 running 且 sessionId>0 且 attention='requested' 时触发一次，状态复原后可再次触发", () => {
    const onClearRequestedAttention = vi.fn();
    const baseRequested = makeAgentSession({
      sessionId: 601,
      projectId: 1,
      issueStatus: "running",
      status: "running",
      attention: "requested",
    });
    const closedRequested = makeAgentSession({
      sessionId: 602,
      projectId: 1,
      issueStatus: "running",
      status: "closed",
      attention: "requested",
    });
    const syntheticRequested = makeAgentSession({
      sessionId: -603,
      projectId: 1,
      issueStatus: "running",
      status: "running",
      attention: "requested",
    });
    const normalRunning = makeAgentSession({
      sessionId: 604,
      projectId: 1,
      issueStatus: "running",
      status: "running",
      attention: "none",
    });

    const { rerender } = renderHook(
      (props: {
        sessions: AgentSessionListItem[];
        selectedSessionId: number | null;
        callback?: (s: AgentSessionListItem) => void;
      }) =>
        useExecutionAttention({
          sessions: props.sessions,
          activeView: "sessions",
          selectedSessionId: props.selectedSessionId,
          isDraftActive: false,
          projectScope: "all",
          onClearRequestedAttention: props.callback,
        }),
      {
        initialProps: {
          sessions: [
            baseRequested,
            closedRequested,
            syntheticRequested,
            normalRunning,
          ],
          selectedSessionId: 9999 as number | null,
          callback: onClearRequestedAttention as
            | ((s: AgentSessionListItem) => void)
            | undefined,
        },
        wrapper: createI18nWrapper(),
      },
    );

    // 不在列表中 / 合成负 ID / status!=="running" / attention!=="requested" 均不触发
    expect(onClearRequestedAttention).not.toHaveBeenCalled();

    rerender({
      sessions: [
        baseRequested,
        closedRequested,
        syntheticRequested,
        normalRunning,
      ],
      selectedSessionId: -603,
      callback: onClearRequestedAttention,
    });
    rerender({
      sessions: [
        baseRequested,
        closedRequested,
        syntheticRequested,
        normalRunning,
      ],
      selectedSessionId: 602,
      callback: onClearRequestedAttention,
    });
    rerender({
      sessions: [
        baseRequested,
        closedRequested,
        syntheticRequested,
        normalRunning,
      ],
      selectedSessionId: 604,
      callback: onClearRequestedAttention,
    });
    expect(onClearRequestedAttention).not.toHaveBeenCalled();

    // 聚焦 601 -> 触发 1 次；未更新列表前重渲染（含换会话再切回前先测同状态重渲染）不去重误重复触发
    rerender({
      sessions: [
        baseRequested,
        closedRequested,
        syntheticRequested,
        normalRunning,
      ],
      selectedSessionId: 601,
      callback: onClearRequestedAttention,
    });
    expect(onClearRequestedAttention).toHaveBeenCalledTimes(1);
    expect(onClearRequestedAttention).toHaveBeenCalledWith(baseRequested);

    rerender({
      sessions: [
        baseRequested,
        closedRequested,
        syntheticRequested,
        normalRunning,
      ],
      selectedSessionId: 601,
      callback: onClearRequestedAttention,
    });
    expect(onClearRequestedAttention).toHaveBeenCalledTimes(1);

    // 列表将 601 更新为 attention="none" 清理跟踪，随后再次变成 "requested" 且聚焦时重新触发
    rerender({
      sessions: [{ ...baseRequested, attention: "none" }],
      selectedSessionId: 601,
      callback: onClearRequestedAttention,
    });
    rerender({
      sessions: [baseRequested],
      selectedSessionId: 601,
      callback: onClearRequestedAttention,
    });
    expect(onClearRequestedAttention).toHaveBeenCalledTimes(2);

    // 省略 onClearRequestedAttention 回调时聚焦也不报错且不误调旧回调
    rerender({
      sessions: [{ ...baseRequested, sessionId: 605 }],
      selectedSessionId: 605,
      callback: undefined,
    });
    expect(onClearRequestedAttention).toHaveBeenCalledTimes(2);

    // 非 permission 类流事件不会误改动 pendingPermission 或 unread 状态
    act(() => {
      emitStreamEvent({
        projectId: 1,
        sessionId: 605,
        seq: 9,
        epoch: "epoch-other",
        event: {
          type: "turn_completed",
          turnId: "t-605",
          usage: null,
        },
      });
    });
  });
});

describe("SingleWindowActivityBar & SingleWindowHeader", () => {
  it("左导航展示「执行」与条件渲染角标，顶栏无独立待确认按钮", () => {
    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowHeader
          projects={[
            toSingleWindowProjectSummary(
              makeSingleWindowProjectItem(1, "redwhisk"),
            ),
          ]}
          projectScope="all"
          onSelectProjectScope={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
        <SingleWindowActivityBar
          activeView="issues"
          onSelectPrimaryView={vi.fn()}
        />
      </I18nProvider>,
    );

    // 省略 executionAttentionCount 时不渲染角标 DOM
    const execButton = screen.getByRole("button", { name: "执行" });
    expect(execButton).toBeInTheDocument();
    expect(execButton.querySelector(".activity-bar__badge")).toBeNull();
    // 顶栏无独立待确认按钮
    expect(screen.queryByRole("button", { name: /待确认/ })).toBeNull();

    // 显式传 0 不渲染角标
    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowActivityBar
          activeView="sessions"
          executionAttentionCount={0}
          onSelectPrimaryView={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      screen
        .getByRole("button", { name: "执行" })
        .querySelector(".activity-bar__badge"),
    ).toBeNull();

    // > 0 渲染数字角标
    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowActivityBar
          activeView="sessions"
          executionAttentionCount={2}
          onSelectPrimaryView={vi.fn()}
        />
      </I18nProvider>,
    );
    const badge = screen
      .getByRole("button", { name: "执行" })
      .querySelector(".activity-bar__badge");
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toBe("2");

    // > 99 渲染 99+
    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowActivityBar
          activeView="sessions"
          executionAttentionCount={105}
          onSelectPrimaryView={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      screen
        .getByRole("button", { name: "执行" })
        .querySelector(".activity-bar__badge")?.textContent,
    ).toBe("99+");
  });

  it("英文 locale 下显示 Executions", () => {
    render(
      <I18nProvider initialLocale="en">
        <SingleWindowActivityBar
          activeView="sessions"
          executionAttentionCount={1}
          onSelectPrimaryView={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("button", { name: "Executions" }),
    ).toBeInTheDocument();
  });
});

describe("SingleWindowSidebar T3 Code 双折叠互斥面板与项目感知 +", () => {
  it("初始上半展开/下半收起，点击已完成互斥展开并收起上半，再点上半 Tab 恢复", async () => {
    const user = userEvent.setup();
    const sessions = [
      makeAgentSession({
        sessionId: 11,
        projectId: 1,
        issueStatus: "review",
        issueTitle: "待确认执行",
        title: "待确认执行",
      }),
      makeAgentSession({
        sessionId: 12,
        projectId: 1,
        issueStatus: "running",
        status: "running",
        isTurnRunning: true,
        issueTitle: "运行中执行",
        title: "运行中执行",
      }),
      makeAgentSession({
        sessionId: 13,
        projectId: 1,
        issueStatus: "completed",
        status: "closed",
        issueTitle: "已完成执行",
        title: "已完成执行",
      }),
      makeAgentSession({
        sessionId: 14,
        projectId: 1,
        issueStatus: "backlog",
        status: "stopped",
        issueTitle: "Backlog 不入列表",
        title: "Backlog 不入列表",
      }),
    ];

    render(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          projects={[
            toSingleWindowProjectSummary(
              makeSingleWindowProjectItem(1, "redwhisk"),
            ),
          ]}
          allSessions={sessions}
          projectScope="all"
          selectedSessionId={null}
          isDraftActive={false}
          onStartDraft={vi.fn()}
          onSelectSession={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    // 初始：上半全部展开，待确认与运行中可见；已完成收起不可见；backlog 不入列
    const filterTrigger = screen.getByRole("combobox", {
      name: "会话状态筛选",
    });
    expect(filterTrigger).toHaveTextContent("全部(2)");
    expect(filterTrigger).toHaveClass("is-active");
    await openShadcnSelect(user, screen, "会话状态筛选");
    expect(
      await screen.findByRole("option", { name: "全部(2)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "待确认(1)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "运行中(1)" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/待确认执行/)).toBeInTheDocument();
    expect(screen.getByText(/运行中执行/)).toBeInTheDocument();
    expect(screen.queryByText(/已完成执行/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Backlog 不入列表/)).not.toBeInTheDocument();
    await user.keyboard("{Escape}");

    const completedToggle = screen.getByRole("button", { name: /已完成/ });
    expect(completedToggle).toHaveAttribute("aria-expanded", "false");
    expect(completedToggle).toHaveTextContent("展开");

    // 切换待确认下拉选项过滤
    await selectShadcnOption(user, screen, "会话状态筛选", "待确认(1)");
    expect(filterTrigger).toHaveTextContent("待确认(1)");
    expect(screen.getByText(/待确认执行/)).toBeInTheDocument();
    expect(screen.queryByText(/运行中执行/)).not.toBeInTheDocument();

    // 点击底栏「已完成」互斥展开已完成并收起上半
    await user.click(completedToggle);
    expect(completedToggle).toHaveAttribute("aria-expanded", "true");
    expect(completedToggle).toHaveTextContent("收起");
    expect(screen.getByText(/已完成执行/)).toBeInTheDocument();
    expect(screen.queryByText(/待确认执行/)).not.toBeInTheDocument();
    expect(filterTrigger).not.toHaveClass("is-active");

    // 反向打开上半下拉并选择「运行中」恢复上半展开、下半收起
    await selectShadcnOption(user, screen, "会话状态筛选", "运行中(1)");
    expect(completedToggle).toHaveAttribute("aria-expanded", "false");
    expect(filterTrigger).toHaveClass("is-active");
    expect(screen.queryByText(/已完成执行/)).not.toBeInTheDocument();
    expect(screen.getByText(/运行中执行/)).toBeInTheDocument();

    // 再次展开已完成，仅点开上方筛选下拉即可恢复上半展开
    await user.click(completedToggle);
    expect(completedToggle).toHaveAttribute("aria-expanded", "true");
    await openShadcnSelect(user, screen, "会话状态筛选");
    await screen.findByRole("option", { name: "运行中(1)" });
    expect(completedToggle).toHaveAttribute("aria-expanded", "false");
    await user.keyboard("{Escape}");

    // 再次展开已完成，再点击上半头部非按钮空白恢复上半展开
    await user.click(completedToggle);
    expect(completedToggle).toHaveAttribute("aria-expanded", "true");
    const activeHead = document.querySelector(
      ".exec-panel__head",
    ) as HTMLElement;
    await user.click(activeHead);
    expect(completedToggle).toHaveAttribute("aria-expanded", "false");

    // 再次展开已完成，再点击底栏「已完成」切换按钮收起并回到上半
    await user.click(completedToggle);
    expect(completedToggle).toHaveAttribute("aria-expanded", "true");
    await user.click(completedToggle);
    expect(completedToggle).toHaveAttribute("aria-expanded", "false");
  });

  it("初始传入 statusTab='completed' 时直接展开已完成面板并可通过底栏切换回上半", async () => {
    const user = userEvent.setup();
    const onSelectStatusTab = vi.fn();
    render(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          projects={[
            toSingleWindowProjectSummary(
              makeSingleWindowProjectItem(1, "redwhisk"),
            ),
          ]}
          allSessions={[
            makeAgentSession({
              sessionId: 21,
              projectId: 1,
              issueStatus: "completed",
              status: "closed",
              issueTitle: "默认已完成条目",
            }),
          ]}
          projectScope="all"
          statusTab="completed"
          selectedSessionId={null}
          isDraftActive={false}
          onStartDraft={vi.fn()}
          onSelectStatusTab={onSelectStatusTab}
          onSelectSession={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    const completedToggle = screen.getByRole("button", { name: /^已完成/ });
    expect(completedToggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/默认已完成条目/)).toBeInTheDocument();

    await user.click(completedToggle);
    expect(completedToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(/默认已完成条目/)).not.toBeInTheDocument();
    expect(onSelectStatusTab).toHaveBeenCalledWith("all");

    await user.click(completedToggle);
    expect(onSelectStatusTab).toHaveBeenCalledWith("completed");
  });

  it("项目感知 +：单项目直接调用 onStartDraft(projectId)，All 项目先弹下拉选择项目", async () => {
    const user = userEvent.setup();
    const onStartDraft = vi.fn();
    const projects = [
      toSingleWindowProjectSummary(makeSingleWindowProjectItem(7, "alpha")),
      toSingleWindowProjectSummary(makeSingleWindowProjectItem(9, "beta")),
    ];

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          projects={projects}
          allSessions={[]}
          projectScope={7}
          selectedSessionId={null}
          isDraftActive={false}
          onStartDraft={onStartDraft}
          onSelectSession={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    // 具体项目 7：直接点击 + 回调 onStartDraft(7)，不弹项目列表
    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    expect(onStartDraft).toHaveBeenCalledTimes(1);
    expect(onStartDraft).toHaveBeenCalledWith(7);
    expect(
      screen.queryByRole("listbox", { name: "选择新建会话的项目" }),
    ).not.toBeInTheDocument();

    // All 项目：先弹项目下拉，选项目 9 后才触发 onStartDraft(9)
    onStartDraft.mockClear();
    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          projects={projects}
          allSessions={[]}
          projectScope="all"
          selectedSessionId={null}
          isDraftActive={false}
          onStartDraft={onStartDraft}
          onSelectSession={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    expect(onStartDraft).not.toHaveBeenCalled();

    const listbox = await screen.findByRole("listbox", {
      name: "选择新建会话的项目",
    });
    await user.click(within(listbox).getByRole("option", { name: "beta" }));
    expect(onStartDraft).toHaveBeenCalledTimes(1);
    expect(onStartDraft).toHaveBeenCalledWith(9);
  });

  it("attentionContext 将 pendingPermission 与 externalWaitingConfirm 的 running 会话归入待确认计数与列表", async () => {
    const user = userEvent.setup();
    const sessions = [
      makeAgentSession({
        sessionId: 301,
        projectId: 1,
        issueStatus: "running",
        status: "running",
        isTurnRunning: true,
        issueTitle: "权限审批中会话",
        title: "权限审批中会话",
      }),
      makeAgentSession({
        sessionId: 302,
        projectId: 1,
        issueStatus: "running",
        status: "running",
        isTurnRunning: true,
        issueTitle: "外部等待确认会话",
        title: "外部等待确认会话",
      }),
      makeAgentSession({
        sessionId: 303,
        projectId: 1,
        issueStatus: "running",
        status: "running",
        isTurnRunning: true,
        issueTitle: "普通运行中会话",
        title: "普通运行中会话",
      }),
    ];

    render(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          projects={[
            toSingleWindowProjectSummary(
              makeSingleWindowProjectItem(1, "redwhisk"),
            ),
          ]}
          allSessions={sessions}
          projectScope="all"
          attentionContext={{
            pendingPermissionSessionIds: new Set([301]),
            externalWaitingConfirmSessionIds: new Set([302]),
          }}
          selectedSessionId={null}
          isDraftActive={false}
          onStartDraft={vi.fn()}
          onSelectSession={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByRole("combobox", { name: "会话状态筛选" }),
    ).toHaveTextContent("全部(3)");

    await selectShadcnOption(user, screen, "会话状态筛选", "待确认(2)");
    expect(screen.getByText(/权限审批中会话/)).toBeInTheDocument();
    expect(screen.getByText(/外部等待确认会话/)).toBeInTheDocument();
    expect(screen.queryByText(/普通运行中会话/)).not.toBeInTheDocument();

    await selectShadcnOption(user, screen, "会话状态筛选", "运行中(1)");
    expect(screen.getByText(/普通运行中会话/)).toBeInTheDocument();
    expect(screen.queryByText(/权限审批中会话/)).not.toBeInTheDocument();
    expect(screen.queryByText(/外部等待确认会话/)).not.toBeInTheDocument();
  });

  it("受控模式下点击已完成折叠头仅触发回调，由外部 execPanelFocus 控制展开/收起", async () => {
    const user = userEvent.setup();
    const onChangePanelFocus = vi.fn();
    const onSelectActiveFilter = vi.fn();
    const onSelectStatusTab = vi.fn();
    const sessions = [
      makeAgentSession({
        sessionId: 411,
        projectId: 1,
        issueStatus: "running",
        status: "running",
        isTurnRunning: true,
        issueTitle: "受控活跃会话",
        title: "受控活跃会话",
      }),
      makeAgentSession({
        sessionId: 412,
        projectId: 1,
        issueStatus: "completed",
        status: "closed",
        issueTitle: "受控已完成会话",
        title: "受控已完成会话",
      }),
    ];
    const projects = [
      toSingleWindowProjectSummary(makeSingleWindowProjectItem(1, "redwhisk")),
    ];

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          projects={projects}
          allSessions={sessions}
          projectScope="all"
          execPanelFocus="active"
          execActiveFilter="all"
          selectedSessionId={null}
          isDraftActive={false}
          onStartDraft={vi.fn()}
          onChangePanelFocus={onChangePanelFocus}
          onSelectActiveFilter={onSelectActiveFilter}
          onSelectStatusTab={onSelectStatusTab}
          onSelectSession={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    const completedToggle = screen.getByRole("button", { name: /^已完成/ });
    expect(completedToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText(/受控活跃会话/)).toBeInTheDocument();
    expect(screen.queryByText(/受控已完成会话/)).not.toBeInTheDocument();

    // 点击底部已完成折叠头：触发受控回调，但外部未改 prop 前维持收起态
    await user.click(completedToggle);
    expect(onChangePanelFocus).toHaveBeenCalledWith("completed");
    expect(onSelectStatusTab).toHaveBeenCalledWith("completed");
    expect(completedToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(/受控已完成会话/)).not.toBeInTheDocument();

    // 外部更新 execPanelFocus="completed" 后才受控展开已完成
    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          projects={projects}
          allSessions={sessions}
          projectScope="all"
          execPanelFocus="completed"
          execActiveFilter="all"
          selectedSessionId={null}
          isDraftActive={false}
          onStartDraft={vi.fn()}
          onChangePanelFocus={onChangePanelFocus}
          onSelectActiveFilter={onSelectActiveFilter}
          onSelectStatusTab={onSelectStatusTab}
          onSelectSession={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(completedToggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/受控已完成会话/)).toBeInTheDocument();
    expect(screen.queryByText(/受控活跃会话/)).not.toBeInTheDocument();

    // 展开态下再次点击折叠头触发切回 active
    onChangePanelFocus.mockClear();
    onSelectStatusTab.mockClear();
    await user.click(completedToggle);
    expect(onChangePanelFocus).toHaveBeenCalledWith("active");
    expect(onSelectStatusTab).toHaveBeenCalledWith("all");

    // 在已完成展开态下打开筛选下拉并选择待确认触发受控筛选与焦点回调
    onChangePanelFocus.mockClear();
    onSelectStatusTab.mockClear();
    await openShadcnSelect(user, screen, "会话状态筛选");
    const confirmOpt = await screen.findByRole("option", { name: "待确认(0)" });
    expect(onChangePanelFocus).toHaveBeenCalledWith("active");
    expect(onSelectStatusTab).toHaveBeenCalledWith("all");
    await user.click(confirmOpt);
    expect(onSelectActiveFilter).toHaveBeenCalledWith("confirm");
    expect(onChangePanelFocus).toHaveBeenCalledWith("active");
  });

  it("resolveInitialFilter 尊重 statusTab='confirm' 初值，且外部从 completed 切回 running 同步切回 active 面板", () => {
    const projects = [
      toSingleWindowProjectSummary(makeSingleWindowProjectItem(1, "redwhisk")),
    ];
    const sessions = [
      makeAgentSession({
        sessionId: 501,
        projectId: 1,
        issueStatus: "review",
        status: "running",
        issueTitle: "初始待确认会话",
        title: "初始待确认会话",
      }),
      makeAgentSession({
        sessionId: 502,
        projectId: 1,
        issueStatus: "running",
        status: "running",
        isTurnRunning: true,
        issueTitle: "初始运行中会话",
        title: "初始运行中会话",
      }),
      makeAgentSession({
        sessionId: 503,
        projectId: 1,
        issueStatus: "completed",
        status: "closed",
        issueTitle: "初始已完成会话",
        title: "初始已完成会话",
      }),
    ];

    const { unmount } = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          projects={projects}
          allSessions={sessions}
          projectScope="all"
          statusTab="confirm"
          selectedSessionId={null}
          isDraftActive={false}
          onStartDraft={vi.fn()}
          onSelectSession={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByRole("combobox", { name: "会话状态筛选" }),
    ).toHaveTextContent("待确认(1)");
    expect(screen.getByRole("combobox", { name: "会话状态筛选" })).toHaveClass(
      "is-active",
    );
    expect(screen.getByText(/初始待确认会话/)).toBeInTheDocument();
    expect(screen.queryByText(/初始运行中会话/)).not.toBeInTheDocument();
    unmount();

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          projects={projects}
          allSessions={sessions}
          projectScope="all"
          statusTab="completed"
          selectedSessionId={null}
          isDraftActive={false}
          onStartDraft={vi.fn()}
          onSelectSession={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    const completedToggle = screen.getByRole("button", { name: /^已完成/ });
    expect(completedToggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/初始已完成会话/)).toBeInTheDocument();

    // 外部动态将 statusTab 从 completed 切回 running → 面板焦点同步回 active 且激活 running 筛选
    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          projects={projects}
          allSessions={sessions}
          projectScope="all"
          statusTab="running"
          selectedSessionId={null}
          isDraftActive={false}
          onStartDraft={vi.fn()}
          onSelectSession={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(completedToggle).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.getByRole("combobox", { name: "会话状态筛选" }),
    ).toHaveTextContent("运行中(1)");
    expect(screen.getByRole("combobox", { name: "会话状态筛选" })).toHaveClass(
      "is-active",
    );
    expect(screen.getByText(/初始运行中会话/)).toBeInTheDocument();
    expect(screen.queryByText(/初始已完成会话/)).not.toBeInTheDocument();
  });
});
