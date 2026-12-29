import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  WORKFLOW_PROGRESS_EVENT,
  listWorkflowRunEvents,
  steerWorkflowRunNode,
  type WorkflowProgressEvent,
  type WorkflowRunDetail,
  type WorkflowRunNodeRecord,
  type WorkflowRunRecord,
} from "../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import type { Locale } from "../../../shared/i18n/i18n-constants";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  cancelAgentTurn,
  listAgentProfileModels,
  readAgentTimeline,
} from "../agent-session-commands";
import { createInitialState } from "../message-stream/message-stream-reducer";
import {
  TeamCollabOverviewPanel,
  type TeamCollabOverviewPanelProps,
} from "./team-collab-overview-panel";

const listeners = new Map<string, (event: { payload: unknown }) => void>();
const useAgentMessageStreamMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: vi.fn((path: string) => `asset://${path}`),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, cb: (event: { payload: unknown }) => void) => {
    listeners.set(name, cb);
    return Promise.resolve(() => {
      if (listeners.get(name) === cb) listeners.delete(name);
    });
  }),
}));

vi.mock("../../../shared/commands/user-profile-commands", () => ({
  USER_PROFILE_CHANGED_EVENT: "user-profile-changed",
  getUserProfile: vi.fn().mockResolvedValue({ name: null, avatarPath: null }),
  updateUserProfile: vi.fn(),
}));

vi.mock("../../../shared/commands/workflow-run-commands", async (orig) => {
  const actual =
    await orig<
      typeof import("../../../shared/commands/workflow-run-commands")
    >();
  return {
    ...actual,
    listWorkflowRunEvents: vi.fn(),
    steerWorkflowRunNode: vi.fn(),
  };
});

vi.mock("../agent-session-commands", async (orig) => {
  const actual = await orig<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    listAgentProfileModels: vi.fn(),
    readAgentTimeline: vi.fn(),
    cancelAgentTurn: vi.fn(),
  };
});

