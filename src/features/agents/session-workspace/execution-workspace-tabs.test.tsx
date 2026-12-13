import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  SessionWorkspaceTabs,
  type SessionWorkspaceMemberTab,
} from "./session-workspace-tabs";
import {
  isMemberWorkspaceTab,
  makeMemberWorkspaceTab,
  parseMemberTabSessionId,
} from "./session-workspace-types";

vi.mock("../agent-visuals", () => ({
  getAgentLogoSrc: vi.fn((agentType: string) => `/logos/${agentType}.svg`),
}));

describe("member workspace tab helpers", () => {
  it("makeMemberWorkspaceTab / isMemberWorkspaceTab / parseMemberTabSessionId 覆盖合法与异常边界", () => {
    const tabId = makeMemberWorkspaceTab(42);
    expect(tabId).toBe("member:42");
    expect(isMemberWorkspaceTab(tabId)).toBe(true);
    expect(parseMemberTabSessionId(tabId)).toBe(42);
    expect(isMemberWorkspaceTab("member:0")).toBe(true);
    expect(parseMemberTabSessionId("member:0")).toBe(0);

    expect(isMemberWorkspaceTab("session")).toBe(false);
    expect(isMemberWorkspaceTab("subagent:1")).toBe(false);
    expect(isMemberWorkspaceTab("member:" as `member:${number}`)).toBe(false);
    expect(isMemberWorkspaceTab("member:abc" as `member:${number}`)).toBe(
      false,
    );
    expect(isMemberWorkspaceTab("member:-1" as `member:${number}`)).toBe(false);
    expect(parseMemberTabSessionId(null)).toBeNull();
    expect(parseMemberTabSessionId(undefined)).toBeNull();
    expect(
      parseMemberTabSessionId("member:abc" as `member:${number}`),
    ).toBeNull();
    expect(
      parseMemberTabSessionId(
        "member:99999999999999999999" as `member:${number}`,
      ),
    ).toBeNull();
  });
});

