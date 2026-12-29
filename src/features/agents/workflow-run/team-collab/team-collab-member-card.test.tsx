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
import type {
  TeamCollabEngineHandoffItem,
  TeamCollabMemberSlotItem,
} from "./team-collab-types";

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
  statProjectWorktreeFiles: vi.fn(
    async ({ filePaths }: { filePaths: string[] }) => ({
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
  it("streaming JSON 节点单路挂载 readOnly: false 流、顺序平铺 User↔Agent 卡片、不渲染思考/工具/计时/完成阶段按钮并上报 liveActivity", async () => {
    const user = userEvent.setup();
    const onLiveActivityChange = vi.fn();
    const onOpenMemberTab = vi.fn();

    useAgentMessageStreamMock.mockReturnValue({
      state: makeStreamState({
        turnStatus: "running",
        entries: [
          {
            id: "u1",
            kind: "user_message",
            item: {
              type: "user_message",
              text: "Issue #580: 重构协作流\n\nDescription:\n改为顺序对话卡片\n\nWorkflow step instruction:\n内部指令",
            },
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
          {
            id: "e1",
            kind: "error",
            item: {
              type: "error",
              message: "工具调用告警",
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
      isFirstConversationSlot: true,
      memberName: "架构师",
      abbr: "AR",
      avatarColor: "#0f766e",
      displayMode: "json",
    });

    const { container, rerender } = renderCard({
      slot,
      onLiveActivityChange,
      onOpenMemberTab,
    });

    expect(useAgentMessageStreamMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 501,
      readOnly: false,
    });
    const slotSection = container.querySelector("section.tf-live-slot");
    expect(slotSection).not.toBeNull();
    expect(slotSection).not.toHaveClass("tf-row--active-member");
    expect(slotSection).toHaveClass("tf-row--streaming");
    expect(onLiveActivityChange).toHaveBeenCalledWith("n-inter", {
      isTurnRunning: true,
      summary: "read_file: src/app.ts",
    });

    // 首张卡为用户卡且剥离 Workflow step instruction，不平铺思考/工具行与虚线草稿框
    const rows = container.querySelectorAll("article.tf-row");
    expect(rows[0]).toHaveClass("tf-row--user");
    expect(rows[0]).toHaveTextContent("Issue #580: 重构协作流");
    expect(rows[0]).not.toHaveTextContent("内部指令");
    expect(rows[1]).toHaveClass("tf-row--agent");
    expect(rows[1]).toHaveTextContent("正在分析 src/app.ts 中的边界条件。");
    expect(rows[2]).toHaveClass("tf-row--agent");
    expect(within(rows[2] as HTMLElement).getByRole("alert")).toHaveTextContent(
      "工具调用告警",
    );
    expect(container.querySelector(".tf-live-pill")).toBeNull();
    expect(container.querySelectorAll(".tf-live-status")).toHaveLength(1);
    expect(rows[1]?.querySelector(".tf-live-status")).toBeNull();
    expect(rows[2]?.querySelector(".tf-live-status")).toHaveTextContent(
      "read_file: src/app.ts",
    );
    expect(container.querySelector(".tf-feed-notice")).toBeNull();
    expect(container.querySelector(".tf-stream-draft")).toBeNull();
    expect(container.querySelector(".tf-steps")).toBeNull();
    expect(screen.queryByText("检查边界条件")).toBeNull();
    expect(screen.queryByRole("button", { name: "完成本阶段" })).toBeNull();
    expect(screen.getAllByText("架构师").length).toBeGreaterThan(0);
    expect(screen.getAllByText("方案澄清").length).toBeGreaterThan(0);

    const tabBtns = screen.getAllByRole("button", { name: "在 Tab 打开会话" });
    await user.click(tabBtns[0]);
    expect(onOpenMemberTab).toHaveBeenCalledWith(501, node);

    // 切换为 idle + 空 entries：展示接收占位，不重复显示同名的阶段徽章，isActiveMember 高亮生效
    useAgentMessageStreamMock.mockReturnValue({
      state: makeStreamState({ turnStatus: "idle", entries: [] }),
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
            startedAt: null,
          })}
          onLiveActivityChange={onLiveActivityChange}
          onOpenMemberTab={onOpenMemberTab}
        />
      </I18nProvider>,
    );
    expect(container.querySelector("section.tf-live-slot")).toHaveClass(
      "tf-row--active-member",
    );
    expect(onLiveActivityChange).toHaveBeenCalledWith("n-agent", {
      isTurnRunning: false,
      summary: null,
    });
    expect(screen.getByText("流式接收 JSON 事件中…")).toBeInTheDocument();
    const idleLiveStatus = container.querySelector(
      '.tf-live-status[role="status"]',
    );
    expect(idleLiveStatus).not.toBeNull();
    expect(
      idleLiveStatus?.querySelector("p.tf-live-status__text"),
    ).toHaveTextContent("流式接收 JSON 事件中…");
    expect(idleLiveStatus?.querySelector("svg")).toBeNull();
    expect(container.querySelector(".tf-feed-notice")).toBeNull();
    expect(screen.getAllByText("开发者")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "在 Tab 打开会话" }));
    expect(onOpenMemberTab).toHaveBeenCalledWith(501, sameNameNode);

    // 空 turns 但存在 liveStatus 时，占位行显示 liveStatus
    useAgentMessageStreamMock.mockReturnValue({
      state: makeStreamState({
        turnStatus: "running",
        entries: [
          {
            id: "r-only",
            kind: "reasoning",
            item: { type: "reasoning", text: "分析仓库结构" },
          },
        ],
      }),
      dispatch: vi.fn(),
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabMemberCard
          projectId={1}
          slot={makeSlot({
            node: sameNameNode,
            memberName: "开发者",
            phase: "streaming",
            startedAt: 1_700_000_000_000,
          })}
          onLiveActivityChange={onLiveActivityChange}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("分析仓库结构")).toBeInTheDocument();
    const reasoningLiveStatus = container.querySelector(
      '.tf-live-status[role="status"]',
    );
    expect(reasoningLiveStatus).not.toBeNull();
    expect(
      reasoningLiveStatus?.querySelector("p.tf-live-status__text"),
    ).toHaveTextContent("分析仓库结构");
    expect(reasoningLiveStatus?.querySelector("svg")).toBeNull();
    expect(container.querySelector(".tf-feed-notice")).toBeNull();
    expect(container.querySelector(".tf-time")).not.toBeNull();

    // 已有 assistant_message 且 liveStatus 为 null 时不渲染 .tf-live-status
    useAgentMessageStreamMock.mockReturnValue({
      state: makeStreamState({
        turnStatus: "running",
        entries: [
          {
            id: "a-only",
            kind: "assistant_message",
            item: { type: "assistant_message", text: "正在输出回复" },
          },
        ],
      }),
      dispatch: vi.fn(),
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabMemberCard
          projectId={1}
          slot={makeSlot({
            node: sameNameNode,
            memberName: "开发者",
            phase: "streaming",
            startedAt: 1_700_000_000_000,
          })}
          onLiveActivityChange={onLiveActivityChange}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("正在输出回复")).toBeInTheDocument();
    expect(container.querySelector(".tf-live-status")).toBeNull();
    expect(container.querySelector(".tf-feed-notice")).toBeNull();
  });

  it("streaming 降级分支：script、tui、null sessionId 与负合成 sessionId 均不挂载 JSON 流且按条件展示 Tab 按钮", async () => {
    const user = userEvent.setup();
    const onOpenMemberTab = vi.fn();

    // 1. script 节点（无计时器数字）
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
    expect(screen.getByText("脚本执行中")).toBeInTheDocument();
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
    expect(foldBar).toHaveTextContent("已完成 · 查看对话");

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

    // 展开状态 4：已加载且有对话（独立挂载英文 locale，不平铺 tool_call）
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
            {
              id: "a-done",
              kind: "assistant_message",
              item: {
                type: "assistant_message",
                text: "Updated main entry.",
              },
            },
          ],
          isLoading: false,
          errorMessage: null,
          loaded: true,
        },
        onOpenMemberTab: vi.fn(),
      },
      "en",
    );
    expect(
      enStepContainer.querySelector(".tf-folded-body .tf-row--user"),
    ).toHaveTextContent("注意空指针");
    expect(
      enStepContainer.querySelector(".tf-folded-body .tf-row--agent"),
    ).toHaveTextContent("Updated main entry.");
    expect(
      enStepContainer.querySelector(".tf-folded-body"),
    ).not.toHaveTextContent("edit_file: src/main.ts");
    unmountEnStep();

    // settled 卡片不渲染「完成本阶段」，interactive + settled + sessionId>0 显示「查看工作区变更」；approval + settled + sessionId>0 与 timeMs=0 均正确隔离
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
      "已完成 · 查看对话",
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
      "暂无对话记录",
    );
    expect(
      screen.getByRole("button", { name: /out\.log/ }),
    ).toBeInTheDocument();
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
    expect(screen.getByRole("button", { name: "重试此节点" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "退回阶段重跑…" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "带补充说明重跑…" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "跳过失败并继续" }),
    ).toBeDisabled();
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

describe("TeamCollabEngineRow", () => {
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
});
