import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkflowRunNodeRecord } from "../../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import type { Locale } from "../../../../shared/i18n/i18n-constants";
import type { MessageStreamState } from "../../message-stream/message-stream-types";
import type { SessionFileLinks } from "../../message-stream/session-file-links";
import { createInitialState } from "../../message-stream/message-stream-reducer";
import {
  TeamCollabEngineRow,
  type TeamCollabEngineRowProps,
} from "./team-collab-engine-row";
import {
  TeamCollabMemberCard,
  type TeamCollabMemberCardProps,
} from "./team-collab-member-card";
import {
  TeamCollabSteerRow,
  type TeamCollabSteerRowProps,
} from "./team-collab-steer-row";
import type {
  TeamCollabEngineHandoffItem,
  TeamCollabMemberSlotItem,
  TeamCollabUserSteerItem,
} from "./team-collab-types";

const useAgentMessageStreamMock = vi.fn();
const openUrlMock = vi.fn();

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
    name: "架构设计",
    nodeType: "agent",
    status: "running",
    attempt: 1,
    reworkCount: 0,
    maxReworks: 1,
    rejectToNodeId: null,
    requireConfirmAfter: false,
    reportMode: "comment",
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

function renderCard(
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

function renderEngineRow(
  props: TeamCollabEngineRowProps,
  locale: Locale = "zh",
) {
  return render(
    <I18nProvider fixedLocale={locale}>
      <TeamCollabEngineRow {...props} />
    </I18nProvider>,
  );
}

function renderSteerRow(props: TeamCollabSteerRowProps, locale: Locale = "zh") {
  return render(
    <I18nProvider fixedLocale={locale}>
      <TeamCollabSteerRow {...props} />
    </I18nProvider>,
  );
}

beforeEach(() => {
  useAgentMessageStreamMock.mockReset();
  openUrlMock.mockReset();
  openUrlMock.mockResolvedValue(undefined);
  useAgentMessageStreamMock.mockReturnValue({
    state: makeStreamState(),
    dispatch: vi.fn(),
  });
});

describe("TeamCollabMemberCard", () => {
  it("streaming JSON 节点单路挂载 readOnly: false 流、渲染步骤与草稿、同步 turnStatus 并在 interactive 时提供完成阶段按钮", async () => {
    const user = userEvent.setup();
    const onRunningTurnChange = vi.fn();
    const onCompleteInteractiveNode = vi.fn();
    const onOpenMemberTab = vi.fn();

    useAgentMessageStreamMock.mockReturnValue({
      state: makeStreamState({
        turnStatus: "running",
        entries: [
          {
            id: "u1",
            kind: "user_message",
            item: { type: "user_message", text: "补充单元测试" },
          },
          {
            id: "r1",
            kind: "reasoning",
            item: {
              type: "reasoning",
              text: "检查边界条件",
              durationMs: 420,
            },
          },
          {
            id: "t1",
            kind: "tool_call",
            item: {
              type: "tool_call",
              callId: "c1",
              name: "read_file",
              status: "running",
              detail: { type: "read", path: "src/app.ts" },
            },
          },
          {
            id: "a1",
            kind: "assistant_message",
            item: {
              type: "assistant_message",
              text: "正在分析 `src/app.ts` 中的边界条件。",
            },
          },
        ],
      }),
      dispatch: vi.fn(),
    });

    const node = makeNode({
      nodeId: "n-inter",
      name: "方案澄清",
      nodeType: "interactive",
      status: "running",
      sessionId: 501,
    });
    const slot = makeSlot({
      node,
      phase: "streaming",
      memberName: "架构师",
      abbr: "AR",
      avatarColor: "#0f766e",
      displayMode: "json",
    });

    const dateNowSpy = vi.spyOn(Date, "now").mockReturnValue(1_700_000_012_000);
    try {
      const { container, rerender } = renderCard({
        slot,
        onRunningTurnChange,
        onCompleteInteractiveNode,
        onOpenMemberTab,
      });

      expect(useAgentMessageStreamMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 501,
        readOnly: false,
      });
      const row = container.querySelector("article.tf-row");
      expect(row).not.toHaveClass("tf-row--active-member");
      expect(row).not.toHaveClass("tf-row--just-settled");
      expect(onRunningTurnChange).toHaveBeenCalledWith("n-inter", true);
      expect(container.querySelector(".tf-avatar__dot--live")).not.toBeNull();
      expect(container.querySelector(".tf-live-pill")).toHaveTextContent(
        "正在输出 · 12s",
      );
      expect(screen.getByText("架构师")).toBeInTheDocument();
      expect(screen.getByText("方案澄清")).toBeInTheDocument();
      expect(container.querySelector(".tf-live-trace")).not.toBeNull();
      expect(container.querySelector(".tf-step--steer")).toHaveTextContent(
        "补充单元测试",
      );
      expect(container.querySelector(".tf-step--thinking")).toHaveTextContent(
        "检查边界条件",
      );
      expect(container.querySelector(".tf-step--tool")).toHaveTextContent(
        "read_file: src/app.ts",
      );
      expect(container.querySelector(".tf-stream-draft")).toHaveTextContent(
        "正在分析 src/app.ts 中的边界条件。",
      );
      expect(container.querySelector(".tf-cursor")).not.toBeNull();

      await user.click(screen.getByRole("button", { name: "完成本阶段" }));
      expect(onCompleteInteractiveNode).toHaveBeenCalledWith(node);

      await user.click(screen.getByRole("button", { name: "在 Tab 打开会话" }));
      expect(onOpenMemberTab).toHaveBeenCalledWith(501, node);

      // 切换为 idle turnStatus 同步通知 false，且 memberName === node.name 时不重复显示阶段徽章
      useAgentMessageStreamMock.mockReturnValue({
        state: makeStreamState({ turnStatus: "idle" }),
        dispatch: vi.fn(),
      });
      const sameNameNode = makeNode({
        nodeId: "n-agent",
        name: "开发者",
        nodeType: "agent",
        status: "running",
        memberNameSnapshot: "开发者",
        sessionId: 501,
        startedAt: null,
      });
      rerender(
        <I18nProvider fixedLocale="zh">
          <TeamCollabMemberCard
            isActiveMember
            projectId={1}
            slot={makeSlot({
              node: sameNameNode,
              memberName: "开发者",
              phase: "streaming",
            })}
            onRunningTurnChange={onRunningTurnChange}
          />
        </I18nProvider>,
      );
      expect(container.querySelector("article.tf-row")).toHaveClass(
        "tf-row--active-member",
      );
      expect(container.querySelector("article.tf-row")).not.toHaveClass(
        "tf-row--just-settled",
      );
      expect(container.querySelector(".tf-live-pill")).toHaveTextContent(
        "正在输出 · 0s",
      );
      expect(onRunningTurnChange).toHaveBeenCalledWith("n-agent", false);
      expect(screen.queryByRole("button", { name: "完成本阶段" })).toBeNull();
      expect(screen.getAllByText("开发者")).toHaveLength(1);
    } finally {
      dateNowSpy.mockRestore();
    }
  });

  it("streaming 降级分支：script、tui、null sessionId 与负合成 sessionId 均不挂载 JSON 流且按条件展示 Tab 按钮", async () => {
    const user = userEvent.setup();
    const onOpenMemberTab = vi.fn();

    // 1. script 节点
    const scriptNode = makeNode({
      nodeId: "n-script",
      name: "脚本检查",
      nodeType: "script",
      status: "running",
      sessionId: null,
      startedAt: null,
    });
    const { rerender } = renderCard({
      slot: makeSlot({
        node: scriptNode,
        phase: "streaming",
        displayMode: null,
      }),
      onOpenMemberTab,
    });
    expect(useAgentMessageStreamMock).not.toHaveBeenCalled();
    expect(screen.getByText(/脚本执行中 · 已耗时 0s/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "在 Tab 打开会话" }),
    ).toBeNull();

    // 2. tui + sessionId > 0
    const tuiNode = makeNode({
      nodeId: "n-tui",
      name: "终端成员",
      nodeType: "agent",
      status: "running",
      sessionId: 601,
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabMemberCard
          projectId={1}
          slot={makeSlot({
            node: tuiNode,
            phase: "streaming",
            displayMode: "tui",
            sessionId: 601,
          })}
          onOpenMemberTab={onOpenMemberTab}
        />
      </I18nProvider>,
    );
    expect(useAgentMessageStreamMock).not.toHaveBeenCalled();
    expect(screen.getByText(/TUI/)).toBeInTheDocument();
    const openBtns = screen.getAllByRole("button", { name: "在 Tab 打开会话" });
    await user.click(openBtns[openBtns.length - 1]);
    expect(onOpenMemberTab).toHaveBeenCalledWith(601, tuiNode);

    // 3. displayMode === "json" 但 sessionId === null
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabMemberCard
          projectId={1}
          slot={makeSlot({
            node: makeNode({ sessionId: null }),
            phase: "streaming",
            displayMode: "json",
            sessionId: null,
          })}
        />
      </I18nProvider>,
    );
    expect(useAgentMessageStreamMock).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: "在 Tab 打开会话" }),
    ).toBeNull();

    // 4. displayMode === "json" 但 sessionId <= 0（合成卡零 IPC 守卫）
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabMemberCard
          projectId={1}
          slot={makeSlot({
            node: makeNode({ sessionId: -30 }),
            phase: "streaming",
            displayMode: "json",
            sessionId: -30,
          })}
        />
      </I18nProvider>,
    );
    expect(useAgentMessageStreamMock).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: "在 Tab 打开会话" }),
    ).toBeNull();
  });

  it("settled 态自动折叠条、展开加载/错误重试/空态/步骤、结论、产物快捷卡与查看工作区变更门控", async () => {
    const user = userEvent.setup();
    const onToggleFold = vi.fn();
    const onRetryFoldTrace = vi.fn();
    const onOpenFilePath = vi.fn();
    const onOpenDiffPath = vi.fn();
    const onOpenChangesDrawer = vi.fn();

    const sessionFileLinks: SessionFileLinks = {
      projectId: 1,
      sessionId: 502,
      workspacePath: "/repo",
      homePath: "/Users/dev",
      openFilePath: (p) => onOpenFilePath(p, 502),
    };

    const doneNode = makeNode({
      nodeId: "n-done",
      name: "编码实现",
      nodeType: "agent",
      status: "succeeded",
      sessionId: 502,
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_045_000,
      summary: "已完成 `src/main.ts` 修改。",
    });
    const slot = makeSlot({
      node: doneNode,
      phase: "settled",
      sessionId: 502,
      summary: doneNode.summary,
      parsedGateResult: {
        artifacts: [
          {
            kind: "file",
            target: "src/main.ts",
            label: "main.ts",
            raw: "src/main.ts",
          },
          {
            kind: "diff",
            target: "src/diff.ts",
            label: "diff.ts",
            raw: "diff:src/diff.ts",
          },
          {
            kind: "pr",
            target: "https://github.com/o/r/pull/45",
            label: "PR #45",
            raw: "https://github.com/o/r/pull/45",
          },
        ],
        findings: [
          {
            severity: "warn",
            title: "存在潜在竞态",
            evidence: "use-team-collab-fold-trace.ts:134",
          },
          {
            severity: "error",
            title: "存在未捕获异常",
            evidence: null,
          },
          {
            severity: "info",
            title: "已自动格式化",
            evidence: null,
          },
        ],
        actionRequired: "请确认迁移脚本顺序",
      },
      embeddedSteers: [
        {
          id: "steer-1",
          message: "注意空指针",
          deliveredAt: 1_700_000_010_000,
          deliveryMode: "steered",
        },
      ],
    });

    const { container, rerender } = renderCard({
      slot,
      isJustSettled: true,
      sessionFileLinks,
      onToggleFold,
      onRetryFoldTrace,
      onOpenFilePath,
      onOpenDiffPath,
      onOpenChangesDrawer,
    });

    const row = container.querySelector("article.tf-row");
    expect(row).toHaveClass("tf-row--just-settled");
    expect(container.querySelector(".tf-avatar__dot--done")).not.toBeNull();
    const foldBar = container.querySelector<HTMLButtonElement>(".tf-fold-bar");
    expect(foldBar).not.toBeNull();
    expect(foldBar).toHaveAttribute("aria-expanded", "false");
    expect(foldBar).toHaveTextContent("已完成 · 已处理 45s · 1 步");

    await user.click(foldBar!);
    expect(onToggleFold).toHaveBeenCalledWith(slot);

    expect(screen.getByText("请确认迁移脚本顺序")).toBeInTheDocument();
    expect(screen.getByText(/存在潜在竞态/)).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "打开文件 src/main.ts" }),
    );
    expect(onOpenFilePath).toHaveBeenCalledWith("src/main.ts", 502);

    await user.click(screen.getByRole("button", { name: "main.ts" }));
    expect(onOpenFilePath).toHaveBeenCalledWith("src/main.ts", 502);

    await user.click(screen.getByRole("button", { name: /diff\.ts/ }));
    expect(onOpenDiffPath).toHaveBeenCalledWith("src/diff.ts", 502);

    await user.click(screen.getByRole("button", { name: /PR #45/ }));
    expect(openUrlMock).toHaveBeenCalledWith("https://github.com/o/r/pull/45");

    await user.click(screen.getByRole("button", { name: "查看工作区变更" }));
    expect(onOpenChangesDrawer).toHaveBeenCalledTimes(1);

    // 展开状态 1：loading
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabMemberCard
          projectId={1}
          slot={slot}
          isExpanded
          traceState={{
            entries: [],
            isLoading: true,
            errorMessage: null,
            loaded: false,
          }}
          onToggleFold={onToggleFold}
          onRetryFoldTrace={onRetryFoldTrace}
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".tf-folded-body")).toHaveTextContent(
      /加载/,
    );

    // 展开状态 2：error + retry
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabMemberCard
          projectId={1}
          slot={slot}
          isExpanded
          traceState={{
            entries: [],
            isLoading: false,
            errorMessage: "timeline read failed",
            loaded: false,
          }}
          onToggleFold={onToggleFold}
          onRetryFoldTrace={onRetryFoldTrace}
        />
      </I18nProvider>,
    );
    expect(screen.getByText(/timeline read failed/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetryFoldTrace).toHaveBeenCalledWith(slot);

    // 展开状态 4：已加载且有步骤（独立挂载英文 locale 以验证时间格式化）
    const { container: enStepContainer, unmount: unmountEnStep } = renderCard(
      {
        slot,
        isExpanded: true,
        traceState: {
          entries: [
            {
              id: "t-done",
              kind: "tool_call",
              item: {
                type: "tool_call",
                callId: "c2",
                name: "edit_file",
                status: "completed",
                detail: { type: "edit", path: "src/main.ts" },
              },
            },
          ],
          isLoading: false,
          errorMessage: null,
          loaded: true,
        },
      },
      "en",
    );
    expect(enStepContainer.querySelector(".tf-step--steer")).toHaveTextContent(
      "注意空指针",
    );
    expect(enStepContainer.querySelector(".tf-step--tool")).toHaveTextContent(
      "edit_file: src/main.ts",
    );
    unmountEnStep();

    // interactive 但 !isLatestAttempt 隐藏「完成本阶段」；interactive + settled + sessionId>0 显示「查看工作区变更」；approval + settled + sessionId>0 与 timeMs=0 均正确隔离
    const { container: settledInterC, unmount: unmountInter } = renderCard({
      slot: makeSlot({
        node: makeNode({
          nodeType: "interactive",
          status: "running",
          sessionId: 502,
          startedAt: 0,
          finishedAt: 0,
        }),
        phase: "streaming",
        isLatestAttempt: false,
      }),
    });
    expect(
      within(settledInterC).queryByRole("button", { name: "完成本阶段" }),
    ).toBeNull();
    unmountInter();

    const { container: doneInterC, unmount: unmountDoneInter } = renderCard({
      slot: makeSlot({
        node: makeNode({
          nodeType: "interactive",
          status: "succeeded",
          sessionId: 502,
          startedAt: 0,
          finishedAt: 0,
        }),
        phase: "settled",
        sessionId: 502,
        startedAt: 0,
        finishedAt: 0,
      }),
    });
    expect(doneInterC.querySelector(".tf-time")).toBeNull();
    expect(doneInterC.querySelector(".tf-fold-bar")).toHaveTextContent(
      "已完成 · 已处理 —",
    );
    expect(
      within(doneInterC).getByRole("button", { name: "查看工作区变更" }),
    ).toBeInTheDocument();
    unmountDoneInter();

    const { container: approvalC, unmount: unmountApproval } = renderCard({
      slot: makeSlot({
        node: makeNode({
          nodeType: "approval",
          status: "succeeded",
          sessionId: 502,
        }),
        phase: "settled",
        sessionId: 502,
      }),
    });
    expect(
      within(approvalC).queryByRole("button", { name: "查看工作区变更" }),
    ).toBeNull();
    unmountApproval();

    // 展开状态 3：loaded empty（无 embeddedSteers，带 artifacts 但无 sessionId 时不显示查看工作区变更）
    const emptySlot = makeSlot({
      node: makeNode({
        nodeType: "script",
        status: "succeeded",
        sessionId: null,
      }),
      phase: "settled",
      sessionId: null,
      embeddedSteers: [],
      parsedGateResult: {
        artifacts: [
          {
            kind: "file",
            target: "dist/out.log",
            label: "out.log",
            raw: "dist/out.log",
          },
        ],
        findings: [],
        actionRequired: null,
      },
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabMemberCard
          projectId={1}
          slot={emptySlot}
          isExpanded
          traceState={{
            entries: [],
            isLoading: false,
            errorMessage: null,
            loaded: true,
          }}
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".tf-folded-body")).toHaveTextContent(
      "无详细步骤记录",
    );
    expect(screen.queryByRole("button", { name: "查看工作区变更" })).toBeNull();
  });

  it("gate 对称门禁：waiting_approval 与 failed 均显示红点与三动作条；非最新 attempt 与 pendingNodeId 门控隔离生效", async () => {
    const user = userEvent.setup();
    const onApproveGate = vi.fn();
    const onRejectToUpstream = vi.fn();
    const onRerunNode = vi.fn();
    const onOpenMemberTab = vi.fn();

    const waitNode = makeNode({
      nodeId: "n-wait",
      name: "人工审批",
      nodeType: "approval",
      status: "waiting_approval",
      waitingReason: "approval_gate",
      gateReason: "请确认灰度发布",
      sessionId: null,
    });
    const { container, rerender } = renderCard({
      slot: makeSlot({
        node: waitNode,
        phase: "gate",
        sessionId: null,
        waitingReason: "approval_gate",
        gateReason: "请确认灰度发布",
      }),
      onApproveGate,
      onRejectToUpstream,
      onRerunNode,
      onOpenMemberTab,
    });

    expect(container.querySelector(".tf-avatar__dot--gate")).not.toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(
      "等待人工审批门禁 · 请确认灰度发布",
    );
    expect(
      screen.queryByRole("button", { name: /在 Tab 打开会话/ }),
    ).toBeNull();

    await user.click(screen.getByRole("button", { name: "批准继续" }));
    expect(onApproveGate).toHaveBeenCalledWith(waitNode);
    await user.click(screen.getByRole("button", { name: "退回上游…" }));
    expect(onRejectToUpstream).toHaveBeenCalledWith(waitNode);
    await user.click(screen.getByRole("button", { name: "补充重跑…" }));
    expect(onRerunNode).toHaveBeenCalledWith(waitNode);

    // failed 对称渲染 + sessionId > 0 展示「在 Tab 打开会话 →」 + pendingNodeId 禁用
    const failNode = makeNode({
      nodeId: "n-fail",
      name: "单测校验",
      nodeType: "agent",
      status: "failed",
      waitingReason: "agent_fail",
      sessionId: 505,
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabMemberCard
          projectId={1}
          slot={makeSlot({
            node: failNode,
            phase: "gate",
            sessionId: 505,
            waitingReason: "agent_fail",
            isLatestAttempt: true,
          })}
          pendingNodeId="n-fail"
          onApproveGate={onApproveGate}
          onRejectToUpstream={onRejectToUpstream}
          onRerunNode={onRerunNode}
          onOpenMemberTab={onOpenMemberTab}
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".tf-avatar__dot--gate")).not.toBeNull();
    expect(screen.getByRole("button", { name: "批准继续" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "退回上游…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "补充重跑…" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "在 Tab 打开会话 →" }));
    expect(onOpenMemberTab).toHaveBeenCalledWith(505, failNode);

    // custom waitingReason 原样回退且无 sessionId 时隐藏在 Tab 打开按钮
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabMemberCard
          projectId={1}
          slot={makeSlot({
            node: failNode,
            phase: "gate",
            sessionId: null,
            waitingReason: "custom_wait_reason",
            isLatestAttempt: true,
          })}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("status")).toHaveTextContent("custom_wait_reason");
    expect(
      screen.queryByRole("button", { name: "在 Tab 打开会话 →" }),
    ).toBeNull();

    // isLatestAttempt: false 不显示门禁条
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabMemberCard
          projectId={1}
          slot={makeSlot({
            node: failNode,
            phase: "settled",
            sessionId: 505,
            isLatestAttempt: false,
          })}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("button", { name: "批准继续" })).toBeNull();
  });
});

