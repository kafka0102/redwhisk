import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type {
  WorkflowRunDetail,
  WorkflowRunEventRecord,
  WorkflowRunNodeRecord,
  WorkflowRunRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import {
  parseBlockingCategoryCounts,
  parseBlockingItems,
  parseWorkflowArtifacts,
} from "./team-collab-artifacts";
import { assembleTeamCollabFeed } from "./team-collab-assembler";
import {
  TeamCollabBlockingCategoryBadges,
  TeamCollabBlockingList,
} from "./team-collab-blocking-list";
import { parseWorkflowNodeInitialPrompt } from "./team-collab-conversation";
import { TeamCollabEngineRow } from "./team-collab-engine-row";
import { TeamCollabMemberCard } from "./team-collab-member-card";
import type {
  TeamCollabBlockingItem,
  TeamCollabEngineHandoffItem,
  TeamCollabMemberSlotItem,
} from "./team-collab-types";

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
}));

function makeNode(
  overrides: Partial<WorkflowRunNodeRecord> = {},
): WorkflowRunNodeRecord {
  return {
    id: 1,
    runId: 12,
    nodeId: "n-cr",
    nodeOrder: 1,
    name: "Code Review",
    nodeType: "agent",
    status: "waiting_approval",
    attempt: 2,
    reworkCount: 1,
    maxReworks: 2,
    rejectToNodeId: "n-dev",
    requireConfirmAfter: false,
    reportMode: "card",
    teamMemberId: 12,
    memberNameSnapshot: "审校专家",
    agentTypeSnapshot: "claude",
    sessionId: 202,
    gateDecision: "rework",
    gateReason: "需修复阻塞问题",
    summary: "发现 1 项阻塞缺陷",
    gateResult: null,
    skipReason: null,
    waitingReason: "rework_limit_exceeded",
    startedAt: 1_700_000_000_000,
    finishedAt: 1_700_000_005_000,
    updatedAt: 1_700_000_005_000,
    ...overrides,
  };
}

function makeDetail(nodes: WorkflowRunNodeRecord[]): WorkflowRunDetail {
  return {
    run: {
      id: 12,
      projectId: 1,
      issueId: 40,
      workflowDefinitionId: 1,
      teamId: 2,
      workflowNameSnapshot: "标准交付流",
      teamNameSnapshot: "研发小队",
      snapshot: {
        execution: {
          workflow:
            {} as WorkflowRunDetail["run"]["snapshot"]["execution"]["workflow"],
          team: {} as WorkflowRunDetail["run"]["snapshot"]["execution"]["team"],
          members: [],
        },
        overrides: [],
        skippedNodeIds: [],
        workspaceMode: "current_branch",
        targetBranch: null,
        worktreeSetupCommand: null,
        sourceContextSummary: null,
      },
      status: "running",
      revision: 1,
      activeNodeId: nodes[0]?.nodeId ?? null,
      anchorSessionId: 201,
      sourceSessionId: null,
      workspaceMode: "current_branch",
      workspacePath: "/repo",
      targetBranch: null,
      parentRunId: null,
      parentNodeId: null,
      nestingDepth: 0,
      directiveRoundsUsed: 0,
      lastDirectivePair: null,
      consecutivePairRounds: 0,
      startedAt: 1_700_000_000_000,
      finishedAt: null,
      updatedAt: 1_700_000_005_000,
    } satisfies WorkflowRunRecord,
    nodes,
  };
}

const SAMPLE_BLOCKING: TeamCollabBlockingItem[] = [
  {
    category: "correctness",
    location: "src/app.ts:42",
    blocking: true,
    message: "未处理空指针边界",
    fixRequirement: "增加 null 守卫与回归测试",
  },
  {
    category: "docs",
    location: "README.md:10",
    blocking: false,
    message: "补充参数说明",
    fixRequirement: null,
  },
];

