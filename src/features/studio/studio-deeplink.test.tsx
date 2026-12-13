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
      case "list_agent_teams":
        return {
          teams: [
            {
              id: 10,
              name: "交付小队",
              description: "",
              isDefault: true,
              enableLeader: false,
              leaderMemberId: null,
              maxDispatchRounds: 6,
              members: [
                {
                  id: 20,
                  teamId: 10,
                  name: "发布工程师",
                  abbr: "发",
                  avatarColor: "#2563eb",
                  summary: "",
                  agentProfileId: null,
                  defaultModel: null,
                  toolPermission: "read_write",
                  instructions: "",
                  sortOrder: 0,
                  requiredSkillIds: [1],
                  availableSkillIds: [],
                  createdAt: 1,
                  updatedAt: 1,
                },
              ],
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        };
      case "list_workflow_definitions":
        return {
          workflows: [
            {
              id: 99,
              name: "标准研发交付",
              defaultTeamId: 10,
              templateKey: "fullstack",
              isDefault: true,
              nodes: [],
              boundProjectNames: [],
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        };
      case "list_agent_profile_models":
        return {
          models: [],
          isReadOnly: false,
          capabilities: {
            modelTypeLabel: "Model",
            canShowModel: true,
            supportsModelSwitching: true,
            supportsReasoningEffort: false,
            supportsModes: false,
            supportsTuiResume: false,
          },
        };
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

  it("在非受控 StudioActivity 中点击技能小队引用可切换至 teams 并选中目标成员，切走后再切回不重复进入详情", async () => {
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

    expect(
      await screen.findByRole("heading", { name: "交付小队" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "成员配置 (1)" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByLabelText("成员名称")).toHaveValue("发布工程师");

    await user.click(screen.getByRole("button", { name: "智能体" }));
    await waitFor(() => {
      expect(
        screen.getByRole("region", { name: "智能体" }),
      ).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "小队" }));
    expect(
      await screen.findByRole("button", { name: "新建小队" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /成员配置/ })).toBeNull();
  });

  it("在受控 StudioActivity 中点击技能小队引用调用 onSectionChange 并跳转对应成员，切至 workflows 后切回不保留目标", async () => {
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
    expect(
      await screen.findByRole("heading", { name: "交付小队" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "成员配置 (1)" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByLabelText("成员名称")).toHaveValue("发布工程师");

    await user.click(screen.getByRole("button", { name: "工作流" }));
    expect(onSectionChangeSpy).toHaveBeenCalledWith("workflows");
    const workflowsRegion = await screen.findByRole("region", {
      name: "工作流",
    });
    expect(workflowsRegion).not.toHaveAttribute("data-pending-team-id");

    await user.click(screen.getByRole("button", { name: "小队" }));
    expect(
      await screen.findByRole("button", { name: "新建小队" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /成员配置/ })).toBeNull();
  });

  it("StudioActivity 中在小队详情点击关联工作流芯片可跳转 workflows 并传递 workflowId", async () => {
    const user = userEvent.setup();
    const uncontrolled = render(
      <I18nProvider fixedLocale="zh">
        <StudioActivity activeSection="teams" />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "编辑 交付小队" }),
    );
    await user.click(screen.getByRole("button", { name: "标准研发交付 →" }));
    const wfRegion = await screen.findByRole("region", { name: "工作流" });
    expect(wfRegion).toHaveAttribute("data-pending-workflow-id", "99");
    uncontrolled.unmount();

    const onSectionChangeSpy = vi.fn();
    function ControlledWorkflowJump() {
      const [section, setSection] = useState<StudioSection>("teams");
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

    render(<ControlledWorkflowJump />);
    await user.click(
      await screen.findByRole("button", { name: "编辑 交付小队" }),
    );
    await user.click(screen.getByRole("button", { name: "标准研发交付 →" }));
    expect(onSectionChangeSpy).toHaveBeenCalledWith("workflows");
    expect(
      await screen.findByRole("region", { name: "工作流" }),
    ).toHaveAttribute("data-pending-workflow-id", "99");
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
