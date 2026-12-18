import { useSyncExternalStore } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  listChildIssues,
  listWorkflowPlanRevisions,
  decideWorkflowPlanRevision,
  type WorkflowPlanRevisionRecord,
} from "../../../../shared/commands/workflow-directive-commands";
import {
  listWorkflowRunEvents,
  type WorkflowRunDetail,
  type WorkflowRunEventRecord,
  type WorkflowRunNodeRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { getWorkflowRunTelemetryAndEval } from "../../../../shared/commands/workflow-eval-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../../test/agent-session-fixture";
import {
  cancelAgentTurn,
  readAgentTimeline,
} from "../../agent-session-commands";
import { createInitialState } from "../../message-stream/message-stream-reducer";
import type { MessageStreamState } from "../../message-stream/message-stream-types";
import { TeamCollabOverviewPanel } from "../team-collab-overview-panel";
import { ElapsedTimer } from "./elapsed-timer";
import {
  TeamCollabFeedRow,
  type TeamCollabFeedRowProps,
} from "./team-collab-feed-row";
import { TeamCollabLiveSlotBody } from "./team-collab-live-slot-body";
import {
  TeamCollabMemberCard,
  type TeamCollabMemberCardProps,
} from "./team-collab-member-card";
import type {
  TeamCollabDirectiveItem,
  TeamCollabMemberSlotItem,
  TeamCollabPlanRevisionItem,
} from "./team-collab-types";

const focusState = vi.hoisted(() => {
  let focused = true;
  const listeners = new Set<() => void>();
  return {
    get windowFocused() {
      return focused;
    },
    set windowFocused(next: boolean) {
      if (focused === next) return;
      focused = next;
      for (const listener of Array.from(listeners)) {
        listener();
      }
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      return focused;
    },
  };
});

const renderSpies = vi.hoisted(() => ({
  stepper: vi.fn(),
  composer: vi.fn(),
  directiveCard: vi.fn(),
  memberCard: vi.fn(),
}));

const useAgentMessageStreamMock = vi.fn();

vi.mock("../../../../shared/window/use-window-focus", () => ({
  useWindowFocus: () =>
    useSyncExternalStore(
      focusState.subscribe,
      focusState.getSnapshot,
      focusState.getSnapshot,
    ),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("../../../../shared/commands/workflow-run-commands", async (orig) => {
  const actual =
    await orig<
      typeof import("../../../../shared/commands/workflow-run-commands")
    >();
  return {
    ...actual,
    listWorkflowRunEvents: vi.fn(),
    steerWorkflowRunNode: vi.fn(),
  };
});

vi.mock(
  "../../../../shared/commands/workflow-directive-commands",
  async (orig) => {
    const actual =
      await orig<
        typeof import("../../../../shared/commands/workflow-directive-commands")
      >();
    return {
      ...actual,
      listWorkflowPlanRevisions: vi.fn(),
      listChildIssues: vi.fn(),
      decideWorkflowPlanRevision: vi.fn(),
    };
  },
);

vi.mock("../../../../shared/commands/workflow-eval-commands", async (orig) => {
  const actual =
    await orig<
      typeof import("../../../../shared/commands/workflow-eval-commands")
    >();
  return {
    ...actual,
    getWorkflowRunTelemetryAndEval: vi.fn(),
  };
});

vi.mock("../../agent-session-commands", async (orig) => {
  const actual = await orig<typeof import("../../agent-session-commands")>();
  return {
    ...actual,
    readAgentTimeline: vi.fn(),
    cancelAgentTurn: vi.fn(),
  };
});

vi.mock("../../message-stream/use-agent-message-stream", () => ({
  useAgentMessageStream: (...args: unknown[]) =>
    useAgentMessageStreamMock(...args),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../../shared/workspace/workspace-commands", () => ({
  statProjectWorktreeFile: vi.fn().mockResolvedValue({
    exists: true,
    isFile: true,
  }),
  readSessionImagePreview: vi.fn().mockRejectedValue(new Error("none")),
  readProjectWorktreeFile: vi.fn().mockRejectedValue(new Error("none")),
}));

vi.mock("../workflow-run-stepper", async (orig) => {
  const actual = await orig<typeof import("../workflow-run-stepper")>();
  return {
    ...actual,
    WorkflowRunStepper: (
      props: Parameters<typeof actual.WorkflowRunStepper>[0],
    ) => {
      renderSpies.stepper();
      return <actual.WorkflowRunStepper {...props} />;
    },
  };
});

vi.mock("./team-collab-composer", async (orig) => {
  const actual = await orig<typeof import("./team-collab-composer")>();
  return {
    ...actual,
    TeamCollabComposer: (
      props: Parameters<typeof actual.TeamCollabComposer>[0],
    ) => {
      renderSpies.composer();
      return <actual.TeamCollabComposer {...props} />;
    },
  };
});

vi.mock("./team-collab-directive-card", async (orig) => {
  const actual = await orig<typeof import("./team-collab-directive-card")>();
  return {
    ...actual,
    TeamCollabDirectiveCard: (
      props: Parameters<typeof actual.TeamCollabDirectiveCard>[0],
    ) => {
      renderSpies.directiveCard(props.item.id);
      return <actual.TeamCollabDirectiveCard {...props} />;
    },
  };
});

vi.mock("./team-collab-member-card", async (orig) => {
  const actual = await orig<typeof import("./team-collab-member-card")>();
  return {
    ...actual,
    TeamCollabMemberCard: (props: TeamCollabMemberCardProps) => {
      renderSpies.memberCard(props.slot.nodeId);
      return <actual.TeamCollabMemberCard {...props} />;
    },
  };
});

const listWorkflowRunEventsMock = vi.mocked(listWorkflowRunEvents);
const listWorkflowPlanRevisionsMock = vi.mocked(listWorkflowPlanRevisions);
const listChildIssuesMock = vi.mocked(listChildIssues);
const decideWorkflowPlanRevisionMock = vi.mocked(decideWorkflowPlanRevision);
const getWorkflowRunTelemetryAndEvalMock = vi.mocked(
  getWorkflowRunTelemetryAndEval,
);
const readAgentTimelineMock = vi.mocked(readAgentTimeline);
const cancelAgentTurnMock = vi.mocked(cancelAgentTurn);

function makeNode(
  overrides: Partial<WorkflowRunNodeRecord> = {},
): WorkflowRunNodeRecord {
  return {
    id: 1,
    runId: 12,
    nodeId: "n-run",
    nodeOrder: 1,
    name: "编码实施",
    nodeType: "agent",
    status: "running",
    attempt: 1,
    reworkCount: 0,
    maxReworks: 1,
    rejectToNodeId: null,
    requireConfirmAfter: false,
    reportMode: "comment",
    teamMemberId: 72,
    memberNameSnapshot: "开发者",
    agentTypeSnapshot: "codex",
    sessionId: 502,
    gateDecision: null,
    gateReason: null,
    summary: null,
    gateResult: null,
    skipReason: null,
    waitingReason: null,
    startedAt: 98_000,
    finishedAt: null,
    updatedAt: 98_000,
    ...overrides,
  } as WorkflowRunNodeRecord;
}

function makeSlot(
  overrides: Partial<TeamCollabMemberSlotItem> = {},
): TeamCollabMemberSlotItem {
  const node = overrides.node ?? makeNode();
  return {
    kind: "member_slot",
    id: `slot:${node.nodeId}:attempt:${node.attempt}`,
    nodeId: node.nodeId,
    attempt: node.attempt,
    reworkCount: node.reworkCount,
    isLatestAttempt: true,
    node,
    phase: "streaming",
    sessionId: node.sessionId,
    memberName: node.memberNameSnapshot ?? node.name,
    abbr: "DV",
    avatarColor: "#2563eb",
    agentType: node.agentTypeSnapshot,
    displayMode: "json",
    startedAt: node.startedAt,
    finishedAt: node.finishedAt,
    summary: node.summary,
    parsedGateResult: {
      artifacts: [],
      findings: [],
      actionRequired: null,
    },
    waitingReason: node.waitingReason,
    gateReason: node.gateReason,
    embeddedSteers: [],
    ...overrides,
  };
}

function makeStreamState(
  overrides: Partial<MessageStreamState> = {},
): MessageStreamState {
  return {
    ...createInitialState(),
    turnStatus: "running",
    isInitialized: true,
    ...overrides,
  };
}

function makeOverviewDetail(
  nodes: WorkflowRunNodeRecord[],
  status: WorkflowRunDetail["run"]["status"] = "running",
): WorkflowRunDetail {
  return {
    run: {
      id: 12,
      projectId: 1,
      issueId: 40,
      workflowDefinitionId: 5,
      workflowNameSnapshot: "标准交付流",
      teamNameSnapshot: "核心研发小队",
      workspacePath: "/repo",
      snapshot: {
        execution: {
          members: [
            {
              member: {
                id: 71,
                name: "架构师",
                abbr: "AR",
                avatarColor: "#0f766e",
                isLeader: true,
              },
              agentProfile: {
                name: "Codex Architect",
                mode: "json",
                agentType: "codex",
              },
            },
            {
              member: {
                id: 72,
                name: "开发者",
                abbr: "DV",
                avatarColor: "#2563eb",
                isLeader: false,
              },
              agentProfile: {
                name: "Codex Dev",
                mode: "json",
                agentType: "codex",
              },
            },
          ],
        },
      },
      status,
      revision: 1,
      activeNodeId: nodes.find((n) => n.status === "running")?.nodeId ?? null,
    },
    nodes,
  } as unknown as WorkflowRunDetail;
}

describe("ElapsedTimer（A11 共享单定时器与门控隔离）", () => {
  beforeEach(() => {
    focusState.windowFocused = true;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("省略可选默认 props（isActive=true、finishedAt=null、fallback='0s'、无 render）按默认走表并在卸载清理", () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    const setSpy = vi.spyOn(window, "setInterval");
    const clearSpy = vi.spyOn(window, "clearInterval");

    const { container, unmount } = render(
      <div data-testid="elapsed-host">
        <ElapsedTimer startedAt={98_000} />
      </div>,
    );

    expect(screen.getByTestId("elapsed-host")).toHaveTextContent("2s");
    expect(container.querySelectorAll("span")).toHaveLength(0);
    expect(setSpy).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByTestId("elapsed-host")).toHaveTextContent("3s");

    unmount();
    expect(clearSpy).toHaveBeenCalledTimes(1);
  });

  it("省略 fallback 默认 '0s'、传自定义 fallback 与 render 模板均按预期输出", () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);

    const { rerender } = render(
      <div data-testid="fallback-host">
        <ElapsedTimer startedAt={null} />
      </div>,
    );
    expect(screen.getByTestId("fallback-host")).toHaveTextContent("0s");

    rerender(
      <div data-testid="fallback-host">
        <ElapsedTimer fallback="—" startedAt={null} />
      </div>,
    );
    expect(screen.getByTestId("fallback-host")).toHaveTextContent("—");

    rerender(
      <div data-testid="fallback-host">
        <ElapsedTimer
          render={(elapsed) => (
            <span data-testid="rendered-pill">{`live · ${elapsed}`}</span>
          )}
          startedAt={95_000}
        />
      </div>,
    );
    expect(screen.getByTestId("rendered-pill")).toHaveTextContent("live · 5s");
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByTestId("rendered-pill")).toHaveTextContent("live · 6s");
  });

  it("多个并发 ElapsedTimer 严格共享 1 个 setInterval，仅在最后一个卸载时 clearInterval 归零", () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    const setSpy = vi.spyOn(window, "setInterval");
    const clearSpy = vi.spyOn(window, "clearInterval");

    const first = render(
      <div data-testid="t1">
        <ElapsedTimer startedAt={98_000} />
      </div>,
    );
    const second = render(
      <div data-testid="t2">
        <ElapsedTimer startedAt={95_000} />
      </div>,
    );
    const third = render(
      <div data-testid="t3">
        <ElapsedTimer startedAt={90_000} />
      </div>,
    );

    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("t1")).toHaveTextContent("2s");
    expect(screen.getByTestId("t2")).toHaveTextContent("5s");
    expect(screen.getByTestId("t3")).toHaveTextContent("10s");

    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByTestId("t1")).toHaveTextContent("3s");
    expect(screen.getByTestId("t2")).toHaveTextContent("6s");
    expect(screen.getByTestId("t3")).toHaveTextContent("11s");

    first.unmount();
    expect(clearSpy).not.toHaveBeenCalled();

    second.unmount();
    expect(clearSpy).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByTestId("t3")).toHaveTextContent("12s");

    third.unmount();
    expect(clearSpy).toHaveBeenCalledTimes(1);
  });

  it("单门控真源 6 条独立反例均不启动定时器；isActive / windowFocused 恢复时立即刷新", () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    const setSpy = vi.spyOn(window, "setInterval");
    const clearSpy = vi.spyOn(window, "clearInterval");

    // 反例 1：isActive=false（其余全真）
    const { rerender, unmount } = render(
      <div data-testid="gate-host">
        <ElapsedTimer isActive={false} startedAt={98_000} />
      </div>,
    );
    expect(setSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId("gate-host")).toHaveTextContent("2s");
    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    expect(screen.getByTestId("gate-host")).toHaveTextContent("2s");

    // isActive 切回 true 立即刷新最新 Date.now()（6s）并开启单定时器
    rerender(
      <div data-testid="gate-host">
        <ElapsedTimer isActive={true} startedAt={98_000} />
      </div>,
    );
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("gate-host")).toHaveTextContent("6s");

    // 反例 2：windowFocused=false（其余全真）停表且清理定时器
    act(() => {
      focusState.windowFocused = false;
    });
    expect(clearSpy).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(screen.getByTestId("gate-host")).toHaveTextContent("6s");

    // windowFocused 恢复 true 立即刷新（9s）并重启定时器
    act(() => {
      focusState.windowFocused = true;
    });
    expect(setSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("gate-host")).toHaveTextContent("9s");
    unmount();

    // 其余 4 条独立反例（startedAt=null / undefined / Infinity / 0 / -1、finishedAt 非空）均不启动定时器
    setSpy.mockClear();
    const invalidCases: Array<{
      label: string;
      startedAt: number | null | undefined;
      finishedAt?: number | null;
      expected: string;
    }> = [
      { label: "null", startedAt: null, expected: "0s" },
      { label: "undefined", startedAt: undefined, expected: "0s" },
      {
        label: "Infinity",
        startedAt: Number.POSITIVE_INFINITY,
        expected: "0s",
      },
      { label: "zero", startedAt: 0, expected: "0s" },
      { label: "negative", startedAt: -500, expected: "0s" },
      {
        label: "finishedAt",
        startedAt: 98_000,
        finishedAt: 105_000,
        expected: "7s",
      },
    ];

    for (const c of invalidCases) {
      const view = render(
        <div data-testid={`case-${c.label}`}>
          <ElapsedTimer finishedAt={c.finishedAt} startedAt={c.startedAt} />
        </div>,
      );
      expect(screen.getByTestId(`case-${c.label}`)).toHaveTextContent(
        c.expected,
      );
      expect(setSpy).not.toHaveBeenCalled();
      view.unmount();
    }

    // 倒挂时间戳（时钟偏移 startedAt > nowMs）安全显示 fallback，不崩溃
    const invertedView = render(
      <div data-testid="case-inverted">
        <ElapsedTimer startedAt={200_000} />
      </div>,
    );
    expect(screen.getByTestId("case-inverted")).toHaveTextContent("0s");
    invertedView.unmount();
  });

  it("并发活跃定时器推进期间，处于暂停态的独立实例保持冻结耗时不跳变", () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);

    render(
      <div data-testid="active-peer">
        <ElapsedTimer isActive={true} startedAt={98_000} />
      </div>,
    );
    const paused = render(
      <div data-testid="paused-peer">
        <ElapsedTimer isActive={false} startedAt={98_000} />
      </div>,
    );

    expect(screen.getByTestId("active-peer")).toHaveTextContent("2s");
    expect(screen.getByTestId("paused-peer")).toHaveTextContent("2s");

    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(screen.getByTestId("active-peer")).toHaveTextContent("5s");

    // 父重渲染 paused 实例时，其仍保持冻结在挂载/暂停时的 2s，不漂移到全局时钟 5s
    paused.rerender(
      <div data-testid="paused-peer">
        <ElapsedTimer isActive={false} startedAt={98_000} />
      </div>,
    );
    expect(screen.getByTestId("paused-peer")).toHaveTextContent("2s");
  });
});