describe("parseBlockingItems & parseBlockingCategoryCounts", () => {
  it("过滤非法阻塞条目，未知类别归为 other，规范化 fixRequirement", () => {
    expect(parseBlockingItems(null)).toEqual([]);
    expect(parseBlockingItems("bad")).toEqual([]);
    expect(
      parseBlockingItems([
        null,
        {
          category: "correctness",
          location: "  src/a.ts:1  ",
          blocking: true,
          message: "  边界漏判 ",
          fixRequirement: "  补充校验 ",
        },
        {
          category: "unknown_cat",
          location: "src/b.ts:2",
          blocking: false,
          message: "建议优化命名",
          fixRequirement: "   ",
        },
        {
          category: "spec",
          location: "   ",
          blocking: true,
          message: "空 location 跳过",
        },
        {
          category: "spec",
          location: "src/c.ts:3",
          blocking: "yes",
          message: "非布尔 blocking 跳过",
        },
        {
          category: "spec",
          location: 123,
          blocking: true,
          message: "非字符串 location 跳过",
        },
        {
          category: "spec",
          location: "src/e.ts:5",
          blocking: true,
          message: 456,
        },
        {
          category: "test_quality",
          location: "src/d.ts:4",
          blocking: true,
          message: "   ",
        },
        {
          category: "evidence",
          location: "stamp.json",
          blocking: true,
          message: "树态凭证过期",
          fixRequirement: 123,
        },
      ]),
    ).toEqual([
      {
        category: "correctness",
        location: "src/a.ts:1",
        blocking: true,
        message: "边界漏判",
        fixRequirement: "补充校验",
      },
      {
        category: "other",
        location: "src/b.ts:2",
        blocking: false,
        message: "建议优化命名",
        fixRequirement: null,
      },
      {
        category: "evidence",
        location: "stamp.json",
        blocking: true,
        message: "树态凭证过期",
        fixRequirement: null,
      },
    ]);
  });

  it("仅保留键非空且值为有限正数的分类计数", () => {
    expect(parseBlockingCategoryCounts(null)).toEqual({});
    expect(parseBlockingCategoryCounts(["bad"])).toEqual({});
    expect(
      parseBlockingCategoryCounts({
        correctness: 2,
        spec: 0,
        docs: -1,
        "   ": 3,
        test_quality: Number.NaN,
        evidence: Number.POSITIVE_INFINITY,
        other: 1.8,
        bad: "2",
      }),
    ).toEqual({ correctness: 2, other: 1 });
  });

  it("parseWorkflowArtifacts 在有阻塞数据时透传，为空时不引入多余属性", () => {
    expect(parseWorkflowArtifacts({ artifacts: [] })).toEqual({
      artifacts: [],
      findings: [],
      actionRequired: null,
    });

    const parsed = parseWorkflowArtifacts({
      blocking: SAMPLE_BLOCKING,
      blockingCategoryCounts: { correctness: 1, docs: 0 },
    });
    expect(parsed.blocking).toEqual(SAMPLE_BLOCKING);
    expect(parsed.blockingCategoryCounts).toEqual({ correctness: 1 });
  });
});

