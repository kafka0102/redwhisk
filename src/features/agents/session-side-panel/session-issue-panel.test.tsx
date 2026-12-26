import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentSessionListItem } from "../agent-session-commands";
import { fetchIssueByIdCached } from "../../../shared/issues/issue-query-commands";
import { writeClipboardText } from "../../../shared/commands/clipboard-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { toast } from "../../../shared/toast";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { SessionIssuePanel } from "./session-issue-panel";
import { clearSessionSkillReceiptsCacheForTest } from "./session-skill-receipts-cache";
import { SessionSidePanel } from "./session-side-panel";

vi.mock("../../../shared/issues/issue-query-commands", () => ({
  ISSUE_SYNC_CHANGED_EVENT: "issue-sync-changed",
  ISSUE_DETAIL_CHANGED_EVENT: "issue-detail-changed",
  fetchIssueByIdCached: vi.fn(),
  invalidateIssueQueryCacheForProject: vi.fn(),
  invalidateIssueQueryCacheEntry: vi.fn(),
}));

vi.mock("../../../shared/commands/clipboard-commands", () => ({
  writeClipboardText: vi.fn(),
}));

vi.mock("../../../shared/toast", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
    update: vi.fn(),
  },
}));

const fetchIssueByIdCachedMock = vi.mocked(fetchIssueByIdCached);
const writeClipboardTextMock = vi.mocked(writeClipboardText);
const toastErrorMock = vi.mocked(toast.error);

