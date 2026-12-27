import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkflowRunNodeRecord } from "../../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import type { Locale } from "../../../../shared/i18n/i18n-constants";
import type { SessionFileLinks } from "../../message-stream/session-file-links";
import { createInitialState } from "../../message-stream/message-stream-reducer";
import type { MessageStreamState } from "../../message-stream/message-stream-types";
import {
  TeamCollabConclusionCard,
  type TeamCollabConclusionCardProps,
} from "./team-collab-conclusion-card";
import {
  TeamCollabMemberCard,
  type TeamCollabMemberCardProps,
} from "./team-collab-member-card";
import {
  TeamCollabStageDivider,
  type TeamCollabStageDividerProps,
} from "./team-collab-stage-divider";
import type { TeamCollabMemberSlotItem } from "./team-collab-types";

const useAgentMessageStreamMock = vi.fn();
const openUrlMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: vi.fn((path: string) => `asset://${path}`),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(vi.fn())),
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

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: (...args: unknown[]) => openUrlMock(...args),
}));

vi.mock("../../../../shared/workspace/workspace-commands", () => ({
  statProjectWorktreeFile: vi.fn().mockResolvedValue({
    exists: true,
    isFile: true,
  }),
  statProjectWorktreeFiles: vi
    .fn()
    .mockImplementation(({ filePaths }: { filePaths: string[] }) =>
      Promise.resolve({
        entries: filePaths.map((filePath) => ({ filePath, exists: true })),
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
    nodeId: "n1",
    nodeOrder: 0,
    name: "编码实现",
    nodeType: "agent",
    status: "running",
    attempt: 1,
    reworkCount: 0,
    maxReworks: 1,
    rejectToNodeId: null,
    requireConfirmAfter: false,
    reportMode: "card",
    teamMemberId: 71,
    memberNameSnapshot: "架构师",
    agentTypeSnapshot: "codex",
    sessionId: 501,
    gateDecision: null,
    gateReason: null,
    summary: null,
    gateResult: null,
    skipReason: null,
    waitingReason: null,
    startedAt: 1_700_000_000_000,
    finishedAt: null,
    updatedAt: 1_700_000_001_000,
    ...overrides,
  };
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
    abbr: "AR",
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

function renderDivider(
  props: TeamCollabStageDividerProps,
  locale: Locale = "zh",
) {
  return render(
    <I18nProvider fixedLocale={locale}>
      <TeamCollabStageDivider {...props} />
    </I18nProvider>,
  );
}
function renderConclusionCard(
  overrides: Partial<TeamCollabConclusionCardProps> & {
    slot: TeamCollabMemberSlotItem;
  },
  locale: Locale = "zh",
) {
  return render(wrapConclusion(overrides, locale));
}
function renderMemberCard(
  props: Partial<TeamCollabMemberCardProps> & {
    slot: TeamCollabMemberSlotItem;
  },
  locale: Locale = "zh",
) {
  return render(
    <I18nProvider fixedLocale={locale}>
      <TeamCollabMemberCard projectId={1} {...props} />
    </I18nProvider>,
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  const state: MessageStreamState = {
    ...createInitialState(),
    turnStatus: "running",
    isInitialized: true,
  };
  useAgentMessageStreamMock.mockReturnValue({
    state,
    hasOlder: false,
    isLoadingOlder: false,
    loadOlder: vi.fn(),
    isRunning: true,
    reconnect: vi.fn(),
  });
});

const BASE_CONCLUSION_PROPS = {
  timeText: "",
  validSessionId: null,
  reasonLine: "",
  canViewChanges: false,
  canDecideGate: false,
  isPending: false,
};

function wrapConclusion(
  overrides: Partial<TeamCollabConclusionCardProps> & {
    slot: TeamCollabMemberSlotItem;
  },
  locale: Locale = "zh",
) {
  return (
    <I18nProvider fixedLocale={locale}>
      <TeamCollabConclusionCard {...BASE_CONCLUSION_PROPS} {...overrides} />
    </I18nProvider>
  );
}

describe("TeamCollabStageDivider", () => {
  it("streaming 相位显示进行中、独立类名与 data 属性，且空时间无多余分隔符", () => {
    const slot = makeSlot({
      phase: "streaming",
      node: makeNode({ nodeId: "stage-stream", name: "编码实现" }),
    });
    const { container, rerender } = renderDivider({ slot, timeText: "10:00" });
    const divider = container.querySelector(".tf-stage-divider");
    expect(divider).toHaveClass("tf-stage-divider--streaming");
    expect(divider).not.toHaveClass("tf-stage-divider--gate");
    expect(divider).not.toHaveClass("tf-engine-row");
    expect(divider).toHaveAttribute("data-stage-phase", "streaming");
    expect(divider).toHaveAttribute("data-stage-node-id", "stage-stream");
    expect(divider).toHaveTextContent("编码实现 · 进行中 · 10:00");
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabStageDivider slot={slot} timeText="" />
      </I18nProvider>,
    );
    expect(
      container.querySelector(".tf-stage-divider")?.textContent?.trim(),
    ).toBe("编码实现 · 进行中");
  });

  it("gate 相位按 node.status 映射待确认与失败并附加 gate 修饰类", () => {
    const waitingSlot = makeSlot({
      phase: "gate",
      node: makeNode({
        nodeId: "stage-gate",
        name: "门禁审查",
        status: "waiting_approval",
      }),
    });
    const { container, rerender } = renderDivider({
      slot: waitingSlot,
      timeText: "11:05",
    });
    const divider = container.querySelector(".tf-stage-divider");
    expect(divider).toHaveClass("tf-stage-divider--gate");
    expect(divider).not.toHaveClass("tf-stage-divider--streaming");
    expect(divider).toHaveAttribute("data-stage-phase", "gate");
    expect(divider).toHaveTextContent("门禁审查 · 待确认 · 11:05");
    const failedSlot = makeSlot({
      phase: "gate",
      node: makeNode({
        nodeId: "stage-gate",
        name: "门禁审查",
        status: "failed",
      }),
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabStageDivider slot={failedSlot} timeText="" />
      </I18nProvider>,
    );
    expect(
      container.querySelector(".tf-stage-divider")?.textContent?.trim(),
    ).toBe("门禁审查 · 失败");
  });

  it("settled 相位即使旧 attempt 且 node.status 为 running 也固定显示已完成", () => {
    const staleSlot = makeSlot({
      phase: "settled",
      isLatestAttempt: false,
      node: makeNode({
        nodeId: "stage-old",
        name: "架构设计",
        status: "running",
      }),
    });
    const { container } = renderDivider({ slot: staleSlot, timeText: "" });
    const divider = container.querySelector(".tf-stage-divider");
    expect(divider).toHaveAttribute("data-stage-phase", "settled");
    expect(divider).toHaveAttribute("data-stage-node-id", "stage-old");
    expect(divider).not.toHaveClass("tf-stage-divider--streaming");
    expect(divider).not.toHaveClass("tf-stage-divider--gate");
    expect(divider?.textContent?.trim()).toBe("架构设计 · 已完成");
    expect(divider).not.toHaveTextContent("进行中");
  });

  it("英文 locale 下展示英文阶段状态文案", () => {
    const { container, rerender } = renderDivider(
      {
        slot: makeSlot({
          phase: "streaming",
          node: makeNode({ name: "Build" }),
        }),
        timeText: "",
      },
      "en",
    );
    expect(
      container.querySelector(".tf-stage-divider")?.textContent?.trim(),
    ).toBe("Build · Running");
    rerender(
      <I18nProvider fixedLocale="en">
        <TeamCollabStageDivider
          slot={makeSlot({
            phase: "settled",
            isLatestAttempt: false,
            node: makeNode({ name: "Build", status: "running" }),
          })}
          timeText="12:30"
        />
      </I18nProvider>,
    );
    expect(
      container.querySelector(".tf-stage-divider")?.textContent?.trim(),
    ).toBe("Build · Completed · 12:30");
  });
});

describe("TeamCollabConclusionCard", () => {
  it("settled 渲染独立阶段结论徽标（中英双语）并在空正文时省略 body", () => {
    const slot = makeSlot({
      phase: "settled",
      node: makeNode({
        name: "编码实现",
        memberNameSnapshot: "架构师",
        status: "succeeded",
      }),
      summary: null,
    });
    const { container, unmount } = renderConclusionCard({
      slot,
      timeText: "10:15",
    });
    const card = container.querySelector(".tf-conclusion-card");
    const head = card?.querySelector(".tf-conclusion-card__head");
    expect(card).not.toBeNull();
    expect(card).not.toHaveClass("tf-conclusion-card--gate");
    expect(card).not.toHaveClass("tf-conclusion-card--failed");
    for (const text of ["架构师", "编码实现", "阶段结论", "10:15"])
      expect(head).toHaveTextContent(text);
    expect(card?.querySelector(".tf-conclusion-card__body")).toBeNull();
    unmount();
    expect(
      renderConclusionCard(
        { slot, timeText: "" },
        "en",
      ).container.querySelector(".tf-conclusion-card__head"),
    ).toHaveTextContent("Stage conclusion");
  });

  it("gate 按 failed 与 waiting_approval 切换修饰类与状态徽标，同名节点不重复徽标", () => {
    const failedSlot = makeSlot({
      phase: "gate",
      node: makeNode({
        name: "开发者",
        memberNameSnapshot: "开发者",
        status: "failed",
      }),
      memberName: "开发者",
    });
    const { container, rerender } = renderConclusionCard({ slot: failedSlot });
    const failedCard = container.querySelector(".tf-conclusion-card");
    expect(failedCard).toHaveClass("tf-conclusion-card--failed");
    expect(failedCard).not.toHaveClass("tf-conclusion-card--gate");
    expect(
      failedCard?.querySelector(".tf-conclusion-card__head"),
    ).toHaveTextContent("失败");
    expect(
      within(failedCard as HTMLElement).getAllByText("开发者"),
    ).toHaveLength(1);
    const waitingSlot = makeSlot({
      phase: "gate",
      node: makeNode({
        name: "代码审查",
        memberNameSnapshot: "审查员",
        status: "waiting_approval",
      }),
      memberName: "审查员",
    });
    rerender(wrapConclusion({ slot: waitingSlot }));
    const waitingCard = container.querySelector(".tf-conclusion-card");
    expect(waitingCard).toHaveClass("tf-conclusion-card--gate");
    expect(waitingCard).not.toHaveClass("tf-conclusion-card--failed");
    expect(
      waitingCard?.querySelector(".tf-conclusion-card__head"),
    ).toHaveTextContent("待确认");
    expect(
      waitingCard?.querySelector(".tf-conclusion-card__head"),
    ).toHaveTextContent("代码审查");
  });

  it("validSessionId 门控卡头 Tab 按钮渲染与点击回调", async () => {
    const user = userEvent.setup();
    const onOpenMemberTab = vi.fn();
    const slot = makeSlot({
      phase: "settled",
      node: makeNode({ status: "succeeded", sessionId: 501 }),
    });
    const { container, rerender } = renderConclusionCard({
      slot,
      validSessionId: null,
      onOpenMemberTab,
    });
    expect(
      container.querySelector(".tf-conclusion-card__head button"),
    ).toBeNull();
    rerender(wrapConclusion({ slot, validSessionId: 501, onOpenMemberTab }));
    await user.click(
      container.querySelector(
        ".tf-conclusion-card__head button",
      ) as HTMLButtonElement,
    );
    expect(onOpenMemberTab).toHaveBeenCalledWith(501, slot.node);
  });

  it("每个正文区块单独存在时均渲染 .tf-conclusion-card__body", async () => {
    const user = userEvent.setup();
    const baseNode = makeNode({ status: "succeeded" });
    const baseSlot = makeSlot({ phase: "settled", node: baseNode });
    const gate = (
      patch: Partial<TeamCollabMemberSlotItem["parsedGateResult"]>,
    ) => ({
      parsedGateResult: {
        artifacts: [],
        findings: [],
        actionRequired: null,
        ...patch,
      },
    });
    const { container, rerender } = renderConclusionCard({
      slot: baseSlot,
      reasonLine: "等待人工审批",
    });
    const getBody = () => container.querySelector(".tf-conclusion-card__body");
    expect(getBody()?.querySelector("p")).toHaveClass("wf-node-card__waiting");
    expect(getBody()?.querySelector("p")).toHaveTextContent("等待人工审批");

    rerender(
      wrapConclusion({
        slot: makeSlot({ phase: "gate", node: makeNode({ status: "failed" }) }),
        reasonLine: "单测未通过",
      }),
    );
    expect(getBody()?.querySelector("p")).toHaveClass("wf-node-card__alert");
    expect(getBody()?.querySelector("p")).toHaveTextContent("单测未通过");

    const singleCases: Array<
      [Partial<TeamCollabMemberSlotItem>, string | null]
    > = [
      [{ summary: "已完成接口设计" }, "已完成接口设计"],
      [gate({ actionRequired: "请确认迁移脚本" }), "请确认迁移脚本"],
      [
        gate({
          blocking: [
            {
              category: "test_quality",
              location: "src/a.ts:10",
              blocking: true,
              message: "单测失败",
              fixRequirement: null,
            },
          ],
        }),
        "单测失败",
      ],
      [gate({ blockingCategoryCounts: { correctness: 2 } }), null],
    ];
    for (const [patch, expectedText] of singleCases) {
      rerender(
        wrapConclusion({
          slot: makeSlot({ phase: "settled", node: baseNode, ...patch }),
        }),
      );
      expect(getBody()).not.toBeNull();
      if (expectedText) expect(getBody()).toHaveTextContent(expectedText);
    }

    const findings = [
      { severity: "error" as const, title: "阻断风险", evidence: "src/a.ts:1" },
      { severity: "warn" as const, title: "需关注边界", evidence: null },
      { severity: "info" as const, title: "建议优化", evidence: null },
    ];
    rerender(
      wrapConclusion({
        slot: makeSlot({
          phase: "settled",
          node: baseNode,
          ...gate({ findings }),
        }),
      }),
    );
    for (const text of ["阻断风险", "src/a.ts:1", "需关注边界", "建议优化"])
      expect(getBody()).toHaveTextContent(text);

    const onOpenDiffPath = vi.fn();
    const onOpenFilePath = vi.fn();
    const onOpenChangesDrawer = vi.fn();
    const artifacts = [
      {
        kind: "pr" as const,
        label: "PR #12",
        target: "https://example.com/pr/12",
        raw: "pr:12",
      },
      {
        kind: "diff" as const,
        label: "查看 diff",
        target: "src/a.ts",
        raw: "diff:src/a.ts",
      },
      {
        kind: "file" as const,
        label: "打开文件",
        target: "src/b.ts",
        raw: "file:src/b.ts",
      },
    ];
    rerender(
      wrapConclusion({
        slot: makeSlot({
          phase: "settled",
          node: baseNode,
          ...gate({ artifacts }),
        }),
        onOpenDiffPath,
        onOpenFilePath,
        onOpenChangesDrawer,
      }),
    );
    await user.click(screen.getByRole("button", { name: /PR #12/ }));
    expect(openUrlMock).toHaveBeenCalledWith("https://example.com/pr/12");
    await user.click(screen.getByRole("button", { name: /查看 diff/ }));
    expect(onOpenDiffPath).toHaveBeenCalledWith("src/a.ts", baseSlot.sessionId);
    await user.click(screen.getByRole("button", { name: /打开文件/ }));
    expect(onOpenFilePath).toHaveBeenCalledWith("src/b.ts", baseSlot.sessionId);

    rerender(
      wrapConclusion({
        slot: baseSlot,
        canViewChanges: true,
        onOpenChangesDrawer,
      }),
    );
    await user.click(
      container.querySelector(
        ".tf-conclusion-card__body .tf-artifacts button",
      ) as HTMLButtonElement,
    );
    expect(onOpenChangesDrawer).toHaveBeenCalledTimes(1);
  });

  it("canDecideGate 渲染门禁三按钮，支持回调触发与 isPending 禁用", async () => {
    const user = userEvent.setup();
    const onApproveGate = vi.fn();
    const onRejectToUpstream = vi.fn();
    const onRerunNode = vi.fn();
    const slot = makeSlot({
      phase: "gate",
      node: makeNode({ status: "waiting_approval", rejectToNodeId: "n0" }),
    });

    const { container, rerender } = renderConclusionCard({
      slot,
      canDecideGate: true,
      isPending: false,
      onApproveGate,
      onRejectToUpstream,
      onRerunNode,
    });
    const getBodyBtns = () =>
      within(
        container.querySelector(".tf-conclusion-card__body") as HTMLElement,
      ).getAllByRole("button");
    const buttons = getBodyBtns();
    expect(buttons).toHaveLength(3);
    for (const button of buttons) {
      expect(button).toBeEnabled();
      await user.click(button);
    }
    expect(onApproveGate).toHaveBeenCalledWith(slot.node);
    expect(onRejectToUpstream).toHaveBeenCalledWith(slot.node);
    expect(onRerunNode).toHaveBeenCalledWith(slot.node);
    const baseGate = {
      slot,
      canDecideGate: true,
      onApproveGate,
      onRejectToUpstream,
      onRerunNode,
    };
    rerender(wrapConclusion({ ...baseGate, isPending: true }));
    for (const button of getBodyBtns()) expect(button).toBeDisabled();
    const onOpenMemberTab = vi.fn();
    rerender(
      wrapConclusion({ ...baseGate, validSessionId: 502, onOpenMemberTab }),
    );
    const gateButtonsWithTab = getBodyBtns();
    expect(gateButtonsWithTab).toHaveLength(4);
    await user.click(gateButtonsWithTab[3]!);
    expect(onOpenMemberTab).toHaveBeenCalledWith(502, slot.node);
  });

  it("可选回调省略时点击各交互按钮不抛错，且 actionRequired 透传 sessionFileLinks", async () => {
    const user = userEvent.setup();
    const openFile = vi.fn();
    const fileLinks: SessionFileLinks = {
      projectId: 1,
      sessionId: 501,
      workspacePath: "/repo",
      homePath: "/Users/dev",
      openFilePath: (p) => openFile(p),
    };
    const slot = makeSlot({
      phase: "gate",
      node: makeNode({ status: "waiting_approval", sessionId: 501 }),
      parsedGateResult: {
        artifacts: [
          {
            kind: "diff",
            label: "D",
            target: "src/d.ts",
            raw: "diff:src/d.ts",
          },
          {
            kind: "file",
            label: "F",
            target: "src/f.ts",
            raw: "file:src/f.ts",
          },
        ],
        findings: [],
        actionRequired: "请查看 `src/req.ts`",
      },
    });
    const { container } = renderConclusionCard({
      slot,
      validSessionId: 501,
      canViewChanges: true,
      canDecideGate: true,
      sessionFileLinks: fileLinks,
    });
    const fileLinkBtn = await screen.findByRole("button", {
      name: /src\/req\.ts/,
    });
    await user.click(fileLinkBtn);
    expect(openFile).toHaveBeenCalledWith("src/req.ts");
    const bodyButtons = within(
      container.querySelector(".tf-conclusion-card__body") as HTMLElement,
    ).getAllByRole("button");
    for (const btn of bodyButtons) {
      if (btn !== fileLinkBtn) await user.click(btn);
    }
  });
});

describe("TeamCollabMemberCard stage timeline integration", () => {
  it("JSON streaming 渲染 section + .tf-stage-divider，isActiveMember 精确切换且不复用 .tf-engine-row", () => {
    const slot = makeSlot({
      phase: "streaming",
      displayMode: "json",
      node: makeNode({
        nodeId: "n-json",
        name: "开发者",
        memberNameSnapshot: "开发者",
      }),
      memberName: "开发者",
    });
    const { container, rerender } = renderMemberCard({
      slot,
      isActiveMember: true,
    });

    const section = container.querySelector(
      "section.tf-live-slot.tf-row--streaming",
    );
    expect(section).not.toBeNull();
    expect(section).toHaveClass("tf-row--active-member");
    expect(section).toHaveAttribute("data-node-id", "n-json");
    expect(section).toHaveAttribute("data-slot-phase", "streaming");
    expect(
      section?.querySelector(".tf-stage-divider.tf-stage-divider--streaming"),
    ).not.toBeNull();
    expect(container.querySelector(".tf-engine-row")).toBeNull();
    expect(screen.getAllByText("开发者")).toHaveLength(1);

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabMemberCard
          projectId={1}
          slot={slot}
          isActiveMember={false}
        />
      </I18nProvider>,
    );
    expect(container.querySelector("section.tf-live-slot")).not.toHaveClass(
      "tf-row--active-member",
    );
  });

  it.each<[string, "script" | "agent", "tui" | "json" | null, number | null]>([
    ["script", "script", null, 501],
    ["tui", "agent", "tui", 501],
    ["sessionId=null", "agent", "json", null],
    ["sessionId=0", "agent", "json", 0],
    ["sessionId=-1", "agent", "json", -1],
  ])(
    "非 JSON streaming (%s) 包裹 section + .tf-stage-divider",
    (_label, nodeType, displayMode, sessionId) => {
      const slot = makeSlot({
        phase: "streaming",
        displayMode,
        sessionId,
        node: makeNode({ nodeId: "n-nonjson", nodeType, sessionId }),
      });
      const { container } = renderMemberCard({ slot, isActiveMember: true });
      const section = container.querySelector(
        "section.tf-live-slot.tf-row--streaming",
      );
      expect(section).toHaveClass("tf-row--active-member");
      expect(section).toHaveAttribute("data-node-id", "n-nonjson");
      expect(section).toHaveAttribute("data-slot-phase", "streaming");
      expect(
        section?.querySelector(".tf-stage-divider--streaming"),
      ).not.toBeNull();
      expect(container.querySelector(".tf-engine-row")).toBeNull();
    },
  );

  it("透传回调与 sessionFileLinks，并在省略折叠/重试回调时不抛错", async () => {
    const user = userEvent.setup();
    const onOpenMemberTab = vi.fn();
    const onOpenFilePath = vi.fn();
    const tuiSlot = makeSlot({
      phase: "streaming",
      displayMode: "tui",
      sessionId: 501,
      node: makeNode({ nodeId: "n-tui", sessionId: 501 }),
    });
    const tuiView = renderMemberCard({ slot: tuiSlot, onOpenMemberTab });
    await user.click(
      tuiView.container.querySelector(".tf-log-btn") as HTMLButtonElement,
    );
    expect(onOpenMemberTab).toHaveBeenCalledWith(501, tuiSlot.node);
    tuiView.unmount();

    const fileLinks: SessionFileLinks = {
      projectId: 1,
      sessionId: 502,
      workspacePath: "/repo",
      homePath: "/Users/dev",
      openFilePath: (p) => onOpenFilePath(p, 502),
    };
    const settledSlot = makeSlot({
      phase: "settled",
      sessionId: 502,
      node: makeNode({ nodeId: "n-wire", status: "succeeded", sessionId: 502 }),
      parsedGateResult: {
        artifacts: [
          {
            kind: "file",
            label: "文件B",
            target: "src/b.ts",
            raw: "file:src/b.ts",
          },
        ],
        findings: [],
        actionRequired: null,
      },
    });
    const { container, rerender } = renderMemberCard({
      slot: settledSlot,
      isExpanded: true,
      sessionFileLinks: fileLinks,
      onOpenFilePath,
      onOpenMemberTab,
      traceState: {
        entries: [
          {
            id: "a1",
            kind: "assistant_message",
            item: { type: "assistant_message", text: "参考 `src/fold.ts`" },
          },
        ],
        isLoading: false,
        errorMessage: null,
        loaded: true,
      },
    });
    await user.click(
      container.querySelector(".tf-fold-bar") as HTMLButtonElement,
    );
    await user.click(
      await screen.findByRole("button", { name: /src\/fold\.ts/ }),
    );
    expect(onOpenFilePath).toHaveBeenCalledWith("src/fold.ts", 502);
    await user.click(
      container.querySelector(
        ".tf-folded-body .tf-log-btn",
      ) as HTMLButtonElement,
    );
    expect(onOpenMemberTab).toHaveBeenCalledWith(502, settledSlot.node);
    await user.click(screen.getByRole("button", { name: /文件B/ }));
    expect(onOpenFilePath).toHaveBeenCalledWith("src/b.ts", 502);

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabMemberCard
          projectId={1}
          slot={settledSlot}
          isExpanded
          traceState={{
            entries: [],
            isLoading: false,
            errorMessage: "err",
            loaded: false,
          }}
        />
      </I18nProvider>,
    );
    await user.click(screen.getByRole("button", { name: "重试" }));
  });

  it("settled 保持 article 根元素并按序渲染分隔线 → 折叠轨迹 → 结论卡，同时门控 Tab 与状态类", () => {
    const slot = makeSlot({
      phase: "settled",
      isLatestAttempt: false,
      sessionId: 0,
      node: makeNode({ nodeId: "n-settled", status: "running", sessionId: 0 }),
      summary: "已完成重构",
    });
    const { container, rerender } = renderMemberCard({
      slot,
      isActiveMember: true,
      isJustSettled: true,
      isExpanded: true,
      traceState: {
        entries: [],
        isLoading: false,
        errorMessage: null,
        loaded: true,
      },
    });

    const article = container.querySelector(
      "article.tf-row.tf-row--agent.tf-row--stage-settled",
    );
    expect(article).not.toBeNull();
    expect(article).not.toHaveClass("tf-row--gate");
    expect(article).toHaveClass(
      "tf-row--active-member",
      "tf-row--just-settled",
    );
    expect(article?.querySelector(".tf-engine-row")).toBeNull();
    const childClasses = [...(article?.children ?? [])].map(
      (el) => el.className,
    );
    expect(childClasses[0]).toContain("tf-stage-divider");
    expect(childClasses[1]).toContain("tf-settled-trace");
    expect(childClasses[2]).toContain("tf-conclusion-card");
    expect(article?.querySelector(".tf-stage-divider")).toHaveTextContent(
      "已完成",
    );
    for (const sel of [
      ".tf-settled-trace .tf-fold-bar",
      ".tf-settled-trace .tf-folded-body",
    ])
      expect(article?.querySelector(sel)).not.toBeNull();
    expect(
      article?.querySelector(".tf-conclusion-card__head button"),
    ).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabMemberCard
          projectId={1}
          slot={makeSlot({
            phase: "gate",
            sessionId: 502,
            node: makeNode({
              nodeId: "n-gate",
              status: "waiting_approval",
              sessionId: 502,
            }),
          })}
          isActiveMember={false}
          isJustSettled={false}
        />
      </I18nProvider>,
    );
    const gateArticle = container.querySelector(
      "article.tf-row.tf-row--agent.tf-row--stage-settled.tf-row--gate",
    );
    expect(gateArticle).not.toBeNull();
    expect(gateArticle).not.toHaveClass("tf-row--active-member");
    expect(gateArticle).not.toHaveClass("tf-row--just-settled");
    for (const sel of [
      ".tf-stage-divider--gate",
      ".tf-conclusion-card--gate",
      ".tf-conclusion-card__head button",
    ])
      expect(gateArticle?.querySelector(sel)).not.toBeNull();
  });
});