describe("TeamCollabBlockingList & 集成渲染", () => {
  it("空 items 与空 categoryCounts 返回空；有数据时渲染分类徽标、位置、消息及修复要求", () => {
    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabBlockingList />
      </I18nProvider>,
    );
    expect(container).toBeEmptyDOMElement();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabBlockingCategoryBadges counts={{}} />
      </I18nProvider>,
    );
    expect(container).toBeEmptyDOMElement();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabBlockingList
          items={SAMPLE_BLOCKING}
          categoryCounts={{ correctness: 1 }}
        />
      </I18nProvider>,
    );
    expect(screen.getByText(/正确性\s*·\s*1/)).toBeInTheDocument();
    expect(screen.getByText("阻塞")).toBeInTheDocument();
    expect(screen.getByText("建议")).toBeInTheDocument();
    expect(screen.getByText("src/app.ts:42")).toBeInTheDocument();
    expect(screen.getByText("未处理空指针边界")).toBeInTheDocument();
    expect(
      screen.getByText(/修复要求：增加 null 守卫与回归测试/),
    ).toBeInTheDocument();
    expect(screen.getByText("README.md:10")).toBeInTheDocument();
    expect(
      screen.queryByText(/修复要求：.*补充参数说明/),
    ).not.toBeInTheDocument();
  });

  it("仅传 categoryCounts（无 items）仍渲染分类徽标；仅传 items 且 compact=true 渲染紧凑样式", () => {
    const { container, rerender } = render(
      <I18nProvider fixedLocale="en">
        <TeamCollabBlockingList categoryCounts={{ spec: 2 }} />
      </I18nProvider>,
    );
    expect(screen.getByText(/Spec\s*·\s*2/)).toBeInTheDocument();
    expect(container.querySelector("ul.tf-blocking-list")).toBeNull();

    rerender(
      <I18nProvider fixedLocale="en">
        <TeamCollabBlockingList items={[SAMPLE_BLOCKING[0]]} />
      </I18nProvider>,
    );
    expect(container.querySelector(".tf-blocking")).not.toHaveClass(
      "tf-blocking--compact",
    );

    rerender(
      <I18nProvider fixedLocale="en">
        <TeamCollabBlockingList items={[SAMPLE_BLOCKING[0]]} compact />
      </I18nProvider>,
    );
    const list = container.querySelector(".tf-blocking");
    expect(list).toHaveClass("tf-blocking--compact");
    expect(screen.getByText("Blocking")).toBeInTheDocument();
    expect(screen.getByText("Correctness")).toBeInTheDocument();
  });

  it("TeamCollabMemberCard 与 TeamCollabEngineRow（rework）渲染阻塞清单与分布徽标", () => {
    const node = makeNode();
    const slot: TeamCollabMemberSlotItem = {
      kind: "member_slot",
      id: "slot:n-cr:attempt:2",
      nodeId: node.nodeId,
      attempt: 2,
      reworkCount: 1,
      isLatestAttempt: true,
      node,
      phase: "gate",
      sessionId: 202,
      memberName: "审校专家",
      abbr: "CR",
      avatarColor: "#334155",
      agentType: "claude",
      displayMode: "json",
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_005_000,
      summary: "待人工介入",
      parsedGateResult: {
        artifacts: [],
        findings: [],
        actionRequired: null,
        blocking: SAMPLE_BLOCKING,
        blockingCategoryCounts: { correctness: 1 },
      },
      waitingReason: "rework_limit_exceeded",
      gateReason: "达到返工上限",
      embeddedSteers: [],
    };
    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabMemberCard projectId={1} slot={slot} />
      </I18nProvider>,
    );
    expect(screen.getByText("src/app.ts:42")).toBeInTheDocument();
    expect(within(container).getByText(/正确性\s*·\s*1/)).toBeInTheDocument();

    const reworkItem: TeamCollabEngineHandoffItem = {
      kind: "engine_handoff",
      id: "h-rw",
      eventType: "rework",
      nodeId: "n-cr",
      attempt: 1,
      timestamp: 1_700_000_002_000,
      nodeName: "Code Review",
      targetNodeId: "n-dev",
      targetNodeName: "开发",
      action: null,
      reason: "边界未处理",
      trigger: "agent",
      blocking: [SAMPLE_BLOCKING[0]],
      blockingCategoryCounts: { correctness: 1 },
    };
    const { container: rowContainer, rerender: rerenderRow } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabEngineRow item={reworkItem} />
      </I18nProvider>,
    );
    expect(rowContainer.querySelector(".tf-engine-row")).toHaveTextContent(
      /Code Review.*开发.*边界未处理/,
    );
    expect(rowContainer.querySelector(".tf-blocking")).toHaveClass(
      "tf-blocking--compact",
    );
    expect(within(rowContainer).getByText("src/app.ts:42")).toBeInTheDocument();
    expect(
      within(rowContainer).getByText(/正确性\s*·\s*1/),
    ).toBeInTheDocument();

    // rework 仅有 blocking（无 counts）
    rerenderRow(
      <I18nProvider fixedLocale="zh">
        <TeamCollabEngineRow
          item={{
            ...reworkItem,
            blocking: [SAMPLE_BLOCKING[0]],
            blockingCategoryCounts: undefined,
          }}
        />
      </I18nProvider>,
    );
    expect(rowContainer.querySelector(".tf-blocking")).not.toBeNull();
    expect(within(rowContainer).getByText("src/app.ts:42")).toBeInTheDocument();

    // rework 仅有 categoryCounts（无 items）
    rerenderRow(
      <I18nProvider fixedLocale="zh">
        <TeamCollabEngineRow
          item={{
            ...reworkItem,
            blocking: undefined,
            blockingCategoryCounts: { correctness: 2 },
          }}
        />
      </I18nProvider>,
    );
    expect(rowContainer.querySelector(".tf-blocking")).not.toBeNull();
    expect(
      within(rowContainer).getByText(/正确性\s*·\s*2/),
    ).toBeInTheDocument();

    // rework 无 blocking 与 counts 不渲染明细容器
    rerenderRow(
      <I18nProvider fixedLocale="zh">
        <TeamCollabEngineRow
          item={{
            ...reworkItem,
            blocking: undefined,
            blockingCategoryCounts: undefined,
          }}
        />
      </I18nProvider>,
    );
    expect(rowContainer.querySelector(".tf-blocking")).toBeNull();

    // 非 rework（gate_decided）即使携带 blocking 也不渲染明细容器
    rerenderRow(
      <I18nProvider fixedLocale="zh">
        <TeamCollabEngineRow
          item={{
            ...reworkItem,
            eventType: "gate_decided",
            action: "approve",
          }}
        />
      </I18nProvider>,
    );
    expect(rowContainer.querySelector(".tf-blocking")).toBeNull();
  });
});

