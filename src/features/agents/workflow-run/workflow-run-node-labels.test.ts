import { describe, expect, it } from "vitest";

import type {
  WorkflowRunNodeRecord,
  WorkflowRunNodeStatus,
  WorkflowRunStatus,
} from "../../../shared/commands/workflow-run-commands";
import i18n from "../../../shared/i18n/i18n-instance";
import {
  WORKFLOW_NODE_STATUS_I18N_KEY,
  WORKFLOW_REASON_I18N_KEY,
  buildRejectSelectItems,
  buildWorkflowNodeMeta,
  getWorkflowStatusBadgeVariant,
  isTemplateDisabledNode,
  isTemplateDisabledReason,
  resolveRerunAncestor,
} from "./workflow-run-node-labels";

const zhT = i18n.getFixedT("zh");
const enT = i18n.getFixedT("en");

const mkNode = (
  nodeId: string,
  nodeOrder: number,
  name: string,
  o: Partial<WorkflowRunNodeRecord> = {},
): WorkflowRunNodeRecord =>
  ({
    id: nodeOrder + 1,
    runId: 12,
    nodeId,
    nodeOrder,
    name,
    nodeType: "agent",
    status: "pending",
    attempt: 1,
    reworkCount: 0,
    maxReworks: 0,
    teamMemberId: null,
    memberNameSnapshot: null,
    agentTypeSnapshot: null,
    sessionId: null,
    startedAt: null,
    finishedAt: null,
    ...o,
  }) as WorkflowRunNodeRecord;

describe("getWorkflowStatusBadgeVariant", () => {
  it("按节点与 Run 状态精准映射到 Badge 语义变体", () => {
    const cases: Array<[WorkflowRunNodeStatus | WorkflowRunStatus, string]> = [
      ["failed", "destructive"],
      ["running", "default"],
      ["waiting_approval", "default"],
      ["waiting_children", "default"],
      ["succeeded", "secondary"],
      ["completed", "secondary"],
      ["pending", "outline"],
      ["skipped", "outline"],
      ["stale", "outline"],
      ["cancelled", "outline"],
    ];
    for (const [status, expected] of cases) {
      expect(getWorkflowStatusBadgeVariant(status)).toBe(expected);
    }
  });
});

