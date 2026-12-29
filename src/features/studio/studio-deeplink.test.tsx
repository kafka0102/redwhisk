import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { invokeCommand } from "../../shared/commands/command-client";
import { I18nProvider } from "../../shared/i18n/i18n";
import { StudioSkillsPanel } from "./skills/studio-skills-panel";
import { StudioActivity } from "./studio-activity";
import { StudioTeamsPanel } from "./teams/studio-teams-panel";
import type { StudioSection } from "./studio-types";
import { StudioWorkflowsPanel } from "./workflows/studio-workflows-panel";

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
              nodes: [
                {
                  id: "nd-dev",
                  name: "开发实现",
                  nodeType: "agent",
                  enabled: true,
                  optional: false,
                  rejectToNodeId: null,
                  maxReworks: 1,
                  reportMode: "card",
                  instruction: "实现功能",
                  teamMemberId: 20,
                  modelOverride: null,
                  requireConfirmAfter: false,
                  command: "",
                  timeoutSec: 300,
                  approvalChecklist: "",
                },
              ],
              boundProjectNames: [],
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        };
      case "list_workflow_templates":
        return { templates: [] };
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
    const user = userEvent.setup();
    render(
      <I18nProvider fixedLocale="zh">
        <StudioSkillsPanel />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看技能 git-release" }),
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

    await user.click(
      await screen.findByRole("button", { name: "查看技能 git-release" }),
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

    await user.click(
      await screen.findByRole("button", { name: "查看技能 git-release" }),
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

    await user.click(
      await screen.findByRole("button", { name: "查看技能 git-release" }),
    );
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
    expect(workflowsRegion).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "新建工作流" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "小队" }));
    expect(
      await screen.findByRole("button", { name: "新建小队" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /成员配置/ })).toBeNull();
  });

  it("StudioActivity 中在小队详情点击关联工作流芯片可跳转 workflows 并自动打开工作流详情", async () => {
    const user = userEvent.setup();
    const uncontrolled = render(
      <I18nProvider fixedLocale="zh">
        <StudioActivity activeSection="teams" />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看小队 交付小队" }),
    );
    await user.click(screen.getByRole("button", { name: "标准研发交付 →" }));
    expect(
      await screen.findByRole("textbox", { name: "工作流名称" }),
    ).toHaveValue("标准研发交付");
    expect(screen.getByRole("button", { name: "返回" })).toBeInTheDocument();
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
      await screen.findByRole("button", { name: "查看小队 交付小队" }),
    );
    await user.click(screen.getByRole("button", { name: "标准研发交付 →" }));
    expect(onSectionChangeSpy).toHaveBeenCalledWith("workflows");
    expect(
      await screen.findByRole("textbox", { name: "工作流名称" }),
    ).toHaveValue("标准研发交付");
  });

  it("在 StudioActivity 中跳转工作流详情后切至其他子区再切回，不重复打开工作流详情", async () => {
    const user = userEvent.setup();

    render(
      <I18nProvider fixedLocale="zh">
        <StudioActivity activeSection="teams" />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看小队 交付小队" }),
    );
    await user.click(screen.getByRole("button", { name: "标准研发交付 →" }));
    expect(
      await screen.findByRole("textbox", { name: "工作流名称" }),
    ).toHaveValue("标准研发交付");

    await user.click(screen.getByRole("button", { name: "智能体" }));
    expect(
      await screen.findByRole("region", { name: "智能体" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "工作流" }));
    expect(
      await screen.findByRole("button", { name: "新建工作流" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "工作流名称" })).toBeNull();
  });

  it("StudioTeamsPanel 与 StudioWorkflowsPanel 分别消费各自 pendingTarget 并触发消费回调", async () => {
    const onConsumeTeam = vi.fn();
    const onConsumeWorkflow = vi.fn();

    const teamView = render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel
          pendingTarget={{ teamId: 10, memberId: 20, nonce: 1 }}
          onConsumePendingTarget={onConsumeTeam}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("heading", { name: "交付小队" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(onConsumeTeam).toHaveBeenCalledTimes(1);
    });
    teamView.unmount();

    render(
      <I18nProvider fixedLocale="zh">
        <StudioWorkflowsPanel
          pendingTarget={{ workflowId: 99, nonce: 2 }}
          onConsumePendingTarget={onConsumeWorkflow}
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("textbox", { name: "工作流名称" }),
    ).toHaveValue("标准研发交付");
    await waitFor(() => {
      expect(onConsumeWorkflow).toHaveBeenCalledTimes(1);
    });
  });
});
