import { readFileSync } from "node:fs";
import path from "node:path";

import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { UserProfileChangedEvent } from "../../../../shared/commands/user-profile-commands";
import type { WorkflowRunNodeRecord } from "../../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import { resetUserProfileAvatarStoreForTests } from "../../../../shared/user-profile/use-user-profile-avatar";
import { createInitialState } from "../../message-stream/message-stream-reducer";
import type {
  MessageStreamEntry,
  MessageStreamState,
} from "../../message-stream/message-stream-types";
import { clearSessionImagePreviewCacheForTests } from "../../message-stream/use-session-image-preview";
import { clearWorkspaceFileExistenceCacheForTest } from "../../message-stream/use-workspace-file-existence";
import { buildTeamCollabConversationTurns } from "./team-collab-conversation";
import { TeamCollabConversationList } from "./team-collab-conversation-list";
import { TeamCollabLiveSlotBody } from "./team-collab-live-slot-body";
import { TeamCollabMemberCard } from "./team-collab-member-card";
import type {
  TeamCollabConversationTurn,
  TeamCollabMemberSlotItem,
} from "./team-collab-types";

const mockState = vi.hoisted(() => ({
  getUserProfileMock: vi.fn(),
  statProjectWorktreeFileMock: vi.fn(),
  useAgentMessageStreamMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: vi.fn((filePath: string) => `asset://${filePath}`),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (
      _name: string,
      _cb: (event: { payload: UserProfileChangedEvent }) => void,
    ) => Promise.resolve(() => {}),
  ),
}));

vi.mock("../../../../shared/commands/user-profile-commands", () => ({
  USER_PROFILE_CHANGED_EVENT: "user-profile-changed",
  getUserProfile: (...args: unknown[]) => mockState.getUserProfileMock(...args),
  updateUserProfile: vi.fn(),
}));

vi.mock("../../../../shared/workspace/workspace-commands", () => ({
  statProjectWorktreeFile: (...args: unknown[]) =>
    mockState.statProjectWorktreeFileMock(...args),
  statProjectWorktreeFiles: vi.fn(
    async ({ filePaths }: { filePaths: string[] }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: false })),
    }),
  ),
  readSessionImagePreview: vi.fn(() => Promise.reject(new Error("none"))),
  readProjectWorktreeFile: vi.fn(() => Promise.reject(new Error("none"))),
}));

vi.mock("../../../../shared/commands/copy-text-to-clipboard", () => ({
  copyTextToClipboard: vi.fn(async () => true),
}));