vi.mock("../message-stream/use-agent-message-stream", () => ({
  useAgentMessageStream: (...args: unknown[]) =>
    useAgentMessageStreamMock(...args),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../shared/workspace/workspace-commands", () => ({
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

const listWorkflowRunEventsMock = vi.mocked(listWorkflowRunEvents);
const steerWorkflowRunNodeMock = vi.mocked(steerWorkflowRunNode);
const listAgentProfileModelsMock = vi.mocked(listAgentProfileModels);
const readAgentTimelineMock = vi.mocked(readAgentTimeline);
const cancelAgentTurnMock = vi.mocked(cancelAgentTurn);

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
    attempt: 1,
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
      projectId: 1,
      issueId: 40,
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
              },
              agentProfile: null,
            },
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

const ov = (p: TeamCollabOverviewPanelProps, loc: Locale = "zh") => (
  <I18nProvider fixedLocale={loc}>
    <TeamCollabOverviewPanel {...p} />
  </I18nProvider>
);
const renderOv = (p: TeamCollabOverviewPanelProps, loc: Locale = "zh") =>
  render(ov(p, loc));

const runVariant = (c: HTMLElement) =>
  c
    .querySelector(".wf-overview__header [data-slot='badge']:last-child")
    ?.getAttribute("data-variant");

beforeEach(() => {
  listeners.clear();
  listWorkflowRunEventsMock.mockReset().mockResolvedValue({ events: [] });
  steerWorkflowRunNodeMock.mockReset();
  listAgentProfileModelsMock.mockReset().mockResolvedValue({
    models: [],
    isReadOnly: false,
    capabilities: {
      modelTypeLabel: "",
      canShowModel: false,
      supportsModelSwitching: false,
      supportsReasoningEffort: false,
      supportsModes: false,
      supportsTuiResume: false,
    },
  });
  readAgentTimelineMock.mockReset().mockResolvedValue({
    items: [],
    effort: null,
    model: null,
    pendingPermissions: [],
  });
  cancelAgentTurnMock.mockReset().mockResolvedValue(undefined);
  useAgentMessageStreamMock.mockReset().mockReturnValue({
    state: {
      ...createInitialState(),
      turnStatus: "running",
      isInitialized: true,
    },
    dispatch: vi.fn(),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("TeamCollabOverviewPanel", () => {
  it("装配事件流、交接条、成员头像与活跃高亮，并增量合并 WORKFLOW_PROGRESS_EVENT", async () => {
    listWorkflowRunEventsMock.mockResolvedValue({
      events: [
        {
          seq: 1,
          runId: 12,
          issueId: 40,
          projectId: 1,
          nodeId: "n-skip",
          eventType: "node_skipped",
          attempt: 1,
          reworkCount: 0,
          payload: { skipReason: "skipped_at_launch" },
          createdAt: 1_700_000_000_000,
        },
        {
          seq: 2,
          runId: 12,
          issueId: 40,
          projectId: 1,
          nodeId: "n-agent",
          eventType: "node_started",
          attempt: 1,
          reworkCount: 0,
          payload: {},
          createdAt: 1_700_000_001_000,
        },
      ],
    });

    const detail = mkRun(
      [
        n("n-skip", 0, "构建检查", "script", "skipped", {
          skipReason: "skipped_at_launch",
          attempt: 0,
        }),
        n("n-agent", 1, "编码实施", "agent", "running", {
          teamMemberId: 71,
          memberNameSnapshot: "架构师",
          agentTypeSnapshot: "codex",
          sessionId: 501,
          startedAt: 1_700_000_001_000,
        }),
        n("n-other", 2, "复核阶段", "agent", "succeeded", {
          teamMemberId: 72,
          sessionId: 502,
          startedAt: 1_700_000_002_000,
          finishedAt: 1_700_000_003_000,
        }),
      ],
      { revision: 2, activeNodeId: "n-agent" },
    );

    const sessions = [
      makeAgentSession({
        sessionId: 501,
        projectId: 1,
        agentType: "codex",
        displayMode: "json",
        workflowRunNodeId: "run:12:node:n-agent:attempt:1",
      }),
    ];

    const { container } = renderOv({
      detail,
      sessions,
      activeMemberSessionId: 501,
    });

    expect(container).toHaveTextContent("标准交付流");
    expect(container).toHaveTextContent("核心研发小队");
    expect(container).toHaveTextContent("第 2 轮");
    expect(runVariant(container)).toBe("default");

    await waitFor(() =>
      expect(container.querySelector(".tf-engine-row")).toHaveTextContent(
        /构建检查.*启动时已跳过/,
      ),
    );
    const activeSlot = container.querySelector<HTMLElement>(
      '.team-feed [data-node-id="n-agent"]',
    );
    expect(activeSlot).toHaveClass("tf-row--active-member");
    expect(activeSlot).toHaveClass("tf-row--streaming");
    const otherSlot = container.querySelector<HTMLElement>(
      'article.tf-row[data-node-id="n-other"]',
    );
    expect(otherSlot).not.toHaveClass("tf-row--active-member");

    // 增量广播 user_steer 事件直接落入对应 JSON 对话槽位用户卡，无 .tf-receipt--delivered 与 .tf-steer-tag
    act(() => {
      const evt: WorkflowProgressEvent = {
        seq: 3,
        runId: 12,
        issueId: 40,
        projectId: 1,
        nodeId: "n-agent",
        eventType: "user_steer",
        attempt: 1,
        reworkCount: 0,
        payload: {
          message: "请优先补全边界检查",
          targetMemberName: "架构师",
          deliveryMode: "steered",
          deliveredAt: 1_700_000_005_000,
        },
        createdAt: 1_700_000_005_000,
      };
      listeners.get(WORKFLOW_PROGRESS_EVENT)?.({ payload: evt });
    });

    await waitFor(() =>
      expect(activeSlot?.querySelector(".tf-row--user")).toHaveTextContent(
        "请优先补全边界检查",
      ),
    );
    expect(container.querySelector(".tf-receipt--delivered")).toBeNull();
    expect(container.querySelector(".tf-steer-tag")).toBeNull();
  });

  it("支持完成交互阶段、对称门禁动作、产物/变更抽屉回调、pendingNodeId 禁用与英文 locale", async () => {
    const user = userEvent.setup();
    const [
      onOpenTab,
      onComplete,
      onApprove,
      onRerun,
      onReject,
      onOpenFile,
      onOpenDiff,
      onOpenChanges,
    ] = [
      vi.fn(),
      vi.fn(),
      vi.fn(),
      vi.fn(),
      vi.fn(),
      vi.fn(),
      vi.fn(),
      vi.fn(),
    ];

    const detail = mkRun(
      [
        n("n-inter", 0, "需求澄清", "interactive", "running", {
          teamMemberId: 71,
          sessionId: 501,
          startedAt: 1_700_000_000_000,
        }),
        n("n-done", 1, "编码实施", "agent", "succeeded", {
          teamMemberId: 72,
          sessionId: 502,
          startedAt: 1_700_000_000_000,
          finishedAt: 1_700_000_030_000,
          summary: "已完成 `src/a.ts`",
          gateResult: {
            artifacts: ["src/a.ts", "diff:src/b.ts"],
            findings: [],
            actionRequired: null,
          },
        }),
        n("n-wait", 2, "人工审批", "approval", "waiting_approval", {
          waitingReason: "approval_gate",
          gateReason: "请核对清单",
        }),
        n("n-fail", 3, "构建门禁", "script", "failed", {
          waitingReason: "script_nonzero_exit",
        }),
      ],
      { status: "completed", revision: 1 },
    );

    const onRetry = vi.fn();
    const onSkipFailed = vi.fn();
    const { container, rerender } = renderOv(
      {
        detail,
        pendingNodeId: "n-wait",
        onOpenMemberTab: onOpenTab,
        onCompleteInteractiveNode: onComplete,
        onApproveGate: onApprove,
        onRetryNode: onRetry,
        onSkipFailedGate: onSkipFailed,
        onRerunNode: onRerun,
        onRejectToUpstream: onReject,
        onOpenFilePath: onOpenFile,
        onOpenDiffPath: onOpenDiff,
        onOpenChangesDrawer: onOpenChanges,
      },
      "en",
    );

    expect(screen.queryByText(/Revision/)).toBeNull();
    expect(runVariant(container)).toBe("secondary");

    await user.click(screen.getByRole("button", { name: "Complete stage" }));
    expect(onComplete).toHaveBeenCalledWith(detail.nodes[0]);

    const waitCard = container.querySelector<HTMLElement>(
      'article.tf-row[data-node-id="n-wait"]',
    )!;
    const failCard = container.querySelector<HTMLElement>(
      'article.tf-row[data-node-id="n-fail"]',
    )!;
    expect(waitCard).not.toHaveClass("tf-row--active-member");
    expect(failCard).not.toHaveClass("tf-row--active-member");
    expect(
      within(waitCard).getByRole("button", { name: "Approve & continue" }),
    ).toBeDisabled();
    expect(
      within(failCard).getByRole("button", { name: "Retry this node" }),
    ).toBeEnabled();

    await user.click(
      within(failCard).getByRole("button", { name: "Retry this node" }),
    );
    expect(onRetry).toHaveBeenCalledWith(detail.nodes[3]);

    await user.click(
      within(failCard).getByRole("button", { name: "Rerun with note…" }),
    );
    expect(onRerun).toHaveBeenCalledWith(detail.nodes[3]);

    await user.click(
      within(failCard).getByRole("button", { name: "Return to stage…" }),
    );
    expect(onReject).toHaveBeenCalledWith(detail.nodes[3]);

    await user.click(
      within(failCard).getByRole("button", { name: "Skip failure & continue" }),
    );
    expect(onSkipFailed).toHaveBeenCalledWith(detail.nodes[3]);
    expect(onApprove).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("button", { name: "Open file src/a.ts" }),
    );
    expect(onOpenFile).toHaveBeenCalledWith("src/a.ts", 502);
    await user.click(screen.getByRole("button", { name: "a.ts" }));
    expect(onOpenFile).toHaveBeenCalledWith("src/a.ts", 502);
    await user.click(screen.getByRole("button", { name: "b.ts" }));
    expect(onOpenDiff).toHaveBeenCalledWith("src/b.ts", 502);
    await user.click(
      screen.getByRole("button", { name: "View workspace changes" }),
    );
    expect(onOpenChanges).toHaveBeenCalledTimes(1);

    for (const [st, variant] of [
      ["cancelled", "outline"],
      ["waiting_approval", "default"],
      ["failed", "destructive"],
    ] as const) {
      rerender(ov({ detail: mkRun(detail.nodes, { status: st }) }, "en"));
      expect(runVariant(container)).toBe(variant);
    }
  });

  it("节点离开 streaming 自动折叠并闪动、按需回读对话问答（不含工具调用），且展示空态与事件加载失败提示", async () => {
    const user = userEvent.setup();
    readAgentTimelineMock.mockResolvedValue({
      items: [
        {
          item: {
            type: "tool_call",
            callId: "c1",
            name: "read_file",
            status: "completed",
            detail: { type: "read", path: "README.md" },
          },
          logOffset: 0,
        },
        {
          item: {
            type: "assistant_message",
            text: "已核对 README.md 并完成说明。",
          },
          logOffset: 1,
        },
      ],
      effort: null,
      model: null,
      pendingPermissions: [],
    });

    const runningDetail = mkRun([
      n("n1", 0, "编码", "agent", "running", {
        teamMemberId: 71,
        sessionId: 501,
        startedAt: 1_700_000_000_000,
      }),
    ]);

    const { container, rerender } = renderOv({
      detail: runningDetail,
      sessions: [
        makeAgentSession({
          sessionId: 501,
          projectId: 1,
          displayMode: "json",
        }),
      ],
    });

    expect(
      container.querySelector('.team-feed [data-node-id="n1"]'),
    ).toHaveClass("tf-row--streaming");

    // 节点变为 succeeded -> 自动收起并触发 just-settled
    const settledDetail = mkRun([
      n("n1", 0, "编码", "agent", "succeeded", {
        teamMemberId: 71,
        sessionId: 501,
        startedAt: 1_700_000_000_000,
        finishedAt: 1_700_000_020_000,
        summary: "已完成开发",
      }),
    ]);
    rerender(ov({ detail: settledDetail }));

    const settledCard = container.querySelector<HTMLElement>(
      'article.tf-row[data-node-id="n1"]',
    )!;
    expect(settledCard).toHaveClass("tf-row--just-settled");
    const foldBar =
      settledCard.querySelector<HTMLButtonElement>(".tf-fold-bar")!;
    expect(foldBar).toHaveAttribute("aria-expanded", "false");

    await user.click(foldBar);
    await waitFor(() =>
      expect(readAgentTimelineMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 501,
      }),
    );
    await waitFor(() =>
      expect(settledCard).toHaveTextContent("已核对 README.md 并完成说明。"),
    );
    expect(settledCard).not.toHaveTextContent("read_file: README.md");

    // 新建空运行 & 加载错误提示
    listWorkflowRunEventsMock.mockRejectedValueOnce(new Error("events db err"));
    rerender(
      ov({
        detail: mkRun([], { id: 99 }),
      }),
    );
    expect(screen.getByText("暂无协作流动态")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "协作事件加载失败：events db err",
      ),
    );
  });

  it("吸顶 .tf-sticky-status 仅在 Turn 或 script 运行中展示（零定时器），并支持运行中插话与取消失败通知", async () => {
    const user = userEvent.setup();
    const setSpy = vi.spyOn(window, "setInterval");
    const onNoticeError = vi.fn();
    const onOpenMemberTab = vi.fn();

    const runningDetail = mkRun([
      n("r0", 0, "编码", "agent", "running", {
        teamMemberId: 71,
        sessionId: 501,
        agentTypeSnapshot: "codex",
        startedAt: 1_700_000_008_000,
      }),
    ]);
    const sessions = [
      makeAgentSession({
        sessionId: 501,
        projectId: 1,
        agentType: "codex",
        displayMode: "json",
      }),
    ];

    useAgentMessageStreamMock.mockReturnValue({
      state: {
        ...createInitialState(),
        turnStatus: "idle",
        isInitialized: true,
      },
      dispatch: vi.fn(),
    });
    const { container, rerender, unmount } = renderOv({
      detail: runningDetail,
      sessions,
      onNoticeError,
      onOpenMemberTab,
    });

    expect(
      setSpy.mock.calls.filter(([, delay]) => delay !== 1000 / 60),
    ).toHaveLength(0);
    expect(container.querySelector(".tf-live-pill")).toBeNull();
    expect(container.querySelector(".tf-sticky-status")).toBeNull();

    // Turn 运行中显示吸顶处理条并支持点击右侧会话按钮
    useAgentMessageStreamMock.mockReturnValue({
      state: {
        ...createInitialState(),
        turnStatus: "running",
        entries: [
          {
            id: "t-run",
            kind: "tool_call",
            item: {
              type: "tool_call",
              callId: "c1",
              name: "read_file",
              status: "running",
              detail: { type: "read", path: "src/lib.ts" },
            },
          },
        ],
        isInitialized: true,
      },
      dispatch: vi.fn(),
    });
    rerender(
      ov({
        detail: { ...runningDetail },
        sessions,
        onNoticeError,
        onOpenMemberTab,
      }),
    );

    const stickyBar =
      container.querySelector<HTMLElement>(".tf-sticky-status")!;
    expect(stickyBar).not.toBeNull();
    expect(stickyBar).toHaveTextContent("正在处理");
    expect(stickyBar).toHaveTextContent("架构师");
    expect(stickyBar).toHaveTextContent("read_file: src/lib.ts");
    await user.click(
      within(stickyBar).getByRole("button", { name: "在 Tab 打开会话" }),
    );
    expect(onOpenMemberTab).toHaveBeenCalledWith(501, runningDetail.nodes[0]);

    // script 节点运行中显示脚本状态且无会话按钮（覆盖 memberNameSnapshot 有值与 null）
    rerender(
      ov({
        detail: mkRun([
          n("n-scr", 0, "构建校验", "script", "running", {
            memberNameSnapshot: null,
          }),
        ]),
        sessions: [],
      }),
    );
    const scriptSticky =
      container.querySelector<HTMLElement>(".tf-sticky-status")!;
    expect(scriptSticky).toHaveTextContent("构建校验");
    expect(scriptSticky).toHaveTextContent("脚本执行中");
    expect(
      within(scriptSticky).queryByRole("button", { name: "在 Tab 打开会话" }),
    ).toBeNull();

    rerender(
      ov({
        detail: mkRun([
          n("n-scr", 0, "构建校验", "script", "running", {
            memberNameSnapshot: "CI Runner",
          }),
        ]),
        sessions: [],
      }),
    );
    expect(container.querySelector(".tf-sticky-status")).toHaveTextContent(
      "CI Runner",
    );
    unmount();

    // 运行中插话闭环（直接落槽位用户卡，无 .tf-receipt--delivered）与取消失败通知
    useAgentMessageStreamMock.mockReturnValue({
      state: {
        ...createInitialState(),
        turnStatus: "running",
        isInitialized: true,
      },
      dispatch: vi.fn(),
    });
    steerWorkflowRunNodeMock.mockResolvedValue({
      event: {
        seq: 11,
        runId: 12,
        issueId: 40,
        projectId: 1,
        nodeId: "r0",
        eventType: "user_steer",
        attempt: 1,
        reworkCount: 0,
        payload: {
          message: "补充单测",
          targetMemberName: "架构师",
          deliveryMode: "steered",
          deliveredAt: 1_700_000_010_500,
        },
        createdAt: 1_700_000_010_500,
      },
      deliveryMode: "steered",
    });
    cancelAgentTurnMock.mockRejectedValueOnce(new Error("cancel failed"));

    const { container: steerContainer } = renderOv({
      detail: runningDetail,
      sessions,
      onNoticeError,
    });
    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "补充单测",
    );
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() =>
      expect(
        steerContainer.querySelector(
          '[data-slot-id="slot:r0:attempt:1"] .tf-row--user',
        ),
      ).toHaveTextContent("补充单测"),
    );
    expect(steerContainer.querySelector(".tf-receipt--delivered")).toBeNull();
    expect(steerContainer.querySelector(".tf-steer-tag")).toBeNull();

    await user.click(screen.getByRole("button", { name: "终止当前任务" }));
    await waitFor(() =>
      expect(onNoticeError).toHaveBeenCalledWith("cancel failed"),
    );
  });

  it("同 nodeId 存在 settled(attempt:1) 与 streaming(attempt:2) 槽位时，提交插话精准匹配 attempt: 2", async () => {
    const user = userEvent.setup();
    listWorkflowRunEventsMock.mockResolvedValue({
      events: [
        {
          seq: 1,
          runId: 12,
          issueId: 40,
          projectId: 1,
          nodeId: "n1",
          eventType: "node_started",
          attempt: 1,
          reworkCount: 0,
          payload: {},
          createdAt: 1_700_000_000_000,
        },
        {
          seq: 2,
          runId: 12,
          issueId: 40,
          projectId: 1,
          nodeId: "n1",
          eventType: "node_succeeded",
          attempt: 1,
          reworkCount: 0,
          payload: { summary: "第 1 次尝试完成" },
          createdAt: 1_700_000_001_000,
        },
        {
          seq: 3,
          runId: 12,
          issueId: 40,
          projectId: 1,
          nodeId: "n1",
          eventType: "node_started",
          attempt: 2,
          reworkCount: 1,
          payload: {},
          createdAt: 1_700_000_002_000,
        },
      ],
    });
    steerWorkflowRunNodeMock.mockImplementationOnce(
      () => new Promise(() => {}),
    );

    const detail = mkRun([
      n("n1", 0, "编码", "agent", "running", {
        attempt: 2,
        reworkCount: 1,
        teamMemberId: 71,
        sessionId: 501,
        agentTypeSnapshot: "codex",
        startedAt: 1_700_000_002_000,
      }),
    ]);
    const sessions = [
      makeAgentSession({
        sessionId: 501,
        projectId: 1,
        agentType: "codex",
        displayMode: "json",
      }),
    ];

    const { container } = renderOv({ detail, sessions });

    await waitFor(() => {
      expect(
        container.querySelector('[data-slot-id="slot:n1:attempt:1"]'),
      ).toHaveAttribute("data-slot-phase", "settled");
      expect(
        container.querySelector('[data-slot-id="slot:n1:attempt:2"]'),
      ).toHaveAttribute("data-slot-phase", "streaming");
    });

    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "补查边界",
    );
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() =>
      expect(
        container.querySelector(".tf-receipt--delivering"),
      ).toHaveTextContent("正在发送…"),
    );

    act(() => {
      const evt: WorkflowProgressEvent = {
        seq: 4,
        runId: 12,
        issueId: 40,
        projectId: 1,
        nodeId: "n1",
        eventType: "user_steer",
        attempt: 2,
        reworkCount: 1,
        payload: {
          message: "补查边界",
          targetMemberName: "架构师",
          deliveryMode: "steered",
          deliveredAt: 1_700_000_005_000,
        },
        createdAt: 1_700_000_005_000,
      };
      listeners.get(WORKFLOW_PROGRESS_EVENT)?.({ payload: evt });
    });

    await waitFor(() =>
      expect(container.querySelector(".tf-receipt--delivering")).toBeNull(),
    );
    expect(
      container.querySelector(
        '[data-slot-id="slot:n1:attempt:2"] .tf-row--user',
      ),
    ).toHaveTextContent("补查边界");
    expect(container.querySelector(".tf-receipt--delivered")).toBeNull();
  });

  it("存在多个 streaming 槽位且非目标节点排在前面时，提交插话仍按 targetNodeId 匹配目标 attempt", async () => {
    const user = userEvent.setup();
    listWorkflowRunEventsMock.mockResolvedValue({
      events: [
        {
          seq: 1,
          runId: 12,
          issueId: 40,
          projectId: 1,
          nodeId: "n0",
          eventType: "node_started",
          attempt: 2,
          reworkCount: 1,
          payload: {},
          createdAt: 1_700_000_000_000,
        },
        {
          seq: 2,
          runId: 12,
          issueId: 40,
          projectId: 1,
          nodeId: "n1",
          eventType: "node_started",
          attempt: 1,
          reworkCount: 0,
          payload: {},
          createdAt: 1_700_000_001_000,
        },
      ],
    });
    steerWorkflowRunNodeMock.mockImplementationOnce(
      () => new Promise(() => {}),
    );

    // detail.nodes 中 n1 排在 n0 前面使 Composer 选中 n1，而事件流 seq 使 n0(attempt:2) 在 slots 中排在 n1(attempt:1) 前面
    const detail = mkRun([
      n("n1", 0, "编码", "agent", "running", {
        attempt: 1,
        reworkCount: 0,
        teamMemberId: 71,
        sessionId: 501,
        agentTypeSnapshot: "codex",
        startedAt: 1_700_000_001_000,
      }),
      n("n0", 1, "预检", "agent", "running", {
        attempt: 2,
        reworkCount: 1,
        teamMemberId: 72,
        sessionId: 502,
        agentTypeSnapshot: "codex",
        startedAt: 1_700_000_000_000,
      }),
    ]);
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

    const { container } = renderOv({ detail, sessions });

    await waitFor(() => {
      const slotRows = Array.from(container.querySelectorAll("[data-slot-id]"));
      expect(slotRows.map((el) => el.getAttribute("data-slot-id"))).toEqual([
        "slot:n0:attempt:2",
        "slot:n1:attempt:1",
      ]);
      expect(slotRows[0]).toHaveAttribute("data-slot-phase", "streaming");
      expect(slotRows[1]).toHaveAttribute("data-slot-phase", "streaming");
    });

    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "核对目标槽位",
    );
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() =>
      expect(
        container.querySelector(".tf-receipt--delivering"),
      ).toHaveTextContent("正在发送…"),
    );
    expect(steerWorkflowRunNodeMock).toHaveBeenCalledWith({
      runId: 12,
      nodeId: "n1",
      message: "核对目标槽位",
    });

    act(() => {
      const evt: WorkflowProgressEvent = {
        seq: 3,
        runId: 12,
        issueId: 40,
        projectId: 1,
        nodeId: "n1",
        eventType: "user_steer",
        attempt: 1,
        reworkCount: 0,
        payload: {
          message: "核对目标槽位",
          targetMemberName: "架构师",
          deliveryMode: "steered",
          deliveredAt: 1_700_000_005_000,
        },
        createdAt: 1_700_000_005_000,
      };
      listeners.get(WORKFLOW_PROGRESS_EVENT)?.({ payload: evt });
    });

    await waitFor(() =>
      expect(container.querySelector(".tf-receipt--delivering")).toBeNull(),
    );
    expect(
      container.querySelector(
        '[data-slot-id="slot:n1:attempt:1"] .tf-row--user',
      ),
    ).toHaveTextContent("核对目标槽位");
    expect(container.querySelector(".tf-receipt--delivered")).toBeNull();
  });

  it("切换 detail.run.id（Run 10 -> Run 20 -> Run 10）会卸载重建 Composer 并清空草稿与错误", async () => {
    const user = userEvent.setup();
    steerWorkflowRunNodeMock.mockRejectedValueOnce(new Error("run 10 err"));

    const detail10 = mkRun(
      [
        n("n1", 0, "编码", "agent", "running", {
          teamMemberId: 71,
          sessionId: 501,
          agentTypeSnapshot: "codex",
          startedAt: 1_700_000_000_000,
        }),
      ],
      { id: 10, activeNodeId: "n1" },
    );
    const detail20 = mkRun(
      [
        n("n2", 0, "复核", "agent", "running", {
          teamMemberId: 72,
          sessionId: 502,
          agentTypeSnapshot: "codex",
          startedAt: 1_700_000_001_000,
        }),
      ],
      { id: 20, activeNodeId: "n2" },
    );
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

    const { container, rerender, unmount } = renderOv({
      detail: detail10,
      sessions,
    });

    const box10 = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(box10, "触发报错");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() =>
      expect(
        container.querySelector(".agents-composer__error"),
      ).toHaveTextContent("run 10 err"),
    );
    await user.type(box10, "Run 10 草稿");
    expect(box10).toHaveValue("Run 10 草稿");

    rerender(ov({ detail: detail20, sessions }));
    expect(screen.getByRole("textbox", { name: "消息输入" })).toHaveValue("");
    expect(screen.queryByText("run 10 err")).toBeNull();

    rerender(ov({ detail: detail10, sessions }));
    expect(screen.getByRole("textbox", { name: "消息输入" })).toHaveValue("");
    expect(screen.queryByText("run 10 err")).toBeNull();
    unmount();

    // 同一交互节点由 idle -> running 时，cleanup 重复上报 false 命中 runningTurnReducer 幂等短路，随后切换为 steer 态
    useAgentMessageStreamMock.mockReturnValue({
      state: {
        ...createInitialState(),
        turnStatus: "idle",
        isInitialized: true,
      },
      dispatch: vi.fn(),
    });
    const idleDetail = mkRun(
      [
        n("n-idle", 0, "澄清", "interactive", "running", {
          teamMemberId: 71,
          sessionId: 501,
          agentTypeSnapshot: "codex",
        }),
      ],
      { id: 30, activeNodeId: "n-idle" },
    );
    const { rerender: rerenderIdle, unmount: unmountIdle } = renderOv({
      detail: idleDetail,
      sessions,
    });
    expect(
      screen.getByPlaceholderText("向 架构师 发送消息继续交互…"),
    ).toBeInTheDocument();

    useAgentMessageStreamMock.mockReturnValue({
      state: {
        ...createInitialState(),
        turnStatus: "running",
        isInitialized: true,
      },
      dispatch: vi.fn(),
    });
    rerenderIdle(ov({ detail: { ...idleDetail }, sessions }));
    expect(
      screen.getByPlaceholderText("向 架构师 发送消息…"),
    ).toBeInTheDocument();
    unmountIdle();
  });

  it("completed Run 从 sessions 按 issueId 透传 issueStatus：review 可写，completed 只读并显示终态提示", () => {
    const completedDetail = mkRun(
      [
        n("n-done", 0, "编码", "agent", "succeeded", {
          teamMemberId: 71,
          sessionId: 501,
          startedAt: 1_700_000_000_000,
          finishedAt: 1_700_000_001_000,
        }),
      ],
      { status: "completed", issueId: 40 },
    );
    completedDetail.run.snapshot.execution.team = {
      id: 2,
      name: "核心研发小队",
      description: "",
      isDefault: true,
      enableLeader: true,
      leaderMemberId: 71,
      maxDispatchRounds: 6,
      members: [],
      createdAt: 0,
      updatedAt: 0,
    };

    const reviewSessions = [
      makeAgentSession({
        sessionId: 599,
        projectId: 1,
        issueId: 99,
        issueStatus: "completed",
      }),
      makeAgentSession({
        sessionId: 501,
        projectId: 1,
        issueId: 40,
        issueStatus: "review",
      }),
    ];
    const { rerender, unmount } = renderOv({
      detail: completedDetail,
      sessions: reviewSessions,
    });
    expect(screen.getByRole("textbox", { name: "消息输入" })).toBeEnabled();
    expect(
      screen.getByPlaceholderText(
        "给 Leader（架构师）发消息，或输入 @ 提及成员…",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("当前工作流已结束，无法发送协作消息。"),
    ).toBeNull();

    const completedSessions = [
      makeAgentSession({
        sessionId: 501,
        projectId: 1,
        issueId: 40,
        issueStatus: "completed",
      }),
    ];
    rerender(
      ov({
        detail: completedDetail,
        sessions: completedSessions,
      }),
    );
    expect(screen.getByRole("textbox", { name: "消息输入" })).toBeDisabled();
    expect(
      screen.getByText("当前工作流已结束，无法发送协作消息。"),
    ).toBeInTheDocument();
    unmount();
  });
});
