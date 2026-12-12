import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { ProjectSummary } from "../../app/app";
import { I18nProvider } from "../../shared/i18n/i18n";
import { selectShadcnOption } from "../../test/select-helpers";
import { UnifiedSettingsMenu } from "./unified-settings-menu";

const SAMPLE_PROJECTS: ProjectSummary[] = [
  {
    id: 1,
    name: "Alpha Repo",
    path: "/tmp/alpha",
    worktreeLocation: "repo_sibling",
    worktreeSetupCommand: "",
    recentOpenedAt: "Today",
    status: "available",
  },
  {
    id: 2,
    name: "Beta Repo",
    path: "/tmp/beta",
    worktreeLocation: "repo_sibling",
    worktreeSetupCommand: "",
    recentOpenedAt: "Today",
    status: "available",
  },
];

describe("UnifiedSettingsMenu", () => {
  it("渲染全局 / 项目 / 其他三组共 7 个菜单项与组间分割线，不含智能体/技能/标签，并支持切换与 aria-pressed", async () => {
    const user = userEvent.setup();
    const onSelectSection = vi.fn();

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <UnifiedSettingsMenu
          activeSection="general"
          onSelectSection={onSelectSection}
          projects={SAMPLE_PROJECTS}
          selectedProjectId={1}
          onSelectProject={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("全局")).toBeInTheDocument();
    expect(screen.getByText("项目")).toBeInTheDocument();
    expect(screen.getByText("其他")).toBeInTheDocument();
    expect(container.querySelectorAll(".settings-menu__divider")).toHaveLength(
      2,
    );

    const expectedLabels = [
      "通用设置",
      "个人资料",
      "Issue 看板",
      "项目管理",
      "项目常规",
      "Issue 与完成",
      "关于",
    ];
    expect(
      screen.getAllByRole("button").map((button) => button.textContent?.trim()),
    ).toEqual(expectedLabels);
    expect(screen.queryByRole("button", { name: "智能体" })).toBeNull();
    expect(screen.queryByRole("button", { name: "技能" })).toBeNull();
    expect(screen.queryByRole("button", { name: "标签" })).toBeNull();
    expect(screen.getByRole("button", { name: "通用设置" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.click(screen.getByRole("button", { name: "Issue 看板" }));
    expect(onSelectSection).toHaveBeenCalledWith("board");

    await user.click(screen.getByRole("button", { name: "项目管理" }));
    expect(onSelectSection).toHaveBeenCalledWith("projects");

    await user.click(screen.getByRole("button", { name: "Issue 与完成" }));
    expect(onSelectSection).toHaveBeenCalledWith("project-issues");
  });

  it("有项目时渲染紧凑 shadcn Select 项目选择器并触发切换，无项目时不渲染空下拉，未命中 selectedProjectId 时回落首项", async () => {
    const user = userEvent.setup();
    const onSelectProject = vi.fn();

    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <UnifiedSettingsMenu
          activeSection="project-general"
          onSelectSection={vi.fn()}
          projects={SAMPLE_PROJECTS}
          selectedProjectId={1}
          onSelectProject={onSelectProject}
        />
      </I18nProvider>,
    );

    expect(container.querySelector("select")).toBeNull();
    expect(container.querySelector(".settings-menu__drag-strip")).toBeNull();
    expect(
      screen.getByRole("combobox", { name: "选择项目" }),
    ).toHaveTextContent("Alpha Repo");

    await selectShadcnOption(user, screen, "选择项目", "Beta Repo");
    expect(onSelectProject).toHaveBeenCalledWith(2);

    rerender(
      <I18nProvider fixedLocale="zh">
        <UnifiedSettingsMenu
          activeSection="project-general"
          onSelectSection={vi.fn()}
          projects={SAMPLE_PROJECTS}
          selectedProjectId={999}
          onSelectProject={onSelectProject}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByRole("combobox", { name: "选择项目" }),
    ).toHaveTextContent("Alpha Repo");

    rerender(
      <I18nProvider fixedLocale="zh">
        <UnifiedSettingsMenu
          activeSection="project-general"
          onSelectSection={vi.fn()}
          projects={[]}
          selectedProjectId={null}
          onSelectProject={onSelectProject}
        />
      </I18nProvider>,
    );

    expect(screen.queryByRole("combobox", { name: "选择项目" })).toBeNull();
    expect(screen.queryByText("Alpha Repo")).toBeNull();
  });
});
