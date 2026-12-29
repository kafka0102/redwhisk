import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkflowRunNodeRecord } from "../../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import type { Locale } from "../../../../shared/i18n/i18n-constants";
import { createInitialState } from "../../message-stream/message-stream-reducer";
import { TeamCollabConclusionCard } from "./team-collab-conclusion-card";
import { TeamCollabDirectiveCard } from "./team-collab-directive-card";
import { TeamCollabMemberCard } from "./team-collab-member-card";
import { TeamCollabStageDivider } from "./team-collab-stage-divider";
import type {
  TeamCollabDirectiveItem,
  TeamCollabMemberSlotItem,
} from "./team-collab-types";

const useAgentMessageStreamMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: vi.fn((path: string) => `asset://${path}`),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(vi.fn())),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../../shared/commands/user-profile-commands", () => ({
  USER_PROFILE_CHANGED_EVENT: "user-profile-changed",
  getUserProfile: vi.fn().mockResolvedValue({ name: null, avatarPath: null }),
  updateUserProfile: vi.fn(),
}));

vi.mock("../../message-stream/use-agent-message-stream", () => ({
  useAgentMessageStream: (...args: unknown[]) =>
    useAgentMessageStreamMock(...args),
}));

vi.mock("../../../../shared/workspace/workspace-commands", () => ({
  statProjectWorktreeFile: vi
    .fn()
    .mockResolvedValue({ exists: false, isFile: false }),
  statProjectWorktreeFiles: vi.fn(
    async ({ filePaths }: { filePaths: string[] }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: false })),
    }),
  ),
  readSessionImagePreview: vi.fn().mockRejectedValue(new Error("none")),
  readProjectWorktreeFile: vi.fn().mockRejectedValue(new Error("none")),
}));

function makeNode(
  overrides: Partial<WorkflowRunNodeRecord> = {},
): WorkflowRunNodeRecord {
  return {
    id: 1,
    runId: 12,
    nodeId: "n-spec",
    nodeOrder: 0,
    name: "规格与拆票",
    nodeType: "agent",
    status: "succeeded",
    attempt: 2,
    reworkCount: 1,
    maxReworks: 2,
    rejectToNodeId: null,
    requireConfirmAfter: false,
    reportMode: "card",
    teamMemberId: 71,
    memberNameSnapshot: "Leader",
    agentTypeSnapshot: "codex",
    sessionId: 501,
    gateDecision: null,
    gateReason: null,
    summary: null,
    gateResult: null,
    skipReason: null,
    waitingReason: null,
    startedAt: 1_700_000_000_000,
    finishedAt: 1_700_000_010_000,
    updatedAt: 1_700_000_010_000,
    ...overrides,
  };
}

function makeSlot(
  overrides: Partial<TeamCollabMemberSlotItem> = {},
): TeamCollabMemberSlotItem {
  const node = overrides.node ?? makeNode();
  return {
    kind: "member_slot",
    id: `slot:${node.nodeId}:attempt:${overrides.attempt ?? node.attempt}`,
    nodeId: node.nodeId,
    attempt: overrides.attempt ?? node.attempt,
    reworkCount: node.reworkCount,
    isLatestAttempt: true,
    node,
    phase: "settled",
    sessionId: node.sessionId,
    memberName: node.memberNameSnapshot ?? node.name,
    abbr: "LD",
    avatarColor: "#0f766e",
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
    attemptOutcome: null,
    embeddedSteers: [],
    ...overrides,
  };
}

function makeDirective(
  overrides: Partial<TeamCollabDirectiveItem> = {},
): TeamCollabDirectiveItem {
  return {
    kind: "directive",
    id: `directive:${overrides.seq ?? 10}`,
    eventType: "directive_dispatched",
    seq: 10,
    timestamp: 1_700_000_001_000,
    origin: "leader",
    fromMemberId: 71,
    fromMemberName: "Leader",
    targetMemberId: 72,
    targetMemberName: "架构师",
    memberAbbr: "AR",
    memberAvatarColor: "#2563eb",
    sessionId: 701,
    round: 1,
    isCompleted: false,
    prompt: "重新执行规格规划阶段",
    summary: null,
    artifacts: [],
    actions: [],
    tripReason: null,
    roundsUsed: null,
    maxDispatchRounds: null,
    consecutivePairRounds: null,
    ...overrides,
  };
}