vi.mock("../../../../shared/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock("../../message-stream/use-agent-message-stream", () => ({
  useAgentMessageStream: (...args: unknown[]) =>
    mockState.useAgentMessageStreamMock(...args),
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
    sessionId: 502,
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
    isInitialized: true,
    turnStatus: "running",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetUserProfileAvatarStoreForTests();
  clearWorkspaceFileExistenceCacheForTest();
  clearSessionImagePreviewCacheForTests();
  mockState.getUserProfileMock.mockResolvedValue({
    name: null,
    avatarPath: null,
  });
  mockState.statProjectWorktreeFileMock.mockRejectedValue(
    new Error("not found"),
  );
  mockState.useAgentMessageStreamMock.mockReturnValue({
    state: makeStreamState(),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("buildTeamCollabConversationTurns: subagentId、suppressReworkPrompt 与 segments", () => {
  it("跳过所有非空 subagentId 条目（含 error），保留主 Agent 的 undefined/null/空白 subagentId 条目", () => {
    const entries = [
      {
        id: "r-main",
        kind: "reasoning",
        item: {
          type: "reasoning",
          text: "主代理思考",
          subagentId: undefined,
        },
      },
      {
        id: "r-sub",
        kind: "reasoning",
        item: {
          type: "reasoning",
          text: "子代理思考噪音",
          subagentId: "sub-1",
        },
      },
      {
        id: "t-main",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "c-main",
          name: "read",
          detail: { type: "read", path: "main.ts" },
          status: "completed",
          subagentId: "   ",
        },
      },
      {
        id: "t-sub",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "c-sub",
          name: "shell",
          detail: { type: "shell", command: "echo sub-noise" },
          status: "running",
          subagentId: "sub-1",
        },
      },
      {
        id: "a-sub-first",
        kind: "assistant_message",
        item: {
          type: "assistant_message",
          text: "子代理前置回执",
          subagentId: "sub-1",
        },
      },
      {
        id: "a-main-1",
        kind: "assistant_message",
        item: {
          type: "assistant_message",
          text: "第一段主回复",
          subagentId: null,
        },
      },
      {
        id: "a-sub-mid",
        kind: "assistant_message",
        item: {
          type: "assistant_message",
          text: "子代理中间回执",
          subagentId: " sub-2 ",
        },
      },
      {
        id: "a-main-blank",
        kind: "assistant_message",
        item: {
          type: "assistant_message",
          text: "   \n  ",
        },
      },
      {
        id: "err-sub",
        kind: "error",
        item: {
          type: "error",
          message: "子代理错误噪音",
          subagentId: "sub-1",
        },
      },
      {
        id: "a-main-2",
        kind: "assistant_message",
        item: {
          type: "assistant_message",
          text: "第二段主回复",
          subagentId: "",
        },
      },
      {
        id: "a-main-3",
        kind: "assistant_message",
        item: {
          type: "assistant_message",
          text: "第三段主回复",
        },
      },
    ] as unknown as MessageStreamEntry[];

    const result = buildTeamCollabConversationTurns({
      entries,
      isFirstConversationSlot: false,
      nodeType: "agent",
    });

    expect(result.liveStatus).toBe("read: main.ts");
    expect(result.turns).toEqual([
      {
        role: "agent",
        id: "a-main-1",
        text: "第一段主回复\n\n第二段主回复\n\n第三段主回复",
        segments: ["第一段主回复", "第二段主回复", "第三段主回复"],
        timestamp: null,
        isError: false,
      },
    ]);
  });

  it("单段回复产出长度 1 的 segments，错误与用户消息会打断归并", () => {
    const entries: MessageStreamEntry[] = [
      {
        id: "a-1",
        kind: "assistant_message",
        item: { type: "assistant_message", text: "仅一段" },
      },
      {
        id: "e-1",
        kind: "error",
        item: { type: "error", message: "发生错误" },
      },
      {
        id: "a-2",
        kind: "assistant_message",
        item: { type: "assistant_message", text: "错误后首段" },
      },
      {
        id: "u-1",
        kind: "user_message",
        item: { type: "user_message", text: "追问" },
      },
      {
        id: "a-3",
        kind: "assistant_message",
        item: { type: "assistant_message", text: "追问后答复" },
      },
    ];

    const result = buildTeamCollabConversationTurns({
      entries,
      isFirstConversationSlot: false,
      nodeType: "agent",
    });

    expect(result.turns).toEqual([
      {
        role: "agent",
        id: "a-1",
        text: "仅一段",
        segments: ["仅一段"],
        timestamp: null,
        isError: false,
      },
      {
        role: "agent",
        id: "e-1",
        text: "发生错误",
        timestamp: null,
        isError: true,
      },
      {
        role: "agent",
        id: "a-2",
        text: "错误后首段",
        segments: ["错误后首段"],
        timestamp: null,
        isError: false,
      },
      {
        role: "user",
        id: "u-1",
        text: "追问",
        timestamp: null,
        isInitialIssuePrompt: false,
        isRework: false,
        receiptStatus: "none",
      },
      {
        role: "agent",
        id: "a-3",
        text: "追问后答复",
        segments: ["追问后答复"],
        timestamp: null,
        isError: false,
      },
    ]);
  });

  it("suppressReworkPrompt 为 true 时抑制返工气泡，为 false 或省略时保留", () => {
    const entries: MessageStreamEntry[] = [
      {
        id: "u-init",
        kind: "user_message",
        item: {
          type: "user_message",
          text: "Issue #665: 优化\n\nRework / rerun reason:\n请补充测试\n\nWhen finished, you MUST submit your result...",
        },
      },
    ];

    const suppressed = buildTeamCollabConversationTurns({
      entries,
      isFirstConversationSlot: true,
      nodeType: "agent",
      suppressReworkPrompt: true,
    });
    expect(
      suppressed.turns.map((turn) => ({ id: turn.id, role: turn.role })),
    ).toEqual([{ id: "u-init", role: "user" }]);

    const suppressedNonFirst = buildTeamCollabConversationTurns({
      entries,
      isFirstConversationSlot: false,
      nodeType: "agent",
      suppressReworkPrompt: true,
    });
    expect(suppressedNonFirst.turns).toEqual([]);

    const explicitFalse = buildTeamCollabConversationTurns({
      entries,
      isFirstConversationSlot: false,
      nodeType: "agent",
      suppressReworkPrompt: false,
    });
    expect(explicitFalse.turns).toMatchObject([
      { id: "u-init:rework", role: "user", isRework: true, text: "请补充测试" },
    ]);

    const omittedDefault = buildTeamCollabConversationTurns({
      entries,
      isFirstConversationSlot: false,
      nodeType: "agent",
    });
    expect(omittedDefault.turns).toMatchObject([
      { id: "u-init:rework", role: "user", isRework: true, text: "请补充测试" },
    ]);
  });
});

describe("TeamCollabConversationList: 方案 2 纵向时间线轨道与 liveStatus", () => {
  it("segments 省略、空数组或长度为 1 时保持纯净 Markdown，不渲染轨道/圆点/徽标", () => {
    const slot = makeSlot({ phase: "settled" });
    const singleTurns: TeamCollabConversationTurn[] = [
      {
        role: "agent",
        id: "a-omit",
        text: "无 segments",
        timestamp: null,
        isError: false,
      },
      {
        role: "agent",
        id: "a-empty",
        text: "空 segments 回退",
        segments: [],
        timestamp: null,
        isError: false,
      },
      {
        role: "agent",
        id: "a-one",
        text: "合并全文不该出现",
        segments: ["单段优先内容"],
        timestamp: null,
        isError: false,
      },
    ];

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConversationList slot={slot} turns={singleTurns} />
      </I18nProvider>,
    );

    expect(container.querySelector(".tf-agent-timeline")).toBeNull();
    expect(container.querySelector(".tf-agent-step__dot")).toBeNull();
    expect(screen.queryByText("最新进展")).toBeNull();
    expect(screen.queryByText("最终回复")).toBeNull();
    expect(screen.getByText("无 segments")).toBeInTheDocument();
    expect(screen.getByText("空 segments 回退")).toBeInTheDocument();
    expect(screen.getByText("单段优先内容")).toBeInTheDocument();
    expect(screen.queryByText("合并全文不该出现")).toBeNull();
  });

  it("segments.length >= 2 渲染方案 2 时间线轨道，区分流式态/已结束态与前序/末尾 turn", () => {
    const slot = makeSlot({ phase: "streaming" });
    const turns: TeamCollabConversationTurn[] = [
      {
        role: "agent",
        id: "a-prev",
        text: "前序步骤一\n\n前序步骤二",
        segments: ["前序步骤一", "前序步骤二"],
        timestamp: null,
        isError: false,
      },
      {
        role: "agent",
        id: "a-last",
        text: "步骤一\n\n步骤二\n\n最新步骤",
        segments: ["步骤一", "步骤二", "最新步骤"],
        timestamp: null,
        isError: false,
      },
    ];

    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConversationList
          isTurnRunning
          liveStatus="read: app.tsx"
          slot={slot}
          turns={turns}
        />
      </I18nProvider>,
    );

    const agentCards = container.querySelectorAll("article.tf-row--agent");
    expect(agentCards).toHaveLength(2);

    // 前序 turn 即使 isTurnRunning=true 也应展示「最终回复」且无脉冲、无 liveStatus
    const prevSteps = agentCards[0].querySelectorAll(".tf-agent-step");
    expect(prevSteps).toHaveLength(2);
    expect(prevSteps[0]).toHaveClass("tf-agent-step--past");
    expect(prevSteps[0].querySelector(".tf-agent-step__dot")).not.toBeNull();
    expect(prevSteps[1]).toHaveClass("tf-agent-step--latest");
    expect(prevSteps[1]).not.toHaveClass("tf-agent-step--streaming");
    expect(
      within(agentCards[0] as HTMLElement).getByText("最终回复"),
    ).toBeInTheDocument();
    expect(
      within(agentCards[0] as HTMLElement).queryByRole("status"),
    ).toBeNull();

    // 末尾流式 turn 展示「最新进展」脉冲圆点与 liveStatus
    const lastSteps = agentCards[1].querySelectorAll(".tf-agent-step");
    expect(lastSteps).toHaveLength(3);
    expect(lastSteps[0]).toHaveClass("tf-agent-step--past");
    expect(lastSteps[1]).toHaveClass("tf-agent-step--past");
    expect(lastSteps[2]).toHaveClass("tf-agent-step--latest");
    expect(lastSteps[2]).toHaveClass("tf-agent-step--streaming");
    expect(lastSteps[2].querySelector(".tf-agent-step__dot")).not.toBeNull();
    expect(
      within(agentCards[1] as HTMLElement).getByText("最新进展"),
    ).toBeInTheDocument();
    expect(
      within(agentCards[1] as HTMLElement).getByRole("status"),
    ).toHaveTextContent("read: app.tsx");

    // 切换到非运行态：无脉冲、改为「最终回复」、隐藏 liveStatus
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConversationList
          isTurnRunning={false}
          liveStatus="read: app.tsx"
          slot={slot}
          turns={turns}
        />
      </I18nProvider>,
    );
    const settledLastSteps = container
      .querySelectorAll("article.tf-row--agent")[1]
      .querySelectorAll(".tf-agent-step");
    expect(settledLastSteps[2]).not.toHaveClass("tf-agent-step--streaming");
    expect(screen.queryByText("最新进展")).toBeNull();
    expect(screen.getAllByText("最终回复")).toHaveLength(2);
    expect(screen.queryByRole("status")).toBeNull();

    // 英文文案验收
    rerender(
      <I18nProvider key="en" fixedLocale="en">
        <TeamCollabConversationList isTurnRunning slot={slot} turns={turns} />
      </I18nProvider>,
    );
    expect(screen.getByText("Final reply")).toBeInTheDocument();
    expect(screen.getByText("Latest progress")).toBeInTheDocument();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("单段流式 agent turn 末尾也渲染 liveStatus，错误 turn 与末尾 user turn 不渲染", () => {
    const slot = makeSlot({ phase: "streaming" });
    const { rerender, container } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConversationList
          isTurnRunning
          liveStatus="shell: pnpm test"
          slot={slot}
          turns={[
            {
              role: "agent",
              id: "a-single",
              text: "正在分析",
              segments: ["正在分析"],
              timestamp: null,
              isError: false,
            },
          ]}
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".tf-agent-timeline")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("shell: pnpm test");

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConversationList
          isTurnRunning
          liveStatus="shell: pnpm test"
          slot={slot}
          turns={[
            {
              role: "agent",
              id: "a-err",
              text: "失败详情",
              segments: ["a", "b"],
              timestamp: null,
              isError: true,
            },
          ]}
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".tf-agent-timeline")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("失败详情");
    expect(screen.getByRole("status")).toHaveTextContent("shell: pnpm test");

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConversationList
          isTurnRunning
          liveStatus="shell: pnpm test"
          slot={slot}
          turns={[
            {
              role: "agent",
              id: "a-1",
              text: "回复",
              timestamp: null,
              isError: false,
            },
            {
              role: "user",
              id: "u-last",
              text: "追问",
              timestamp: null,
              isInitialIssuePrompt: false,
              isRework: false,
              receiptStatus: "none",
            },
          ]}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("team-collab.css 新增轨道样式全用 var(--color-*) 且脉冲动画遵守 prefers-reduced-motion", () => {
    const cssPath = path.resolve(
      process.cwd(),
      "src/features/agents/workflow-run/team-collab/team-collab.css",
    );
    const css = readFileSync(cssPath, "utf8");
    const markerIndex = css.indexOf(".tf-agent-timeline");
    expect(markerIndex).toBeGreaterThan(-1);
    const timelineSection = css.slice(markerIndex);
    expect(timelineSection).toContain(".tf-agent-step--past");
    expect(timelineSection).toContain(".tf-agent-step--latest");
    expect(timelineSection).toContain(".tf-agent-step--streaming");
    expect(timelineSection).toContain("var(--color-border-strong)");
    expect(timelineSection).not.toMatch(/#[0-9a-f]{3,8}\b/i);

    const reducedMotionBlocks = css.match(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\n\}/g,
    );
    expect(reducedMotionBlocks?.length).toBeGreaterThan(0);
    expect(
      reducedMotionBlocks?.some(
        (block) =>
          block.includes(".tf-agent-step--streaming .tf-agent-step__dot") &&
          block.includes("animation: none"),
      ),
    ).toBe(true);
  });
});