describe("buildWorkflowNodeMeta", () => {
  const profiles = new Map<number, string>([[71, "Claude Architect"]]);

  it("优先读取 profile、回退 agentTypeSnapshot，且过滤无效时间与零返工", () => {
    const startedAt = 1_700_000_010_000;
    const finishedAt = 1_700_000_075_000;
    const fmt = (ms: number, loc: string) =>
      new Date(ms).toLocaleTimeString(loc, { hour12: false });

    const withTimes = mkNode("n1", 0, "实现", {
      teamMemberId: 71,
      memberNameSnapshot: "架构师",
      agentTypeSnapshot: "codex",
      attempt: 2,
      startedAt,
      finishedAt,
    });
    expect(buildWorkflowNodeMeta(withTimes, profiles, "zh", zhT)).toEqual([
      "架构师",
      "Claude Architect",
      "尝试 2 次",
      `开始 ${fmt(startedAt, "zh-CN")}`,
      `结束 ${fmt(finishedAt, "zh-CN")}`,
    ]);
    expect(buildWorkflowNodeMeta(withTimes, profiles, "en", enT)).toContain(
      `Started ${fmt(startedAt, "en-US")}`,
    );

    const fallback = mkNode("n2", 1, "编码", {
      teamMemberId: 99,
      agentTypeSnapshot: "codex",
      startedAt: 0,
      finishedAt: null,
    });
    expect(buildWorkflowNodeMeta(fallback, profiles, "zh", zhT)).toEqual([
      "Codex",
      "尝试 1 次",
    ]);

    for (const bad of [null, 0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(
        buildWorkflowNodeMeta(
          mkNode("n-bad", 2, "边界", { startedAt: bad, finishedAt: bad }),
          profiles,
          "zh",
          zhT,
        ),
      ).toEqual(["尝试 1 次"]);
    }
  });

  it("锁定 maxReworks > 0 || reworkCount > 0 两侧门控", () => {
    expect(
      buildWorkflowNodeMeta(
        mkNode("r00", 0, "零返工", { maxReworks: 0, reworkCount: 0 }),
        profiles,
        "zh",
        zhT,
      ).some((s) => s.includes("返工")),
    ).toBe(false);
    expect(
      buildWorkflowNodeMeta(
        mkNode("r10", 0, "有上限", { maxReworks: 1, reworkCount: 0 }),
        profiles,
        "zh",
        zhT,
      ),
    ).toContain("返工 0/1");
    expect(
      buildWorkflowNodeMeta(
        mkNode("r01", 0, "已有返工", { maxReworks: 0, reworkCount: 1 }),
        profiles,
        "zh",
        zhT,
      ),
    ).toContain("返工 1/0");
  });
});

describe("resolveRerunAncestor", () => {
  it("非 approval 返回自身；approval 越过 skipped 与相邻 approval 命中最近可执行前序", () => {
    const n0 = mkNode("n0", 0, "澄清", {
      nodeType: "interactive",
      status: "succeeded",
    });
    const n1 = mkNode("n1", 1, "实现", {
      nodeType: "agent",
      status: "succeeded",
    });
    const n2 = mkNode("n2", 2, "跳过", {
      nodeType: "script",
      status: "skipped",
    });
    const n3 = mkNode("n3", 3, "初审", {
      nodeType: "approval",
      status: "succeeded",
    });
    const n4 = mkNode("n4", 4, "终审", {
      nodeType: "approval",
      status: "waiting_approval",
    });
    const n5 = mkNode("n5", 5, "发布", {
      nodeType: "script",
      status: "pending",
    });

    expect(resolveRerunAncestor([n0, n1, n2, n3, n4, n5], n1)).toBe(n1);
    expect(resolveRerunAncestor([n5, n4, n2, n0, n3, n1], n4)).toBe(n1);
  });

  it("前序节点仅含 skipped 或 approval 时返回 null", () => {
    const s0 = mkNode("s0", 0, "跳过", {
      nodeType: "script",
      status: "skipped",
    });
    const a1 = mkNode("a1", 1, "初审", {
      nodeType: "approval",
      status: "succeeded",
    });
    const target = mkNode("a2", 2, "终审", {
      nodeType: "approval",
      status: "waiting_approval",
    });
    const d3 = mkNode("d3", 3, "下游", {
      nodeType: "agent",
      status: "pending",
    });

    expect(resolveRerunAncestor([s0, a1, target, d3], target)).toBeNull();
    expect(resolveRerunAncestor([target], target)).toBeNull();
  });
});

describe("buildRejectSelectItems", () => {
  it("区分在途上游与 reviewMode 全量非跳过候选并按 nodeOrder 升序排序", () => {
    const nodes = [
      mkNode("n3", 3, "发布", { nodeType: "script", status: "pending" }),
      mkNode("n1", 1, "跳过", { nodeType: "script", status: "skipped" }),
      mkNode("n2", 2, "审批", {
        nodeType: "approval",
        status: "waiting_approval",
      }),
      mkNode("n0", 0, "澄清", { nodeType: "interactive", status: "succeeded" }),
    ];
    expect(buildRejectSelectItems(nodes, nodes[2], false, zhT)).toEqual([
      { value: "n0", label: "#1 澄清 (交互协作)" },
      { value: "n2", label: "#3 审批 (人工审批)" },
    ]);
    expect(buildRejectSelectItems(nodes, nodes[2], true, zhT)).toEqual([
      { value: "n0", label: "#1 澄清 (交互协作)" },
      { value: "n2", label: "#3 审批 (人工审批)" },
      { value: "n3", label: "#4 发布 (脚本校验)" },
    ]);

    expect(WORKFLOW_NODE_STATUS_I18N_KEY.waiting_children).toBe(
      "agentsFeature.workflowRun.nodeStatusWaitingChildren",
    );
    expect(WORKFLOW_REASON_I18N_KEY.directive_circuit_breaker).toBe(
      "agentsFeature.workflowRun.waitDirectiveCircuitBreaker",
    );
    expect(
      buildRejectSelectItems(
        [
          mkNode("s0", 0, "子流程", { nodeType: "sub_workflow" }),
          mkNode("c1", 1, "子屏障", { nodeType: "child_issues" }),
        ],
        mkNode("c1", 1, "子屏障", { nodeType: "child_issues" }),
        true,
        zhT,
      ),
    ).toEqual([
      { value: "s0", label: "#1 子流程 (子工作流)" },
      { value: "c1", label: "#2 子屏障 (子 Issue 屏障)" },
    ]);
  });
});

describe("isTemplateDisabledReason / isTemplateDisabledNode", () => {
  it("isTemplateDisabledReason 仅对 disabled_in_template 返回 true", () => {
    expect(isTemplateDisabledReason("disabled_in_template")).toBe(true);
    for (const reason of [
      "skipped_at_launch",
      "skipped_by_plan_revision",
      "",
      null,
      undefined,
    ]) {
      expect(isTemplateDisabledReason(reason)).toBe(false);
    }
  });

  it("isTemplateDisabledNode 锁定 status === skipped 与 skipReason 两侧独立子句", () => {
    expect(
      isTemplateDisabledNode(
        mkNode("hidden", 0, "集成测试", {
          status: "skipped",
          skipReason: "disabled_in_template",
        }),
      ),
    ).toBe(true);
    expect(
      isTemplateDisabledNode(
        mkNode("not-skipped", 1, "待执行", {
          status: "pending",
          skipReason: "disabled_in_template",
        }),
      ),
    ).toBe(false);
    for (const reason of [
      "skipped_at_launch",
      "skipped_by_plan_revision",
      null,
    ]) {
      expect(
        isTemplateDisabledNode(
          mkNode("other-skip", 2, "其他跳过", {
            status: "skipped",
            skipReason: reason,
          }),
        ),
      ).toBe(false);
    }
  });
});
