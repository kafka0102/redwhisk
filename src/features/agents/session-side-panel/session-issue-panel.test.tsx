import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentSessionListItem } from "../agent-session-commands";
import { listIssues } from "../../issues/issue-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { SessionIssuePanel } from "./session-issue-panel";
import { SessionSidePanel } from "./session-side-panel";

vi.mock("../../issues/issue-commands", () => ({
  listIssues: vi.fn(),
}));

const listIssuesMock = vi.mocked(listIssues);

function renderPanel(session: AgentSessionListItem): void {
  listIssuesMock.mockResolvedValue({
    issues: [
      {
        id: 8,
        number: 8,
        projectId: 1,
        title: "Demo",
        description: "desc",
        attachments: [],
        labels: [],
        status: "running",
        linkedSessionId: 12,
        linkedSessionStatus: "running",
        linkedSessionAttention: "none",
        linkedSessionLogPath: "/tmp/session.log",
        linkedSessionLatestOutput: null,
        linkedSessionAgentProfileId: null,
        linkedSessionDisplayMode: null,
        linkedSessionProviderSessionId: null,
        linkedSessionAgentType: null,
        createdAt: 1,
        updatedAt: 1,
        statusChangedAt: 1,
      },
    ],
  });
  render(
    <I18nProvider fixedLocale="zh">
      <SessionIssuePanel
        issueId={8}
        issueTitle="Demo"
        projectId={1}
        session={session}
        onOpenIssue={() => undefined}
      />
    </I18nProvider>,
  );
}

function runParameterLabels(): string[] {
  const heading = screen.getByRole("heading", { name: "运行参数" });
  const card = heading.closest("section");
  if (!card) {
    throw new Error("运行参数卡片不存在");
  }
  return Array.from(card.querySelectorAll("dt")).map(
    (item) => item.textContent ?? "",
  );
}

function sessionInfoLabels(): string[] {
  const heading = screen.getByRole("heading", { name: "会话信息" });
  const card = heading.closest("section");
  if (!card) {
    throw new Error("会话信息卡片不存在");
  }
  return Array.from(card.querySelectorAll("dt")).map(
    (item) => item.textContent ?? "",
  );
}

function sessionInfoValue(label: string): string {
  const heading = screen.getByRole("heading", { name: "会话信息" });
  const card = heading.closest("section");
  if (!card) {
    throw new Error("会话信息卡片不存在");
  }
  const row = Array.from(card.querySelectorAll("div")).find(
    (item) => item.querySelector("dt")?.textContent === label,
  );
  return row?.querySelector("dd")?.textContent ?? "";
}

function runParameterValue(label: string): string {
  const heading = screen.getByRole("heading", { name: "运行参数" });
  const card = heading.closest("section");
  if (!card) {
    throw new Error("运行参数卡片不存在");
  }
  const row = Array.from(card.querySelectorAll("div")).find(
    (item) => item.querySelector("dt")?.textContent === label,
  );
  return row?.querySelector("dd")?.textContent ?? "";
}

describe("SessionIssuePanel 运行参数模型", () => {
  it("shows startup model under agent", async () => {
    renderPanel(makeAgentSession());
    await waitFor(() => {
      expect(screen.getByText("Demo")).toBeInTheDocument();
    });
    const labels = runParameterLabels();
    expect(labels.indexOf("模型")).toBe(labels.indexOf("智能体") + 1);
    expect(runParameterValue("模型")).toBe("gpt-5.5");
  });

  it("shows a dash when startup model is empty", async () => {
    renderPanel(makeAgentSession({ startupModel: null }));
    await waitFor(() => {
      expect(screen.getByText("Demo")).toBeInTheDocument();
    });
    expect(runParameterValue("模型")).toBe("-");
  });
});