describe("TeamCollab 组件 isActive 透传与 memo 渲染隔离（A11/A12）", () => {
  beforeEach(() => {
    focusState.windowFocused = true;
    renderSpies.stepper.mockReset();
    renderSpies.composer.mockReset();
    renderSpies.directiveCard.mockReset();
    renderSpies.memberCard.mockReset();
    useAgentMessageStreamMock.mockReset();
    useAgentMessageStreamMock.mockReturnValue({
      state: makeStreamState(),
      dispatch: vi.fn(),
    });
    listWorkflowRunEventsMock.mockReset();
    listWorkflowRunEventsMock.mockResolvedValue({ events: [] });
    listWorkflowPlanRevisionsMock.mockReset();
    listWorkflowPlanRevisionsMock.mockResolvedValue({ revisions: [] });
    listChildIssuesMock.mockReset();
    listChildIssuesMock.mockResolvedValue({ issues: [] });
    decideWorkflowPlanRevisionMock.mockReset();
    getWorkflowRunTelemetryAndEvalMock.mockReset();
    readAgentTimelineMock.mockReset();
    cancelAgentTurnMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("TeamCollabMemberCard 与 TeamCollabLiveSlotBody 默认 isActive=true 走表且共享 1 个定时器，传 false 停表", () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    const setSpy = vi.spyOn(window, "setInterval");
    const slot = makeSlot({
      node: makeNode({ startedAt: 98_000 }),
      startedAt: 98_000,
    });

    const cardView = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabMemberCard projectId={1} slot={slot} />
      </I18nProvider>,
    );
    // 同卡内 .tf-live-pill 与 liveTraceHead 两个 ElapsedTimer 严格共享 1 个 setInterval
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(cardView.container.querySelector(".tf-live-pill")).toHaveTextContent(
      "正在输出 · 2s",
    );
    expect(
      cardView.container.querySelector(".tf-live-trace__head"),
    ).toHaveTextContent("2s");

    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(cardView.container.querySelector(".tf-live-pill")).toHaveTextContent(
      "正在输出 · 3s",
    );
    expect(
      cardView.container.querySelector(".tf-live-trace__head"),
    ).toHaveTextContent("3s");

    // 传入相同引用 props 重渲染时，TeamCollabMemberCard 的 memo 阻止内部重复挂载调用
    useAgentMessageStreamMock.mockClear();
    cardView.rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabMemberCard projectId={1} slot={slot} />
      </I18nProvider>,
    );
    expect(useAgentMessageStreamMock).not.toHaveBeenCalled();

    // 切 isActive={false} 时停止计时
    cardView.rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabMemberCard isActive={false} projectId={1} slot={slot} />
      </I18nProvider>,
    );
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(cardView.container.querySelector(".tf-live-pill")).toHaveTextContent(
      "正在输出 · 3s",
    );
    cardView.unmount();

    // TeamCollabLiveSlotBody（script 形态）：省略 isActive 默认走表，isActive=false 停表
    vi.setSystemTime(100_000);
    setSpy.mockClear();
    const scriptSlot = makeSlot({
      node: makeNode({
        nodeId: "n-script",
        nodeType: "script",
        sessionId: null,
        startedAt: 98_000,
      }),
      displayMode: null,
      sessionId: null,
      startedAt: 98_000,
    });
    const bodyView = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabLiveSlotBody projectId={1} slot={scriptSlot} />
      </I18nProvider>,
    );
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(
      bodyView.container.querySelector(".tf-live-trace__head"),
    ).toHaveTextContent("脚本执行中 · 已耗时 2s");
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(
      bodyView.container.querySelector(".tf-live-trace__head"),
    ).toHaveTextContent("脚本执行中 · 已耗时 3s");

    bodyView.rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabLiveSlotBody
          isActive={false}
          projectId={1}
          slot={scriptSlot}
        />
      </I18nProvider>,
    );
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(
      bodyView.container.querySelector(".tf-live-trace__head"),
    ).toHaveTextContent("脚本执行中 · 已耗时 3s");
    bodyView.unmount();
  });

  it("TeamCollabFeedRow 覆盖 directiveFallbackNode / isActive 默认与 plan_revision 切片传递", () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    const onOpenMemberTab = vi.fn();
    const fallbackNode = makeNode({ nodeId: "n0", nodeOrder: 0 });
    const directiveItem: TeamCollabDirectiveItem = {
      kind: "directive",
      id: "dir-1",
      eventType: "directive_dispatched",
      seq: 1,
      timestamp: 99_000,
      origin: "leader",
      fromMemberId: 71,
      fromMemberName: "架构师",
      targetMemberId: 72,
      targetMemberName: "开发者",
      sessionId: 502,
      round: 1,
      prompt: "检查边界",
      summary: null,
      artifacts: [],
      tripReason: null,
      roundsUsed: null,
      maxDispatchRounds: null,
      consecutivePairRounds: null,
    };
    const baseRowProps = {
      projectId: 1,
      isActiveMember: false,
      pendingNodeId: null,
      isExpanded: false,
      isJustSettled: false,
      isSubmittingRevision: false,
      revisionErrorMessage: null,
      onApproveRevision: vi.fn(),
      onRejectRevision: vi.fn(),
      onRetryFoldTrace: vi.fn(),
      onRunningTurnChange: vi.fn(),
      onToggleFold: vi.fn(),
    } satisfies Omit<TeamCollabFeedRowProps, "item">;

    const setSpy = vi.spyOn(window, "setInterval");
    const { container, rerender, unmount } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabFeedRow
          {...baseRowProps}
          directiveFallbackNode={fallbackNode}
          item={directiveItem}
          onOpenMemberTab={onOpenMemberTab}
        />
      </I18nProvider>,
    );
    const openSessionBtn = screen.getByRole("button", {
      name: "在 Tab 打开会话",
    });
    expect(openSessionBtn).toBeInTheDocument();
    fireEvent.click(openSessionBtn);
    expect(onOpenMemberTab).toHaveBeenCalledWith(502, fallbackNode);

    // 反例 1：缺少 directiveFallbackNode（有 onOpenMemberTab）时不展示会话跳转按钮
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabFeedRow
          {...baseRowProps}
          item={directiveItem}
          onOpenMemberTab={onOpenMemberTab}
        />
      </I18nProvider>,
    );
    expect(
      screen.queryByRole("button", { name: "在 Tab 打开会话" }),
    ).toBeNull();

    // 反例 2：缺少 onOpenMemberTab（有 directiveFallbackNode）时不展示会话跳转按钮
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabFeedRow
          {...baseRowProps}
          directiveFallbackNode={fallbackNode}
          item={directiveItem}
        />
      </I18nProvider>,
    );
    expect(
      screen.queryByRole("button", { name: "在 Tab 打开会话" }),
    ).toBeNull();

    // member_slot：省略 isActive 默认 true 走表；显式传 isActive=false 不启定时器
    const runningSlot = makeSlot({
      node: makeNode({ startedAt: 98_000 }),
      startedAt: 98_000,
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabFeedRow {...baseRowProps} item={runningSlot} />
      </I18nProvider>,
    );
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".tf-live-pill")).toHaveTextContent(
      "正在输出 · 2s",
    );
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(container.querySelector(".tf-live-pill")).toHaveTextContent(
      "正在输出 · 3s",
    );

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabFeedRow
          {...baseRowProps}
          isActive={false}
          item={runningSlot}
        />
      </I18nProvider>,
    );
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(container.querySelector(".tf-live-pill")).toHaveTextContent(
      "正在输出 · 3s",
    );

    // plan_revision 切片误差与提交态透传
    const revisionItem: TeamCollabPlanRevisionItem = {
      kind: "plan_revision",
      id: "rev-1",
      timestamp: 99_500,
      revision: {
        id: 88,
        runId: 12,
        baseRevision: 1,
        appliedRevision: null,
        proposedByName: "架构师",
        reason: "补充审查",
        status: "pending_approval",
        decisionReason: null,
        operations: [],
        createdAt: 99_500,
        decidedAt: null,
      } as unknown as TeamCollabPlanRevisionItem["revision"],
    };
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabFeedRow
          {...baseRowProps}
          isSubmittingRevision={true}
          item={revisionItem}
          revisionErrorMessage="审批冲突"
          revisionMembers={[]}
          revisionNodes={[fallbackNode]}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("审批冲突");
    unmount();
  });

  it("TeamCollabOverviewPanel 每秒计时推进零扩散重渲染，展开单行不重渲染兄弟行，节点完成后立即停表归零", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    const setSpy = vi.spyOn(window, "setInterval");
    const clearSpy = vi.spyOn(window, "clearInterval");

    const doneNode = makeNode({
      id: 1,
      nodeId: "n-done",
      nodeOrder: 0,
      name: "架构设计",
      status: "succeeded",
      teamMemberId: 71,
      memberNameSnapshot: "架构师",
      sessionId: 501,
      startedAt: 80_000,
      finishedAt: 92_000,
      summary: "已完成架构方案。",
      gateResult: {
        artifacts: ["src/arch.ts"],
      } as unknown as WorkflowRunNodeRecord["gateResult"],
    });
    const runningNode = makeNode({
      id: 2,
      nodeId: "n-run",
      nodeOrder: 1,
      name: "编码实施",
      status: "running",
      teamMemberId: 72,
      memberNameSnapshot: "开发者",
      sessionId: 502,
      startedAt: 98_000,
      finishedAt: null,
    });

    const directiveEvent: WorkflowRunEventRecord = {
      issueId: 40,
      projectId: 1,
      runId: 12,
      seq: 1,
      eventType: "directive_dispatched",
      nodeId: null,
      attempt: 1,
      reworkCount: 0,
      createdAt: 93_000,
      payload: {
        origin: "leader",
        fromMemberId: 71,
        fromMemberName: "架构师",
        targetMemberId: 72,
        targetMemberName: "开发者",
        sessionId: 502,
        round: 1,
        prompt: "请实现核心模块",
      },
    };

    listWorkflowRunEventsMock.mockResolvedValue({ events: [directiveEvent] });
    readAgentTimelineMock.mockResolvedValue({
      items: [],
      effort: null,
      model: null,
      pendingPermissions: [],
    });

    const detail = makeOverviewDetail([doneNode, runningNode], "running");
    const sessions = [
      makeAgentSession({
        sessionId: 501,
        projectId: 1,
        agentType: "codex",
        displayMode: "json",
      }),
      makeAgentSession({
        sessionId: 502,
        projectId: 1,
        agentType: "codex",
        displayMode: "json",
      }),
    ];

    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          activeMemberSessionId={null}
          detail={detail}
          sessions={sessions}
        />
      </I18nProvider>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByText("已完成架构方案。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "arch.ts" })).toBeInTheDocument();
    expect(screen.getByText("请实现核心模块")).toBeInTheDocument();
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".tf-live-pill")).toHaveTextContent(
      "正在输出 · 2s",
    );
    expect(container.querySelector(".tf-live-trace__head")).toHaveTextContent(
      "2s",
    );

    const stepperCountBeforeTicks = renderSpies.stepper.mock.calls.length;
    const composerCountBeforeTicks = renderSpies.composer.mock.calls.length;
    const directiveCountBeforeTicks =
      renderSpies.directiveCard.mock.calls.length;
    const doneMemberCallsBeforeTicks = renderSpies.memberCard.mock.calls.filter(
      ([nodeId]) => nodeId === "n-done",
    ).length;
    const runMemberCallsBeforeTicks = renderSpies.memberCard.mock.calls.filter(
      ([nodeId]) => nodeId === "n-run",
    ).length;

    // 推进 1s × 3：仅运行中节点两处 ElapsedTimer 文本递增，面板/完成卡/Directive/Composer 零重渲染
    for (const expected of ["3s", "4s", "5s"]) {
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(container.querySelector(".tf-live-pill")).toHaveTextContent(
        `正在输出 · ${expected}`,
      );
      expect(container.querySelector(".tf-live-trace__head")).toHaveTextContent(
        expected,
      );
    }

    expect(renderSpies.stepper).toHaveBeenCalledTimes(stepperCountBeforeTicks);
    expect(renderSpies.composer).toHaveBeenCalledTimes(
      composerCountBeforeTicks,
    );
    expect(renderSpies.directiveCard).toHaveBeenCalledTimes(
      directiveCountBeforeTicks,
    );
    expect(
      renderSpies.memberCard.mock.calls.filter(([id]) => id === "n-done")
        .length,
    ).toBe(doneMemberCallsBeforeTicks);
    expect(
      renderSpies.memberCard.mock.calls.filter(([id]) => id === "n-run").length,
    ).toBe(runMemberCallsBeforeTicks);

    // 展开 n-done 折叠条时仅 n-done 重渲染，兄弟行 n-run 与 directive 零重渲染
    const foldBar = container.querySelector<HTMLButtonElement>(".tf-fold-bar");
    expect(foldBar).not.toBeNull();
    fireEvent.click(foldBar!);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(
      renderSpies.memberCard.mock.calls.filter(([id]) => id === "n-done")
        .length,
    ).toBeGreaterThan(doneMemberCallsBeforeTicks);
    expect(
      renderSpies.memberCard.mock.calls.filter(([id]) => id === "n-run").length,
    ).toBe(runMemberCallsBeforeTicks);
    expect(renderSpies.directiveCard).toHaveBeenCalledTimes(
      directiveCountBeforeTicks,
    );

    // 节点变为 succeeded 且带 finishedAt 后立即停表并 clearInterval 归零
    const settledRunningNode = makeNode({
      ...runningNode,
      status: "succeeded",
      finishedAt: 108_000,
      summary: "编码已完成。",
    });
    getWorkflowRunTelemetryAndEvalMock.mockResolvedValue({
      runId: 12,
      eval: null,
      telemetry: [],
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          activeMemberSessionId={null}
          detail={makeOverviewDetail(
            [doneNode, settledRunningNode],
            "completed",
          )}
          sessions={sessions}
        />
      </I18nProvider>,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".tf-live-pill")).toBeNull();
    const settledBars = container.querySelectorAll(".tf-fold-bar");
    expect(settledBars[1]).toHaveTextContent("已完成 · 已处理 10s");

    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(settledBars[1]).toHaveTextContent("已完成 · 已处理 10s");
  });

  it("TeamCollabOverviewPanel 隔离 activeMemberSessionId=null 与同 sessionId directive 行切片", async () => {
    const noSessionNode = makeNode({
      id: 1,
      nodeId: "n-nosess",
      nodeOrder: 0,
      name: "无会话节点",
      nodeType: "script",
      status: "succeeded",
      sessionId: null,
      startedAt: 80_000,
      finishedAt: 85_000,
    });
    const agentNode = makeNode({
      id: 2,
      nodeId: "n-agent",
      nodeOrder: 1,
      name: "编码实施",
      status: "succeeded",
      sessionId: 502,
      startedAt: 86_000,
      finishedAt: 90_000,
    });
    const directiveEvent: WorkflowRunEventRecord = {
      issueId: 40,
      projectId: 1,
      runId: 12,
      seq: 1,
      eventType: "directive_dispatched",
      nodeId: null,
      attempt: 1,
      reworkCount: 0,
      createdAt: 88_000,
      payload: {
        origin: "leader",
        fromMemberId: 71,
        fromMemberName: "架构师",
        targetMemberId: 72,
        targetMemberName: "开发者",
        sessionId: 502,
        round: 1,
        prompt: "仅测试切片隔离",
      },
    };
    listWorkflowRunEventsMock.mockResolvedValue({ events: [directiveEvent] });
    getWorkflowRunTelemetryAndEvalMock.mockResolvedValue({
      runId: 12,
      eval: null,
      telemetry: [],
    });

    const detail = makeOverviewDetail([noSessionNode, agentNode], "completed");
    const sessions = [
      makeAgentSession({
        sessionId: 502,
        projectId: 1,
        agentType: "codex",
        displayMode: "json",
      }),
    ];

    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          activeMemberSessionId={null}
          detail={detail}
          sessions={sessions}
        />
      </I18nProvider>,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(
      container.querySelector('article.tf-row[data-node-id="n-nosess"]'),
    ).not.toHaveClass("tf-row--active-member");
    expect(
      container.querySelector('article.tf-row[data-node-id="n-agent"]'),
    ).not.toHaveClass("tf-row--active-member");

    const directiveCallsBefore = renderSpies.directiveCard.mock.calls.length;
    const noSessCallsBefore = renderSpies.memberCard.mock.calls.filter(
      ([id]) => id === "n-nosess",
    ).length;

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          activeMemberSessionId={502}
          detail={detail}
          sessions={sessions}
        />
      </I18nProvider>,
    );

    expect(
      container.querySelector('article.tf-row[data-node-id="n-agent"]'),
    ).toHaveClass("tf-row--active-member");
    expect(renderSpies.directiveCard).toHaveBeenCalledTimes(
      directiveCallsBefore,
    );
    expect(
      renderSpies.memberCard.mock.calls.filter(([id]) => id === "n-nosess")
        .length,
    ).toBe(noSessCallsBefore);
  });

  it("TeamCollabOverviewPanel 隔离 plan_revision 提交/错误切片与 child_barrier 行渲染", async () => {
    const barrierNode = makeNode({
      id: 1,
      nodeId: "n-subwf",
      nodeOrder: 0,
      name: "子工作流阶段",
      nodeType: "sub_workflow",
      status: "running",
      sessionId: null,
      startedAt: 80_000,
      finishedAt: null,
    });
    const doneNode = makeNode({
      id: 2,
      nodeId: "n-done",
      nodeOrder: 1,
      name: "架构设计",
      status: "succeeded",
      sessionId: 501,
      startedAt: 82_000,
      finishedAt: 86_000,
    });
    const makeRev = (id: number): WorkflowPlanRevisionRecord => ({
      id,
      runId: 12,
      baseRevision: 1,
      appliedRevision: null,
      proposedByMemberId: 71,
      proposedByName: "架构师",
      reason: `修订理由-${id}`,
      operations: [{ kind: "skip_node", nodeId: "n-done", skipReason: "skip" }],
      status: "pending_approval",
      decisionReason: null,
      createdAt: 88_000 + id,
      decidedAt: null,
    });
    const rev1 = makeRev(901);
    const rev2 = makeRev(902);
    listWorkflowPlanRevisionsMock.mockResolvedValue({
      revisions: [rev1, rev2],
    });

    const detail = makeOverviewDetail([barrierNode, doneNode], "running");
    let rejectPending!: (err: Error) => void;
    decideWorkflowPlanRevisionMock.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectPending = reject;
        }),
    );
    decideWorkflowPlanRevisionMock.mockResolvedValueOnce({
      revision: { ...rev2, status: "applied", appliedRevision: 2 },
      run: detail,
    });
    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel detail={detail} />
      </I18nProvider>,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(
      container.querySelector('[data-barrier-kind="sub_workflow"]'),
    ).toBeInTheDocument();
    const rev1Card = container.querySelector('[data-revision-id="901"]');
    const rev2Card = container.querySelector('[data-revision-id="902"]');
    expect(rev1Card).not.toBeNull();
    expect(rev2Card).not.toBeNull();

    const doneCallsBefore = renderSpies.memberCard.mock.calls.filter(
      ([id]) => id === "n-done",
    ).length;

    // 触发 rev1 拒绝：在途期间仅 rev1 禁用按钮，rev2 与 n-done 不受波及
    const rejectBtn1 = rev1Card!.querySelectorAll("button")[1];
    fireEvent.click(rejectBtn1);
    expect(rejectBtn1).toBeDisabled();
    expect(rev2Card!.querySelectorAll("button")[0]).not.toBeDisabled();
    expect(
      renderSpies.memberCard.mock.calls.filter(([id]) => id === "n-done")
        .length,
    ).toBe(doneCallsBefore);

    await act(async () => {
      rejectPending(new Error("修订冲突"));
      await Promise.resolve();
    });
    expect(rev1Card!.querySelector('[role="alert"]')).toHaveTextContent(
      "修订冲突",
    );
    expect(rev2Card!.querySelector('[role="alert"]')).toBeNull();
    expect(
      renderSpies.memberCard.mock.calls.filter(([id]) => id === "n-done")
        .length,
    ).toBe(doneCallsBefore);

    // 批准 rev2：验证 handleApproveRevision 透传与状态切换
    const approveBtn2 = rev2Card!.querySelectorAll("button")[0];
    await act(async () => {
      fireEvent.click(approveBtn2);
      await Promise.resolve();
    });
    expect(decideWorkflowPlanRevisionMock).toHaveBeenCalledWith({
      revisionId: 902,
      approve: true,
    });
    expect(container.querySelector('[data-revision-id="902"]')).toHaveAttribute(
      "data-revision-status",
      "applied",
    );
  });

  it("TeamCollabOverviewPanel 隔离 pendingNodeId 切片，仅重渲染目标门禁卡不波及兄弟行", async () => {
    const doneNode = makeNode({
      id: 1,
      nodeId: "n-done",
      nodeOrder: 0,
      name: "架构设计",
      status: "succeeded",
      sessionId: 501,
      startedAt: 80_000,
      finishedAt: 85_000,
    });
    const gateNode = makeNode({
      id: 2,
      nodeId: "n-gate",
      nodeOrder: 1,
      name: "门禁审批",
      status: "waiting_approval",
      sessionId: 502,
      startedAt: 86_000,
      finishedAt: 90_000,
    });

    const detail = makeOverviewDetail([doneNode, gateNode], "running");
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel detail={detail} pendingNodeId={null} />
      </I18nProvider>,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const approveBtn = screen.getByRole("button", { name: "批准继续" });
    const rejectBtn = screen.getByRole("button", { name: "退回上游…" });
    const rerunBtn = screen.getByRole("button", { name: "补充重跑…" });
    expect(approveBtn).not.toBeDisabled();
    expect(rejectBtn).not.toBeDisabled();
    expect(rerunBtn).not.toBeDisabled();

    const gateCallsBefore = renderSpies.memberCard.mock.calls.filter(
      ([id]) => id === "n-gate",
    ).length;
    const doneCallsBefore = renderSpies.memberCard.mock.calls.filter(
      ([id]) => id === "n-done",
    ).length;

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel detail={detail} pendingNodeId="n-gate" />
      </I18nProvider>,
    );

    expect(approveBtn).toBeDisabled();
    expect(rejectBtn).toBeDisabled();
    expect(rerunBtn).toBeDisabled();
    expect(
      renderSpies.memberCard.mock.calls.filter(([id]) => id === "n-gate")
        .length,
    ).toBe(gateCallsBefore + 1);
    expect(
      renderSpies.memberCard.mock.calls.filter(([id]) => id === "n-done")
        .length,
    ).toBe(doneCallsBefore);

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel detail={detail} pendingNodeId={null} />
      </I18nProvider>,
    );

    expect(approveBtn).not.toBeDisabled();
    expect(rejectBtn).not.toBeDisabled();
    expect(rerunBtn).not.toBeDisabled();
    expect(
      renderSpies.memberCard.mock.calls.filter(([id]) => id === "n-gate")
        .length,
    ).toBe(gateCallsBefore + 2);
    expect(
      renderSpies.memberCard.mock.calls.filter(([id]) => id === "n-done")
        .length,
    ).toBe(doneCallsBefore);
  });
});
