import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  WORKFLOW_PROGRESS_EVENT,
  listWorkflowRunEvents,
  type WorkflowProgressEvent,
  type WorkflowRunDetail,
  type WorkflowRunNodeRecord,
  type WorkflowRunRecord,
} from "../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { readSessionImagePreview } from "../../../shared/workspace/workspace-commands";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { readAgentTimeline } from "../agent-session-commands";
import { createInitialState } from "../message-stream/message-stream-reducer";
import {
  TeamCollabOverviewPanel,
  type TeamCollabOverviewPanelProps,
} from "./team-collab-overview-panel";
import { TeamCollabDirectiveCard } from "./team-collab/team-collab-directive-card";
import type { TeamCollabDirectiveItem } from "./team-collab/team-collab-types";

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
  };
});

vi.mock("../agent-session-commands", async (orig) => {
  const actual = await orig<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    readAgentTimeline: vi.fn(),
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
const readAgentTimelineMock = vi.mocked(readAgentTimeline);
const readSessionImagePreviewMock = vi.mocked(readSessionImagePreview);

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

const ov = (p: TeamCollabOverviewPanelProps) => (
  <I18nProvider fixedLocale="zh">
    <TeamCollabOverviewPanel {...p} />
  </I18nProvider>
);

const renderOv = (p: TeamCollabOverviewPanelProps) => render(ov(p));

beforeEach(() => {
  listeners.clear();
  listWorkflowRunEventsMock.mockReset().mockResolvedValue({ events: [] });
  readAgentTimelineMock.mockReset().mockResolvedValue({
    items: [],
    effort: null,
    model: null,
    pendingPermissions: [],
  });
  readSessionImagePreviewMock.mockReset().mockRejectedValue(new Error("none"));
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
});

describe("TeamCollabOverviewPanel — 顶置任务卡与 Directive 实时流式展示", () => {
  it("含 detail.initialPrompt 时节点流式与折叠完成态顶部任务卡均常驻且展开后无双份重复", async () => {
    const user = userEvent.setup();
    const rawPrompt = [
      "顶部常驻需求：支持回放",
      "",
      "Workflow step instruction:",
      "执行编码",
      "",
      "Rework / rerun reason:",
      "补全边界",
    ].join("\n");

    useAgentMessageStreamMock.mockReturnValue({
      state: {
        ...createInitialState(),
        turnStatus: "running",
        isInitialized: true,
        entries: [
          {
            kind: "item",
            id: "u-init",
            item: { type: "user_message", text: rawPrompt },
          },
          {
            kind: "item",
            id: "a-init",
            item: { type: "assistant_message", text: "正在编码实现" },
          },
        ],
      },
      dispatch: vi.fn(),
    });
    readAgentTimelineMock.mockResolvedValue({
      items: [
        { item: { type: "user_message", text: rawPrompt }, logOffset: 0 },
        {
          item: { type: "assistant_message", text: "编码已完成" },
          logOffset: 1,
        },
      ],
      effort: null,
      model: null,
      pendingPermissions: [],
    });

    const runningDetail: WorkflowRunDetail = {
      ...mkRun(
        [
          n("n1", 0, "编码", "agent", "running", {
            teamMemberId: 71,
            sessionId: 501,
            agentTypeSnapshot: "codex",
            startedAt: 1_700_000_000_000,
          }),
        ],
        { anchorSessionId: 501, startedAt: 1_700_000_000_000 },
      ),
      initialPrompt: "  顶部常驻需求：支持回放  ",
    };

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

    const pinnedWhileStreaming = container.querySelector<HTMLElement>(
      'article.tf-row--user[data-turn-id="initial-prompt:12"]',
    );
    expect(pinnedWhileStreaming).toHaveTextContent("顶部常驻需求：支持回放");
    const pinnedTime =
      pinnedWhileStreaming?.querySelector<HTMLElement>(".tf-time");
    expect(pinnedTime).not.toBeNull();
    expect(pinnedTime?.textContent?.trim().length).toBeGreaterThan(0);
    const liveSlot = container.querySelector<HTMLElement>(
      '[data-slot-id="slot:n1:attempt:1"]',
    )!;
    expect(liveSlot).not.toHaveTextContent("顶部常驻需求：支持回放");
    expect(liveSlot).toHaveTextContent("补全边界");

    const completedDetail: WorkflowRunDetail = {
      ...mkRun(
        [
          n("n1", 0, "编码", "agent", "succeeded", {
            teamMemberId: 71,
            sessionId: 501,
            agentTypeSnapshot: "codex",
            startedAt: 1_700_000_000_000,
            finishedAt: 1_700_000_020_000,
            summary: "已完成",
          }),
        ],
        {
          status: "completed",
          anchorSessionId: 501,
          startedAt: 1_700_000_000_000,
        },
      ),
      initialPrompt: "  顶部常驻需求：支持回放  ",
    };
    rerender(ov({ detail: completedDetail }));

    const settledCard = container.querySelector<HTMLElement>(
      'article.tf-row[data-node-id="n1"]',
    )!;
    const foldBar =
      settledCard.querySelector<HTMLButtonElement>(".tf-fold-bar")!;
    expect(foldBar).toHaveAttribute("aria-expanded", "false");
    expect(
      container.querySelector(
        'article.tf-row--user[data-turn-id="initial-prompt:12"]',
      ),
    ).toHaveTextContent("顶部常驻需求：支持回放");

    await user.click(foldBar);
    await waitFor(() => expect(settledCard).toHaveTextContent("编码已完成"));

    const matchingPromptCards = Array.from(
      container.querySelectorAll("article.tf-row--user"),
    ).filter((el) => el.textContent?.includes("顶部常驻需求：支持回放"));
    expect(matchingPromptCards).toHaveLength(1);
    expect(settledCard).toHaveTextContent("补全边界");
  });

  it("initial_prompt 优先使用 anchorSessionId 对应的 sessionFileLinks，缺失时回退首个 slot，无有效 slot 时为 undefined", async () => {
    const onOpenFilePath = vi.fn();

    const makeDetailWithPrompt = (
      nodes: WorkflowRunNodeRecord[],
      anchorSessionId: number | null,
      imageName: string,
      id: number,
    ): WorkflowRunDetail => ({
      ...mkRun(nodes, { id, anchorSessionId, startedAt: 1_700_000_000_000 }),
      initialPrompt: `[附件] ${imageName}: /repo/assets/${imageName}`,
    });

    const twoAgentNodes = [
      n("n1", 0, "设计", "agent", "succeeded", {
        teamMemberId: 71,
        sessionId: 501,
      }),
      n("n2", 1, "编码", "agent", "succeeded", {
        teamMemberId: 72,
        sessionId: 502,
      }),
    ];

    const { unmount: unmountA } = renderOv({
      detail: makeDetailWithPrompt(twoAgentNodes, 502, "a.png", 101),
      onOpenFilePath,
    });
    await waitFor(() =>
      expect(readSessionImagePreviewMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 502,
        path: "assets/a.png",
      }),
    );
    unmountA();

    readSessionImagePreviewMock.mockClear();
    const { unmount: unmountB } = renderOv({
      detail: makeDetailWithPrompt(twoAgentNodes, null, "b.png", 102),
      onOpenFilePath,
    });
    await waitFor(() =>
      expect(readSessionImagePreviewMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 501,
        path: "assets/b.png",
      }),
    );
    unmountB();

    readSessionImagePreviewMock.mockClear();
    const { unmount: unmountC } = renderOv({
      detail: makeDetailWithPrompt(twoAgentNodes, 999, "c.png", 103),
      onOpenFilePath,
    });
    await waitFor(() =>
      expect(readSessionImagePreviewMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 501,
        path: "assets/c.png",
      }),
    );
    unmountC();

    readSessionImagePreviewMock.mockClear();
    const { container: containerD, unmount: unmountD } = renderOv({
      detail: {
        ...mkRun([n("n-gate", 0, "审批", "approval", "waiting_approval")], {
          id: 104,
          anchorSessionId: null,
          startedAt: 0,
        }),
        initialPrompt: "[附件] d.png: /repo/assets/d.png",
      },
      onOpenFilePath,
    });
    await Promise.resolve();
    const promptCardD = containerD.querySelector<HTMLElement>(
      'article.tf-row--user[data-turn-id="initial-prompt:104"]',
    );
    expect(promptCardD).not.toBeNull();
    expect(promptCardD).toHaveTextContent("[附件] d.png");
    expect(promptCardD?.querySelector(".tf-time")).toBeNull();
    expect(readSessionImagePreviewMock).not.toHaveBeenCalled();
    unmountD();
  });

  it("未完成 directive_dispatched 挂载流式体渲染工具摘要与最新回复，收到同 round directive_completed 后卸载停止订阅", async () => {
    listWorkflowRunEventsMock.mockResolvedValue({
      events: [
        {
          seq: 1,
          runId: 12,
          issueId: 40,
          projectId: 1,
          nodeId: "n1",
          eventType: "directive_dispatched",
          attempt: 1,
          reworkCount: 0,
          payload: {
            origin: "leader",
            fromMemberId: 71,
            targetMemberId: 72,
            targetMemberName: "开发者",
            sessionId: 701,
            round: 1,
            prompt: "请复核边界",
          },
          createdAt: 1_700_000_001_000,
        },
      ],
    });
    useAgentMessageStreamMock.mockReturnValue({
      state: {
        ...createInitialState(),
        turnStatus: "running",
        isInitialized: true,
        entries: [
          {
            kind: "item",
            id: "tool-1",
            item: {
              type: "tool_call",
              callId: "call-1",
              name: "read_file",
              status: "running",
              detail: { type: "read", path: "src/a.ts" },
            },
          },
          {
            kind: "item",
            id: "msg-1",
            item: { type: "assistant_message", text: "正在检查边界逻辑" },
          },
        ],
      },
      dispatch: vi.fn(),
    });

    const detail = mkRun(
      [
        n("n1", 0, "复核", "approval", "waiting_approval", {
          sessionId: null,
        }),
      ],
      { status: "waiting_approval" },
    );

    const { container } = renderOv({ detail });
    const dispatchedCard = await waitFor(() => {
      const card = container.querySelector<HTMLElement>(
        '[data-directive-type="directive_dispatched"]',
      );
      expect(card).not.toBeNull();
      return card!;
    });

    expect(useAgentMessageStreamMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 701,
      readOnly: false,
    });
    expect(dispatchedCard).toHaveTextContent("read_file: src/a.ts");
    const dispatchedLiveStatus = dispatchedCard.querySelector(
      '.tf-live-status[role="status"]',
    );
    expect(dispatchedLiveStatus).not.toBeNull();
    expect(
      dispatchedLiveStatus?.querySelector("p.tf-live-status__text"),
    ).toHaveTextContent("read_file: src/a.ts");
    expect(dispatchedCard.querySelector(".tf-feed-notice")).toBeNull();
    expect(dispatchedCard).toHaveTextContent("正在检查边界逻辑");

    useAgentMessageStreamMock.mockClear();
    const cb = listeners.get(WORKFLOW_PROGRESS_EVENT);
    expect(cb).toBeDefined();
    act(() => {
      cb?.({
        payload: {
          seq: 2,
          runId: 12,
          issueId: 40,
          projectId: 1,
          nodeId: "n1",
          eventType: "directive_completed",
          attempt: 1,
          reworkCount: 0,
          payload: {
            memberId: 72,
            memberName: "开发者",
            round: 1,
            summary: "复核完成",
            artifacts: [],
          },
          createdAt: 1_700_000_002_000,
        } satisfies WorkflowProgressEvent,
      });
    });

    await waitFor(() =>
      expect(
        container.querySelector('[data-directive-type="directive_completed"]'),
      ).toHaveTextContent("复核完成"),
    );
    expect(dispatchedCard).not.toHaveTextContent("正在检查边界逻辑");
    expect(dispatchedCard).not.toHaveTextContent("read_file: src/a.ts");
    expect(dispatchedCard.querySelector(".tf-live-status")).toBeNull();
    expect(useAgentMessageStreamMock).not.toHaveBeenCalled();
  });

  it("TeamCollabDirectiveCard 在空流/仅摘要/仅回复/推理+错误/已完成/缺 projectId/无效 sessionId 条件下精确控制流式体", () => {
    const baseItem: TeamCollabDirectiveItem = {
      kind: "directive",
      id: "directive:10",
      eventType: "directive_dispatched",
      seq: 10,
      timestamp: 1_700_000_001_000,
      origin: "leader",
      fromMemberId: 71,
      fromMemberName: "架构师",
      targetMemberId: 72,
      targetMemberName: "开发者",
      sessionId: 701,
      round: 2,
      prompt: "排查空流",
      summary: null,
      artifacts: [],
      tripReason: null,
      roundsUsed: null,
      maxDispatchRounds: null,
      consecutivePairRounds: null,
      isCompleted: false,
    };

    useAgentMessageStreamMock.mockReturnValue({
      state: {
        ...createInitialState(),
        turnStatus: "running",
        isInitialized: true,
        entries: [
          {
            kind: "item",
            id: "r-only",
            item: { type: "reasoning", text: "仅思考中" },
          },
        ],
      },
      dispatch: vi.fn(),
    });
    const { rerender, container } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabDirectiveCard
          item={{ ...baseItem, prompt: null }}
          projectId={1}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("仅思考中")).toBeInTheDocument();
    const reasoningStatus = container.querySelector(
      '.tf-live-status[role="status"]',
    );
    expect(reasoningStatus).not.toBeNull();
    expect(
      reasoningStatus?.querySelector("p.tf-live-status__text"),
    ).toHaveTextContent("仅思考中");
    expect(reasoningStatus?.querySelector("svg")).toBeNull();
    expect(container.querySelector(".tf-feed-notice")).toBeNull();
    expect(container.querySelector(".tf-directive-card__body")).toBeNull();

    useAgentMessageStreamMock.mockReturnValue({
      state: {
        ...createInitialState(),
        turnStatus: "running",
        isInitialized: true,
        entries: [
          {
            kind: "item",
            id: "m-only",
            item: { type: "assistant_message", text: "仅有回复文本" },
          },
        ],
      },
      dispatch: vi.fn(),
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabDirectiveCard item={baseItem} projectId={1} />
      </I18nProvider>,
    );
    expect(screen.getByText("仅有回复文本")).toBeInTheDocument();
    expect(container.querySelector(".tf-live-status")).toBeNull();
    expect(container.querySelector(".tf-feed-notice")).toBeNull();

    useAgentMessageStreamMock.mockReturnValue({
      state: {
        ...createInitialState(),
        turnStatus: "running",
        isInitialized: true,
        entries: [],
      },
      dispatch: vi.fn(),
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabDirectiveCard item={baseItem} projectId={1} />
      </I18nProvider>,
    );
    expect(screen.getByText("流式接收 JSON 事件中…")).toBeInTheDocument();
    const emptyStatus = container.querySelector(
      '.tf-live-status[role="status"]',
    );
    expect(emptyStatus).not.toBeNull();
    expect(
      emptyStatus?.querySelector("p.tf-live-status__text"),
    ).toHaveTextContent("流式接收 JSON 事件中…");
    expect(emptyStatus?.querySelector("svg")).toBeNull();
    expect(container.querySelector(".tf-feed-notice")).toBeNull();

    useAgentMessageStreamMock.mockReturnValue({
      state: {
        ...createInitialState(),
        turnStatus: "idle",
        isInitialized: true,
        entries: [
          {
            kind: "item",
            id: "r-1",
            item: { type: "reasoning", text: "分析失败根因\n细节" },
          },
          {
            kind: "item",
            id: "e-1",
            item: { type: "error", message: "执行失败" },
          },
        ],
      },
      dispatch: vi.fn(),
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabDirectiveCard item={baseItem} projectId={1} />
      </I18nProvider>,
    );
    expect(screen.getByText("分析失败根因")).toBeInTheDocument();
    expect(
      container.querySelector(
        '.tf-live-status[role="status"] p.tf-live-status__text',
      ),
    ).toHaveTextContent("分析失败根因");
    expect(container.querySelector(".tf-feed-notice")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("执行失败");

    useAgentMessageStreamMock.mockClear();
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabDirectiveCard
          item={{ ...baseItem, isCompleted: true }}
          projectId={1}
        />
      </I18nProvider>,
    );
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabDirectiveCard item={baseItem} />
      </I18nProvider>,
    );
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabDirectiveCard
          item={{ ...baseItem, sessionId: 0 }}
          projectId={1}
        />
      </I18nProvider>,
    );
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabDirectiveCard
          item={{ ...baseItem, sessionId: null }}
          projectId={1}
        />
      </I18nProvider>,
    );
    expect(useAgentMessageStreamMock).not.toHaveBeenCalled();
  });
});
