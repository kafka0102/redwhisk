import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { AgentSessionListChangedEvent } from "../../agents/agent-session-events";

import type { AgentSessionListItem } from "../../agents/agent-session-commands";
import { listAgentSessions } from "../../agents/agent-session-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { IssueReadonlySessionPanel } from "./issue-readonly-session-panel";

const eventMocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: AgentSessionListChangedEvent }) => void;
  }>,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (
      eventName: string,
      callback: (event: { payload: AgentSessionListChangedEvent }) => void,
    ) => {
      eventMocks.listeners.push({ eventName, callback });
      return Promise.resolve(() => undefined);
    },
  ),
}));

vi.mock("../../agents/agent-session-commands", () => ({
  listAgentSessions: vi.fn(),
}));

const listAgentSessionsMock = vi.mocked(listAgentSessions);

function renderPanel(session: AgentSessionListItem): void {
  listAgentSessionsMock.mockResolvedValue({ sessions: [session] });
  render(
    <I18nProvider fixedLocale="zh">
      <IssueReadonlySessionPanel
        linkedSessionId={session.sessionId}
        projectId={1}
        canOpenSession
        onOpenSession={() => undefined}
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

describe("IssueReadonlySessionPanel 运行参数模型", () => {
  it("shows startup model under agent", async () => {
    renderPanel(makeAgentSession());
    await waitFor(() => {
      expect(screen.getByText("Codex")).toBeInTheDocument();
    });
    const labels = runParameterLabels();
    expect(labels.indexOf("模型")).toBe(labels.indexOf("智能体") + 1);
    const cell = runParameterCell("模型");
    expect(cell.textContent).toBe("gpt-5.5");
    expect(cell).not.toHaveAttribute("title");
  });

  it("D6: prefers startupModelDisplayName in execution card and runtime parameters with title tooltip", async () => {
    renderPanel(
      makeAgentSession({
        agentType: "antigravity",
        startupModel: "gemini-pro-orchestrator-neon",
        startupModelDisplayName: "Orchestrator (Neon)",
      }),
    );
    const execCard = await screen.findByRole("region", { name: "执行状态" });
    const summaryCell = within(execCard).getByText(
      "Antigravity · Orchestrator (Neon)",
    );
    expect(summaryCell).toHaveAttribute(
      "title",
      "gemini-pro-orchestrator-neon",
    );
    const modelCell = runParameterCell("模型");
    expect(modelCell.textContent).toBe("Orchestrator (Neon)");
    expect(modelCell).toHaveAttribute("title", "gemini-pro-orchestrator-neon");
  });

  it("shows a dash when startup model is empty", async () => {
    renderPanel(
      makeAgentSession({ startupModel: null, startupModelDisplayName: null }),
    );
    await waitFor(() => {
      expect(screen.getByText("Codex")).toBeInTheDocument();
    });
    const cell = runParameterCell("模型");
    expect(cell.textContent).toBe("-");
    expect(cell).not.toHaveAttribute("title");
  });
});

describe("IssueReadonlySessionPanel 开发模式", () => {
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
      expect(screen.getByText("Codex")).toBeInTheDocument();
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
      expect(screen.getByText("Codex")).toBeInTheDocument();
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
      expect(screen.getByText("Codex")).toBeInTheDocument();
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
      expect(screen.getByText("Codex")).toBeInTheDocument();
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
      expect(screen.getByText("Codex")).toBeInTheDocument();
    });
    expect(runParameterValue("开发模式")).toBe("当前分支 (main)");
    expect(runParameterLabels()).not.toContain("分支目录");
  });
});

