import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { invokeCommand } from "@/shared/commands/command-client";
import type { AgentTeamRecord } from "@/shared/commands/agent-team-commands";
import { I18nProvider } from "@/shared/i18n/i18n";
import { selectShadcnOption } from "@/test/select-helpers";
import { StudioTeamsPanel } from "./studio-teams-panel";

vi.mock("@/shared/commands/command-client", () => ({
  invokeCommand: vi.fn(),
}));

vi.mock("@/shared/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const invokeCommandMock = vi.mocked(invokeCommand);

function makeTeam(): AgentTeamRecord {
  return {
    id: 1,
    name: "核心研发小队",
    description: "",
    isDefault: true,
    enableLeader: true,
    leaderMemberId: 101,
    maxDispatchRounds: 6,
    members: [
      {
        id: 101,
        teamId: 1,
        name: "需求分析",
        abbr: "需",
        avatarColor: "#2563eb",
        summary: "澄清需求",
        agentProfileId: null,
        defaultModel: null,
        toolPermission: "read_only",
        instructions: "原始指令",
        sortOrder: 0,
        requiredSkillIds: [],
        availableSkillIds: [],
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 102,
        teamId: 1,
        name: "后端实现",
        abbr: "后",
        avatarColor: "#0f766e",
        summary: "",
        agentProfileId: 11,
        defaultModel: "claude-sonnet-4",
        toolPermission: "read_write",
        instructions: "",
        sortOrder: 1,
        requiredSkillIds: [],
        availableSkillIds: [],
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    createdAt: 1,
    updatedAt: 1,
  };
}

function setupMemberMocks() {
  invokeCommandMock.mockImplementation(async (command, args) => {
    const input = ((args as Record<string, unknown>)?.input ?? {}) as Record<
      string,
      unknown
    >;
    switch (command) {
      case "list_agent_teams":
        return { teams: [makeTeam()] };
      case "list_agent_profiles":
        return {
          profiles: [
            {
              id: 11,
              name: "Claude Architect",
              agentType: "claude",
              command: "claude",
              scope: "global",
              projectId: null,
              mode: "default",
              dangerous: false,
              defaultSkill: "",
              promptTemplate: "",
              del: 0,
              displayMode: "json",
              enabled: true,
              displayOrder: 0,
            },
            {
              id: 12,
              name: "Codex Readonly",
              agentType: "codex",
              command: "codex",
              scope: "global",
              projectId: null,
              mode: "default",
              dangerous: false,
              defaultSkill: "",
              promptTemplate: "",
              del: 0,
              displayMode: "json",
              enabled: true,
              displayOrder: 1,
            },
          ],
        };
      case "list_saved_agent_skills":
        return {
          skills: [
            {
              id: 1,
              name: "tdd",
              scope: "global",
              projectId: null,
              skillPaths: [],
              sourceKind: "managed",
              sourceOrigin: "git",
              sourceUrl: null,
              managedPath: "/skills/tdd",
              contentSha256: null,
              summary: "",
            },
          ],
        };
      case "list_workflow_definitions":
        return { workflows: [] };
      case "list_agent_profile_models":
        if (input.agentProfileId === 11) {
          return {
            models: [
              {
                modelId: "claude-opus-4",
                isDefault: true,
                supportedReasoningEfforts: [],
              },
              {
                modelId: "claude-sonnet-4",
                isDefault: false,
                supportedReasoningEfforts: [],
              },
            ],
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
        }
        return {
          models: [
            {
              modelId: "gpt-5-codex",
              isDefault: true,
              supportedReasoningEfforts: [],
            },
          ],
          isReadOnly: true,
          capabilities: {
            modelTypeLabel: "Model",
            canShowModel: true,
            supportsModelSwitching: false,
            supportsReasoningEffort: false,
            supportsModes: false,
            supportsTuiResume: false,
          },
        };
      case "get_team_member_delete_impact":
        return {
          teamId: 1,
          memberId: 101,
          isLeader: true,
          workflowNodeRefs: [
            {
              workflowId: 50,
              workflowName: "标准研发交付",
              nodeId: "clarify",
              nodeName: "需求澄清",
            },
          ],
        };
      case "save_agent_team":
        return {
          ...makeTeam(),
          members: [],
        };
      default:
        return undefined;
    }
  });
}

describe("StudioTeamMembersTab 成员配置与交互边界", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupMemberMocks();
  });

  it("支持智能体未绑定警告、切换智能体自动带出默认模型与只读模型锁定、abbr 派生及手改保留、色值与权限切换", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看小队 核心研发小队" }),
    );
    await user.click(screen.getByRole("tab", { name: "成员配置 (2)" }));

    // 1. agentProfileId === null 显示明确提示且模型下拉禁用
    expect(
      screen.getByText("未指定或原智能体已删除，请重新指定。"),
    ).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "默认模型" })).toBeDisabled();

    // 2. abbr 未手改时随名称首字派生，手改后不再被改名覆盖
    const nameInput = screen.getByLabelText("成员名称");
    const abbrInput = screen.getByLabelText("单字徽标");
    expect(abbrInput).toHaveValue("需");

    await user.clear(nameInput);
    await user.type(nameInput, "测试工程师");
    expect(abbrInput).toHaveValue("测");

    await user.clear(abbrInput);
    await user.type(abbrInput, "Q");
    await user.clear(nameInput);
    await user.type(nameInput, "质量保障");
    expect(abbrInput).toHaveValue("Q");

    // 3. 预设色块与 hex 输入
    await user.click(
      screen.getByRole("button", { name: "选择预设颜色 #7c3aed" }),
    );
    expect(screen.getByLabelText("十六进制色值")).toHaveValue("#7c3aed");

    // 4. 切换至可切换模型的智能体后，自动探测并带出默认模型 claude-opus-4
    await selectShadcnOption(user, screen, "智能体", "Claude Architect");
    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "默认模型" }),
      ).toHaveTextContent("claude-opus-4");
    });
    expect(screen.getByRole("combobox", { name: "默认模型" })).toBeEnabled();

    // 5. 切换至 isReadOnly 智能体后，模型下拉禁用切换
    await selectShadcnOption(user, screen, "智能体", "Codex Readonly");
    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "默认模型" }),
      ).toHaveTextContent("gpt-5-codex");
    });
    expect(screen.getByRole("combobox", { name: "默认模型" })).toBeDisabled();

    // 6. 工具权限切换
    const rwBtn = screen.getByRole("button", { name: "读写" });
    await user.click(rwBtn);
    expect(rwBtn).toHaveAttribute("aria-pressed", "true");
  });

  it("支持技能三态点击循环（未选 → 必选 → 可用 → 未选）、成员增删排序复制与删除影响提示", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "查看小队 核心研发小队" }),
    );
    await user.click(screen.getByRole("tab", { name: "成员配置 (2)" }));

    // 技能三态循环
    const unselectedChip = screen.getByRole("button", { name: "+ tdd" });
    await user.click(unselectedChip);
    expect(screen.getByRole("button", { name: "✓ 必选: tdd" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(screen.getByRole("button", { name: "✓ 必选: tdd" }));
    expect(screen.getByRole("button", { name: "○ 可用: tdd" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(screen.getByRole("button", { name: "○ 可用: tdd" }));
    expect(screen.getByRole("button", { name: "+ tdd" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    // 上移/下移排序
    await user.click(screen.getByRole("button", { name: "下移 需求分析" }));
    expect(
      screen.getByRole("button", { name: "上移 需求分析" }),
    ).toBeInTheDocument();

    // 添加成员与复制成员
    await user.click(screen.getByRole("button", { name: /添加成员/ }));
    expect(
      screen.getByRole("tab", { name: "成员配置 (3)" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("成员名称")).toHaveValue("新成员");

    await user.click(screen.getByRole("button", { name: /复制成员/ }));
    expect(
      screen.getByRole("tab", { name: "成员配置 (4)" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("成员名称")).toHaveValue("新成员 副本");

    // 移除持久化成员触发 get_team_member_delete_impact
    await user.click(
      screen.getByRole("button", { name: /^需求分析\s*Leader/ }),
    );
    await user.click(screen.getByRole("button", { name: "移除" }));
    const removeDialog = screen.getByRole("dialog", { name: "移除小队成员" });
    expect(
      await within(removeDialog).findByText("标准研发交付 · 需求澄清"),
    ).toBeInTheDocument();
    expect(
      within(removeDialog).getByText(/当前被指定为 Leader/),
    ).toBeInTheDocument();
    await user.click(
      within(removeDialog).getByRole("button", { name: "确认移除" }),
    );
    expect(
      screen.getByRole("tab", { name: "成员配置 (3)" }),
    ).toBeInTheDocument();
  });

  it("切换成员时重置 Markdown 预览态与模型搜索词", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider fixedLocale="zh">
        <StudioTeamsPanel />
      </I18nProvider>,
    );
    await user.click(
      await screen.findByRole("button", { name: "查看小队 核心研发小队" }),
    );
    await user.click(screen.getByRole("tab", { name: "成员配置 (2)" }));

    // 成员 A 选中智能体、切到 Markdown 预览态并打开模型下拉输入搜索词
    await selectShadcnOption(user, screen, "智能体", "Claude Architect");
    await user.click(screen.getByRole("button", { name: "预览" }));
    expect(screen.getByRole("button", { name: "预览" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(screen.getByRole("combobox", { name: "默认模型" }));
    await user.type(
      screen.getByRole("searchbox", { name: "搜索模型" }),
      "sonnet",
    );

    // 切换至成员 B，编辑器应重置为「编辑」态且无残留搜索词
    await user.click(screen.getByRole("button", { name: /^后端实现/ }));
    expect(screen.getByRole("button", { name: "编辑" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "预览" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    const combobox = screen.getByRole("combobox", { name: "默认模型" });
    expect(combobox).toHaveAttribute("aria-expanded", "false");
    await user.click(combobox);
    expect(screen.getByRole("searchbox", { name: "搜索模型" })).toHaveValue("");
  });
});