describe("SessionWorkspaceTabs execution & member extensions", () => {
  it("执行工作区默认首 Tab 为「主会话」带 Agent SVG；executionKind='team' 时首 Tab 为「小队协作」并渲染 teamCollabContent 且安全回退 sessionContent", () => {
    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SessionWorkspaceTabs
          activeTab="session"
          changeTab={null}
          executionKind="agent"
          fileTab={null}
          projectId={1}
          sessionAgentType="codex"
          sessionContent={<div data-testid="main-session-content">Main</div>}
          sessionId={10}
          singleRowTopbar
          toolTabs={[]}
          onCloseTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole("tab", { name: "主会话" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      container.querySelector(".session-workspace-tabs__agent-icon"),
    ).toHaveAttribute("src", "/logos/codex.svg");
    expect(screen.getByTestId("main-session-content")).toBeVisible();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionWorkspaceTabs
          activeTab="session"
          changeTab={null}
          executionKind="team"
          fileTab={null}
          projectId={1}
          sessionAgentType="codex"
          sessionContent={<div data-testid="main-session-content">Main</div>}
          sessionId={10}
          singleRowTopbar
          teamCollabContent={
            <div data-testid="team-collab-content">Team Collaboration</div>
          }
          toolTabs={[]}
          onCloseTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole("tab", { name: "小队协作" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      container.querySelector(".session-workspace-tabs__team-icon"),
    ).not.toBeNull();
    expect(screen.getByTestId("team-collab-content")).toBeVisible();
    expect(screen.queryByTestId("main-session-content")).toBeNull();

    // teamCollabContent 省略时安全回退 sessionContent
    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionWorkspaceTabs
          activeTab="session"
          changeTab={null}
          executionKind="team"
          fileTab={null}
          projectId={1}
          sessionAgentType="codex"
          sessionContent={
            <div data-testid="main-session-content">Fallback</div>
          }
          sessionId={10}
          singleRowTopbar
          toolTabs={[]}
          onCloseTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole("tab", { name: "小队协作" })).toBeInTheDocument();
    expect(screen.getByTestId("main-session-content")).toBeVisible();
  });

  it("memberTabs 渲染状态点、保活切换、关闭回调及缺失成员回退主 Tab", () => {
    const onSelectTab = vi.fn();
    const onCloseTab = vi.fn();
    const memberTabs: SessionWorkspaceMemberTab[] = [
      {
        id: "member:101",
        sessionId: 101,
        label: "架构师",
        status: "waiting_approval",
        content: <div data-testid="member-pane-101">Architect</div>,
      },
      {
        id: "member:102",
        sessionId: 102,
        label: "开发者",
        status: "running",
        content: <div data-testid="member-pane-102">Developer</div>,
      },
      {
        id: "member:103",
        sessionId: 103,
        label: "测试员",
        status: "completed",
        content: <div data-testid="member-pane-103">Tester</div>,
      },
      {
        id: "member:104",
        sessionId: 104,
        label: "待命者",
        status: "stopped",
        content: <div data-testid="member-pane-104">Stopped</div>,
      },
    ];

    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SessionWorkspaceTabs
          activeTab="member:102"
          changeTab={null}
          executionKind="team"
          fileTab={null}
          memberTabs={memberTabs}
          projectId={1}
          sessionAgentType="codex"
          sessionContent={<div data-testid="main-pane">Main</div>}
          sessionId={10}
          singleRowTopbar
          toolTabs={[]}
          onCloseTab={onCloseTab}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onSelectTab={onSelectTab}
        />
      </I18nProvider>,
    );

    expect(container.querySelector(".exec-dot--confirm")).not.toBeNull();
    expect(container.querySelector(".exec-dot--running")).not.toBeNull();
    expect(container.querySelector(".exec-dot--done")).not.toBeNull();
    expect(container.querySelector(".exec-dot--stopped")).not.toBeNull();

    expect(screen.getByRole("tab", { name: "开发者" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      screen.getByTestId("main-pane").closest(".session-workspace-tabs__pane"),
    ).toHaveAttribute("hidden");
    expect(
      screen
        .getByTestId("member-pane-101")
        .closest(".session-workspace-tabs__pane"),
    ).toHaveAttribute("hidden");
    expect(
      screen
        .getByTestId("member-pane-102")
        .closest(".session-workspace-tabs__pane"),
    ).not.toHaveAttribute("hidden");

    fireEvent.click(screen.getByRole("tab", { name: "架构师" }));
    expect(onSelectTab).toHaveBeenCalledWith("member:101");

    fireEvent.click(screen.getByRole("button", { name: "关闭 架构师" }));
    expect(onCloseTab).toHaveBeenCalledWith("member:101");

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionWorkspaceTabs
          activeTab="member:999"
          changeTab={null}
          executionKind="team"
          fileTab={null}
          memberTabs={memberTabs}
          projectId={1}
          sessionAgentType="codex"
          sessionContent={<div data-testid="main-pane">Main</div>}
          sessionId={10}
          singleRowTopbar
          toolTabs={[]}
          onCloseTab={onCloseTab}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onSelectTab={onSelectTab}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole("tab", { name: "小队协作" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      screen.getByTestId("main-pane").closest(".session-workspace-tabs__pane"),
    ).not.toHaveAttribute("hidden");
  });

  it("+ 新建菜单支持创建终端与浏览器 Tab", async () => {
    const user = userEvent.setup();
    const onCreateTerminalTab = vi.fn();
    const onCreateBrowserTab = vi.fn();

    render(
      <I18nProvider fixedLocale="zh">
        <SessionWorkspaceTabs
          activeTab="session"
          changeTab={null}
          executionKind="agent"
          fileTab={null}
          projectId={1}
          sessionAgentType="codex"
          sessionContent={<div>Main</div>}
          sessionId={10}
          singleRowTopbar
          toolTabs={[]}
          onCloseTab={vi.fn()}
          onCreateBrowserTab={onCreateBrowserTab}
          onCreateTerminalTab={onCreateTerminalTab}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "添加会话工具" }));
    await user.click(await screen.findByRole("menuitem", { name: "终端" }));
    expect(onCreateTerminalTab).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "添加会话工具" }));
    await user.click(await screen.findByRole("menuitem", { name: "浏览器" }));
    expect(onCreateBrowserTab).toHaveBeenCalledTimes(1);
  });

  it("非 team 形态下 singleRowTopbar 与 executionKind !== undefined 两侧独立触发「主会话」，双假回退 legacy「会话」", () => {
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SessionWorkspaceTabs
          activeTab="session"
          changeTab={null}
          fileTab={null}
          projectId={1}
          sessionAgentType="codex"
          sessionContent={<div>Main</div>}
          sessionId={10}
          singleRowTopbar={false}
          toolTabs={[]}
          onCloseTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole("tab", { name: "会话" })).toBeInTheDocument();
    expect(
      screen.queryByRole("tab", { name: "主会话" }),
    ).not.toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionWorkspaceTabs
          activeTab="session"
          changeTab={null}
          fileTab={null}
          projectId={1}
          sessionAgentType="codex"
          sessionContent={<div>Main</div>}
          sessionId={10}
          singleRowTopbar
          toolTabs={[]}
          onCloseTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole("tab", { name: "主会话" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "会话" })).not.toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionWorkspaceTabs
          activeTab="session"
          changeTab={null}
          executionKind="agent"
          fileTab={null}
          projectId={1}
          sessionAgentType="codex"
          sessionContent={<div>Main</div>}
          sessionId={10}
          singleRowTopbar={false}
          toolTabs={[]}
          onCloseTab={vi.fn()}
          onCreateBrowserTab={vi.fn()}
          onCreateTerminalTab={vi.fn()}
          onSelectTab={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole("tab", { name: "主会话" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "会话" })).not.toBeInTheDocument();
  });
});
