import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import type { ProjectSummary } from "../app";
import { SingleWindowQuickJumpDialog } from "./single-window-quick-jump-dialog";
import {
  NewSessionTrigger,
  ProjectScopePopover,
} from "./single-window-sidebar-popovers";
import { SingleWindowTerminalsHost } from "./single-window-terminals-host";
import { SingleWindowWorkspaceProjectView } from "./single-window-workspace-project-view";

vi.mock("../../features/terminals/project-terminals-activity", () => ({
  ProjectTerminalsActivity: ({ projectId }: { projectId: number }) => (
    <div data-testid={`mock-terminal-${projectId}`}>Terminal:{projectId}</div>
  ),
}));

function makeProject(
  overrides: Partial<ProjectSummary> & Pick<ProjectSummary, "id" | "name">,
): ProjectSummary {
  return {
    path: `/tmp/${overrides.name}`,
    worktreeLocation: "repo_sibling",
    worktreeSetupCommand: "",
    recentOpenedAt: "Opened just now",
    status: "available",
    codeWorkspaces: [],
    ...overrides,
  };
}

const MIXED_PROJECTS: ProjectSummary[] = [
  makeProject({
    id: 1,
    name: "pinned-hidden",
    pinnedAt: 3_000,
    hiddenInAll: true,
  }),
  makeProject({
    id: 2,
    name: "pinned-visible",
    pinnedAt: 2_000,
    hiddenInAll: false,
  }),
  makeProject({
    id: 3,
    name: "normal-hidden-1",
    pinnedAt: null,
    hiddenInAll: true,
  }),
  makeProject({
    id: 4,
    name: "normal-visible-1",
    pinnedAt: null,
    hiddenInAll: false,
  }),
  makeProject({
    id: 5,
    name: "normal-hidden-2",
    pinnedAt: null,
    hiddenInAll: true,
  }),
  makeProject({
    id: 6,
    name: "normal-visible-2",
    pinnedAt: null,
    hiddenInAll: false,
  }),
];

const EXPECTED_ORDER = [
  "pinned-visible",
  "normal-visible-1",
  "normal-visible-2",
  "pinned-hidden",
  "normal-hidden-1",
  "normal-hidden-2",
];

afterEach(() => {
  cleanup();
});