function wrapI18n(node: React.ReactElement, locale: Locale = "zh") {
  return render(<I18nProvider fixedLocale={locale}>{node}</I18nProvider>);
}

beforeEach(() => {
  useAgentMessageStreamMock.mockReset().mockReturnValue({
    state: {
      ...createInitialState(),
      turnStatus: "running",
      isInitialized: true,
    },
    dispatch: vi.fn(),
  });
});

describe("TeamCollabDirectiveCard — 头像、书卷图标与历史技术汇报折叠 (AC-14)", () => {
  it("dispatched 渲染成员彩色头像与活跃脉冲点，已完成时移除脉冲点并支持头像元数据缺失回退", () => {
    const { container, rerender } = wrapI18n(
      <TeamCollabDirectiveCard item={makeDirective({ isCompleted: false })} />,
    );
    const avatar = container.querySelector(".tf-avatar") as HTMLElement;
    expect(avatar).not.toBeNull();
    expect(avatar.style.getPropertyValue("--tf-avatar-bg")).toBe("#2563eb");
    expect(avatar).toHaveTextContent("AR");
    expect(avatar.querySelector(".tf-avatar__dot--live")).not.toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabDirectiveCard
          item={makeDirective({
            isCompleted: true,
            memberAbbr: "",
            memberAvatarColor: "  ",
            targetMemberName: "DevOps",
          })}
        />
      </I18nProvider>,
    );
    const completedAvatar = container.querySelector(
      ".tf-avatar",
    ) as HTMLElement;
    expect(completedAvatar.style.getPropertyValue("--tf-avatar-bg")).toBe(
      "#64748b",
    );
    expect(completedAvatar).toHaveTextContent("DE");
    expect(completedAvatar.querySelector(".tf-avatar__dot--live")).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabDirectiveCard
          item={makeDirective({
            isCompleted: true,
            memberAbbr: undefined,
            memberAvatarColor: undefined,
            targetMemberName: null,
            fromMemberName: null,
          })}
        />
      </I18nProvider>,
    );
    const fallbackAvatar = container.querySelector(".tf-avatar") as HTMLElement;
    expect(fallbackAvatar.style.getPropertyValue("--tf-avatar-bg")).toBe(
      "#64748b",
    );
    expect(fallbackAvatar).toHaveTextContent("AI");

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabDirectiveCard
          item={makeDirective({
            isCompleted: true,
            memberAbbr: undefined,
            memberAvatarColor: undefined,
            targetMemberName: null,
            fromMemberName: "Leader",
          })}
        />
      </I18nProvider>,
    );
    const fromFallbackAvatar = container.querySelector(
      ".tf-avatar",
    ) as HTMLElement;
    expect(fromFallbackAvatar).toHaveTextContent("LE");
    expect(fromFallbackAvatar).toHaveAttribute("title", "Leader");
  });

  it("dispatched 右上角使用 .tf-log-btn 书卷图标按钮，保留 aria-label/title 与有效会话门控", async () => {
    const user = userEvent.setup();
    const onOpenSessionTab = vi.fn();
    const { container, rerender, unmount } = wrapI18n(
      <TeamCollabDirectiveCard
        item={makeDirective({ sessionId: 701 })}
        onOpenSessionTab={onOpenSessionTab}
      />,
    );
    const logBtn = container.querySelector(
      "button.tf-log-btn",
    ) as HTMLButtonElement;
    expect(logBtn).not.toBeNull();
    expect(logBtn).toHaveAttribute("aria-label", "在 Tab 打开会话");
    expect(logBtn).toHaveAttribute("title", "在 Tab 打开会话");
    expect(logBtn.textContent?.trim()).toBe("");
    expect(logBtn.querySelector("svg")).not.toBeNull();
    await user.click(logBtn);
    expect(onOpenSessionTab).toHaveBeenCalledWith(701);

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabDirectiveCard
          item={makeDirective({ sessionId: 0 })}
          onOpenSessionTab={onOpenSessionTab}
        />
      </I18nProvider>,
    );
    expect(container.querySelector("button.tf-log-btn")).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabDirectiveCard
          item={makeDirective({ sessionId: null })}
          onOpenSessionTab={onOpenSessionTab}
        />
      </I18nProvider>,
    );
    expect(container.querySelector("button.tf-log-btn")).toBeNull();
    unmount();

    const enRendered = wrapI18n(
      <TeamCollabDirectiveCard
        item={makeDirective({ sessionId: 701 })}
        onOpenSessionTab={onOpenSessionTab}
      />,
      "en",
    );
    expect(
      enRendered.container.querySelector("button.tf-log-btn"),
    ).toHaveAttribute("aria-label", "Open session tab");
  });

  it("completed 渲染头像（无脉冲点）与 4 类动作芯片，空 targetLabel 保留泛称文案", () => {
    const item = makeDirective({
      eventType: "directive_completed",
      memberAbbr: "LD",
      memberAvatarColor: "#0f766e",
      targetMemberName: "Leader",
      actions: [
        { kind: "rerun_node", targetLabel: "规格与拆票" },
        { kind: "rerun_node", targetLabel: "  " },
        { kind: "dispatch_member", targetLabel: "开发者" },
        { kind: "dispatch_member", targetLabel: "" },
        { kind: "plan_revision", targetLabel: "补充安全审核" },
        { kind: "plan_revision", targetLabel: "" },
        { kind: "child_issue", targetLabel: "#406 拆分任务" },
        { kind: "child_issue", targetLabel: "" },
      ],
      summary: "已全部安排妥当。",
    });
    const { container, unmount } = wrapI18n(
      <TeamCollabDirectiveCard item={item} />,
      "zh",
    );
    const avatar = container.querySelector(".tf-avatar") as HTMLElement;
    expect(avatar).toHaveTextContent("LD");
    expect(avatar.style.getPropertyValue("--tf-avatar-bg")).toBe("#0f766e");
    expect(avatar.querySelector(".tf-avatar__dot--live")).toBeNull();

    const chips = Array.from(
      container.querySelectorAll(".tf-directive-action-chip"),
    ).map((el) => el.textContent?.trim());
    expect(chips).toEqual([
      "已触发重跑 · 规格与拆票",
      "已触发重跑",
      "已调度 · @开发者",
      "已调度成员",
      "已提议计划修订 · 补充安全审核",
      "已提议计划修订",
      "已创建子 Issue · #406 拆分任务",
      "已创建子 Issue",
    ]);
    unmount();

    const enRendered = wrapI18n(<TeamCollabDirectiveCard item={item} />, "en");
    const enChips = Array.from(
      enRendered.container.querySelectorAll(".tf-directive-action-chip"),
    ).map((el) => el.textContent?.trim());
    expect(enChips).toEqual([
      "Rerun triggered · 规格与拆票",
      "Rerun triggered",
      "Dispatched · @开发者",
      "Dispatched member",
      "Plan revision · 补充安全审核",
      "Plan revision",
      "Child issue · #406 拆分任务",
      "Child issue",
    ]);
  });

  it("completed 在 actions 非空且为历史技术汇报时默认折叠原文，点击切换展开与收起", async () => {
    const user = userEvent.setup();
    const rawReport =
      "runId=7 status=running revision=2 activeNodeId=nd-plan attempt=2";
    const { container } = wrapI18n(
      <TeamCollabDirectiveCard
        item={makeDirective({
          eventType: "directive_completed",
          actions: [
            { kind: "rerun_node", targetLabel: "规格与拆票" },
            { kind: "dispatch_member", targetLabel: "开发者" },
          ],
          summary: rawReport,
        })}
      />,
    );

    expect(
      container.querySelector(".tf-directive-card__body"),
    ).toHaveTextContent(
      "已执行操作：已触发重跑 · 规格与拆票、已调度 · @开发者。",
    );
    expect(
      screen.getByText("已识别为历史技术格式汇报，已自动折叠原文"),
    ).toBeInTheDocument();
    expect(container.querySelector(".tf-directive-card__raw")).toBeNull();

    const toggle = screen.getByRole("button", { name: "查看原始汇报" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);

    const collapse = screen.getByRole("button", { name: "收起原始汇报" });
    expect(collapse).toHaveAttribute("aria-expanded", "true");
    expect(
      container.querySelector(".tf-directive-card__raw"),
    ).toHaveTextContent(rawReport);

    await user.click(collapse);
    expect(container.querySelector(".tf-directive-card__raw")).toBeNull();
    expect(
      screen.getByRole("button", { name: "查看原始汇报" }),
    ).toHaveAttribute("aria-expanded", "false");

    const enRendered = wrapI18n(
      <TeamCollabDirectiveCard
        item={makeDirective({
          eventType: "directive_completed",
          actions: [
            { kind: "rerun_node", targetLabel: "Spec" },
            { kind: "dispatch_member", targetLabel: "Dev" },
          ],
          summary: rawReport,
        })}
      />,
      "en",
    );
    expect(
      enRendered.container.querySelector(".tf-directive-card__body"),
    ).toHaveTextContent(
      "Actions executed: Rerun triggered · Spec, Dispatched · @Dev.",
    );
  });

  it("completed 在无 actions（即使含技术文本）或非技术文本（即使有 actions）时直接渲染 Markdown 且无折叠按钮", () => {
    const techText = "runId=7 activeNodeId=nd-plan attempt=2";
    const { container, rerender } = wrapI18n(
      <TeamCollabDirectiveCard
        item={makeDirective({
          eventType: "directive_completed",
          actions: [],
          summary: techText,
        })}
      />,
    );
    expect(
      container.querySelector(".tf-directive-card__body"),
    ).toHaveTextContent(techText);
    expect(container.querySelector(".tf-raw-toggle")).toBeNull();
    expect(
      container.querySelector(".tf-directive-card__actions-row"),
    ).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabDirectiveCard
          item={makeDirective({
            eventType: "directive_completed",
            actions: [{ kind: "rerun_node", targetLabel: "规格与拆票" }],
            summary: "已重新启动规格规划阶段，请等待完成。",
          })}
        />
      </I18nProvider>,
    );
    expect(
      container.querySelector(".tf-directive-card__body"),
    ).toHaveTextContent("已重新启动规格规划阶段，请等待完成。");
    expect(container.querySelector(".tf-raw-toggle")).toBeNull();
    expect(container.querySelector(".tf-directive-card__raw")).toBeNull();
  });
});