describe("IssueReadonlySessionPanel Session Token 消耗", () => {
  it("shows five token rows under session status as dashes when usage is missing", async () => {
    renderPanel(makeAgentSession());
    await waitFor(() => {
      expect(screen.getByText("Codex")).toBeInTheDocument();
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
      expect(screen.getByText("Codex")).toBeInTheDocument();
    });
    expect(sessionInfoValue("总计")).toBe("4K");
    expect(sessionInfoValue("输入")).toBe("3K");
    expect(sessionInfoValue("输出")).toBe("0K");
    expect(sessionInfoValue("缓存")).toBe("1K");
    expect(sessionInfoValue("缓存命中率")).toBe("25%");
  });

  it("refreshes token rows while the session is still running", async () => {
    eventMocks.listeners.length = 0;
    const initial = makeAgentSession();
    const updated = makeAgentSession({
      tokenInput: 3000,
      tokenOutput: 0,
      tokenCache: 1000,
    });
    listAgentSessionsMock.mockReset();
    listAgentSessionsMock
      .mockResolvedValueOnce({ sessions: [initial] })
      .mockResolvedValueOnce({ sessions: [updated] });
    render(
      <I18nProvider fixedLocale="zh">
        <IssueReadonlySessionPanel
          linkedSessionId={initial.sessionId}
          projectId={1}
          canOpenSession
          onOpenSession={() => undefined}
        />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(sessionInfoValue("总计")).toBe("-");
    });

    const listener = eventMocks.listeners.find(
      (item) => item.eventName === "agent-session-list-changed",
    );
    expect(listener).toBeDefined();
    await act(async () => {
      listener?.callback({
        payload: {
          projectId: 1,
          sessionId: initial.sessionId,
          reason: "session_stream_updated",
        },
      });
    });

    await waitFor(() => {
      expect(sessionInfoValue("总计")).toBe("4K");
    });
    expect(sessionInfoValue("输出")).toBe("0K");
    expect(sessionInfoValue("缓存命中率")).toBe("25%");
  });
});

describe("IssueReadonlySessionPanel 执行状态卡片与主按钮", () => {
  it("渲染执行状态卡片、技能回执与底部通栏「前往执行页处理 →」主按钮，且无重复查看会话按钮", async () => {
    const user = userEvent.setup();
    const onOpenSession = vi.fn();
    listAgentSessionsMock.mockResolvedValue({
      sessions: [
        makeAgentSession({
          sessionId: 77,
          status: "running",
          agentType: "claude",
          startupModel: "claude-sonnet-4-6",
          workspaceMode: "worktree",
          workspaceBranch: "issue-77-redwhisk",
          workflowSkillName: "tdd",
        }),
      ],
    });

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueReadonlySessionPanel
          linkedSessionId={77}
          projectId={1}
          canOpenSession
          onOpenSession={onOpenSession}
        />
      </I18nProvider>,
    );

    const execCard = await screen.findByRole("region", { name: "执行状态" });
    expect(within(execCard).getByText("会话正在运行")).toBeInTheDocument();
    expect(
      within(execCard).getByText("Claude · claude-sonnet-4-6"),
    ).toBeInTheDocument();
    expect(within(execCard).getByText("issue-77-redwhisk")).toBeInTheDocument();
    expect(within(execCard).getByText("tdd")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "查看会话" })).toBeNull();

    const goBtn = within(execCard).getByRole("button", {
      name: /前往执行页处理/,
    });
    expect(goBtn.className).toContain("w-full");
    expect(goBtn.classList.contains("h-auto")).toBe(true);
    expect(goBtn.classList.contains("min-h-[33px]")).toBe(true);
    expect(goBtn.classList.contains("py-[4px]")).toBe(true);
    expect(goBtn.classList.contains("h-7")).toBe(false);
    expect(goBtn).toBeEnabled();
    await user.click(goBtn);
    expect(onOpenSession).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueReadonlySessionPanel
          linkedSessionId={77}
          projectId={1}
          canOpenSession={false}
          onOpenSession={onOpenSession}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("button", { name: /前往执行页处理/ }),
    ).toBeDisabled();
  });

  it("当分支与目录均为空时执行状态 Worktree 回退为破折号", async () => {
    listAgentSessionsMock.mockResolvedValue({
      sessions: [
        makeAgentSession({
          sessionId: 78,
          workspaceBranch: null,
          originBranch: null,
          workspacePath: null,
          workingDir: "",
        }),
      ],
    });

    render(
      <I18nProvider fixedLocale="zh">
        <IssueReadonlySessionPanel
          linkedSessionId={78}
          projectId={1}
          canOpenSession
          onOpenSession={vi.fn()}
        />
      </I18nProvider>,
    );

    const execCard = await screen.findByRole("region", { name: "执行状态" });
    const worktreeRow = Array.from(execCard.querySelectorAll("div")).find(
      (item) => item.querySelector("dt")?.textContent === "Worktree",
    );
    expect(worktreeRow?.querySelector("dd")).toHaveTextContent("-");
  });
});