describe("TeamCollabEngineRow & TeamCollabSteerRow", () => {
  it("渲染 1 行引擎交接分隔条（node_skipped / rework / gate_decided）", () => {
    const items: TeamCollabEngineHandoffItem[] = [
      {
        kind: "engine_handoff",
        id: "h1",
        eventType: "node_skipped",
        nodeId: "n1",
        attempt: 1,
        timestamp: 1_700_000_000_000,
        nodeName: "脚本校验",
        targetNodeId: null,
        targetNodeName: null,
        action: null,
        reason: "disabled_in_template",
        trigger: null,
      },
      {
        kind: "engine_handoff",
        id: "h2",
        eventType: "rework",
        nodeId: "n2",
        attempt: 1,
        timestamp: 1_700_000_005_000,
        nodeName: "审校",
        targetNodeId: "n1",
        targetNodeName: "编码",
        action: null,
        reason: "补齐单测",
        trigger: "agent",
      },
      {
        kind: "engine_handoff",
        id: "h3",
        eventType: "gate_decided",
        nodeId: "n0",
        attempt: 1,
        timestamp: 1_700_000_010_000,
        nodeName: "审批",
        targetNodeId: null,
        targetNodeName: null,
        action: "approve",
        reason: null,
        trigger: null,
      },
    ];

    const { container, rerender } = renderEngineRow({ item: items[0] });
    expect(container.querySelector(".tf-engine-row")).toHaveTextContent(
      /脚本校验.*模板中已禁用/,
    );

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabEngineRow item={items[1]} />
      </I18nProvider>,
    );
    expect(container.querySelector(".tf-engine-row")).toHaveTextContent(
      /审校.*编码.*补齐单测/,
    );

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabEngineRow item={items[2]} />
      </I18nProvider>,
    );
    expect(container.querySelector(".tf-engine-row")).toHaveTextContent(
      /审批.*批准继续/,
    );

    // rerun / reject_to / fallback action & missing names / timestamp=0 / en locale
    const extraHandoffs: TeamCollabEngineHandoffItem[] = [
      { ...items[2], id: "h4", action: "rerun" },
      {
        ...items[2],
        id: "h5",
        action: "reject_to",
        targetNodeId: null,
        targetNodeName: null,
      },
      {
        ...items[2],
        id: "h6",
        nodeId: null,
        nodeName: null,
        action: null,
        timestamp: 0,
      },
      {
        ...items[1],
        id: "h7",
        nodeId: null,
        nodeName: null,
        targetNodeId: null,
        targetNodeName: null,
      },
      { ...items[0], id: "h8", nodeId: null, nodeName: null },
    ];
    for (const h of extraHandoffs) {
      const { container: hContainer, unmount: unmountH } = renderEngineRow(
        { item: h },
        "en",
      );
      expect(hContainer.querySelector(".tf-engine-row")).not.toBeNull();
      unmountH();
    }
  });

  it("渲染用户插话行与 delivering / delivered / failed 三态回执", () => {
    const base: TeamCollabUserSteerItem = {
      kind: "user_steer",
      id: "s1",
      nodeId: "n1",
      attempt: 1,
      message: "请优先补齐边界单测",
      targetMemberName: "开发者",
      timestamp: 1_700_000_000_000,
      receiptStatus: "delivering",
    };
    const { container, rerender } = renderSteerRow({ item: base });
    const row = container.querySelector("article.tf-row--user") as HTMLElement;
    expect(within(row).getByText("请优先补齐边界单测")).toBeInTheDocument();
    expect(row).toHaveTextContent("插话给 开发者");
    expect(
      container.querySelector(".tf-receipt--delivering"),
    ).toHaveTextContent("正在送达 开发者…");

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabSteerRow
          item={{
            ...base,
            receiptStatus: "delivered",
            deliveryMode: "steered",
          }}
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".tf-receipt--delivered")).toHaveTextContent(
      "✓ 开发者 已读取",
    );

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabSteerRow
          item={{
            ...base,
            receiptStatus: "failed",
            errorMessage: "turn is no longer steerable",
          }}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "turn is no longer steerable",
    );

    const { container: enContainer, unmount: unmountEn } = renderSteerRow(
      {
        item: {
          ...base,
          timestamp: 0,
          targetMemberName: "",
          receiptStatus: "failed",
          errorMessage: "",
        },
      },
      "en",
    );
    expect(enContainer.querySelector(".tf-steer-tag")).toBeNull();
    expect(enContainer.querySelector(".tf-time")).toHaveTextContent("Just now");
    expect(within(enContainer).getByRole("alert")).toHaveTextContent(
      "Failed to send steer",
    );
    unmountEn();

    const { container: enTimeContainer, unmount: unmountEnTime } =
      renderSteerRow({ item: base }, "en");
    expect(enTimeContainer.querySelector(".tf-time")).not.toHaveTextContent(
      "Just now",
    );
    unmountEnTime();
  });
});