describe("失败阶段分隔线、折叠条与结论卡 (AC-15)", () => {
  it("TeamCollabStageDivider 严格按 streaming > isAttemptFailed > gate > completed 渲染", () => {
    const { container, rerender } = wrapI18n(
      <TeamCollabStageDivider
        slot={makeSlot({
          phase: "settled",
          isLatestAttempt: false,
          attemptOutcome: "failed",
          node: makeNode({ name: "开发实现", status: "succeeded" }),
        })}
        timeText="18:01"
      />,
    );
    const failedHistoryDivider = container.querySelector(".tf-stage-divider");
    expect(failedHistoryDivider).toHaveClass("tf-stage-divider--failed");
    expect(failedHistoryDivider).not.toHaveClass("tf-stage-divider--gate");
    expect(failedHistoryDivider).toHaveTextContent("开发实现 · 失败 · 18:01");
    expect(failedHistoryDivider).not.toHaveTextContent("已完成");

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabStageDivider
          slot={makeSlot({
            phase: "gate",
            isLatestAttempt: true,
            attemptOutcome: null,
            node: makeNode({ name: "单测", status: "failed" }),
          })}
          timeText=""
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".tf-stage-divider")).toHaveClass(
      "tf-stage-divider--failed",
    );
    expect(container.querySelector(".tf-stage-divider")).toHaveTextContent(
      "单测 · 失败",
    );

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabStageDivider
          slot={makeSlot({
            phase: "streaming",
            isLatestAttempt: true,
            attemptOutcome: "failed",
            node: makeNode({ name: "开发实现", status: "failed" }),
          })}
          timeText=""
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".tf-stage-divider")).toHaveClass(
      "tf-stage-divider--streaming",
    );
    expect(container.querySelector(".tf-stage-divider")).not.toHaveClass(
      "tf-stage-divider--failed",
    );

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabStageDivider
          slot={makeSlot({
            phase: "settled",
            isLatestAttempt: false,
            attemptOutcome: "succeeded",
            node: makeNode({ name: "开发实现", status: "failed" }),
          })}
          timeText=""
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".tf-stage-divider")).not.toHaveClass(
      "tf-stage-divider--failed",
    );
    expect(container.querySelector(".tf-stage-divider")).toHaveTextContent(
      "开发实现 · 已完成",
    );

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabStageDivider
          slot={makeSlot({
            phase: "gate",
            isLatestAttempt: true,
            attemptOutcome: null,
            node: makeNode({ name: "门禁", status: "waiting_approval" }),
          })}
          timeText=""
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".tf-stage-divider")).toHaveClass(
      "tf-stage-divider--gate",
    );
    expect(container.querySelector(".tf-stage-divider")).not.toHaveClass(
      "tf-stage-divider--failed",
    );
    expect(container.querySelector(".tf-stage-divider")).toHaveTextContent(
      "门禁 · 待确认",
    );
  });

  it("TeamCollabMemberCard 历史失败渲染失败折叠条与原因横幅，且不误显操作按钮", () => {
    const failedHistorySlot = makeSlot({
      phase: "settled",
      isLatestAttempt: false,
      attemptOutcome: "failed",
      attempt: 1,
      node: makeNode({ name: "规格与拆票", status: "succeeded" }),
      summary: null,
      waitingReason: "agent_fail",
      gateReason: "会话启动超时",
    });
    const { container, unmount } = wrapI18n(
      <TeamCollabMemberCard projectId={1} slot={failedHistorySlot} />,
      "zh",
    );
    const foldBar = container.querySelector(".tf-fold-bar");
    expect(foldBar).toHaveClass("tf-fold-bar--failed");
    expect(foldBar).toHaveTextContent("已失败 · 查看对话");
    const alert = container.querySelector(".wf-node-card__alert");
    expect(alert).not.toBeNull();
    expect(alert).toHaveTextContent("会话启动超时");
    expect(screen.queryByRole("button", { name: "重试此节点" })).toBeNull();
    unmount();

    const enRendered = wrapI18n(
      <TeamCollabMemberCard projectId={1} slot={failedHistorySlot} />,
      "en",
    );
    expect(
      enRendered.container.querySelector(".tf-fold-bar--failed"),
    ).toHaveTextContent("Failed · View conversation");
    enRendered.unmount();

    const settledRendered = wrapI18n(
      <TeamCollabMemberCard
        projectId={1}
        slot={makeSlot({
          phase: "settled",
          isLatestAttempt: false,
          attemptOutcome: "succeeded",
          node: makeNode({ name: "规格与拆票", status: "succeeded" }),
          waitingReason: "agent_fail",
          gateReason: "不应显示",
        })}
      />,
      "zh",
    );
    expect(
      settledRendered.container.querySelector(".tf-fold-bar"),
    ).not.toHaveClass("tf-fold-bar--failed");
    expect(
      settledRendered.container.querySelector(".tf-fold-bar"),
    ).toHaveTextContent("已完成 · 查看对话");
    expect(
      settledRendered.container.querySelector(".wf-node-card__alert"),
    ).toBeNull();
    expect(screen.queryByText(/不应显示/)).toBeNull();
    settledRendered.unmount();

    const gateRendered = wrapI18n(
      <TeamCollabMemberCard
        projectId={1}
        slot={makeSlot({
          phase: "gate",
          isLatestAttempt: true,
          attemptOutcome: null,
          node: makeNode({ name: "门禁", status: "waiting_approval" }),
          waitingReason: "approval_gate",
          gateReason: "请确认放行",
        })}
      />,
      "zh",
    );
    expect(
      gateRendered.container.querySelector(".wf-node-card__waiting"),
    ).toHaveTextContent("等待人工审批门禁 · 请确认放行");
    expect(
      gateRendered.container.querySelector(".tf-fold-bar"),
    ).not.toHaveClass("tf-fold-bar--failed");
  });

  it("TeamCollabConclusionCard 在历史无 summary 失败态展示破坏态徽标与失败原因横幅，且不影响门禁/完成态", () => {
    const { container, rerender } = wrapI18n(
      <TeamCollabConclusionCard
        canDecideGate={false}
        canViewChanges={false}
        isPending={false}
        reasonLine="节点失败 · 退出码 1"
        slot={makeSlot({
          phase: "settled",
          isLatestAttempt: false,
          attemptOutcome: "failed",
          node: makeNode({ name: "开发实现", status: "succeeded" }),
          summary: null,
        })}
        timeText="18:02"
        validSessionId={null}
      />,
    );
    const card = container.querySelector(".tf-conclusion-card") as HTMLElement;
    expect(card).toHaveClass("tf-conclusion-card--failed");
    const badges = card.querySelectorAll(
      ".tf-conclusion-card__head [data-slot='badge']",
    );
    const badge = badges[badges.length - 1];
    expect(badge).toHaveAttribute("data-variant", "destructive");
    expect(badge).toHaveTextContent("失败");
    expect(within(card).queryByText("阶段结论")).toBeNull();
    const alert = card.querySelector(".wf-node-card__alert[role='status']");
    expect(alert).toHaveTextContent("节点失败 · 退出码 1");

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConclusionCard
          canDecideGate={false}
          canViewChanges={false}
          isPending={false}
          reasonLine=""
          slot={makeSlot({
            phase: "settled",
            isLatestAttempt: true,
            attemptOutcome: null,
            node: makeNode({ name: "开发实现", status: "failed" }),
            summary: null,
          })}
          timeText=""
          validSessionId={null}
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".tf-conclusion-card")).toHaveClass(
      "tf-conclusion-card--failed",
    );

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConclusionCard
          canDecideGate={false}
          canViewChanges={false}
          isPending={false}
          reasonLine="等待审批"
          slot={makeSlot({
            phase: "gate",
            isLatestAttempt: true,
            attemptOutcome: null,
            node: makeNode({ name: "门禁", status: "waiting_approval" }),
            summary: null,
          })}
          timeText=""
          validSessionId={null}
        />
      </I18nProvider>,
    );
    const gateCard = container.querySelector(
      ".tf-conclusion-card",
    ) as HTMLElement;
    expect(gateCard).toHaveClass("tf-conclusion-card--gate");
    expect(gateCard).not.toHaveClass("tf-conclusion-card--failed");
    const gateBadges = gateCard.querySelectorAll(
      ".tf-conclusion-card__head [data-slot='badge']",
    );
    expect(gateBadges[gateBadges.length - 1]).toHaveAttribute(
      "data-variant",
      "default",
    );
    expect(
      gateCard.querySelector(".wf-node-card__waiting[role='status']"),
    ).toHaveTextContent("等待审批");
  });
});
