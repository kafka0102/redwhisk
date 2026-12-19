import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import * as agentVisuals from "../../shared/agents/agent-visuals";
import { makeAgentSession } from "../../test/agent-session-fixture";
import { SingleWindowSidebar } from "./single-window-sidebar";
import { SingleWindowSidebarSessionRow } from "./single-window-sidebar-session-row";
import { makeSingleWindowProjectItem } from "./single-window-test-fixtures";
import { toSingleWindowProjectSummary } from "./single-window-types";

describe("SingleWindowSidebarSessionRow 三行对齐执行卡片与银白扫光", () => {
  it("第 1 行无项目圆点并渲染三色类型图标+项目名+右置时间，第 2 行状态点与纯标题，第 3 行品牌 SVG+Worktree+右置 #ID 且无模型名", () => {
    const now = Date.now();
    const sessions = [
      makeAgentSession({
        sessionId: 11,
        projectId: 1,
        projectName: "redwhisk",
        issueId: 42,
        issueNumber: 42,
        issueTitle: "小队联调任务",
        issueStatus: "review",
        title: "小队联调任务",
        status: "running",
        attention: "none",
        agentType: "claude",
        agentProfileName: "Claude Opus",
        startupModel: "claude-opus-4-6",
        workspaceMode: "worktree",
        workspaceBranch: "feat/team-branch-with-very-long-suffix-name",
        startedAt: now - 3 * 60_000,
        lastActiveAt: now - 20_000,
      }),
      makeAgentSession({
        sessionId: 12,
        projectId: 1,
        projectName: "redwhisk",
        issueId: 88,
        issueNumber: 88,
        issueTitle: "单 Agent 执行任务",
        issueStatus: "running",
        title: "单 Agent 执行任务",
        status: "running",
        isTurnRunning: true,
        agentType: "codex",
        agentProfileName: "GPT Codex",
        startupModel: "gpt-5.5",
        workspaceMode: "worktree",
        workspaceBranch: "feat/single-agent-wt",
        startedAt: now - 10 * 60_000,
        lastActiveAt: now - 15_000,
      }),
      makeAgentSession({
        sessionId: 13,
        projectId: 1,
        projectName: "redwhisk",
        issueId: null,
        issueNumber: null,
        issueTitle: null,
        issueStatus: null,
        title: "自由对话无分支",
        sessionKind: "standalone",
        status: "closed",
        logPath: "/tmp/session-logs/archive/p/s.jsonl",
        agentType: "opencode",
        agentProfileName: "OpenCode",
        startupModel: "qwen-coder",
        workspaceMode: "current_branch",
        originBranch: "main",
        workspaceBranch: "main",
        startedAt: now - 2 * 3_600_000,
        lastActiveAt: now - 5 * 60_000,
      }),
    ];

    render(
      <I18nProvider initialLocale="zh">
        <div role="list">
          <SingleWindowSidebarSessionRow
            session={sessions[0]}
            executionMeta={{
              kind: "team",
              stageLabel: "评审节点",
              activeMemberAgentType: "grok",
            }}
            isActive={false}
            onSelectSession={vi.fn()}
          />
          <SingleWindowSidebarSessionRow
            session={sessions[1]}
            isActive={true}
            onSelectSession={vi.fn()}
          />
          <SingleWindowSidebarSessionRow
            session={sessions[2]}
            isActive={false}
            onSelectSession={vi.fn()}
          />
        </div>
      </I18nProvider>,
    );

    const teamBtn = screen.getByRole("button", { name: /小队联调任务/ });
    expect(teamBtn.querySelector(".sw-project-dot")).toBeNull();
    expect(within(teamBtn).queryByTestId("session-project-icon")).toBeNull();
    expect(
      within(teamBtn).queryByTestId("session-project-monogram"),
    ).toBeNull();

    const teamRow1 = teamBtn.querySelector(".exec-item__row1")!;
    expect(teamRow1.querySelector(".exec-kind-ico--team")).not.toBeNull();
    expect(teamRow1.querySelector(".exec-item__proj")).toHaveTextContent(
      "redwhisk",
    );
    expect(teamRow1.querySelector(".exec-item__time")).toHaveTextContent(
      "3 分钟前",
    );

    const teamRow2 = teamBtn.querySelector(".exec-item__row2")!;
    expect(teamRow2.querySelector(".exec-dot--confirm")).not.toBeNull();
    expect(teamRow2.querySelector(".exec-item__title")?.textContent).toBe(
      "小队联调任务",
    );

    const teamRow3 = teamBtn.querySelector(".exec-item__row3")!;
    const teamImg = teamRow3.querySelector(".agent-brand-ico img");
    expect(teamImg).toHaveAttribute("alt", "Grok");
    expect(teamImg).toHaveAttribute(
      "src",
      agentVisuals.getAgentLogoSrc("grok"),
    );
    expect(teamRow3.querySelector(".exec-item__stage")).toHaveTextContent(
      "评审节点",
    );
    expect(teamRow3.querySelector(".exec-item__sep")).toHaveTextContent("·");
    const teamWt = teamRow3.querySelector(".exec-item__wt");
    expect(teamWt).toHaveTextContent(
      "feat/team-branch-with-very-long-suffix-name",
    );
    expect(teamWt).toHaveAttribute(
      "title",
      "feat/team-branch-with-very-long-suffix-name",
    );
    expect(teamRow3.querySelector(".exec-item__issue-id")).toHaveTextContent(
      "#42",
    );
    expect(teamBtn).not.toHaveTextContent("claude-opus-4-6");
    expect(teamBtn).not.toHaveTextContent("Claude Opus");

    const agentBtn = screen.getByRole("button", { name: /单 Agent 执行任务/ });
    expect(agentBtn.querySelector(".exec-kind-ico--agent")).not.toBeNull();
    expect(agentBtn.querySelector(".exec-dot--running")).not.toBeNull();
    expect(agentBtn.querySelector(".exec-item__stage")).toBeNull();
    expect(agentBtn.querySelector(".exec-item__wt")).toHaveTextContent(
      "feat/single-agent-wt",
    );
    expect(agentBtn.querySelector(".exec-item__issue-id")).toHaveTextContent(
      "#88",
    );
    expect(agentBtn).not.toHaveTextContent("gpt-5.5");

    const chatBtn = screen.getByRole("button", { name: /自由对话无分支/ });
    expect(chatBtn.querySelector(".exec-kind-ico--chat")).not.toBeNull();
    expect(chatBtn.querySelector(".exec-dot--done")).not.toBeNull();
    expect(chatBtn.querySelector(".exec-item__wt")).toBeNull();
    expect(chatBtn.querySelector(".exec-item__issue-id")).toBeNull();
    expect(chatBtn).not.toHaveTextContent("main");
    expect(chatBtn).not.toHaveTextContent("qwen-coder");
  });

  it("Agent 品牌资源缺失或加载失败时回退到 getAgentAbbr 缩写徽标", () => {
    const logoSpy = vi
      .spyOn(agentVisuals, "getAgentLogoSrc")
      .mockReturnValueOnce("")
      .mockReturnValue("broken-logo.svg");

    const session = makeAgentSession({
      sessionId: 21,
      issueId: null,
      issueNumber: null,
      issueTitle: null,
      issueStatus: null,
      title: "回退缩写测试",
      agentType: "deepseek",
      agentProfileName: "",
      status: "running",
    });

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <div role="list">
          <SingleWindowSidebarSessionRow
            session={session}
            isActive={false}
            onSelectSession={vi.fn()}
          />
        </div>
      </I18nProvider>,
    );

    const card1 = screen.getByRole("button", { name: /回退缩写测试/ });
    expect(card1.querySelector(".agent-mini-ico")).toHaveTextContent("DS");
    expect(card1.querySelector(".agent-brand-ico img")).toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <div role="list">
          <SingleWindowSidebarSessionRow
            session={{ ...session, agentType: "claude" }}
            isActive={false}
            onSelectSession={vi.fn()}
          />
        </div>
      </I18nProvider>,
    );

    const img = screen
      .getByRole("button", { name: /回退缩写测试/ })
      .querySelector(".agent-brand-ico img") as HTMLImageElement;
    expect(img).not.toBeNull();
    fireEvent.error(img);
    expect(
      screen
        .getByRole("button", { name: /回退缩写测试/ })
        .querySelector(".agent-mini-ico"),
    ).toHaveTextContent("CC");

    logoSpy.mockRestore();
  });

  it("省略 hasUnreadAttention 时不渲染扫光，为 true 时渲染 .exec-item--attention 且切回 false 即移除", () => {
    const session = makeAgentSession({
      sessionId: 31,
      title: "扫光测试任务",
      issueTitle: "扫光测试任务",
      issueStatus: "review",
      status: "running",
    });

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <div role="list">
          <SingleWindowSidebarSessionRow
            session={session}
            isActive={false}
            onSelectSession={vi.fn()}
          />
        </div>
      </I18nProvider>,
    );

    expect(
      screen.getByRole("button", { name: /扫光测试任务/ }),
    ).not.toHaveClass("exec-item--attention");

    rerender(
      <I18nProvider initialLocale="zh">
        <div role="list">
          <SingleWindowSidebarSessionRow
            session={session}
            hasUnreadAttention={true}
            isActive={false}
            onSelectSession={vi.fn()}
          />
        </div>
      </I18nProvider>,
    );

    expect(screen.getByRole("button", { name: /扫光测试任务/ })).toHaveClass(
      "exec-item--attention",
    );

    rerender(
      <I18nProvider initialLocale="zh">
        <div role="list">
          <SingleWindowSidebarSessionRow
            session={session}
            hasUnreadAttention={false}
            isActive={true}
            onSelectSession={vi.fn()}
          />
        </div>
      </I18nProvider>,
    );

    expect(
      screen.getByRole("button", { name: /扫光测试任务/ }),
    ).not.toHaveClass("exec-item--attention");
  });

  it("SingleWindowSidebar 透传 executionMetaBySessionId 与 unreadAttentionSessionIds，省略时安全降级", async () => {
    const user = userEvent.setup();
    const onRenameSession = vi.fn().mockResolvedValue(undefined);
    const sessions = [
      makeAgentSession({
        sessionId: 41,
        projectId: 1,
        projectName: "redwhisk",
        issueId: null,
        issueNumber: null,
        issueTitle: null,
        issueStatus: null,
        title: "可改名自由对话",
        sessionKind: "standalone",
        status: "running",
        attention: "requested",
        agentType: "codex",
      }),
    ];

    const project = toSingleWindowProjectSummary(
      makeSingleWindowProjectItem(1, "redwhisk"),
    );

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          projects={[project]}
          allSessions={sessions}
          projectScope="all"
          selectedSessionId={null}
          isDraftActive={false}
          onStartDraft={vi.fn()}
          onSelectSession={vi.fn()}
          onRenameSession={onRenameSession}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    const defaultCard = screen.getByRole("button", { name: /可改名自由对话/ });
    expect(defaultCard).not.toHaveClass("exec-item--attention");
    expect(defaultCard.querySelector(".exec-kind-ico--chat")).not.toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          projects={[project]}
          allSessions={sessions}
          projectScope="all"
          unreadAttentionSessionIds={new Set([41])}
          executionMetaBySessionId={{
            41: {
              kind: "team",
              stageLabel: "架构评审",
              activeMemberAgentType: "claude",
            },
          }}
          selectedSessionId={null}
          isDraftActive={false}
          onStartDraft={vi.fn()}
          onSelectSession={vi.fn()}
          onRenameSession={onRenameSession}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    const teamCard = screen.getByRole("button", { name: /可改名自由对话/ });
    expect(teamCard).toHaveClass("exec-item--attention");
    expect(teamCard.querySelector(".exec-kind-ico--team")).not.toBeNull();
    expect(teamCard.querySelector(".exec-item__stage")).toHaveTextContent(
      "架构评审",
    );
    expect(teamCard.querySelector(".agent-brand-ico img")).toHaveAttribute(
      "alt",
      "Claude",
    );

    // 独立会话双击仍可内联重命名
    await user.dblClick(teamCard);
    const input = screen.getByRole("textbox", { name: "会话标题" });
    await user.clear(input);
    await user.type(input, "新对话名称{Enter}");
    expect(onRenameSession).toHaveBeenCalledWith(41, "新对话名称");
  });

  it("SingleWindowSidebarSessionRow 透传 attentionContext 时第 2 行渲染 .exec-dot--confirm，省略时保持 .exec-dot--running", () => {
    const session = makeAgentSession({
      sessionId: 51,
      projectId: 1,
      projectName: "redwhisk",
      issueId: 101,
      issueNumber: 101,
      issueTitle: "权限审批透传测试",
      issueStatus: "running",
      title: "权限审批透传测试",
      status: "running",
      attention: "none",
      isTurnRunning: true,
    });

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <div role="list">
          <SingleWindowSidebarSessionRow
            session={session}
            isActive={false}
            onSelectSession={vi.fn()}
          />
        </div>
      </I18nProvider>,
    );

    const defaultRow2 = screen
      .getByRole("button", { name: /权限审批透传测试/ })
      .querySelector(".exec-item__row2")!;
    expect(defaultRow2.querySelector(".exec-dot--running")).not.toBeNull();
    expect(defaultRow2.querySelector(".exec-dot--confirm")).toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <div role="list">
          <SingleWindowSidebarSessionRow
            session={session}
            attentionContext={{
              pendingPermissionSessionIds: new Set([51]),
            }}
            isActive={false}
            onSelectSession={vi.fn()}
          />
        </div>
      </I18nProvider>,
    );

    const permissionRow2 = screen
      .getByRole("button", { name: /权限审批透传测试/ })
      .querySelector(".exec-item__row2")!;
    expect(permissionRow2.querySelector(".exec-dot--confirm")).not.toBeNull();
    expect(permissionRow2.querySelector(".exec-dot--running")).toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <div role="list">
          <SingleWindowSidebarSessionRow
            session={session}
            attentionContext={{
              pendingPermissionSessionIds: new Set(),
              externalWaitingConfirmSessionIds: new Set([51]),
            }}
            isActive={false}
            onSelectSession={vi.fn()}
          />
        </div>
      </I18nProvider>,
    );

    const externalRow2 = screen
      .getByRole("button", { name: /权限审批透传测试/ })
      .querySelector(".exec-item__row2")!;
    expect(externalRow2.querySelector(".exec-dot--confirm")).not.toBeNull();
    expect(externalRow2.querySelector(".exec-dot--running")).toBeNull();
  });

  it("SingleWindowSidebar 向列表卡片透传 attentionContext 时第 2 行渲染 .exec-dot--confirm，省略时保持 .exec-dot--running", () => {
    const sessions = [
      makeAgentSession({
        sessionId: 61,
        projectId: 1,
        projectName: "redwhisk",
        issueId: 102,
        issueNumber: 102,
        issueTitle: "侧边栏权限透传测试",
        issueStatus: "running",
        title: "侧边栏权限透传测试",
        status: "running",
        attention: "none",
        isTurnRunning: true,
      }),
    ];
    const project = toSingleWindowProjectSummary(
      makeSingleWindowProjectItem(1, "redwhisk"),
    );

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          projects={[project]}
          allSessions={sessions}
          projectScope="all"
          selectedSessionId={null}
          isDraftActive={false}
          onStartDraft={vi.fn()}
          onSelectSession={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    const defaultRow2 = screen
      .getByRole("button", { name: /侧边栏权限透传测试/ })
      .querySelector(".exec-item__row2")!;
    expect(defaultRow2.querySelector(".exec-dot--running")).not.toBeNull();
    expect(defaultRow2.querySelector(".exec-dot--confirm")).toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          projects={[project]}
          allSessions={sessions}
          projectScope="all"
          attentionContext={{
            pendingPermissionSessionIds: new Set([61]),
          }}
          selectedSessionId={null}
          isDraftActive={false}
          onStartDraft={vi.fn()}
          onSelectSession={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    const permissionRow2 = screen
      .getByRole("button", { name: /侧边栏权限透传测试/ })
      .querySelector(".exec-item__row2")!;
    expect(permissionRow2.querySelector(".exec-dot--confirm")).not.toBeNull();
    expect(permissionRow2.querySelector(".exec-dot--running")).toBeNull();

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebar
          projects={[project]}
          allSessions={sessions}
          projectScope="all"
          attentionContext={{
            pendingPermissionSessionIds: new Set(),
            externalWaitingConfirmSessionIds: new Set([61]),
          }}
          selectedSessionId={null}
          isDraftActive={false}
          onStartDraft={vi.fn()}
          onSelectSession={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    const externalRow2 = screen
      .getByRole("button", { name: /侧边栏权限透传测试/ })
      .querySelector(".exec-item__row2")!;
    expect(externalRow2.querySelector(".exec-dot--confirm")).not.toBeNull();
    expect(externalRow2.querySelector(".exec-dot--running")).toBeNull();
  });

  it("single-window-workbench.css 定义 execShimmerSweep、亮暗主题扫光与 prefers-reduced-motion 降级", () => {
    const css = readFileSync(
      resolve(
        process.cwd(),
        "src/app/single-window/single-window-workbench.css",
      ),
      "utf8",
    );
    expect(css).toMatch(/@keyframes\s+execShimmerSweep/);
    expect(css).toMatch(/\.exec-item--attention::after/);
    expect(css).toMatch(
      /:root\[data-theme="dark"\]\s+\.exec-item--attention::after/,
    );
    expect(css).toMatch(
      /@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)\s*\{[\s\S]*?\.exec-item--attention::after[\s\S]*?animation:\s*none/,
    );
  });

  it("single-window-workbench.css 第 3 行 worktree 区域取消固定 max-width 并按 flex 空间省略", () => {
    const css = readFileSync(
      resolve(
        process.cwd(),
        "src/app/single-window/single-window-workbench.css",
      ),
      "utf8",
    );
    expect(css).toMatch(
      /\.sw-session-meta-branch\s*\{[^}]*min-width:\s*0[^}]*flex:\s*0\s+1\s+auto/s,
    );
    expect(css).toMatch(/\.exec-item__wt\s*\{(?![^}]*max-width\s*:)[^}]*\}/s);
    expect(css).toMatch(
      /\.sw-session-meta-branch-name\s*\{[^}]*min-width:\s*0[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap/s,
    );
  });

  it("single-window-workbench.css 为 .exec-dot--in-progress 使用完成态蓝点 token 且 .exec-dot--running 保持绿点 token", () => {
    const css = readFileSync(
      resolve(
        process.cwd(),
        "src/app/single-window/single-window-workbench.css",
      ),
      "utf8",
    );
    expect(css).toMatch(
      /\.exec-dot--running\s*\{\s*background:\s*var\(--color-lane-review-marker\);\s*\}/,
    );
    expect(css).toMatch(
      /\.exec-dot--in-progress\s*\{\s*background:\s*var\(--color-lane-completed-marker\);\s*\}/,
    );
  });
});
