import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { UserProfileChangedEvent } from "../../../../shared/commands/user-profile-commands";
import type { WorkflowRunNodeRecord } from "../../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import { resetUserProfileAvatarStoreForTests } from "../../../../shared/user-profile/use-user-profile-avatar";
import { clearSessionImagePreviewCacheForTests } from "../../message-stream/use-session-image-preview";
import { clearWorkspaceFileExistenceCacheForTest } from "../../message-stream/use-workspace-file-existence";
import { TeamCollabConversationList } from "./team-collab-conversation-list";
import type {
  TeamCollabConversationTurn,
  TeamCollabMemberSlotItem,
} from "./team-collab-types";

const mockState = vi.hoisted(() => ({
  getUserProfileMock: vi.fn(),
  statProjectWorktreeFileMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: vi.fn((path: string) => `asset://${path}`),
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

const hljsCore = (await import("highlight.js/lib/core")).default;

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
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("TeamCollabConversationList", () => {
  it("省略 isTurnRunning 默认视为 false 同步高亮，isTurnRunning=true 仅节流最后一条 agent turn", () => {
    vi.useFakeTimers();
    const highlightSpy = vi.spyOn(hljsCore, "highlight");
    const slot = makeSlot({ phase: "streaming" });

    const makeAgentTurn = (
      id: string,
      code: string,
    ): TeamCollabConversationTurn => ({
      role: "agent",
      id,
      text: `\`\`\`ts\n${code}`,
      timestamp: null,
      isError: false,
    });

    // 1) 省略 isTurnRunning：默认 false，两条代码块均立即同步高亮、不节流
    const { rerender, unmount } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConversationList
          slot={slot}
          turns={[
            makeAgentTurn("a1", "const a = 1;"),
            makeAgentTurn("a2", "const b = 1;"),
          ]}
        />
      </I18nProvider>,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(2);

    act(() => {
      vi.advanceTimersByTime(16);
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConversationList
          slot={slot}
          turns={[
            makeAgentTurn("a1", "const a = 1;2;"),
            makeAgentTurn("a2", "const b = 1;2;"),
          ]}
        />
      </I18nProvider>,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(4);
    unmount();

    // 2) isTurnRunning={true}：前置 agent turn 立即同步高亮，仅最后一条 turn 进入 150ms 节流
    highlightSpy.mockClear();
    const { rerender: rerenderRunning } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConversationList
          isTurnRunning
          slot={slot}
          turns={[
            makeAgentTurn("r1", "const x = 1;"),
            makeAgentTurn("r2", "const y = 1;"),
          ]}
        />
      </I18nProvider>,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(2);

    // 16ms 仅更新前置 r1 -> index !== turns.length - 1 -> 立即同步重高亮
    act(() => {
      vi.advanceTimersByTime(16);
    });
    rerenderRunning(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConversationList
          isTurnRunning
          slot={slot}
          turns={[
            makeAgentTurn("r1", "const x = 1;2;"),
            makeAgentTurn("r2", "const y = 1;"),
          ]}
        />
      </I18nProvider>,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(3);

    // 再 16ms 仅更新最后一条 r2 -> 节流窗口内不立即触发 hljs.highlight
    act(() => {
      vi.advanceTimersByTime(16);
    });
    rerenderRunning(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConversationList
          isTurnRunning
          slot={slot}
          turns={[
            makeAgentTurn("r1", "const x = 1;2;"),
            makeAgentTurn("r2", "const y = 1;2;"),
          ]}
        />
      </I18nProvider>,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(3);

    // 节流定时器到期后补齐尾条高亮
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(highlightSpy).toHaveBeenCalledTimes(4);

    // 末尾为 user turn 时，非末尾 agent turn（r2）即使 isTurnRunning=true 也不节流
    act(() => {
      vi.advanceTimersByTime(16);
    });
    rerenderRunning(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConversationList
          isTurnRunning
          slot={slot}
          turns={[
            makeAgentTurn("r1", "const x = 1;2;"),
            makeAgentTurn("r2", "const y = 1;2;3;"),
            {
              role: "user",
              id: "u-tail",
              text: "继续检查",
              timestamp: null,
              isInitialIssuePrompt: false,
              isRework: false,
              receiptStatus: "none",
            },
          ]}
        />
      </I18nProvider>,
    );
    expect(highlightSpy).toHaveBeenCalledTimes(5);
  });

  it("覆盖三级时间戳回退链、错误提示、sessionId 门控与共享图片灯箱", async () => {
    const user = userEvent.setup();
    const onOpenMemberTab = vi.fn();
    const tsTurn = 1_700_000_010_000;
    const tsFinished = 1_700_000_050_000;
    const tsStarted = 1_700_000_090_000;

    const turns: TeamCollabConversationTurn[] = [
      {
        role: "user",
        id: "u-img",
        text: "https://example.com/user-pic.png",
        timestamp: null,
        isInitialIssuePrompt: true,
        isRework: false,
        receiptStatus: "none",
      },
      {
        role: "agent",
        id: "a-ts",
        text: "![架构图](https://example.com/arch-pic.png)",
        timestamp: tsTurn,
        isError: false,
      },
      {
        role: "agent",
        id: "a-err",
        text: "执行失败：超时",
        timestamp: null,
        isError: true,
      },
    ];

    const slot = makeSlot({
      phase: "settled",
      sessionId: 502,
      startedAt: tsStarted,
      finishedAt: tsFinished,
    });

    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConversationList
          slot={slot}
          turns={turns}
          onOpenMemberTab={onOpenMemberTab}
        />
      </I18nProvider>,
    );

    const agentRows = container.querySelectorAll("article.tf-row--agent");
    expect(agentRows).toHaveLength(2);
    expect(agentRows[0].querySelector(".tf-time")?.textContent).not.toBe(
      agentRows[1].querySelector(".tf-time")?.textContent,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("执行失败：超时");

    await user.click(
      agentRows[0].querySelector('button[aria-label="在 Tab 打开会话"]')!,
    );
    expect(onOpenMemberTab).toHaveBeenCalledWith(502, slot.node);

    // 用户图片与 Agent 行内图片均共享灯箱预览并可关闭
    await user.click(
      container.querySelector(".agents-message__user-thumb-btn")!,
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "关闭图片预览" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.click(
      container.querySelector(".agents-message__inline-image-trigger")!,
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "关闭图片预览" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    // finishedAt 为 null 回退到 startedAt；sessionId <= 0 隐藏打开会话按钮
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConversationList
          slot={{
            ...slot,
            finishedAt: null,
            startedAt: tsStarted,
            sessionId: 0,
          }}
          turns={[turns[2]]}
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".tf-time")?.textContent).toBeTruthy();
    expect(
      container.querySelector('button[aria-label="在 Tab 打开会话"]'),
    ).toBeNull();

    // 三级时间戳全为空时不渲染 .tf-time
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabConversationList
          slot={{
            ...slot,
            finishedAt: null,
            startedAt: null,
            sessionId: null,
          }}
          turns={[turns[2]]}
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".tf-time")).toBeNull();
  });
});