function renderPanel(session: AgentSessionListItem): void {
  fetchIssueByIdCachedMock.mockResolvedValue({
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
    parentIssueId: null,
    stage: 0,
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

function runParameterCell(label: string): HTMLElement {
  const heading = screen.getByRole("heading", { name: "运行参数" });
  const card = heading.closest("section");
  if (!card) {
    throw new Error("运行参数卡片不存在");
  }
  const row = Array.from(card.querySelectorAll("div")).find(
    (item) => item.querySelector("dt")?.textContent === label,
  );
  const cell = row?.querySelector("dd");
  if (!cell) {
    throw new Error(`运行参数行不存在: ${label}`);
  }
  return cell;
}

describe("SessionIssuePanel 运行参数模型", () => {
  it("shows startup model under agent", async () => {
    renderPanel(makeAgentSession());
    await waitFor(() => {
      expect(screen.getByText("Demo")).toBeInTheDocument();
    });
    const labels = runParameterLabels();
    expect(labels.indexOf("模型")).toBe(labels.indexOf("智能体") + 1);
    const cell = runParameterCell("模型");
    expect(cell.textContent).toBe("gpt-5.5");
    expect(cell).not.toHaveAttribute("title");
  });

  it("D6: prefers startupModelDisplayName with actual startupModel as title tooltip", async () => {
    renderPanel(
      makeAgentSession({
        startupModel: "gemini-pro-orchestrator-neon",
        startupModelDisplayName: "Orchestrator (Neon)",
      }),
    );
    await waitFor(() => {
      expect(screen.getByText("Demo")).toBeInTheDocument();
    });
    const cell = runParameterCell("模型");
    expect(cell.textContent).toBe("Orchestrator (Neon)");
    expect(cell).toHaveAttribute("title", "gemini-pro-orchestrator-neon");
  });

  it("shows a dash when startup model is empty", async () => {
    renderPanel(
      makeAgentSession({ startupModel: null, startupModelDisplayName: null }),
    );
    await waitFor(() => {
      expect(screen.getByText("Demo")).toBeInTheDocument();
    });
    const cell = runParameterCell("模型");
    expect(cell.textContent).toBe("-");
    expect(cell).not.toHaveAttribute("title");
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
    fetchIssueByIdCachedMock.mockReset();
    clearSessionSkillReceiptsCacheForTest();
  });

  it("skips fetchIssueByIdCached, hides Issue card, and keeps run parameters and session info when issueId is null", async () => {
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

    expect(fetchIssueByIdCachedMock).not.toHaveBeenCalled();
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

  it("renders 会话 as first tab in SessionSidePanel for standalone session (linkedIssue === null)", () => {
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
      "会话",
      "变更",
      "文件",
    ]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(
      screen.getByRole("heading", { name: "运行参数" }),
    ).toBeInTheDocument();
  });

  it("allows switching to 变更 and 文件 tabs in standalone session and keeps Issue tab for linked issue", async () => {
    fetchIssueByIdCachedMock.mockResolvedValue({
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
      parentIssueId: null,
      stage: 0,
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
      expect(fetchIssueByIdCachedMock).toHaveBeenCalledWith({
        projectId: 1,
        issueId: 8,
      });
    });
    expect(
      screen.getByRole("heading", { name: "Issue 信息" }),
    ).toBeInTheDocument();
  });
});

describe("SessionIssuePanel Agent 会话 ID 与打开原始会话", () => {
  beforeEach(() => {
    fetchIssueByIdCachedMock.mockReset();
    clearSessionSkillReceiptsCacheForTest();
    writeClipboardTextMock.mockReset();
    writeClipboardTextMock.mockResolvedValue(undefined);
    toastErrorMock.mockReset();
    fetchIssueByIdCachedMock.mockResolvedValue({
      id: 8,
      number: 8,
      projectId: 1,
      title: "Demo",
      description: "desc",
      attachments: [],
      labels: [],
      status: "completed",
      linkedSessionId: 12,
      linkedSessionStatus: "closed",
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
      parentIssueId: null,
      stage: 0,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    {
      name: "running",
      overrides: {
        issueStatus: "running" as const,
        providerSessionId: "provider-sess-running",
      },
      expectedId: "provider-sess-running",
    },
    {
      name: "review",
      overrides: {
        issueStatus: "review" as const,
        providerSessionId: "provider-sess-review",
      },
      expectedId: "provider-sess-review",
    },
    {
      name: "completed",
      overrides: {
        issueStatus: "completed" as const,
        providerSessionId: "provider-sess-completed",
      },
      expectedId: "provider-sess-completed",
    },
    {
      name: "standalone",
      overrides: {
        issueId: null,
        issueTitle: null,
        issueStatus: null,
        providerSessionId: "provider-sess-standalone",
      },
      expectedId: "provider-sess-standalone",
    },
  ])(
    "shows Agent 会话 ID as first row with code and copy button in $name state",
    async ({ overrides, expectedId }) => {
      if (overrides.issueId === null) {
        render(
          <I18nProvider fixedLocale="zh">
            <SessionIssuePanel
              issueId={null}
              issueTitle={null}
              projectId={1}
              session={makeAgentSession(overrides)}
              onOpenIssue={() => undefined}
            />
          </I18nProvider>,
        );
      } else {
        renderPanel(makeAgentSession(overrides));
        await waitFor(() => {
          expect(screen.getByText("Demo")).toBeInTheDocument();
        });
      }

      const labels = sessionInfoLabels();
      expect(labels[0]).toBe("Agent 会话 ID");

      const heading = screen.getByRole("heading", { name: "会话信息" });
      const card = heading.closest("section");
      const firstRow = card?.querySelector("dl > div");
      const code = firstRow?.querySelector("code");
      expect(code?.textContent).toBe(expectedId);
      expect(firstRow?.querySelector("button")).not.toBeNull();
    },
  );

  it.each([
    { label: "null", providerSessionId: null },
    { label: "whitespace", providerSessionId: "   \t " },
  ])(
    "shows dash and omits copy button when providerSessionId is $label",
    async ({ providerSessionId }) => {
      renderPanel(makeAgentSession({ providerSessionId }));
      await waitFor(() => {
        expect(screen.getByText("Demo")).toBeInTheDocument();
      });

      expect(sessionInfoValue("Agent 会话 ID")).toBe("-");
      const heading = screen.getByRole("heading", { name: "会话信息" });
      const card = heading.closest("section");
      const firstRow = card?.querySelector("dl > div");
      expect(firstRow?.querySelector("code")).toBeNull();
      expect(firstRow?.querySelector("button")).toBeNull();
    },
  );

  it("copies trimmed providerSessionId via writeClipboardText without navigator.clipboard and resets copied state on timeout or session switch", async () => {
    const navigatorClipboardSpy = vi.fn();
    Object.defineProperty(window.navigator, "clipboard", {
      configurable: true,
      value: { writeText: navigatorClipboardSpy },
    });

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SessionIssuePanel
          issueId={null}
          issueTitle={null}
          projectId={1}
          session={makeAgentSession({
            sessionId: 12,
            issueId: null,
            issueTitle: null,
            issueStatus: null,
            providerSessionId: "  019d8b4d-test  ",
          })}
          onOpenIssue={() => undefined}
        />
      </I18nProvider>,
    );

    vi.useFakeTimers();

    const copyButton = screen.getByRole("button", {
      name: "复制 Agent 会话 ID",
    });
    await act(async () => {
      fireEvent.click(copyButton);
      await Promise.resolve();
    });

    expect(writeClipboardTextMock).toHaveBeenCalledWith("019d8b4d-test");
    expect(navigatorClipboardSpy).not.toHaveBeenCalled();
    expect(screen.getByText("已复制")).toBeInTheDocument();

    // 2 秒后恢复未复制状态
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(screen.queryByText("已复制")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "复制 Agent 会话 ID" }),
    ).toBeInTheDocument();

    // 再次复制后切换 session，立即重置状态并清理定时器
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "复制 Agent 会话 ID" }),
      );
      await Promise.resolve();
    });
    expect(screen.getByText("已复制")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionIssuePanel
          issueId={null}
          issueTitle={null}
          projectId={1}
          session={makeAgentSession({
            sessionId: 13,
            issueId: null,
            issueTitle: null,
            issueStatus: null,
            providerSessionId: "019d8b4d-other",
          })}
          onOpenIssue={() => undefined}
        />
      </I18nProvider>,
    );
    expect(screen.queryByText("已复制")).not.toBeInTheDocument();

    // 切回原 session 仍保持已重置状态
    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionIssuePanel
          issueId={null}
          issueTitle={null}
          projectId={1}
          session={makeAgentSession({
            sessionId: 12,
            issueId: null,
            issueTitle: null,
            issueStatus: null,
            providerSessionId: "  019d8b4d-test  ",
          })}
          onOpenIssue={() => undefined}
        />
      </I18nProvider>,
    );
    expect(screen.queryByText("已复制")).not.toBeInTheDocument();
  });

  it("clears pending copy timer on unmount without errors", async () => {
    const { unmount } = render(
      <I18nProvider fixedLocale="zh">
        <SessionIssuePanel
          issueId={null}
          issueTitle={null}
          projectId={1}
          session={makeAgentSession({
            issueId: null,
            issueTitle: null,
            issueStatus: null,
            providerSessionId: "019d8b4d-test",
          })}
          onOpenIssue={() => undefined}
        />
      </I18nProvider>,
    );

    vi.useFakeTimers();

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "复制 Agent 会话 ID" }),
      );
      await Promise.resolve();
    });
    expect(screen.getByText("已复制")).toBeInTheDocument();

    unmount();
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
  });

  it("shows toast.error and does not mark copied when writeClipboardText fails", async () => {
    writeClipboardTextMock.mockRejectedValueOnce(new Error("clipboard denied"));
    render(
      <I18nProvider fixedLocale="zh">
        <SessionIssuePanel
          issueId={null}
          issueTitle={null}
          projectId={1}
          session={makeAgentSession({
            issueId: null,
            issueTitle: null,
            issueStatus: null,
            providerSessionId: "019d8b4d-test",
          })}
          onOpenIssue={() => undefined}
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "复制 Agent 会话 ID" }));

    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalledWith("clipboard denied");
    });
    expect(screen.queryByText("已复制")).not.toBeInTheDocument();
  });

  it("shows 打开原始会话 button in 会话信息 header only when completed", async () => {
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SessionIssuePanel
          issueId={8}
          issueTitle="Demo"
          projectId={1}
          session={makeAgentSession({
            issueStatus: "running",
            providerSessionId: "provider-sess-1",
          })}
          onOpenIssue={() => undefined}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Demo")).toBeInTheDocument();
    });
    expect(
      screen.queryByRole("button", { name: "打开原始会话" }),
    ).not.toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionIssuePanel
          issueId={8}
          issueTitle="Demo"
          projectId={1}
          session={makeAgentSession({
            issueStatus: "review",
            providerSessionId: "provider-sess-1",
          })}
          onOpenIssue={() => undefined}
        />
      </I18nProvider>,
    );
    expect(
      screen.queryByRole("button", { name: "打开原始会话" }),
    ).not.toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionIssuePanel
          issueId={null}
          issueTitle={null}
          projectId={1}
          session={makeAgentSession({
            issueId: null,
            issueTitle: null,
            issueStatus: null,
            providerSessionId: "provider-sess-1",
          })}
          onOpenIssue={() => undefined}
        />
      </I18nProvider>,
    );
    expect(
      screen.queryByRole("button", { name: "打开原始会话" }),
    ).not.toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionIssuePanel
          issueId={8}
          issueTitle="Demo"
          projectId={1}
          session={makeAgentSession({
            issueStatus: "completed",
            providerSessionId: "provider-sess-1",
            originalSessionUnavailableReason: null,
          })}
          onOpenIssue={() => undefined}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Demo")).toBeInTheDocument();
    });
    const heading = screen.getByRole("heading", { name: "会话信息" });
    const header = heading.closest(".session-issue-panel__header");
    expect(header).not.toBeNull();
    const openButton = screen.getByRole("button", { name: "打开原始会话" });
    expect(openButton).toBeInTheDocument();
    expect(openButton).toBeEnabled();
    expect(
      header
        ?.closest("section")
        ?.querySelector(".session-issue-panel__resume-hint"),
    ).toBeNull();
    expect(screen.queryByText(/回落|fallback/i)).not.toBeInTheDocument();
  });

  it("hides unavailable hint on non-completed session even if reason is synthetically present", async () => {
    renderPanel(
      makeAgentSession({
        issueStatus: "running",
        originalSessionUnavailableReason: "missing_session_id",
      }),
    );
    await waitFor(() => {
      expect(screen.getByText("Demo")).toBeInTheDocument();
    });

    expect(
      screen.queryByRole("button", { name: "打开原始会话" }),
    ).not.toBeInTheDocument();
    expect(
      document.querySelector(".session-issue-panel__resume-hint"),
    ).toBeNull();
  });

  it("supports omitting optional isOpeningOriginalSession and onOpenOriginalSession props, and calls onOpenOriginalSession when provided", async () => {
    const session = makeAgentSession({
      issueStatus: "completed",
      providerSessionId: "provider-sess-1",
      originalSessionUnavailableReason: null,
    });
    const onOpenOriginalSession = vi.fn();

    const { rerender } = render(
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

    await waitFor(() => {
      expect(screen.getByText("Demo")).toBeInTheDocument();
    });
    const buttonWithoutHandler = screen.getByRole("button", {
      name: "打开原始会话",
    });
    expect(buttonWithoutHandler).toBeEnabled();
    expect(() => fireEvent.click(buttonWithoutHandler)).not.toThrow();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionIssuePanel
          issueId={8}
          issueTitle="Demo"
          projectId={1}
          session={session}
          onOpenIssue={() => undefined}
          onOpenOriginalSession={onOpenOriginalSession}
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "打开原始会话" }));
    expect(onOpenOriginalSession).toHaveBeenCalledWith(session);
  });

  it("disables 打开原始会话 via isOpeningOriginalSession gate independently of unavailableReason", async () => {
    render(
      <I18nProvider fixedLocale="zh">
        <SessionIssuePanel
          isOpeningOriginalSession
          issueId={8}
          issueTitle="Demo"
          projectId={1}
          session={makeAgentSession({
            issueStatus: "completed",
            providerSessionId: "provider-sess-1",
            originalSessionUnavailableReason: null,
          })}
          onOpenIssue={() => undefined}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Demo")).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "打开原始会话" })).toBeDisabled();
    expect(
      document.querySelector(".session-issue-panel__resume-hint"),
    ).toBeNull();
  });

  it.each([
    {
      reason: "tui_resume_not_supported" as const,
      expectedHint: "当前智能体不支持 TUI 会话恢复，无法打开原始会话。",
    },
    {
      reason: "missing_session_id" as const,
      expectedHint: "当前会话缺少可恢复的 Agent 会话 ID，无法打开原始会话。",
    },
    {
      reason: "workspace_missing_unsupported_agent" as const,
      expectedHint:
        "原工作区目录已不存在，当前智能体不支持在项目主目录打开原始会话。",
    },
    {
      reason: "project_dir_missing" as const,
      expectedHint: "原工作区目录与项目主目录均已不存在，无法打开原始会话。",
    },
  ])(
    "disables 打开原始会话 and renders localized hint for $reason independently of isOpeningOriginalSession",
    async ({ reason, expectedHint }) => {
      render(
        <I18nProvider fixedLocale="zh">
          <SessionIssuePanel
            isOpeningOriginalSession={false}
            issueId={8}
            issueTitle="Demo"
            projectId={1}
            session={makeAgentSession({
              issueStatus: "completed",
              providerSessionId: "provider-sess-1",
              originalSessionUnavailableReason: reason,
            })}
            onOpenIssue={() => undefined}
          />
        </I18nProvider>,
      );

      await waitFor(() => {
        expect(screen.getByText("Demo")).toBeInTheDocument();
      });

      expect(
        screen.getByRole("button", { name: "打开原始会话" }),
      ).toBeDisabled();
      const hint = document.querySelector(".session-issue-panel__resume-hint");
      expect(hint?.textContent).toBe(expectedHint);
    },
  );

  it("forwards optional isOpeningOriginalSession and onOpenOriginalSession through SessionSidePanel and supports omitting them", async () => {
    const completedSession = makeAgentSession({
      issueStatus: "completed",
      providerSessionId: "provider-sess-1",
      originalSessionUnavailableReason: null,
    });
    const onOpenOriginalSession = vi.fn();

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
          linkedIssue={{
            issueId: 8,
            issueNumber: 8,
            issueStatus: "completed",
            issueTitle: "Demo",
          }}
          session={completedSession}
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

    await waitFor(() => {
      expect(screen.getByText("Demo")).toBeInTheDocument();
    });
    const defaultButton = screen.getByRole("button", { name: "打开原始会话" });
    expect(defaultButton).toBeEnabled();
    expect(() => fireEvent.click(defaultButton)).not.toThrow();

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
          isOpeningOriginalSession
          linkedIssue={{
            issueId: 8,
            issueNumber: 8,
            issueStatus: "completed",
            issueTitle: "Demo",
          }}
          session={completedSession}
          onActiveTabChange={() => undefined}
          onOpenChangedFile={() => undefined}
          onOpenCommittedChangedFile={() => undefined}
          onOpenIssue={() => undefined}
          onOpenOriginalSession={onOpenOriginalSession}
          onOpenFile={() => undefined}
          onToggleCommittedChangesExpanded={() => undefined}
          onToggleUncommittedChangesExpanded={() => undefined}
          projectId={1}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole("button", { name: "打开原始会话" })).toBeDisabled();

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
          isOpeningOriginalSession={false}
          linkedIssue={{
            issueId: 8,
            issueNumber: 8,
            issueStatus: "completed",
            issueTitle: "Demo",
          }}
          session={completedSession}
          onActiveTabChange={() => undefined}
          onOpenChangedFile={() => undefined}
          onOpenCommittedChangedFile={() => undefined}
          onOpenIssue={() => undefined}
          onOpenOriginalSession={onOpenOriginalSession}
          onOpenFile={() => undefined}
          onToggleCommittedChangesExpanded={() => undefined}
          onToggleUncommittedChangesExpanded={() => undefined}
          projectId={1}
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "打开原始会话" }));
    expect(onOpenOriginalSession).toHaveBeenCalledWith(completedSession);
  });

  it("已完成独立 Session 渲染 打开原始会话 按钮与不可用原因提示，stopped/crashed/runtime closed 不展示", () => {
    const completedStandalone = makeAgentSession({
      sessionId: 81,
      issueId: null,
      issueTitle: null,
      issueStatus: null,
      status: "closed",
      logPath:
        "/tmp/data/session-logs/archive/project-1/archive-project-1-standalone-session-81.log",
      providerSessionId: "provider-standalone-81",
      originalSessionUnavailableReason: null,
    });
    const onOpenOriginalSession = vi.fn();

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SessionIssuePanel
          issueId={null}
          issueTitle={null}
          projectId={1}
          session={completedStandalone}
          onOpenIssue={() => undefined}
          onOpenOriginalSession={onOpenOriginalSession}
        />
      </I18nProvider>,
    );

    const openBtn = screen.getByRole("button", { name: "打开原始会话" });
    expect(openBtn).toBeEnabled();
    fireEvent.click(openBtn);
    expect(onOpenOriginalSession).toHaveBeenCalledWith(completedStandalone);

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionIssuePanel
          issueId={null}
          issueTitle={null}
          projectId={1}
          session={{
            ...completedStandalone,
            originalSessionUnavailableReason: "missing_session_id",
          }}
          onOpenIssue={() => undefined}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "打开原始会话" })).toBeDisabled();
    expect(
      document.querySelector(".session-issue-panel__resume-hint")?.textContent,
    ).toBe("当前会话缺少可恢复的 Agent 会话 ID，无法打开原始会话。");

    for (const nonCompletedOverrides of [
      { status: "stopped" as const },
      { status: "crashed" as const },
      {
        status: "closed" as const,
        logPath: "/tmp/data/session-logs/runtime/project-1/s81.log",
      },
    ]) {
      rerender(
        <I18nProvider fixedLocale="zh">
          <SessionIssuePanel
            issueId={null}
            issueTitle={null}
            projectId={1}
            session={{
              ...completedStandalone,
              ...nonCompletedOverrides,
              originalSessionUnavailableReason: "missing_session_id",
            }}
            onOpenIssue={() => undefined}
          />
        </I18nProvider>,
      );
      expect(
        screen.queryByRole("button", { name: "打开原始会话" }),
      ).not.toBeInTheDocument();
      expect(
        document.querySelector(".session-issue-panel__resume-hint"),
      ).toBeNull();
    }
  });
});
