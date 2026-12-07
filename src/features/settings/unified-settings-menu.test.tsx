import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { ProjectSummary } from "../../app/app";
import { I18nProvider } from "../../shared/i18n/i18n";
import { selectShadcnOption } from "../../test/select-helpers";
import { isTauriDragRegionTarget } from "../../test/tauri-drag-region";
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
    hasOpenWindow: true,
  },
  {
    id: 2,
    name: "Beta Repo",
    path: "/tmp/beta",
    worktreeLocation: "repo_sibling",
    worktreeSetupCommand: "",
    recentOpenedAt: "Today",
    status: "available",
    hasOpenWindow: false,
  },
];

describe("UnifiedSettingsMenu", () => {
  it("渲染全局 / 项目 / 其他三组共 9 个菜单项，并支持切换与 aria-pressed", async () => {
    const user = userEvent.setup();
    const onSelectSection = vi.fn();

    render(
      <I18nProvider fixedLocale="zh">
        <UnifiedSettingsMenu
          activeSection="general"
          onSelectSection={onSelectSection}
          runningWindowMode="multi"
          projects={SAMPLE_PROJECTS}
          selectedProjectId={1}
          onSelectProject={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("全局")).toBeInTheDocument();
    expect(screen.getByText("项目")).toBeInTheDocument();
    expect(screen.getByText("其他")).toBeInTheDocument();

    const expectedLabels = [
      "通用设置",
      "个人资料",
      "项目管理",
      "智能体",
      "技能",
      "标签",
      "项目常规",
      "Issue 与完成",
      "关于",
    ];
    expect(
      screen.getAllByRole("button").map((button) => button.textContent?.trim()),
    ).toEqual(expectedLabels);
    expect(screen.getByRole("button", { name: "通用设置" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.click(screen.getByRole("button", { name: "项目管理" }));
    expect(onSelectSection).toHaveBeenCalledWith("projects");

    await user.click(screen.getByRole("button", { name: "Issue 与完成" }));
    expect(onSelectSection).toHaveBeenCalledWith("project-issues");
  });

  it("多窗口模式下绝不渲染项目选择器或项目名标签", () => {
    render(
      <I18nProvider fixedLocale="zh">
        <UnifiedSettingsMenu
          activeSection="general"
          onSelectSection={vi.fn()}
          runningWindowMode="multi"
          projects={SAMPLE_PROJECTS}
          selectedProjectId={1}
          onSelectProject={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.queryByRole("combobox", { name: "选择项目" })).toBeNull();
    expect(screen.queryByText("Alpha Repo")).toBeNull();
    expect(screen.queryByText("Beta Repo")).toBeNull();
    expect(document.querySelector(".settings-menu__drag-strip")).toBeNull();
  });

  it("单窗口且有项目时渲染紧凑 shadcn Select 项目选择器并触发切换，无项目时不渲染空下拉", async () => {
    const user = userEvent.setup();
    const onSelectProject = vi.fn();

    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <UnifiedSettingsMenu
          activeSection="project-general"
          onSelectSection={vi.fn()}
          runningWindowMode="single"
          projects={SAMPLE_PROJECTS}
          selectedProjectId={1}
          onSelectProject={onSelectProject}
        />
      </I18nProvider>,
    );

    expect(container.querySelector("select")).toBeNull();
    const dragStrip = container.querySelector(".settings-menu__drag-strip")!;
    expect(dragStrip).not.toBeNull();
    expect(dragStrip).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(isTauriDragRegionTarget(dragStrip)).toBe(true);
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
          runningWindowMode="single"
          projects={[]}
          selectedProjectId={null}
          onSelectProject={onSelectProject}
        />
      </I18nProvider>,
    );

    expect(screen.queryByRole("combobox", { name: "选择项目" })).toBeNull();
  });
});
