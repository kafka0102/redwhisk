import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  WorkflowRunDetail,
  WorkflowRunNodeRecord,
  WorkflowRunRecord,
} from "../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import type { Locale } from "../../../shared/i18n/i18n-constants";
import {
  TeamCollabOverviewPanel,
  type TeamCollabOverviewPanelProps,
} from "./team-collab-overview-panel";

const n = (
  nodeId: string,
  nodeOrder: number,
  name: string,
  nodeType: WorkflowRunNodeRecord["nodeType"],
  status: WorkflowRunNodeRecord["status"],
  o: Partial<WorkflowRunNodeRecord> = {},
) =>
  ({
    id: nodeOrder + 1,
    runId: 12,
    nodeId,
    nodeOrder,
    name,
    nodeType,
    status,
    attempt: 0,
    reworkCount: 0,
    maxReworks: 1,
    sessionId: null,
    startedAt: null,
    finishedAt: null,
    ...o,
  }) as WorkflowRunNodeRecord;

const mkRun = (
  nodes: WorkflowRunNodeRecord[],
  o: Partial<WorkflowRunRecord> = {},
) =>
  ({
    run: {
      id: 12,
      workflowNameSnapshot: "标准交付流",
      teamNameSnapshot: "核心研发小队",
      snapshot: {
        execution: {
          members: [
            { member: { id: 71 }, agentProfile: { name: "Claude Architect" } },
            { member: { id: 72 }, agentProfile: null },
          ],
        },
      },
      status: "running",
      revision: 1,
      activeNodeId: null,
      ...o,
    },
    nodes,
  }) as unknown as WorkflowRunDetail;

const hasAll = (el: HTMLElement, list: string[]) =>
  list.forEach((s) => expect(el).toHaveTextContent(s));
const ov = (p: TeamCollabOverviewPanelProps, loc: Locale = "zh") => (
  <I18nProvider fixedLocale={loc}>
    <TeamCollabOverviewPanel {...p} />
  </I18nProvider>
);
const renderOv = (p: TeamCollabOverviewPanelProps, loc: Locale = "zh") =>
  render(ov(p, loc));
const cardsOf = (c: HTMLElement) =>
  Array.from(c.querySelectorAll<HTMLElement>(".wf-node-card"));
const btnIn = (el: HTMLElement, name: string) =>
  within(el).getByRole("button", { name });
const noBtnIn = (el: HTMLElement, name: string) =>
  expect(within(el).queryByRole("button", { name })).toBeNull();
const variantAt = (el: HTMLElement, sel: string) =>
  el
    .querySelector(`${sel} [data-slot='badge']:last-child`)
    ?.getAttribute("data-variant");
const runVariant = (c: HTMLElement) => variantAt(c, ".wf-overview__header");
const nodeVariant = (el: HTMLElement) =>
  variantAt(el, ".wf-node-card__title-group");
const activeIds = (c: HTMLElement) =>
  cardsOf(c)
    .filter((el) => el.classList.contains("wf-node-card--active"))
    .map((el) => el.dataset.nodeId);
const zhTime = (ms: number) =>
  new Date(ms).toLocaleTimeString("zh-CN", { hour12: false });