describe("assembleTeamCollabFeed — 历史 rework 与 gate_waiting 阻塞载荷", () => {
  it("从 rework 与 gate_waiting 事件载荷读取 blocking 和 blockingCategoryCounts", () => {
    const devNode = makeNode({
      id: 1,
      nodeId: "n-dev",
      nodeOrder: 0,
      name: "开发",
      status: "succeeded",
      attempt: 2,
      reworkCount: 0,
      waitingReason: null,
      gateResult: null,
    });
    const crNode = makeNode({
      id: 2,
      nodeId: "n-cr",
      nodeOrder: 1,
      name: "Code Review",
      status: "waiting_approval",
      attempt: 1,
      reworkCount: 1,
      waitingReason: "rework_limit_exceeded",
      gateResult: { decision: "rework", summary: "超限" },
    });
    const events: WorkflowRunEventRecord[] = [
      {
        runId: 12,
        issueId: 40,
        projectId: 1,
        seq: 1,
        nodeId: "n-cr",
        eventType: "rework",
        attempt: 1,
        reworkCount: 1,
        payload: {
          sourceNodeId: "n-cr",
          targetNodeId: "n-dev",
          reason: "漏测",
          trigger: "agent",
          blocking: [SAMPLE_BLOCKING[0]],
          blockingCategoryCounts: { correctness: 1 },
        },
        createdAt: 1_700_000_001_000,
      },
      {
        runId: 12,
        issueId: 40,
        projectId: 1,
        seq: 2,
        nodeId: "n-cr",
        eventType: "gate_waiting",
        attempt: 1,
        reworkCount: 1,
        payload: {
          waitingReason: "rework_limit_exceeded",
          blocking: SAMPLE_BLOCKING,
          blockingCategoryCounts: { correctness: 1 },
        },
        createdAt: 1_700_000_002_000,
      },
    ];

    const feed = assembleTeamCollabFeed({
      detail: makeDetail([devNode, crNode]),
      events,
      sessions: [],
    });
    const handoff = feed.find(
      (item): item is TeamCollabEngineHandoffItem =>
        item.kind === "engine_handoff" && item.eventType === "rework",
    );
    expect(handoff?.blocking).toEqual([SAMPLE_BLOCKING[0]]);
    expect(handoff?.blockingCategoryCounts).toEqual({ correctness: 1 });

    const crSlot = feed.find(
      (item): item is TeamCollabMemberSlotItem =>
        item.kind === "member_slot" && item.nodeId === "n-cr",
    );
    expect(crSlot?.parsedGateResult.blocking).toEqual(SAMPLE_BLOCKING);
    expect(crSlot?.parsedGateResult.blockingCategoryCounts).toEqual({
      correctness: 1,
    });
  });

  it("覆盖 gate_waiting 空/单侧/已有阻塞载荷不覆写、非对象 payload 与普通 rework/gate_decided", () => {
    const devNode = makeNode({
      id: 1,
      nodeId: "n-dev",
      nodeOrder: 0,
      name: "开发",
      status: "succeeded",
      attempt: 1,
      waitingReason: null,
      gateResult: {
        blocking: [],
        blockingCategoryCounts: {},
      },
    });
    const crNode = makeNode({
      id: 2,
      nodeId: "n-cr",
      nodeOrder: 1,
      name: "Code Review",
      status: "waiting_approval",
      attempt: 1,
      waitingReason: "rework_limit_exceeded",
      gateResult: {
        blocking: [SAMPLE_BLOCKING[0]],
        blockingCategoryCounts: { correctness: 1 },
      },
    });
    const qaNode = makeNode({
      id: 3,
      nodeId: "n-qa",
      nodeOrder: 2,
      name: "QA",
      status: "waiting_approval",
      attempt: 1,
      waitingReason: "approval_gate",
      gateResult: null,
    });
    const opsNode = makeNode({
      id: 4,
      nodeId: "n-ops",
      nodeOrder: 3,
      name: "OPS",
      status: "waiting_approval",
      attempt: 1,
      waitingReason: "approval_gate",
      gateResult: null,
    });
    const docNode = makeNode({
      id: 5,
      nodeId: "n-doc",
      nodeOrder: 4,
      name: "DOC",
      status: "waiting_approval",
      attempt: 1,
      waitingReason: "approval_gate",
      gateResult: null,
    });

    const events: WorkflowRunEventRecord[] = [
      {
        runId: 12,
        issueId: 40,
        projectId: 1,
        seq: 1,
        nodeId: "n-dev",
        eventType: "gate_waiting",
        attempt: 1,
        reworkCount: 0,
        payload: {
          blocking: [SAMPLE_BLOCKING[1]],
          blockingCategoryCounts: { docs: 1 },
        },
        createdAt: 1,
      },
      {
        runId: 12,
        issueId: 40,
        projectId: 1,
        seq: 2,
        nodeId: "n-cr",
        eventType: "gate_waiting",
        attempt: 1,
        reworkCount: 1,
        payload: {
          blocking: [SAMPLE_BLOCKING[1]],
          blockingCategoryCounts: { docs: 9 },
        },
        createdAt: 2,
      },
      {
        runId: 12,
        issueId: 40,
        projectId: 1,
        seq: 3,
        nodeId: "n-qa",
        eventType: "gate_waiting",
        attempt: 1,
        reworkCount: 0,
        payload: { blocking: [SAMPLE_BLOCKING[0]] },
        createdAt: 3,
      },
      {
        runId: 12,
        issueId: 40,
        projectId: 1,
        seq: 4,
        nodeId: "n-ops",
        eventType: "gate_waiting",
        attempt: 1,
        reworkCount: 0,
        payload: { blockingCategoryCounts: { spec: 3 } },
        createdAt: 4,
      },
      {
        runId: 12,
        issueId: 40,
        projectId: 1,
        seq: 5,
        nodeId: "n-doc",
        eventType: "gate_waiting",
        attempt: 1,
        reworkCount: 0,
        payload: null,
        createdAt: 5,
      },
      {
        runId: 12,
        issueId: 40,
        projectId: 1,
        seq: 6,
        nodeId: "n-doc",
        eventType: "gate_waiting",
        attempt: 1,
        reworkCount: 0,
        payload: {},
        createdAt: 6,
      },
      {
        runId: 12,
        issueId: 40,
        projectId: 1,
        seq: 7,
        nodeId: "n-cr",
        eventType: "rework",
        attempt: 1,
        reworkCount: 1,
        payload: { sourceNodeId: "n-cr", targetNodeId: "n-dev", reason: "r" },
        createdAt: 7,
      },
      {
        runId: 12,
        issueId: 40,
        projectId: 1,
        seq: 8,
        nodeId: "n-cr",
        eventType: "gate_decided",
        attempt: 1,
        reworkCount: 1,
        payload: {
          action: "approve",
          blocking: [SAMPLE_BLOCKING[0]],
          blockingCategoryCounts: { correctness: 1 },
        },
        createdAt: 8,
      },
    ];

    const feed = assembleTeamCollabFeed({
      detail: makeDetail([devNode, crNode, qaNode, opsNode, docNode]),
      events,
      sessions: [],
    });
    const slotOf = (id: string) =>
      feed.find(
        (item): item is TeamCollabMemberSlotItem =>
          item.kind === "member_slot" && item.nodeId === id,
      );

    expect(slotOf("n-dev")?.parsedGateResult.blocking).toEqual([
      SAMPLE_BLOCKING[1],
    ]);
    expect(slotOf("n-dev")?.parsedGateResult.blockingCategoryCounts).toEqual({
      docs: 1,
    });
    expect(slotOf("n-cr")?.parsedGateResult.blocking).toEqual([
      SAMPLE_BLOCKING[0],
    ]);
    expect(slotOf("n-cr")?.parsedGateResult.blockingCategoryCounts).toEqual({
      correctness: 1,
    });
    expect(slotOf("n-qa")?.parsedGateResult.blocking).toEqual([
      SAMPLE_BLOCKING[0],
    ]);
    expect(
      slotOf("n-qa")?.parsedGateResult.blockingCategoryCounts,
    ).toBeUndefined();
    expect(slotOf("n-ops")?.parsedGateResult.blocking).toBeUndefined();
    expect(slotOf("n-ops")?.parsedGateResult.blockingCategoryCounts).toEqual({
      spec: 3,
    });
    expect(slotOf("n-doc")?.parsedGateResult.blocking).toBeUndefined();
    expect(
      slotOf("n-doc")?.parsedGateResult.blockingCategoryCounts,
    ).toBeUndefined();

    const plainRework = feed.find(
      (item): item is TeamCollabEngineHandoffItem =>
        item.kind === "engine_handoff" && item.id === "handoff:7",
    );
    expect(plainRework?.blocking).toBeUndefined();
    expect(plainRework?.blockingCategoryCounts).toBeUndefined();

    const decided = feed.find(
      (item): item is TeamCollabEngineHandoffItem =>
        item.kind === "engine_handoff" && item.id === "handoff:8",
    );
    expect(decided?.blocking).toBeUndefined();
    expect(decided?.blockingCategoryCounts).toBeUndefined();
  });
});

describe("parseWorkflowNodeInitialPrompt — 新段头剥离", () => {
  it("剥离 Blocking checklist to resolve: 与 Baseline review standard (Auto Retro isolation):，保留正文与返工原因", () => {
    const raw = [
      "Issue #619: 评估重校准",
      "请修复边界条件",
      "",
      "Workflow step instruction:",
      "按规范开发",
      "",
      "Rework / rerun reason:",
      "单测未覆盖空分支",
      "",
      "Blocking checklist to resolve:",
      "[BLOCKING] [correctness] src/app.ts:42 — 未处理空指针 (Fix: 增加判空)",
      "",
      "Baseline review standard (Auto Retro isolation):",
      "Run baseline commit SHA: abcdef",
      "Do not enforce rules added after baseline.",
      "",
      "When finished, you MUST submit your result via the `submit_gate_result` MCP tool.",
    ].join("\n");

    expect(parseWorkflowNodeInitialPrompt(raw)).toEqual({
      issuePrompt: "Issue #619: 评估重校准\n请修复边界条件",
      reworkReason: "单测未覆盖空分支",
      hasSystemSections: true,
    });
  });
});