describe("SessionIssuePanel 开发模式", () => {
  it("shows the worktree branch and adds the 分支目录 row right after", async () => {
    renderPanel(
      makeAgentSession({
        workspaceMode: "worktree",
        workspaceBranch: "issue-299-redwhisk",
        workspacePath: "/tmp/repo/.worktrees/issue-299-redwhisk",
        workingDir: "/tmp/repo",
      }),
    );
    await waitFor(() => {
      expect(screen.getByText("Demo")).toBeInTheDocument();
    });

    const labels = runParameterLabels();
    expect(runParameterValue("开发模式")).toBe("工作树 (issue-299-redwhisk)");
    expect(labels[labels.indexOf("开发模式") + 1]).toBe("分支目录");
    expect(runParameterValue("分支目录")).toBe(
      "/tmp/repo/.worktrees/issue-299-redwhisk",
    );
  });

  it("falls back to the origin branch when the workspace branch is missing", async () => {
    renderPanel(
      makeAgentSession({
        workspaceMode: "worktree",
        workspaceBranch: null,
        originBranch: "issue-299-redwhisk",
      }),
    );
    await waitFor(() => {
      expect(screen.getByText("Demo")).toBeInTheDocument();
    });
    expect(runParameterValue("开发模式")).toBe("工作树 (issue-299-redwhisk)");
  });

  it("falls back to the working dir then 无 for the 分支目录 row", async () => {
    renderPanel(
      makeAgentSession({
        workspaceMode: "worktree",
        workspacePath: null,
        workingDir: "/tmp/fallback-repo",
      }),
    );
    await waitFor(() => {
      expect(screen.getByText("Demo")).toBeInTheDocument();
    });
    expect(runParameterValue("分支目录")).toBe("/tmp/fallback-repo");
  });

  it("shows 无 for the 分支目录 row when both paths are empty", async () => {
    renderPanel(
      makeAgentSession({
        workspaceMode: "worktree",
        workspacePath: "   ",
        workingDir: "",
      }),
    );
    await waitFor(() => {
      expect(screen.getByText("Demo")).toBeInTheDocument();
    });
    expect(runParameterValue("分支目录")).toBe("无");
  });

  it("keeps the current branch form and hides the 分支目录 row", async () => {
    renderPanel(
      makeAgentSession({
        workspaceMode: "current_branch",
        workspaceBranch: "main",
        workspacePath: "/tmp/repo/.worktrees/issue-299-redwhisk",
      }),
    );
    await waitFor(() => {
      expect(screen.getByText("Demo")).toBeInTheDocument();
    });
    expect(runParameterValue("开发模式")).toBe("当前分支 (main)");
    expect(runParameterLabels()).not.toContain("分支目录");
  });
});

describe("SessionIssuePanel Session Token 消耗", () => {
  it("shows five token rows under session status as dashes when usage is missing", async () => {
    renderPanel(makeAgentSession());
    await waitFor(() => {
      expect(screen.getByText("Demo")).toBeInTheDocument();
    });
    const labels = sessionInfoLabels();
    const statusIndex = labels.indexOf("会话状态");
    expect(labels.slice(statusIndex + 1, statusIndex + 6)).toEqual([
      "总计",
      "输入",
      "输出",
      "缓存",
      "缓存命中率",
    ]);
    expect(sessionInfoValue("总计")).toBe("-");
    expect(sessionInfoValue("输入")).toBe("-");
    expect(sessionInfoValue("输出")).toBe("-");
    expect(sessionInfoValue("缓存")).toBe("-");
    expect(sessionInfoValue("缓存命中率")).toBe("-");
  });

  it("formats received usage including zero", async () => {
    renderPanel(
      makeAgentSession({
        tokenInput: 3000,
        tokenOutput: 0,
        tokenCache: 1000,
      }),
    );
    await waitFor(() => {
      expect(screen.getByText("Demo")).toBeInTheDocument();
    });
    expect(sessionInfoValue("总计")).toBe("4K");
    expect(sessionInfoValue("输入")).toBe("3K");
    expect(sessionInfoValue("输出")).toBe("0K");
    expect(sessionInfoValue("缓存")).toBe("1K");
    expect(sessionInfoValue("缓存命中率")).toBe("25%");
  });
});

