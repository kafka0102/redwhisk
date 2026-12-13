import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import * as managedSkillCommands from "../../../shared/agent-skills/managed-skill-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import type { AgentSessionListItem } from "../agent-session-commands";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import { clearSessionWorkspaceCacheForTest } from "../session-workspace/use-session-workspace-cache";
import { clearSessionToolTabsCacheForTest } from "../use-session-tool-tabs";
import { SingleWindowSessionsPane } from "./single-window-sessions-pane";

vi.mock("../../issues/issue-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../issues/issue-commands")>();
  return {
    ...actual,
    listIssues: vi.fn().mockResolvedValue({ issues: [] }),
  };
});

vi.mock("../session-pane/session-workspace-pane", () => ({
  SessionWorkspacePane: ({
    topbarRightActions,
    workspace,
    memberTabs = [],
    onSessionSubagentsChange,
  }: {
    topbarRightActions?: ReactNode;
    workspace: {
      sessionId: number;
      activeWorkspaceTab?: string;
    };
    memberTabs?: Array<{ id: string; label: string }>;
    onSessionSubagentsChange?: (
      sessionId: number,
      subagents: SubagentDisplayItem[],
    ) => void;
  }) => (
    <div
      data-active-workspace-tab={workspace.activeWorkspaceTab ?? "session"}
      data-member-tabs={memberTabs.map((m) => m.id).join(",")}
      data-testid={`mock-workspace-${workspace.sessionId}`}
    >
      <div className="session-workspace-tabs__right-actions">
        {topbarRightActions}
      </div>
      <button
        type="button"
        onClick={() =>
          onSessionSubagentsChange?.(workspace.sessionId, [
            {
              subagentId: "sub-1",
              title: "Codebase Scanner",
              status: "running",
              isRunning: true,
              latestSummary: "扫描中",
              lastActivityOrder: 1,
              endedOrder: null,
              startedAtMs: 1_700_000_000_000,
              endedAtMs: null,
              ordinal: 1,
            },
          ])
        }
      >
        emit-subagent
      </button>
    </div>
  ),
}));

vi.mock("../session-workspace/session-workspace-commands", () => ({
  getProjectWorktreeChanges: vi.fn().mockResolvedValue({
    signature: "changes-empty",
    files: [],
  }),
  getProjectWorktreeCommitHistory: vi.fn().mockResolvedValue({
    signature: "commits-empty",
    commits: [],
    isWorktree: false,
    hasMore: false,
  }),
  getProjectWorktreeFileTree: vi.fn().mockResolvedValue({
    signature: "tree-empty",
    entries: [],
  }),
  readProjectWorktreeDiff: vi.fn(),
  readProjectWorktreeFile: vi.fn(),
}));