describe("单窗口各项目列表与顶栏所有项目下拉顺序一致", () => {
  it("以 ProjectScopePopover 为基准，终端新建选择器、代码/变更引导页、新建 Session 与快速跳转保持同一顺序", async () => {
    const user = userEvent.setup();

    // 1) 基准：顶栏「所有项目」下拉（ProjectScopePopover）
    const headerView = render(
      <I18nProvider initialLocale="zh">
        <ProjectScopePopover
          projects={MIXED_PROJECTS}
          projectScope="all"
          currentProject={null}
          variant="header"
          onSelectProjectScope={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );
    await user.click(screen.getByRole("button", { name: /^所有项目$/ }));
    const scopeList = document.body.querySelector(
      ".sw-popover-list",
    ) as HTMLElement;
    const scopeOrder = within(scopeList)
      .getAllByRole("button")
      .map((btn) => btn.textContent);
    expect(scopeOrder).toEqual(EXPECTED_ORDER);
    headerView.unmount();

    // 2) 终端页面（所有项目空态）：空态「新建终端」与侧栏「+」按钮顺序一致，且搜索与键盘选择遵循排序结果
    const onMarkTerminalProjectOpened = vi.fn();
    const onTouchProjectMru = vi.fn();
    const terminalsView = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowTerminalsHost
          activeView="terminals"
          projectScope="all"
          projects={MIXED_PROJECTS}
          allSessions={[]}
          mruProjectIds={[]}
          openedTerminalProjectIds={[]}
          projectTerminalsStateByProjectId={{}}
          onTouchProjectMru={onTouchProjectMru}
          onMarkTerminalProjectOpened={onMarkTerminalProjectOpened}
          onSyncTerminalProjectActiveState={vi.fn()}
          onRequestAddProject={vi.fn()}
          onProjectTerminalsStateChange={vi.fn()}
        />
      </I18nProvider>,
    );

    const emptyCreateButton = screen.getByRole("button", { name: "新建终端" });
    await user.click(emptyCreateButton);
    const emptyListbox = screen.getByRole("listbox", {
      name: "选择新建终端的项目",
    });
    expect(
      within(emptyListbox)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(scopeOrder);

    const emptySearchInput = screen.getByPlaceholderText("搜索项目…");
    await user.type(emptySearchInput, "pinned-");
    expect(
      within(emptyListbox)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["pinned-visible", "pinned-hidden"]);

    await user.clear(emptySearchInput);
    await user.type(emptySearchInput, "normal-");
    expect(
      within(emptyListbox)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([
      "normal-visible-1",
      "normal-visible-2",
      "normal-hidden-1",
      "normal-hidden-2",
    ]);

    await user.keyboard("{Escape}");

    const sidebarCreateButton = screen.getByRole("button", {
      name: "选择项目新建终端",
    });
    await user.click(sidebarCreateButton);
    const sidebarListbox = screen.getByRole("listbox", {
      name: "选择新建终端的项目",
    });
    expect(
      within(sidebarListbox)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(scopeOrder);

    await user.keyboard("{ArrowDown}{Enter}");
    expect(onMarkTerminalProjectOpened).toHaveBeenCalledWith(4);
    expect(onTouchProjectMru).toHaveBeenCalledWith(4);
    terminalsView.unmount();

    // 3) 代码页面与变更页面引导列表（SingleWindowWorkspaceProjectView -> SingleWindowProjectGuide）
    const workspaceView = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowWorkspaceProjectView
          mode="code"
          projects={MIXED_PROJECTS}
          projectScope="all"
          effectiveProject={null}
          onSelectWorkspaceProject={vi.fn()}
          onBackToWorkspaceProjectList={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );
    const codeGuide = screen.getByRole("region", {
      name: "选择项目以查看代码",
    });
    expect(
      Array.from(codeGuide.querySelectorAll(".sw-anchor-guide__item-name")).map(
        (node) => node.textContent,
      ),
    ).toEqual(scopeOrder);

    workspaceView.rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowWorkspaceProjectView
          mode="changes"
          projects={MIXED_PROJECTS}
          projectScope="all"
          effectiveProject={null}
          onSelectWorkspaceProject={vi.fn()}
          onBackToWorkspaceProjectList={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );
    const changesGuide = screen.getByRole("region", {
      name: "选择项目以查看变更",
    });
    expect(
      Array.from(
        changesGuide.querySelectorAll(".sw-anchor-guide__item-name"),
      ).map((node) => node.textContent),
    ).toEqual(scopeOrder);
    workspaceView.unmount();

    // 4) Session 侧栏「新建 Session」（NewSessionTrigger）
    const onStartDraft = vi.fn();
    const sessionTriggerView = render(
      <I18nProvider initialLocale="zh">
        <NewSessionTrigger
          projects={MIXED_PROJECTS}
          projectScope="all"
          isDraftActive={false}
          onStartDraft={onStartDraft}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );
    await user.click(screen.getByRole("button", { name: "新建 Session" }));
    const sessionListbox = screen.getByRole("listbox", {
      name: "选择新建会话的项目",
    });
    expect(
      within(sessionListbox)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(scopeOrder);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onStartDraft).toHaveBeenCalledWith(4);
    sessionTriggerView.unmount();

    // 5) ⌘K 快速跳转弹窗（SingleWindowQuickJumpDialog）
    const quickJumpView = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowQuickJumpDialog
          open
          onOpenChange={vi.fn()}
          projects={MIXED_PROJECTS}
          onSelectProjectTab={vi.fn()}
        />
      </I18nProvider>,
    );
    const quickJumpList = screen.getByRole("list", {
      name: "快速跳转项目列表",
    });
    expect(
      within(quickJumpList)
        .getAllByRole("listitem")
        .map((item) => item.getAttribute("aria-label")),
    ).toEqual(scopeOrder);
    quickJumpView.unmount();
  });
});
