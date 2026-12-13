import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { invokeCommand } from "../../shared/commands/command-client";
import { I18nProvider } from "../../shared/i18n/i18n";
import { StudioSkillsPanel } from "./skills/studio-skills-panel";
import { StudioActivity } from "./studio-activity";
import { StudioPlaceholderPanel } from "./studio-placeholder-panel";
import type { StudioSection } from "./studio-types";

vi.mock("../../shared/commands/command-client", () => ({
  invokeCommand: vi.fn(),
}));

vi.mock("../../shared/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

const invokeCommandMock = vi.mocked(invokeCommand);

function setupDeeplinkMocks() {
  invokeCommandMock.mockImplementation(async (command) => {
    switch (command) {
      case "list_saved_agent_skills":
        return {
          skills: [
            {
              id: 1,
              name: "git-release",
              scope: "global",
              projectId: null,
              skillPaths: [],
              sourceKind: "managed",
              sourceOrigin: "git",
              sourceUrl: "https://github.com/org/skills/tree/main/git-release",
              managedPath: "/data/skills/git-release",
              contentSha256: "sha256-git-111",
              summary: "Automate release tagging and notes.",
            },
          ],
        };
      case "reconcile_saved_agent_skills":
        return { changedCount: 0 };
      case "read_saved_agent_skill_content":
        return {
          skillId: 1,
          content: "# Git Release",
          editable: true,
          resolvedPath: "/data/skills/git-release/SKILL.md",
          contentSha256: "sha256-git-111",
        };
      case "get_saved_agent_skill_delete_impact":
        return {
          skillId: 1,
          sourceKind: "managed",
          location: "/data/skills/git-release",
          labelRefs: [],
          teamMemberRefs: [
            {
              teamId: 10,
              teamName: "交付小队",
              memberId: 20,
              memberName: "发布工程师",
            },
          ],
        };
      case "list_agent_profiles":
        return { profiles: [] };
      case "discover_local_agent_clis":
        return { profileStatuses: [], unconfiguredClis: [] };
      default:
        return undefined;
    }
  });
}

describe("Studio 跨子区深链与技能小队引用跳转", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupDeeplinkMocks();
  });

  it("未传 onOpenTeamMember 时，技能详情小队引用保持静态 Badge", async () => {
    render(
      <I18nProvider fixedLocale="zh">
        <StudioSkillsPanel />
      </I18nProvider>,
    );

    const badgeText = await screen.findByText("交付小队 · 发布工程师");
    expect(badgeText.tagName).toBe("SPAN");
    expect(
      screen.queryByRole("button", { name: "交付小队 · 发布工程师" }),
    ).toBeNull();
  });

  it("传入 onOpenTeamMember 时，技能详情小队引用渲染为可点击按钮并回传 teamId 与 memberId", async () => {
    const user = userEvent.setup();
    const onOpenTeamMember = vi.fn();

    render(
      <I18nProvider fixedLocale="zh">
        <StudioSkillsPanel onOpenTeamMember={onOpenTeamMember} />
      </I18nProvider>,
    );

    const refButton = await screen.findByRole("button", {
      name: "交付小队 · 发布工程师",
    });
    expect(refButton).toHaveAttribute("type", "button");
    await user.click(refButton);
    expect(onOpenTeamMember).toHaveBeenCalledWith(10, 20);
  });

  it("在非受控 StudioActivity 中点击技能小队引用可切换至 teams 记录目标并在切走后清理", async () => {
    const user = userEvent.setup();

    render(
      <I18nProvider fixedLocale="zh">
        <StudioActivity activeSection="skills" />
      </I18nProvider>,
    );

    const refButton = await screen.findByRole("button", {
      name: "交付小队 · 发布工程师",
    });
    await user.click(refButton);

    const teamsRegion = await screen.findByRole("region", { name: "小队" });
    expect(teamsRegion).toHaveAttribute("data-pending-team-id", "10");
    expect(teamsRegion).toHaveAttribute("data-pending-team-member-id", "20");

    await user.click(screen.getByRole("button", { name: "智能体" }));
    await waitFor(() => {
      expect(
        screen.getByRole("region", { name: "智能体" }),
      ).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "小队" }));
    const clearedTeamsRegion = await screen.findByRole("region", {
      name: "小队",
    });
    expect(clearedTeamsRegion).not.toHaveAttribute("data-pending-team-id");
    expect(clearedTeamsRegion).not.toHaveAttribute(
      "data-pending-team-member-id",
    );
  });

  it("在受控 StudioActivity 中点击技能小队引用调用 onSectionChange 并同步 pendingTeamTarget，切至 workflows 时清理", async () => {
    const user = userEvent.setup();
    const onSectionChangeSpy = vi.fn();

    function ControlledStudio() {
      const [section, setSection] = useState<StudioSection>("skills");
      return (
        <I18nProvider fixedLocale="zh">
          <StudioActivity
            activeSection={section}
            onSectionChange={(next) => {
              onSectionChangeSpy(next);
              setSection(next);
            }}
          />
        </I18nProvider>
      );
    }

    render(<ControlledStudio />);

    const refButton = await screen.findByRole("button", {
      name: "交付小队 · 发布工程师",
    });
    await user.click(refButton);

    expect(onSectionChangeSpy).toHaveBeenCalledWith("teams");
    const teamsRegion = await screen.findByRole("region", { name: "小队" });
    expect(teamsRegion).toHaveAttribute("data-pending-team-id", "10");
    expect(teamsRegion).toHaveAttribute("data-pending-team-member-id", "20");

    await user.click(screen.getByRole("button", { name: "工作流" }));
    expect(onSectionChangeSpy).toHaveBeenCalledWith("workflows");
    const workflowsRegion = await screen.findByRole("region", {
      name: "工作流",
    });
    expect(workflowsRegion).not.toHaveAttribute("data-pending-team-id");

    await user.click(screen.getByRole("button", { name: "小队" }));
    const reenteredTeams = await screen.findByRole("region", { name: "小队" });
    expect(reenteredTeams).not.toHaveAttribute("data-pending-team-id");
  });

  it("StudioPlaceholderPanel 在 section=teams 时仅消费 pendingTeamTarget，忽略 pendingWorkflowTarget", () => {
    render(
      <I18nProvider fixedLocale="zh">
        <StudioPlaceholderPanel
          section="teams"
          pendingTeamTarget={{ teamId: 10, memberId: 20, nonce: 1 }}
          pendingWorkflowTarget={{ workflowId: 99, nonce: 2 }}
        />
      </I18nProvider>,
    );

    const teamsRegion = screen.getByRole("region", { name: "小队" });
    expect(teamsRegion).toHaveAttribute("data-pending-team-id", "10");
    expect(teamsRegion).toHaveAttribute("data-pending-team-member-id", "20");
    expect(teamsRegion).not.toHaveAttribute("data-pending-workflow-id");
  });

  it("StudioPlaceholderPanel 在 section=workflows 时仅消费 pendingWorkflowTarget，忽略 pendingTeamTarget", () => {
    render(
      <I18nProvider fixedLocale="zh">
        <StudioPlaceholderPanel
          section="workflows"
          pendingTeamTarget={{ teamId: 10, memberId: 20, nonce: 1 }}
          pendingWorkflowTarget={{ workflowId: 99, nonce: 2 }}
        />
      </I18nProvider>,
    );

    const workflowsRegion = screen.getByRole("region", { name: "工作流" });
    expect(workflowsRegion).toHaveAttribute("data-pending-workflow-id", "99");
    expect(workflowsRegion).not.toHaveAttribute("data-pending-team-id");
    expect(workflowsRegion).not.toHaveAttribute("data-pending-team-member-id");
  });
});