describe("TeamCollabOverviewPanel", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("按 nodeOrder 渲染元信息、活跃高亮、轮次/返工/时间门控及 Badge 变体", async () => {
    const user = userEvent.setup();
    const [onOpen, onComplete] = [vi.fn(), vi.fn()];
    const [t0, t1, t2] = [
      1_700_000_000_000, 1_700_000_010_000, 1_700_000_075_000,
    ];
    const detail = mkRun(
      [
        n("n-script", 2, "构建检查", "script", "skipped", {
          skipReason: "disabled_in_template",
          maxReworks: 0,
          startedAt: 0,
        }),
        n("n-interactive", 0, "交互方案", "interactive", "running", {
          attempt: 2,
          reworkCount: 1,
          maxReworks: 2,
          teamMemberId: 71,
          memberNameSnapshot: "架构师",
          agentTypeSnapshot: "claude",
          sessionId: 501,
          skipReason: "disabled_in_template",
          startedAt: t0,
          summary: "正在澄清接口方案",
        }),
        n("n-agent", 1, "编码实施", "agent", "succeeded", {
          attempt: 1,
          reworkCount: 0,
          maxReworks: 1,
          teamMemberId: 72,
          memberNameSnapshot: "开发者",
          agentTypeSnapshot: "codex",
          sessionId: 502,
          startedAt: t1,
          finishedAt: t2,
          summary: "已完成核心实现",
        }),
        n("n-approval", 3, "上线审批", "approval", "pending", {
          reworkCount: 1,
          maxReworks: 0,
        }),
      ],
      { revision: 2, activeNodeId: "n-interactive" },
    );

    const { container } = renderOv({
      activeMemberSessionId: 502,
      detail,
      onCompleteInteractiveNode: onComplete,
      onOpenMemberTab: onOpen,
    });
    hasAll(container, ["标准交付流", "核心研发小队", "第 2 轮"]);
    expect(runVariant(container)).toBe("default");
    const cards = cardsOf(container);
    expect(cards.map((c) => c.dataset.nodeId)).toEqual([
      "n-interactive",
      "n-agent",
      "n-script",
      "n-approval",
    ]);
    expect(activeIds(container)).toEqual(["n-interactive", "n-agent"]);
    expect(cards.map(nodeVariant)).toEqual([
      "default",
      "secondary",
      "outline",
      "outline",
    ]);
    expect(cards[0]).not.toHaveTextContent("模板中已禁用");
    hasAll(cards[0], [
      "交互协作",
      "架构师",
      "Claude Architect",
      "尝试 2 次",
      "返工 1/2",
      `开始 ${zhTime(t0)}`,
      "正在澄清接口方案",
    ]);
    hasAll(cards[1], [
      "Codex",
      "返工 0/1",
      `开始 ${zhTime(t1)}`,
      `结束 ${zhTime(t2)}`,
      "1m 05s",
      "已完成核心实现",
    ]);
    expect(cards[2]).not.toHaveTextContent(/返工|开始 |结束 /);
    hasAll(cards[2], ["脚本校验", "模板中已禁用"]);
    hasAll(cards[3], ["人工审批", "返工 1/0"]);

    await user.click(screen.getByRole("button", { name: "完成本阶段" }));
    expect(onComplete).toHaveBeenCalledWith(detail.nodes[1]);
    await user.click(btnIn(cards[0], "在 Tab 打开会话"));
    expect(onOpen).toHaveBeenCalledWith(501, detail.nodes[1]);
    expect(screen.queryByRole("button", { name: "批准继续" })).toBeNull();
  });

  it("revision=1 隐去轮次；门禁动作、完成本阶段反例、非 skipped 跳过理由及空会话互斥均隔离生效", async () => {
    const user = userEvent.setup();
    const [onApprove, onRerun, onReject] = [vi.fn(), vi.fn(), vi.fn()];
    const detail = mkRun(
      [
        n("n-wait", 0, "人工门禁", "approval", "waiting_approval", {
          waitingReason: "approval_gate",
          gateReason: "请核对上线清单",
        }),
        n("n-fail", 1, "单测门禁", "script", "failed", {
          waitingReason: "script_nonzero_exit",
          summary: "exit code 1",
        }),
        n("n-agent-run", 2, "执行中代理", "agent", "running"),
        n("n-inter-done", 3, "已完成交互", "interactive", "succeeded", {
          skipReason: "disabled_in_template",
        }),
        n("n-skip-empty", 4, "无理由跳过", "agent", "skipped"),
        n("n-unknown", 5, "自定义原因", "agent", "waiting_approval", {
          waitingReason: "custom_wait",
        }),
        n("n-skip2", 6, "未知跳过", "agent", "skipped", {
          skipReason: "custom_skip",
        }),
      ],
      { status: "failed", activeNodeId: "n-fail", revision: 1 },
    );

    const { container } = renderOv({
      detail,
      onApproveGate: onApprove,
      onRejectToUpstream: onReject,
      onRerunNode: onRerun,
    });
    expect(container).not.toHaveTextContent(/第\s*\d+\s*轮/);
    expect(runVariant(container)).toBe("destructive");
    expect(activeIds(container)).toEqual(["n-fail"]);
    const cards = cardsOf(container);
    expect(nodeVariant(cards[0])).toBe("default");
    expect(nodeVariant(cards[1])).toBe("destructive");
    expect(cards[1]).toHaveClass("wf-node-card--failed");
    hasAll(cards[0], ["等待人工审批门禁 · 请核对上线清单"]);
    hasAll(cards[1], ["脚本退出码非 0", "exit code 1"]);
    noBtnIn(cards[2], "完成本阶段");
    noBtnIn(cards[3], "完成本阶段");
    expect(cards[3].querySelector(".wf-node-card__summary")).toBeNull();
    expect(cards[4].querySelector(".wf-node-card__summary")).toBeNull();
    hasAll(cards[5], ["custom_wait"]);
    hasAll(cards[6], ["custom_skip"]);

    await user.click(btnIn(cards[0], "批准继续"));
    expect(onApprove).toHaveBeenCalledWith(detail.nodes[0]);
    await user.click(btnIn(cards[1], "补充重跑…"));
    expect(onRerun).toHaveBeenCalledWith(detail.nodes[1]);
    await user.click(btnIn(cards[1], "退回上游…"));
    expect(onReject).toHaveBeenCalledWith(detail.nodes[1]);
    noBtnIn(cards[6], "批准继续");
  });

  it("pendingNodeId 禁用对应节点；省略回调、英文 locale 与 Run 终态 Badge 变体均正常", async () => {
    const user = userEvent.setup();
    const nodes = [
      n("n0", 0, "协同设计", "interactive", "running", {
        sessionId: 701,
        startedAt: Date.now() - 5_000,
      }),
      n("n1", 1, "门禁", "approval", "waiting_approval"),
      n("n2", 2, "异常", "agent", "failed"),
    ];
    const { container, rerender } = renderOv(
      { detail: mkRun(nodes, { status: "completed" }), pendingNodeId: "n1" },
      "en",
    );
    expect(screen.queryByText(/Revision/)).toBeNull();
    expect(runVariant(container)).toBe("secondary");
    await user.click(screen.getByRole("button", { name: "Complete stage" }));
    await user.click(screen.getByRole("button", { name: "Open session tab" }));
    const approveBtns = screen.getAllByRole("button", {
      name: "Approve & continue",
    });
    expect(approveBtns[0]).toBeDisabled();
    expect(approveBtns[1]).toBeEnabled();
    await user.click(approveBtns[1]);
    await user.click(
      screen.getAllByRole("button", { name: "Rerun with reason…" })[1],
    );
    await user.click(
      screen.getAllByRole("button", { name: "Return upstream…" })[1],
    );
    for (const [st, variant] of [
      ["cancelled", "outline"],
      ["waiting_approval", "default"],
    ] as const) {
      rerender(ov({ detail: mkRun(nodes, { status: st }) }, "en"));
      expect(runVariant(container)).toBe(variant);
    }
  });

  it("仅在 running 且有 startedAt 时注册 1s 定时器递增耗时，对照态与卸载均不泄漏计时器", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_010_000);
    const setSpy = vi.spyOn(window, "setInterval");
    const clearSpy = vi.spyOn(window, "clearInterval");

    const { container, unmount } = renderOv({
      detail: mkRun([
        n("r0", 0, "计时节点", "interactive", "running", {
          startedAt: 1_700_000_008_000,
        }),
        n("r1", 1, "缺失开始时间", "agent", "running", { startedAt: null }),
      ]),
    });
    expect(setSpy).toHaveBeenCalledTimes(1);
    const cards = cardsOf(container);
    expect(cards[0]).toHaveTextContent("2s");
    expect(cards[1].textContent).not.toMatch(/\b\d+s\b/);
    act(() => vi.advanceTimersByTime(1_000));
    expect(cards[0]).toHaveTextContent("3s");
    expect(cards[0]).not.toHaveTextContent("2s");
    expect(cards[1].textContent).not.toMatch(/\b\d+s\b/);
    unmount();
    expect(clearSpy).toHaveBeenCalledTimes(1);

    setSpy.mockClear();
    const { container: c2, unmount: u2 } = renderOv({
      detail: mkRun([
        n("r-null", 0, "无时间戳", "agent", "running", { startedAt: null }),
      ]),
    });
    expect(setSpy).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(3_000));
    expect(cardsOf(c2)[0].textContent).not.toMatch(/\b\d+s\b/);
    u2();

    const { container: c3 } = renderOv({
      detail: mkRun([
        n("s-done", 0, "非运行节点", "agent", "failed", {
          startedAt: Date.now() - 2_000,
          finishedAt: null,
        }),
      ]),
    });
    expect(setSpy).not.toHaveBeenCalled();
    expect(cardsOf(c3)[0]).toHaveTextContent("2s");
    act(() => vi.advanceTimersByTime(3_000));
    expect(cardsOf(c3)[0]).toHaveTextContent("2s");
  });
});