describe("SingleWindowSessionsPane right rail & drawer integration", () => {
  beforeEach(() => {
    clearSessionWorkspaceCacheForTest();
    clearSessionToolTabsCacheForTest();
    vi.restoreAllMocks();
    vi.spyOn(
      managedSkillCommands,
      "listSessionSkillReceipts",
    ).mockResolvedValue({ receipts: [] });
  });

  it("hides legacy PanelRight topbar button, opens drawers via 38px rail, forwards teamMembersBySessionId & onPromoteToWorkflow, and opens member/subagent tabs", async () => {
    const user = userEvent.setup();
    const session: AgentSessionListItem = makeAgentSession({
      sessionId: 88,
      projectId: 5,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      title: "协作执行",
      status: "running",
    });
    const onPromoteToWorkflow = vi.fn();

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[session]}
          executionMetaBySessionId={{
            88: { kind: "team", teamName: "交付小队" },
          }}
          memberTabsBySessionId={{
            88: [
              {
                id: "member:501",
                sessionId: 501,
                label: "实现者",
                status: "running",
                content: <div>Member</div>,
              },
            ],
          }}
          refreshSessions={vi.fn().mockResolvedValue([session])}
          selectedSession={session}
          setAllSessions={vi.fn()}
          teamMembersBySessionId={{
            88: [
              {
                nodeId: "node-1",
                name: "实现者",
                status: "running",
                sessionId: 501,
                startedAtLabel: "10:00",
                durationLabel: "30s",
              },
            ],
          }}
        />
      </I18nProvider>,
    );

    // 顶栏旧 PanelRight 按钮已隐藏，默认不展开右侧抽屉
    expect(screen.queryByRole("button", { name: "打开会话侧边栏" })).toBeNull();
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(
      screen.getByRole("navigation", { name: "右侧辅助栏" }),
    ).toBeInTheDocument();

    // 通过右侧窄栏打开「执行信息」抽屉；未传 onPromoteToWorkflow 时不显示按钮
    await user.click(screen.getByRole("button", { name: "执行信息" }));
    expect(screen.getByRole("complementary")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "转为工作流并建 Issue" }),
    ).toBeNull();

    // 传入 onPromoteToWorkflow 后显示并触发带 sessionId 的回调
    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[session]}
          executionMetaBySessionId={{
            88: { kind: "team", teamName: "交付小队" },
          }}
          memberTabsBySessionId={{
            88: [
              {
                id: "member:501",
                sessionId: 501,
                label: "实现者",
                status: "running",
                content: <div>Member</div>,
              },
            ],
          }}
          refreshSessions={vi.fn().mockResolvedValue([session])}
          selectedSession={session}
          setAllSessions={vi.fn()}
          teamMembersBySessionId={{
            88: [
              {
                nodeId: "node-1",
                name: "实现者",
                status: "running",
                sessionId: 501,
                startedAtLabel: "10:00",
                durationLabel: "30s",
              },
            ],
          }}
          onPromoteToWorkflow={onPromoteToWorkflow}
        />
      </I18nProvider>,
    );

    await user.click(
      screen.getByRole("button", { name: "转为工作流并建 Issue" }),
    );
    expect(onPromoteToWorkflow).toHaveBeenCalledWith(88);

    // 切到「小队成员」抽屉并点击成员卡片 → 激活中间 member:501 Tab
    await user.click(screen.getByRole("button", { name: "小队成员" }));
    expect(
      document.querySelector(".exec-right-drawer__title")?.textContent,
    ).toBe("小队成员");
    await user.click(screen.getByRole("button", { name: /实现者/ }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-workspace-88")).toHaveAttribute(
        "data-active-workspace-tab",
        "member:501",
      );
    });

    // 非小队会话通过 Subagent 卡片点击打开中间 subagent:sub-1 Tab
    const agentSession: AgentSessionListItem = makeAgentSession({
      sessionId: 99,
      projectId: 5,
      issueId: 12,
      issueNumber: 12,
      issueTitle: "Agent Task",
      title: "Agent Task",
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[agentSession]}
          refreshSessions={vi.fn().mockResolvedValue([agentSession])}
          selectedSession={agentSession}
          setAllSessions={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "emit-subagent" }));
    await user.click(screen.getByRole("button", { name: "Subagent" }));
    await user.click(screen.getByRole("button", { name: /Codebase Scanner/ }));
    await waitFor(() => {
      expect(screen.getByTestId("mock-workspace-99")).toHaveAttribute(
        "data-active-workspace-tab",
        "subagent:sub-1",
      );
    });
  });

  it("keeps 4th rail drawer on team members when only executionMetaBySessionId kind='team' is provided", async () => {
    const user = userEvent.setup();
    const session: AgentSessionListItem = makeAgentSession({
      sessionId: 188,
      projectId: 5,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      title: "仅团队元信息",
      status: "running",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[session]}
          executionMetaBySessionId={{
            188: { kind: "team", teamName: "独立小队" },
          }}
          refreshSessions={vi.fn().mockResolvedValue([session])}
          selectedSession={session}
          setAllSessions={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "小队成员" }));
    expect(screen.getByRole("complementary")).toBeInTheDocument();
    expect(
      document.querySelector(".exec-right-drawer__title")?.textContent,
    ).toBe("小队成员");
  });

  it("keeps 4th rail drawer on members panel when only non-empty teamMembersBySessionId is provided", async () => {
    const user = userEvent.setup();
    const session: AgentSessionListItem = makeAgentSession({
      sessionId: 189,
      projectId: 5,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      title: "仅成员列表",
      status: "running",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowSessionsPane
          allSessions={[session]}
          refreshSessions={vi.fn().mockResolvedValue([session])}
          selectedSession={session}
          setAllSessions={vi.fn()}
          teamMembersBySessionId={{
            189: [
              {
                nodeId: "node-only",
                name: "孤立成员",
                status: "running",
                sessionId: 601,
              },
            ],
          }}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Subagent" }));
    expect(screen.getByRole("complementary")).toBeInTheDocument();
    expect(
      document.querySelector(".exec-right-drawer__title")?.textContent,
    ).toBe("Subagent");
    expect(
      screen.getByRole("button", { name: /孤立成员/ }),
    ).toBeInTheDocument();
  });
});