describe("SessionIssuePanel & SessionSidePanel 独立 Session (issueId === null)", () => {
  beforeEach(() => {
    listIssuesMock.mockReset();
  });

  it("skips listIssues, hides Issue card, and keeps run parameters and session info when issueId is null", async () => {
    render(
      <I18nProvider fixedLocale="zh">
        <SessionIssuePanel
          issueId={null as unknown as number}
          issueTitle={null as unknown as string}
          projectId={1}
          session={makeAgentSession({
            issueId: null,
            issueTitle: null,
            issueStatus: null,
          })}
          onOpenIssue={() => undefined}
        />
      </I18nProvider>,
    );

    expect(listIssuesMock).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("heading", { name: "Issue 基本信息" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "运行参数" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "会话信息" }),
    ).toBeInTheDocument();
    expect(runParameterValue("模型")).toBe("gpt-5.5");
  });

  it("renders Session as first tab in SessionSidePanel for standalone session (linkedIssue === null)", () => {
    render(
      <I18nProvider fixedLocale="zh">
        <SessionSidePanel
          activeTab="issue"
          changes={[]}
          changesErrorMessage={null}
          commitHistory={[]}
          isCommitFromWorktree={false}
          commitHistoryErrorMessage={null}
          fileTree={[]}
          fileTreeErrorMessage={null}
          isChangesLoading={false}
          isCommitHistoryLoading={false}
          isFileTreeLoading={false}
          isCommittedChangesExpanded={false}
          isUncommittedChangesExpanded={false}
          linkedIssue={null}
          session={makeAgentSession({
            issueId: null,
            issueTitle: null,
            issueStatus: null,
          })}
          onActiveTabChange={() => undefined}
          onOpenChangedFile={() => undefined}
          onOpenCommittedChangedFile={() => undefined}
          onOpenIssue={() => undefined}
          onOpenFile={() => undefined}
          onToggleCommittedChangesExpanded={() => undefined}
          onToggleUncommittedChangesExpanded={() => undefined}
          projectId={1}
        />
      </I18nProvider>,
    );

    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "Session",
      "变更",
      "文件",
    ]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(
      screen.getByRole("heading", { name: "运行参数" }),
    ).toBeInTheDocument();
  });

  it("allows switching to 变更 and 文件 tabs in standalone session and keeps Issue tab for linked issue", async () => {
    listIssuesMock.mockResolvedValue({
      issues: [
        {
          id: 8,
          number: 8,
          projectId: 1,
          title: "Linked Issue",
          description: "desc",
          attachments: [],
          labels: [],
          status: "running",
          linkedSessionId: 12,
          linkedSessionStatus: "running",
          linkedSessionAttention: "none",
          linkedSessionLogPath: "/tmp/session.log",
          linkedSessionLatestOutput: null,
          linkedSessionAgentProfileId: null,
          linkedSessionDisplayMode: null,
          linkedSessionProviderSessionId: null,
          linkedSessionAgentType: null,
          createdAt: 1,
          updatedAt: 1,
          statusChangedAt: 1,
        },
      ],
    });

    const onActiveTabChange = vi.fn();
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SessionSidePanel
          activeTab="issue"
          changes={[]}
          changesErrorMessage={null}
          commitHistory={[]}
          isCommitFromWorktree={false}
          commitHistoryErrorMessage={null}
          fileTree={[]}
          fileTreeErrorMessage={null}
          isChangesLoading={false}
          isCommitHistoryLoading={false}
          isFileTreeLoading={false}
          isCommittedChangesExpanded={false}
          isUncommittedChangesExpanded={false}
          linkedIssue={null}
          session={makeAgentSession({
            issueId: null,
            issueTitle: null,
            issueStatus: null,
          })}
          onActiveTabChange={onActiveTabChange}
          onOpenChangedFile={() => undefined}
          onOpenCommittedChangedFile={() => undefined}
          onOpenIssue={() => undefined}
          onOpenFile={() => undefined}
          onToggleCommittedChangesExpanded={() => undefined}
          onToggleUncommittedChangesExpanded={() => undefined}
          projectId={1}
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("tab", { name: "变更" }));
    expect(onActiveTabChange).toHaveBeenCalledWith("changes");
    fireEvent.click(screen.getByRole("tab", { name: "文件" }));
    expect(onActiveTabChange).toHaveBeenCalledWith("files");

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionSidePanel
          activeTab="issue"
          changes={[]}
          changesErrorMessage={null}
          commitHistory={[]}
          isCommitFromWorktree={false}
          commitHistoryErrorMessage={null}
          fileTree={[]}
          fileTreeErrorMessage={null}
          isChangesLoading={false}
          isCommitHistoryLoading={false}
          isFileTreeLoading={false}
          isCommittedChangesExpanded={false}
          isUncommittedChangesExpanded={false}
          linkedIssue={{
            issueId: 8,
            issueNumber: 8,
            issueStatus: "running",
            issueTitle: "Linked Issue",
          }}
          session={makeAgentSession()}
          onActiveTabChange={onActiveTabChange}
          onOpenChangedFile={() => undefined}
          onOpenCommittedChangedFile={() => undefined}
          onOpenIssue={() => undefined}
          onOpenFile={() => undefined}
          onToggleCommittedChangesExpanded={() => undefined}
          onToggleUncommittedChangesExpanded={() => undefined}
          projectId={1}
        />
      </I18nProvider>,
    );

    const linkedTabs = screen.getAllByRole("tab");
    expect(linkedTabs.map((tab) => tab.textContent)).toEqual([
      "Issue",
      "变更",
      "文件",
    ]);
    await waitFor(() => {
      expect(listIssuesMock).toHaveBeenCalledWith({ projectId: 1 });
    });
    expect(
      screen.getByRole("heading", { name: "Issue 信息" }),
    ).toBeInTheDocument();
  });
});
