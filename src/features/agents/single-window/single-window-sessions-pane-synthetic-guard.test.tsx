import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { listSessionSkillReceipts } from "../../../shared/agent-skills/managed-skill-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { switchAgentSessionDisplayMode } from "../agent-session-commands";
import {
  getProjectWorktreeChanges,
  getProjectWorktreeCommitHistory,
  getProjectWorktreeFileTree,
} from "../session-workspace/session-workspace-commands";
import type { SessionWorkspaceMemberTab } from "../session-workspace/session-workspace-tabs";
import { clearSessionWorkspaceCacheForTest } from "../session-workspace/use-session-workspace-cache";
import { clearSessionToolTabsCacheForTest } from "../use-session-tool-tabs";
import { SingleWindowSessionsPane } from "./single-window-sessions-pane";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => undefined)),
}));
vi.mock("../agent-session-commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../agent-session-commands")>()),
  switchAgentSessionDisplayMode: vi.fn(),
}));
vi.mock("../../../shared/agent-skills/managed-skill-commands", () => ({
  listSessionSkillReceipts: vi.fn().mockResolvedValue({ receipts: [] }),
}));
vi.mock("../../../shared/issues/issue-query-commands", () => ({
  ISSUE_SYNC_CHANGED_EVENT: "issue-sync-changed",
  ISSUE_DETAIL_CHANGED_EVENT: "issue-detail-changed",
  fetchIssueByIdCached: vi.fn().mockResolvedValue({
    id: 40,
    projectId: 7,
    number: 40,
    title: "合成工作流卡片",
    description: "",
    attachments: [],
    status: "running",
    labels: [],
    linkedSessionId: null,
    linkedSessionStatus: null,
    linkedSessionAttention: null,
    linkedSessionLogPath: null,
    linkedSessionLatestOutput: null,
    linkedSessionAgentProfileId: null,
    linkedSessionDisplayMode: null,
    linkedSessionProviderSessionId: null,
    linkedSessionAgentType: null,
    createdAt: 1,
    updatedAt: 1,
    statusChangedAt: 1,
    parentIssueId: null,
    stage: 0,
  }),
  invalidateIssueQueryCacheForProject: vi.fn(),
  invalidateIssueQueryCacheEntry: vi.fn(),
}));
vi.mock("../session-workspace/session-workspace-commands", () => ({
  getProjectWorktreeChanges: vi.fn().mockResolvedValue({
    signature: "empty",
    files: [],
  }),
  getProjectWorktreeCommitHistory: vi.fn().mockResolvedValue({
    signature: "empty",
    commits: [],
    isWorktree: false,
    hasMore: false,
  }),
  getProjectWorktreeFileTree: vi.fn().mockResolvedValue({
    signature: "empty",
    entries: [],
  }),
  readProjectWorktreeDiff: vi.fn(),
  readProjectWorktreeFile: vi.fn(),
}));
vi.mock("../session-pane/session-workspace-pane", () => ({
  SessionWorkspacePane: ({
    workspace,
    memberTabs = [],
    onSelectWorkspaceTab,
  }: {
    workspace: { sessionId: number; activeWorkspaceTab?: string };
    memberTabs?: SessionWorkspaceMemberTab[];
    onSelectWorkspaceTab: (sessionId: number, tab: string) => void;
  }) => (
    <div data-testid={`mock-workspace-${workspace.sessionId}`}>
      {memberTabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          onClick={() => onSelectWorkspaceTab(workspace.sessionId, tab.id)}
        >
          {`select-${tab.id}`}
        </button>
      ))}
    </div>
  ),
}));

const changesMock = vi.mocked(getProjectWorktreeChanges);
const commitsMock = vi.mocked(getProjectWorktreeCommitHistory);
const fileTreeMock = vi.mocked(getProjectWorktreeFileTree);
const skillReceiptsMock = vi.mocked(listSessionSkillReceipts);
const switchDisplayModeMock = vi.mocked(switchAgentSessionDisplayMode);

function makeMemberTab(
  sessionId: number,
  label: string,
): SessionWorkspaceMemberTab {
  return {
    id: `member:${sessionId}`,
    sessionId,
    label,
    status: "running",
    content: <div data-testid={`member-content-${sessionId}`} />,
  };
}

describe("SingleWindowSessionsPane sessionId <= 0 守卫", () => {
  beforeEach(() => {
    clearSessionWorkspaceCacheForTest();
    clearSessionToolTabsCacheForTest();
    changesMock.mockClear();
    commitsMock.mockClear();
    fileTreeMock.mockClear();
    skillReceiptsMock.mockClear();
    switchDisplayModeMock.mockReset();
  });

  it("选中合成会话 -30 并展开右侧栏时，不触发技能回执与 worktree 变更/提交历史/文件树请求", async () => {
    const user = userEvent.setup();
    const syntheticSession = makeAgentSession({
      sessionId: -30,
      projectId: 7,
      issueId: 40,
      issueNumber: 40,
      issueTitle: "合成工作流卡片",
      issueStatus: "running",
      status: "running",
    });

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[syntheticSession]}
          isActivityVisible={true}
          refreshSessions={vi.fn().mockResolvedValue([syntheticSession])}
          selectedSession={syntheticSession}
          setAllSessions={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(
      container.querySelector('[data-rail-tab="changes"]') as HTMLElement,
    );
    expect(changesMock).not.toHaveBeenCalled();
    expect(commitsMock).not.toHaveBeenCalled();
    expect(fileTreeMock).not.toHaveBeenCalled();
    expect(skillReceiptsMock).not.toHaveBeenCalled();

    await user.click(
      container.querySelector('[data-rail-tab="files"]') as HTMLElement,
    );
    expect(fileTreeMock).not.toHaveBeenCalled();
    expect(changesMock).not.toHaveBeenCalled();

    await user.click(
      container.querySelector('[data-rail-tab="issue"]') as HTMLElement,
    );
    expect(
      await screen.findByTestId("session-skill-receipts-empty"),
    ).toBeInTheDocument();
    expect(skillReceiptsMock).not.toHaveBeenCalled();
    expect(changesMock).not.toHaveBeenCalled();
    expect(commitsMock).not.toHaveBeenCalled();
    expect(fileTreeMock).not.toHaveBeenCalled();
  });

  it("对 sessionId <= 0 的成员 Tab 触发模式切换时不调用 switchAgentSessionDisplayMode", async () => {
    const user = userEvent.setup();
    const rep = makeAgentSession({
      sessionId: 100,
      projectId: 7,
      agentType: "claude",
      displayMode: "json",
      status: "running",
    });
    const nonPositiveMember = makeAgentSession({
      sessionId: 0,
      projectId: 7,
      agentType: "claude",
      displayMode: "json",
      status: "running",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[rep, nonPositiveMember]}
          memberTabsBySessionId={{
            100: [makeMemberTab(0, "占位成员")],
          }}
          refreshSessions={vi.fn().mockResolvedValue([rep, nonPositiveMember])}
          selectedSession={rep}
          setAllSessions={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "select-member:0" }));
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "当前 Tab 切换 TUI" }),
    );

    expect(switchDisplayModeMock).not.toHaveBeenCalled();
  });
});
