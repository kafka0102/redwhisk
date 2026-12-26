import { useSyncExternalStore } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
import { TeamCollabConversationList } from "./team-collab-conversation-list";
import {
  TeamCollabFeedRow,
  type TeamCollabFeedRowProps,
} from "./team-collab-feed-row";
import { TeamCollabLiveSlotBody } from "./team-collab-live-slot-body";
import {
  TeamCollabMemberCard,
  type TeamCollabMemberCardProps,
} from "./team-collab-member-card";
import { resolveTeamCollabStickyTarget } from "./team-collab-steps-and-composer";
import type {
  TeamCollabConversationTurn,
  TeamCollabDirectiveItem,
  TeamCollabMemberSlotItem,
  TeamCollabPlanRevisionItem,
  TeamCollabUserSteerItem,
} from "./team-collab-types";

const renderSpies = vi.hoisted(() => ({
  stepper: vi.fn(),
  composer: vi.fn(),
  directiveCard: vi.fn(),
  memberCard: vi.fn(),
}));

const useAgentMessageStreamMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: vi.fn((path: string) => `asset://${path}`),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("../../../../shared/commands/user-profile-commands", () => ({
  USER_PROFILE_CHANGED_EVENT: "user-profile-changed",
  getUserProfile: vi.fn().mockResolvedValue({ name: null, avatarPath: null }),
  updateUserProfile: vi.fn(),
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
  statProjectWorktreeFiles: vi.fn(
    async ({ filePaths }: { filePaths: string[] }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: true })),
    }),
  ),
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