describe("LiveJsonStreamSlot 与 TeamCollabMemberCard: 进行中卡片补全与 suppressReworkPrompt 透传", () => {
  it("turns 为空时保持单张进行中卡片", () => {
    mockState.useAgentMessageStreamMock.mockReturnValue({
      state: makeStreamState({ entries: [], turnStatus: "running" }),
    });
    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabLiveSlotBody projectId={1} slot={makeSlot()} />
      </I18nProvider>,
    );
    expect(container.querySelectorAll("article.tf-row--agent")).toHaveLength(1);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent(
      "流式接收 JSON 事件中…",
    );
  });

  it("turns 非空且末条为 user 时补渲染进行中卡片且不重复 liveStatus", () => {
    mockState.useAgentMessageStreamMock.mockReturnValue({
      state: makeStreamState({
        turnStatus: "running",
        entries: [
          {
            id: "u-rework",
            kind: "user_message",
            item: {
              type: "user_message",
              text: "Issue #665: 标题\n\nRework / rerun reason:\n补齐单测\n\nWhen finished, you MUST submit your result...",
            },
          },
          {
            id: "t-1",
            kind: "tool_call",
            item: {
              type: "tool_call",
              callId: "c1",
              name: "read",
              detail: { type: "read", path: "a.ts" },
              status: "running",
            },
          },
        ],
      }),
    });

    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabLiveSlotBody
          projectId={1}
          slot={makeSlot({ isFirstConversationSlot: false })}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("补齐单测")).toBeInTheDocument();
    expect(container.querySelectorAll("article.tf-row--agent")).toHaveLength(1);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent("read: a.ts");

    // 无 liveStatus 时回退默认提示
    mockState.useAgentMessageStreamMock.mockReturnValue({
      state: makeStreamState({
        turnStatus: "running",
        entries: [
          {
            id: "u-rework",
            kind: "user_message",
            item: {
              type: "user_message",
              text: "Issue #665: 标题\n\nRework / rerun reason:\n补齐单测\n\nWhen finished, you MUST submit your result...",
            },
          },
        ],
      }),
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabLiveSlotBody
          projectId={1}
          slot={makeSlot({ isFirstConversationSlot: false })}
        />
      </I18nProvider>,
    );
    expect(container.querySelectorAll("article.tf-row--agent")).toHaveLength(1);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent(
      "流式接收 JSON 事件中…",
    );

    // suppressReworkPrompt=true 时抑制返工气泡，仅剩进行中卡片
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabLiveSlotBody
          projectId={1}
          slot={makeSlot({
            isFirstConversationSlot: false,
            suppressReworkPrompt: true,
          })}
        />
      </I18nProvider>,
    );
    expect(screen.queryByText("补齐单测")).toBeNull();
    expect(container.querySelectorAll("article.tf-row--agent")).toHaveLength(1);
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });

  it("turns 非空且末条为 agent 时不重复追加进行中卡片，并仅在 running 时传 liveStatus", () => {
    const entries: MessageStreamEntry[] = [
      {
        id: "t-1",
        kind: "tool_call",
        item: {
          type: "tool_call",
          callId: "c1",
          name: "read",
          detail: { type: "read", path: "b.ts" },
          status: "running",
        },
      },
      {
        id: "a-1",
        kind: "assistant_message",
        item: { type: "assistant_message", text: "段一" },
      },
      {
        id: "a-2",
        kind: "assistant_message",
        item: { type: "assistant_message", text: "段二" },
      },
    ];
    mockState.useAgentMessageStreamMock.mockReturnValue({
      state: makeStreamState({ entries, turnStatus: "running" }),
    });

    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabLiveSlotBody projectId={1} slot={makeSlot()} />
      </I18nProvider>,
    );
    expect(container.querySelectorAll("article.tf-row--agent")).toHaveLength(1);
    expect(screen.getByText("最新进展")).toBeInTheDocument();
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent("read: b.ts");

    mockState.useAgentMessageStreamMock.mockReturnValue({
      state: makeStreamState({ entries, turnStatus: "idle" }),
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabLiveSlotBody projectId={1} slot={makeSlot()} />
      </I18nProvider>,
    );
    expect(container.querySelectorAll("article.tf-row--agent")).toHaveLength(1);
    expect(screen.getByText("最终回复")).toBeInTheDocument();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("TeamCollabMemberCard 折叠展开对话透传 suppressReworkPrompt 并渲染多段轨道", () => {
    const entries: MessageStreamEntry[] = [
      {
        id: "u-init",
        kind: "user_message",
        item: {
          type: "user_message",
          text: "Issue #665: 标题\n\nRework / rerun reason:\n历史返工原因\n\nWhen finished, you MUST submit your result...",
        },
      },
      {
        id: "a-1",
        kind: "assistant_message",
        item: { type: "assistant_message", text: "历史进展" },
      },
      {
        id: "a-2",
        kind: "assistant_message",
        item: { type: "assistant_message", text: "历史结论" },
      },
    ];
    const settledNode = makeNode({ status: "succeeded" });
    const traceState = {
      loaded: true,
      isLoading: false,
      errorMessage: null,
      entries,
    };

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabMemberCard
          isExpanded
          projectId={1}
          slot={makeSlot({
            node: settledNode,
            phase: "settled",
            isFirstConversationSlot: false,
            suppressReworkPrompt: true,
          })}
          traceState={traceState}
        />
      </I18nProvider>,
    );

    expect(screen.queryByText("历史返工原因")).toBeNull();
    expect(screen.getByText("历史进展")).toBeInTheDocument();
    expect(screen.getByText("历史结论")).toBeInTheDocument();
    expect(screen.getByText("最终回复")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabMemberCard
          isExpanded
          projectId={1}
          slot={makeSlot({
            node: settledNode,
            phase: "settled",
            isFirstConversationSlot: false,
            suppressReworkPrompt: false,
          })}
          traceState={traceState}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("历史返工原因")).toBeInTheDocument();
  });
});