describe("TeamCollab 组件无定时器、liveActivity 增量更新与 memo 渲染隔离", () => {
  beforeEach(() => {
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

  it("TeamCollabMemberCard 与 TeamCollabLiveSlotBody 零定时器且 memo 隔离生效", () => {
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
    expect(setSpy).not.toHaveBeenCalled();
    expect(cardView.container.querySelector(".tf-live-pill")).toBeNull();

    // 传入相同引用 props 重渲染时，TeamCollabMemberCard 的 memo 阻止内部重复挂载调用
    useAgentMessageStreamMock.mockClear();
    cardView.rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabMemberCard projectId={1} slot={slot} />
      </I18nProvider>,
    );
    expect(useAgentMessageStreamMock).not.toHaveBeenCalled();
    cardView.unmount();

    // TeamCollabLiveSlotBody（script 形态）：无走表，直接渲染脚本执行中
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
    expect(setSpy).not.toHaveBeenCalled();
    expect(
      bodyView.container.querySelector(".tf-live-trace__head"),
    ).toHaveTextContent("脚本执行中");
    bodyView.unmount();
  });

  it("TeamCollabFeedRow 覆盖 directiveFallbackNode、user_steer 回退用户卡与 plan_revision 切片传递", () => {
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
      onLiveActivityChange: vi.fn(),
      onToggleFold: vi.fn(),
    } satisfies Omit<TeamCollabFeedRowProps, "item">;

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

    // user_steer 回退条目通过 TeamCollabUserCard 渲染（delivered 不显示已读取回执，delivering 显示发送中，timestamp=0 隐藏时间）
    const steerDelivered: TeamCollabUserSteerItem = {
      kind: "user_steer",
      id: "steer-fallback-1",
      nodeId: "n0",
      attempt: 1,
      message: "孤立回退消息",
      targetMemberName: "开发者",
      timestamp: 99_500,
      receiptStatus: "delivered",
    };
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabFeedRow {...baseRowProps} item={steerDelivered} />
      </I18nProvider>,
    );
    expect(container.querySelector(".tf-row--user")).toHaveTextContent(
      "孤立回退消息",
    );
    expect(container.querySelector(".tf-receipt--delivered")).toBeNull();
    expect(container.querySelector(".tf-steer-tag")).toBeNull();
    expect(container.querySelector(".tf-time")).not.toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabFeedRow
          {...baseRowProps}
          item={{
            ...steerDelivered,
            timestamp: 0,
            receiptStatus: "delivering",
          }}
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".tf-time")).toBeNull();
    expect(
      container.querySelector(".tf-receipt--delivering"),
    ).toHaveTextContent("正在发送…");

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

  it("TeamCollabOverviewPanel 吸顶状态条更新零扩散重渲染，展开单行不重渲染兄弟行，切 Run 裁剪并按节点完成收起", async () => {
    const setSpy = vi.spyOn(window, "setInterval");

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

    const settledDetail = makeOverviewDetail(
      [doneNode, runningNode],
      "running",
    );
    const liveListeners = new Set<() => void>();
    let liveStreamState = makeStreamState();
    const emitLiveStream = (next: MessageStreamState) => {
      liveStreamState = next;
      for (const listener of Array.from(liveListeners)) {
        listener();
      }
    };
    useAgentMessageStreamMock.mockImplementation(() => ({
      state: useSyncExternalStore(
        (listener) => {
          liveListeners.add(listener);
          return () => {
            liveListeners.delete(listener);
          };
        },
        () => liveStreamState,
        () => liveStreamState,
      ),
      dispatch: vi.fn(),
    }));

    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          activeMemberSessionId={null}
          detail={settledDetail}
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
    expect(
      setSpy.mock.calls.filter(([, delay]) => delay !== 1000 / 60),
    ).toHaveLength(0);
    expect(container.querySelector(".tf-live-pill")).toBeNull();
    expect(container.querySelector(".tf-sticky-status")).toHaveTextContent(
      "流式接收 JSON 事件中…",
    );

    const stepperCountBefore = renderSpies.stepper.mock.calls.length;
    const directiveCountBefore = renderSpies.directiveCard.mock.calls.length;
    const doneMemberCallsBefore = renderSpies.memberCard.mock.calls.filter(
      ([nodeId]) => nodeId === "n-done",
    ).length;
    const runMemberCallsBefore = renderSpies.memberCard.mock.calls.filter(
      ([nodeId]) => nodeId === "n-run",
    ).length;

    // 相同引用重渲染时 memo 全部命中
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          activeMemberSessionId={null}
          detail={settledDetail}
          sessions={sessions}
        />
      </I18nProvider>,
    );
    expect(renderSpies.stepper).toHaveBeenCalledTimes(stepperCountBefore + 1);
    expect(
      renderSpies.memberCard.mock.calls.filter(([id]) => id === "n-done")
        .length,
    ).toBe(doneMemberCallsBefore);
    expect(
      renderSpies.memberCard.mock.calls.filter(([id]) => id === "n-run").length,
    ).toBe(runMemberCallsBefore);

    // 实时流推送新推理摘要 -> 仅吸顶条更新，n-done / n-run 槽位卡与 directive 保持零扩散重渲染
    act(() => {
      emitLiveStream(
        makeStreamState({
          turnStatus: "running",
          entries: [
            {
              id: "r-live",
              kind: "reasoning",
              item: { type: "reasoning", text: "检查边界覆盖" },
            },
          ],
        }),
      );
    });
    expect(container.querySelector(".tf-sticky-status")).toHaveTextContent(
      "检查边界覆盖",
    );
    expect(
      renderSpies.memberCard.mock.calls.filter(([id]) => id === "n-done")
        .length,
    ).toBe(doneMemberCallsBefore);
    expect(
      renderSpies.memberCard.mock.calls.filter(([id]) => id === "n-run").length,
    ).toBe(runMemberCallsBefore);
    expect(renderSpies.directiveCard).toHaveBeenCalledTimes(
      directiveCountBefore,
    );

    // 推送相同 liveStatus 与 turnStatus 时，liveActivityReducer 幂等短路不触发面板/Composer 扩散重渲染
    const composerCountBeforeSameActivity =
      renderSpies.composer.mock.calls.length;
    act(() => {
      emitLiveStream(
        makeStreamState({
          turnStatus: "running",
          entries: [
            {
              id: "r-live",
              kind: "reasoning",
              item: { type: "reasoning", text: "检查边界覆盖" },
            },
          ],
        }),
      );
    });
    expect(renderSpies.composer).toHaveBeenCalledTimes(
      composerCountBeforeSameActivity,
    );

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
    ).toBeGreaterThan(doneMemberCallsBefore);
    expect(
      renderSpies.memberCard.mock.calls.filter(([id]) => id === "n-run").length,
    ).toBe(runMemberCallsBefore);
    expect(renderSpies.directiveCard).toHaveBeenCalledTimes(
      directiveCountBefore,
    );

    // 先回到 idle 再切换 Run，确保 unmount cleanup 命中 liveActivityReducer 幂等短路；
    // 切换至新 Run (id=99) 裁剪旧 liveActivity 状态，再回到 completed 状态隐藏吸顶条并折叠节点
    act(() => {
      emitLiveStream(makeStreamState({ turnStatus: "idle", entries: [] }));
    });
    expect(container.querySelector(".tf-sticky-status")).toBeNull();
    const otherRunDetail = {
      ...makeOverviewDetail([runningNode], "running"),
      run: {
        ...makeOverviewDetail([runningNode], "running").run,
        id: 99,
      },
    };
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabOverviewPanel
          activeMemberSessionId={null}
          detail={otherRunDetail}
          sessions={sessions}
        />
      </I18nProvider>,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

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

    expect(container.querySelector(".tf-sticky-status")).toBeNull();
    const settledBars = container.querySelectorAll(".tf-fold-bar");
    expect(settledBars[1]).toHaveTextContent("已完成 · 查看对话");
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

  it("resolveTeamCollabStickyTarget 隔离 phase、nodeType、isTurnRunning 与 script 节点门控", () => {
    const settledAgent = makeSlot({
      node: makeNode({
        nodeId: "n-settled",
        nodeType: "agent",
        status: "succeeded",
      }),
      phase: "settled",
    });
    const streamingScript = makeSlot({
      node: makeNode({
        nodeId: "n-scr",
        nodeType: "script",
        status: "running",
      }),
      phase: "streaming",
    });
    const runningInteractive = makeSlot({
      node: makeNode({
        nodeId: "n-int",
        nodeType: "interactive",
        status: "running",
        sessionId: 601,
      }),
      phase: "streaming",
      memberName: "产品",
      sessionId: 601,
    });

    // settled 即使记录了 isTurnRunning: true 也不触发；script 槽位在 slots 循环中被跳过
    expect(
      resolveTeamCollabStickyTarget({
        detail: makeOverviewDetail([settledAgent.node], "running"),
        slots: [settledAgent, streamingScript],
        liveActivityByNodeId: {
          "12:n-settled": { isTurnRunning: true, summary: "stale" },
          "12:n-scr": { isTurnRunning: true, summary: "script" },
        },
        liveStreamReceivingLabel: "接收中",
        scriptRunningLabel: "脚本执行中",
      }),
    ).toBeNull();

    // interactive streaming + isTurnRunning: true -> 命中并回退 liveStreamReceivingLabel
    expect(
      resolveTeamCollabStickyTarget({
        detail: makeOverviewDetail([runningInteractive.node], "running"),
        slots: [runningInteractive],
        liveActivityByNodeId: {
          "12:n-int": { isTurnRunning: true, summary: null },
        },
        liveStreamReceivingLabel: "接收中",
        scriptRunningLabel: "脚本执行中",
      }),
    ).toMatchObject({
      label: "产品",
      summary: "接收中",
      sessionId: 601,
    });

    // interactive streaming + isTurnRunning: false -> 返回 null
    expect(
      resolveTeamCollabStickyTarget({
        detail: makeOverviewDetail([runningInteractive.node], "running"),
        slots: [runningInteractive],
        liveActivityByNodeId: {
          "12:n-int": { isTurnRunning: false, summary: "done" },
        },
        liveStreamReceivingLabel: "接收中",
        scriptRunningLabel: "脚本执行中",
      }),
    ).toBeNull();
  });

  it("TeamCollabConversationList 隔离省略可选默认 props、三级时间戳回退与有效 sessionId 门控", async () => {
    const user = userEvent.setup();
    const onOpenMemberTab = vi.fn();
    const tsTurn = 1_700_000_010_000;
    const tsFinished = 1_700_000_050_000;
    const tsStarted = 1_700_000_090_000;

    const turns: TeamCollabConversationTurn[] = [
      {
        role: "user",
        id: "u1",
        text: "请实现功能",
        timestamp: null,
        isInitialIssuePrompt: true,
        isRework: false,
        receiptStatus: "none",
      },
      {
        role: "agent",
        id: "a1",
        text: "第一段输出",
        timestamp: tsTurn,
        isError: false,
      },
      {
        role: "agent",
        id: "a2",
        text: "第二段输出",
        timestamp: null,
        isError: false,
      },
    ];

    const slot = makeSlot({
      node: makeNode({ name: "阶段名", sessionId: 502 }),
      memberName: "阶段名",
      phase: "settled",
      sessionId: 502,
      startedAt: tsStarted,
      finishedAt: tsFinished,
    });

    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConversationList slot={slot} turns={turns} />
      </I18nProvider>,
    );

    // 省略 onOpenMemberTab 点击不报错；a1 用 turn.timestamp，a2 回退 slot.finishedAt
    const agentRows = container.querySelectorAll("article.tf-row--agent");
    expect(agentRows).toHaveLength(2);
    expect(agentRows[0].querySelector(".tf-time")?.textContent).not.toBe(
      agentRows[1].querySelector(".tf-time")?.textContent,
    );
    await user.click(
      agentRows[0].querySelector('button[aria-label="在 Tab 打开会话"]')!,
    );

    // slot.finishedAt=null 时回退到 slot.startedAt；sessionId=null / <=0 隐藏 Tab 按钮
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConversationList
          slot={{
            ...slot,
            finishedAt: null,
            startedAt: tsStarted,
            sessionId: null,
          }}
          turns={[turns[2]]}
          onOpenMemberTab={onOpenMemberTab}
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".tf-time")?.textContent).toBeTruthy();
    expect(
      container.querySelector('button[aria-label="在 Tab 打开会话"]'),
    ).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConversationList
          slot={{
            ...slot,
            finishedAt: null,
            startedAt: null,
            sessionId: -5,
          }}
          turns={[turns[2]]}
          onOpenMemberTab={onOpenMemberTab}
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".tf-time")).toBeNull();
    expect(
      container.querySelector('button[aria-label="在 Tab 打开会话"]'),
    ).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConversationList
          slot={slot}
          turns={[turns[2]]}
          onOpenMemberTab={onOpenMemberTab}
        />
      </I18nProvider>,
    );
    await user.click(
      container.querySelector('button[aria-label="在 Tab 打开会话"]')!,
    );
    expect(onOpenMemberTab).toHaveBeenCalledWith(502, slot.node);
  });

  it("TeamCollabConversationList 共享灯箱支持用户图库预览与 Agent Markdown 单图预览及关闭", async () => {
    const user = userEvent.setup();
    const turns: TeamCollabConversationTurn[] = [
      {
        role: "user",
        id: "u-img",
        text: "https://example.com/user-pic.png",
        timestamp: null,
        isInitialIssuePrompt: false,
        isRework: false,
        receiptStatus: "none",
      },
      {
        role: "agent",
        id: "a-img",
        text: "![架构图](https://example.com/arch-pic.png)",
        timestamp: null,
        isError: false,
      },
    ];

    const slot = makeSlot({ phase: "gate" });
    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConversationList slot={slot} turns={turns} />
      </I18nProvider>,
    );

    expect(container.querySelector(".tf-avatar__dot--gate")).not.toBeNull();

    // 用户图片缩略图触发画廊灯箱
    const userThumb = container.querySelector(
      ".agents-message__user-thumb-btn",
    )!;
    await user.click(userThumb);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "关闭图片预览" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    // Agent Markdown 行内图片触发单图灯箱
    const mdImgBtn = container.querySelector(
      ".agents-message__inline-image-trigger",
    )!;
    expect(mdImgBtn).not.toBeNull();
    await user.click(mdImgBtn);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "关闭图片预览" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("TeamCollabConversationList 仅在 isTurnRunning && isLastTurn 为真时向尾条 AgentMarkdown 传递 streaming", () => {
    const slot = makeSlot({ phase: "streaming" });
    const turns: TeamCollabConversationTurn[] = [
      {
        role: "agent",
        id: "a-first",
        text: "前置回复",
        timestamp: null,
        isError: false,
      },
      {
        role: "agent",
        id: "a-last",
        text: "尾条输出",
        timestamp: null,
        isError: false,
      },
    ];

    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConversationList isTurnRunning slot={slot} turns={turns} />
      </I18nProvider>,
    );
    expect(container.querySelectorAll("article.tf-row--agent")).toHaveLength(2);
    expect(container.querySelector(".tf-avatar__dot--live")).not.toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConversationList
          isTurnRunning={false}
          slot={slot}
          turns={turns}
        />
      </I18nProvider>,
    );
    expect(container.querySelectorAll("article.tf-row--agent")).toHaveLength(2);
  });

  it("TeamCollabLiveSlotBody 省略可选回调 onLiveActivityChange / onOpenMemberTab / isActiveMember 不报错", async () => {
    const user = userEvent.setup();
    useAgentMessageStreamMock.mockReturnValue({
      state: makeStreamState({ turnStatus: "running", entries: [] }),
      dispatch: vi.fn(),
    });
    const slot = makeSlot({ phase: "streaming", sessionId: 501 });
    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabLiveSlotBody projectId={1} slot={slot} />
      </I18nProvider>,
    );

    const section = container.querySelector("section.tf-live-slot");
    expect(section).not.toBeNull();
    expect(section).not.toHaveClass("tf-row--active-member");
    await user.click(screen.getByRole("button", { name: "在 Tab 打开会话" }));

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabLiveSlotBody
          isActiveMember
          projectId={1}
          slot={{ ...slot, displayMode: "tui" }}
        />
      </I18nProvider>,
    );
    await user.click(screen.getByRole("button", { name: "在 Tab 打开会话" }));
  });
});
