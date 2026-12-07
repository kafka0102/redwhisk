import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectSummary } from "../../app/app";
import { invokeCommand } from "../../shared/commands/command-client";
import type { WindowMode } from "../../shared/commands/app-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { WindowModeProvider } from "../../shared/window-mode/window-mode-context";
import { selectShadcnOption } from "../../test/select-helpers";
import { isTauriDragRegionTarget } from "../../test/tauri-drag-region";
import type {
  AgentProfileRecord,
  ProjectLabelRecord,
  SavedAgentSkillRecord,
} from "./settings-commands";
import { UnifiedSettingsActivity } from "./unified-settings-activity";
import type { UnifiedSettingsSection } from "./unified-settings-types";

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => `asset://${path}`,
  invoke: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("../../shared/commands/command-client", () => ({
  invokeCommand: vi.fn(),
}));

const invokeCommandMock = vi.mocked(invokeCommand);

const ALPHA_PROJECT: ProjectSummary = {
  id: 1,
  name: "Alpha Repo",
  path: "/tmp/alpha",
  worktreeLocation: "repo_sibling",
  worktreeSetupCommand: "pnpm install",
  recentOpenedAt: "Today",
  status: "available",
  hasOpenWindow: true,
};

const BETA_PROJECT: ProjectSummary = {
  id: 2,
  name: "Beta Repo",
  path: "/tmp/beta",
  worktreeLocation: "repo_internal",
  worktreeSetupCommand: "cargo check",
  recentOpenedAt: "Today",
  status: "available",
  hasOpenWindow: false,
};

function makeProfile(
  overrides: Partial<AgentProfileRecord>,
): AgentProfileRecord {
  return {
    id: 1,
    name: "Codex",
    agentType: "codex",
    command: "codex",
    scope: "global",
    projectId: null,
    mode: "full-access",
    dangerous: true,
    defaultSkill: "",
    promptTemplate: "",
    del: 0,
    displayMode: "json",
    enabled: true,
    displayOrder: 0,
    ...overrides,
  };
}

function makeLabel(overrides: Partial<ProjectLabelRecord>): ProjectLabelRecord {
  return {
    id: 1,
    name: "bug",
    scope: "global",
    projectId: null,
    color: "#E11D48",
    workflowSkill: null,
    del: 0,
    ...overrides,
  };
}

function makeSkill(
  overrides: Partial<SavedAgentSkillRecord>,
): SavedAgentSkillRecord {
  return {
    id: 1,
    name: "research",
    scope: "global",
    projectId: null,
    skillPaths: [],
    ...overrides,
  };
}

interface MockBackendState {
  windowMode: { runningWindowMode: WindowMode; savedWindowMode: WindowMode };
  globalProfiles: AgentProfileRecord[];
  projectProfilesByProjectId: Record<number, AgentProfileRecord[]>;
  globalLabels: ProjectLabelRecord[];
  projectLabelsByProjectId: Record<number, ProjectLabelRecord[]>;
  globalSkills: SavedAgentSkillRecord[];
  projectSkillsByProjectId: Record<number, SavedAgentSkillRecord[]>;
  issueModeByProjectId: Record<number, "local" | "remote" | "mixed">;
}

function createDefaultBackendState(): MockBackendState {
  return {
    windowMode: { runningWindowMode: "multi", savedWindowMode: "multi" },
    globalProfiles: [
      makeProfile({
        id: 101,
        name: "Global Codex",
        scope: "global",
        displayOrder: 0,
      }),
      makeProfile({
        id: 102,
        name: "Hidden DeepSeek",
        agentType: "deepseek",
        scope: "global",
        displayOrder: 1,
      }),
    ],
    projectProfilesByProjectId: {
      1: [
        makeProfile({
          id: 201,
          name: "Alpha Claude",
          agentType: "claude",
          command: "claude",
          scope: "project",
          projectId: 1,
          displayOrder: 2,
        }),
      ],
      2: [
        makeProfile({
          id: 202,
          name: "Beta OpenCode",
          agentType: "opencode",
          command: "opencode",
          scope: "project",
          projectId: 2,
          displayOrder: 2,
        }),
      ],
    },
    globalLabels: [makeLabel({ id: 301, name: "global-bug", scope: "global" })],
    projectLabelsByProjectId: {
      1: [
        makeLabel({
          id: 401,
          name: "alpha-feat",
          scope: "project",
          projectId: 1,
          color: "#3B82F6",
        }),
      ],
      2: [
        makeLabel({
          id: 402,
          name: "beta-ops",
          scope: "project",
          projectId: 2,
          color: "#10B981",
        }),
      ],
    },
    globalSkills: [
      makeSkill({ id: 501, name: "global-research", scope: "global" }),
    ],
    projectSkillsByProjectId: {
      1: [
        makeSkill({
          id: 601,
          name: "alpha-deploy",
          scope: "project",
          projectId: 1,
        }),
      ],
      2: [
        makeSkill({
          id: 602,
          name: "beta-release",
          scope: "project",
          projectId: 2,
        }),
      ],
    },
    issueModeByProjectId: {
      1: "local",
      2: "mixed",
    },
  };
}

function setupInvokeCommandMock(state: MockBackendState) {
  invokeCommandMock.mockImplementation(async (command, args) => {
    const payload = (args ?? {}) as Record<string, unknown>;
    const input = (payload.input ?? {}) as Record<string, unknown>;

    switch (command) {
      case "get_window_mode":
        return state.windowMode;
      case "set_window_mode": {
        const nextMode = input.windowMode as WindowMode;
        state.windowMode = {
          runningWindowMode: state.windowMode.runningWindowMode,
          savedWindowMode: nextMode,
        };
        return state.windowMode;
      }
      case "restart_app":
        return undefined;
      case "set_app_theme":
        return undefined;
      case "get_user_profile":
        return { id: 1, name: "Alice", avatarPath: null };
      case "update_user_profile":
        return {
          id: 1,
          name: (input.name as string | undefined) ?? "Alice",
          avatarPath: null,
        };
      case "get_update_status":
        return {
          shouldShowPrompt: false,
          currentVersion: "0.24.0",
          hasUpdate: false,
          latestVersion: "0.24.0",
          releaseUrl: null,
          ignoredVersion: null,
          snoozeUntil: null,
          checkedAt: null,
          errorCode: null,
        };
      case "list_agent_profiles": {
        if (input.scope === "global") {
          return { profiles: state.globalProfiles };
        }
        const projectId = input.projectId as number;
        return {
          profiles: state.projectProfilesByProjectId[projectId] ?? [],
        };
      }
      case "save_agent_profile": {
        const saved = makeProfile({
          id: (input.id as number | undefined) ?? 999,
          name: input.name as string,
          agentType: input.agentType as AgentProfileRecord["agentType"],
          command: input.command as string,
          scope: input.scope as AgentProfileRecord["scope"],
          projectId: (input.projectId as number | null) ?? null,
          displayMode: input.displayMode as AgentProfileRecord["displayMode"],
          enabled: input.enabled as boolean,
        });
        return saved;
      }
      case "delete_agent_profile":
      case "save_agent_display_order":
      case "delete_project_label":
      case "delete_saved_agent_skill":
        return undefined;
      case "preview_agent_command_args":
        return [];
      case "detect_tui_hook_registration":
        return {
          codexRegistered: false,
          grokRegistered: false,
          antigravityRegistered: false,
          codexHooksOutdated: false,
          grokHooksOutdated: false,
          antigravityHooksOutdated: false,
          codexHooksFeatureEnabled: true,
          channelAvailable: true,
          registrationAllowed: true,
        };
      case "list_project_labels": {
        if (input.scope === "global") {
          return { labels: state.globalLabels };
        }
        const projectId = input.projectId as number;
        return { labels: state.projectLabelsByProjectId[projectId] ?? [] };
      }
      case "save_project_label":
        return makeLabel({
          id: (input.id as number | undefined) ?? 888,
          name: input.name as string,
          scope: input.scope as ProjectLabelRecord["scope"],
          projectId: (input.projectId as number | null) ?? null,
          color: input.color as string,
        });
      case "list_saved_agent_skills": {
        if (input.scope === "global") {
          return { skills: state.globalSkills };
        }
        const projectId = input.projectId as number;
        return { skills: state.projectSkillsByProjectId[projectId] ?? [] };
      }
      case "reconcile_saved_agent_skills":
      case "refresh_agent_skills":
        return { changedCount: 0 };
      case "list_agent_skills":
        return {
          skills: [],
          globalStatus: "ready",
          projectStatus: "ready",
          lastError: null,
        };
      case "update_project_settings":
        return {
          id: input.projectId as number,
          name: input.name as string,
          repoPath: input.repoPath as string,
          worktreeLocation: input.worktreeLocation as string,
          worktreeSetupCommand: input.worktreeSetupCommand as string,
          lastOpenedAt: Date.now(),
        };
      case "get_project_issue_source_settings":
      case "inspect_project_issue_connection": {
        const projectId = payload.projectId as number;
        const mode = state.issueModeByProjectId[projectId] ?? "local";
        return {
          projectId,
          issueSourceMode: mode,
          issueDisplayMode: "board",
          issueSyncScope: "all_open",
          issueSyncLabel: null,
          issueSyncEnabled: false,
          issueSyncIntervalSeconds: 90,
          issueWritebackCloseOnComplete: false,
          issueWritebackCloseOnPrMerge: false,
          issueWritebackComment: false,
          issueCreateSource: "local",
          localIssueCount: 3,
          remoteIssueCount: 2,
          connection: {
            provider: "github",
            hostUrl: "https://github.com",
            repoPath: projectId === 1 ? "acme/alpha" : "acme/beta",
            login: "alice",
            cliInstalled: true,
            cliAuthenticated: true,
            authStatus: "ready",
            checkedAt: Date.now(),
          },
        };
      }
      case "update_project_issue_source_settings": {
        const projectId = input.projectId as number;
        const mode =
          (input.issueSourceMode as "local" | "remote" | "mixed" | undefined) ??
          state.issueModeByProjectId[projectId] ??
          "local";
        state.issueModeByProjectId[projectId] = mode;
        return {
          projectId,
          issueSourceMode: mode,
          issueDisplayMode: "board",
          issueSyncScope: "all_open",
          issueSyncLabel: null,
          issueSyncEnabled: false,
          issueSyncIntervalSeconds: 90,
          issueWritebackCloseOnComplete: false,
          issueWritebackCloseOnPrMerge: false,
          issueWritebackComment: false,
          issueCreateSource: "local",
          localIssueCount: 3,
          remoteIssueCount: 2,
          connection: {
            provider: "github",
            hostUrl: "https://github.com",
            repoPath: projectId === 1 ? "acme/alpha" : "acme/beta",
            login: "alice",
            cliInstalled: true,
            cliAuthenticated: true,
            authStatus: "ready",
            checkedAt: Date.now(),
          },
        };
      }
      case "get_project_completion_card":
      case "inspect_project_forge":
        return {
          host: "github",
          remoteLabel: "acme/alpha",
          cliInstalled: true,
          cliAuthenticated: true,
          repoDefaultBranch: "main",
          completionAction: "merge_to_base",
          prTarget: "issue_base",
          prDraft: false,
          confirmCompletionAction: true,
        };
      default:
        return undefined;
    }
  });
}

function renderUnifiedSettings(options?: {
  activeSection?: UnifiedSettingsSection;
  onSectionChange?: (section: UnifiedSettingsSection) => void;
  activeProject?: ProjectSummary | null;
  projects?: ProjectSummary[];
  onProjectUpdated?: (project: ProjectSummary) => void;
  runningWindowModeProp?: WindowMode;
  contextWindowMode?: {
    runningWindowMode: WindowMode;
    savedWindowMode: WindowMode;
  };
}) {
  return render(
    <I18nProvider fixedLocale="zh">
      <WindowModeProvider
        initialState={
          options?.contextWindowMode ?? {
            runningWindowMode: "multi",
            savedWindowMode: "multi",
          }
        }
      >
        <UnifiedSettingsActivity
          activeSection={options?.activeSection}
          onSectionChange={options?.onSectionChange}
          activeProject={
            options && "activeProject" in options
              ? options.activeProject
              : ALPHA_PROJECT
          }
          projects={options?.projects ?? [ALPHA_PROJECT, BETA_PROJECT]}
          onProjectUpdated={options?.onProjectUpdated}
          runningWindowMode={options?.runningWindowModeProp}
        />
      </WindowModeProvider>
    </I18nProvider>,
  );
}

describe("UnifiedSettingsActivity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    setupInvokeCommandMock(createDefaultBackendState());
  });

  it("默认选中通用设置，可切换全部 9 个分组并显示对应标题与内容，且支持分割线宽度调节", async () => {
    const user = userEvent.setup();
    renderUnifiedSettings();

    expect(screen.getByRole("button", { name: "通用设置" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(
      screen.getByRole("heading", { name: "通用设置" }),
    ).toBeInTheDocument();

    const splitter = screen.getByRole("separator", {
      name: "调整设置菜单宽度",
    });
    expect(splitter).toHaveAttribute("aria-valuemin", "180");
    expect(splitter).toHaveAttribute("aria-valuemax", "420");
    expect(splitter).toHaveAttribute("aria-valuenow", "230");
    fireEvent.keyDown(splitter, { key: "ArrowRight" });
    expect(Number(splitter.getAttribute("aria-valuenow"))).toBeGreaterThan(230);

    await user.click(screen.getByRole("button", { name: "个人资料" }));
    expect(
      screen.getByRole("heading", { name: "个人资料" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "项目管理" }));
    expect(
      screen.getByRole("heading", { name: "项目管理" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Alpha Repo")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "智能体" }));
    expect(screen.getByRole("heading", { name: "智能体" })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText("Global Codex")).toBeInTheDocument();
      expect(screen.getByText("Alpha Claude")).toBeInTheDocument();
    });
    // DeepSeek 隐藏
    expect(screen.queryByText("Hidden DeepSeek")).toBeNull();

    await user.click(screen.getByRole("button", { name: "技能" }));
    expect(screen.getByRole("heading", { name: "技能" })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText("global-research")).toBeInTheDocument();
      expect(screen.getByText("alpha-deploy")).toBeInTheDocument();
    });
    expect(invokeCommandMock).toHaveBeenCalledWith(
      "reconcile_saved_agent_skills",
      expect.anything(),
    );

    await user.click(screen.getByRole("button", { name: "标签" }));
    expect(screen.getByRole("heading", { name: "标签" })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText("global-bug")).toBeInTheDocument();
      expect(screen.getByText("alpha-feat")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "项目常规" }));
    expect(
      screen.getByRole("heading", { name: "项目常规" }),
    ).toBeInTheDocument();
    expect(screen.getByDisplayValue("Alpha Repo")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Issue 与完成" }));
    expect(
      screen.getByRole("heading", { name: "Issue 与完成" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole("radio", { name: "仅本地" })).toBeChecked();
    });

    await user.click(screen.getByRole("button", { name: "关于" }));
    expect(
      screen.getByRole("heading", { name: "RedWhisk" }),
    ).toBeInTheDocument();
  });

  it("省略 runningWindowMode prop 时回落 Context 值（single 渲染项目选择器，multi 不渲染）", () => {
    const { unmount } = renderUnifiedSettings({
      contextWindowMode: {
        runningWindowMode: "single",
        savedWindowMode: "single",
      },
    });
    expect(
      screen.getByRole("combobox", { name: "选择项目" }),
    ).toBeInTheDocument();
    unmount();

    renderUnifiedSettings({
      contextWindowMode: {
        runningWindowMode: "multi",
        savedWindowMode: "multi",
      },
    });
    expect(screen.queryByRole("combobox", { name: "选择项目" })).toBeNull();
    expect(screen.queryByText("Alpha Repo")).toBeNull();
  });

  it("Context 为 multi 时显式传入 runningWindowMode=single 覆盖并渲染项目选择器", () => {
    renderUnifiedSettings({
      runningWindowModeProp: "single",
      projects: [ALPHA_PROJECT, BETA_PROJECT],
      contextWindowMode: {
        runningWindowMode: "multi",
        savedWindowMode: "multi",
      },
    });

    expect(
      screen.getByRole("combobox", { name: "选择项目" }),
    ).toBeInTheDocument();
  });

  it("Context 为 single 时显式传入 runningWindowMode=multi 覆盖且不渲染项目选择器", () => {
    renderUnifiedSettings({
      runningWindowModeProp: "multi",
      projects: [ALPHA_PROJECT, BETA_PROJECT],
      contextWindowMode: {
        runningWindowMode: "single",
        savedWindowMode: "single",
      },
    });

    expect(screen.queryByRole("combobox", { name: "选择项目" })).toBeNull();
  });

  it("完全省略 activeProject 与 projects 时默认回落无项目空态且仅查询 global 资源", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider fixedLocale="zh">
        <WindowModeProvider
          initialState={{
            runningWindowMode: "single",
            savedWindowMode: "single",
          }}
        >
          <UnifiedSettingsActivity />
        </WindowModeProvider>
      </I18nProvider>,
    );

    expect(screen.queryByRole("combobox", { name: "选择项目" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "项目常规" }));
    expect(screen.getByText("暂无项目")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Issue 与完成" }));
    expect(screen.getByText("暂无项目")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "智能体" }));
    await waitFor(() => {
      expect(screen.getByText("Global Codex")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "技能" }));
    await waitFor(() => {
      expect(screen.getByText("global-research")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "标签" }));
    await waitFor(() => {
      expect(screen.getByText("global-bug")).toBeInTheDocument();
    });

    const resourceCommands = new Set([
      "list_agent_profiles",
      "list_project_labels",
      "list_saved_agent_skills",
      "reconcile_saved_agent_skills",
    ]);
    const resourceCalls = invokeCommandMock.mock.calls.filter(([cmd]) =>
      resourceCommands.has(cmd),
    );
    expect(resourceCalls.length).toBeGreaterThanOrEqual(4);
    for (const [, args] of resourceCalls) {
      const input = (
        args as { input?: { scope?: string; projectId?: unknown } }
      )?.input;
      expect(input?.scope).toBe("global");
      expect(input?.projectId).toBeNull();
    }
  });

  it("单窗口模式下切换项目后，项目常规、Issue 与完成及当前项目 Scope 数据同步刷新", async () => {
    const user = userEvent.setup();
    renderUnifiedSettings({
      activeSection: "project-general",
      runningWindowModeProp: "single",
      contextWindowMode: {
        runningWindowMode: "single",
        savedWindowMode: "single",
      },
    });

    expect(screen.getByDisplayValue("Alpha Repo")).toBeInTheDocument();

    await selectShadcnOption(user, screen, "选择项目", "Beta Repo");

    await waitFor(() => {
      expect(screen.getByDisplayValue("Beta Repo")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Issue 与完成" }));
    await waitFor(() => {
      expect(screen.getByRole("radio", { name: "混合" })).toBeChecked();
      expect(screen.getByDisplayValue("acme/beta")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "智能体" }));
    await waitFor(() => {
      expect(screen.getByText("Beta OpenCode")).toBeInTheDocument();
    });
  });

  it("无项目空态下项目常规与 Issue 与完成展示引导空态，全局智能体/技能/标签可正常加载与新建（锁定 global scope）", async () => {
    const user = userEvent.setup();
    renderUnifiedSettings({
      activeProject: null,
      projects: [],
      runningWindowModeProp: "single",
      contextWindowMode: {
        runningWindowMode: "single",
        savedWindowMode: "single",
      },
    });

    expect(screen.queryByRole("combobox", { name: "选择项目" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "项目常规" }));
    expect(screen.getByText("暂无项目")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Issue 与完成" }));
    expect(screen.getByText("暂无项目")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "智能体" }));
    await waitFor(() => {
      expect(screen.getByText("Global Codex")).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "当前项目" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "新建智能体" }));
    expect(
      screen.getByRole("dialog", { name: "新建智能体" }),
    ).toBeInTheDocument();
    const scopeInput = screen.getByRole("combobox", { name: "范围" });
    await user.click(scopeInput);
    expect(screen.getByRole("option", { name: "全局" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "项目" })).toBeNull();
  });

  it("智能体、技能、标签支持「全部 / 全局 / 当前项目」Scope 筛选", async () => {
    const user = userEvent.setup();
    renderUnifiedSettings({ activeSection: "agents" });

    await waitFor(() => {
      expect(screen.getByText("Global Codex")).toBeInTheDocument();
      expect(screen.getByText("Alpha Claude")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "全局" }));
    expect(screen.getByText("Global Codex")).toBeInTheDocument();
    expect(screen.queryByText("Alpha Claude")).toBeNull();

    await user.click(screen.getByRole("button", { name: "当前项目" }));
    expect(screen.queryByText("Global Codex")).toBeNull();
    expect(screen.getByText("Alpha Claude")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "全部" }));
    expect(screen.getByText("Global Codex")).toBeInTheDocument();
    expect(screen.getByText("Alpha Claude")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "标签" }));
    await waitFor(() => {
      expect(screen.getByText("global-bug")).toBeInTheDocument();
      expect(screen.getByText("alpha-feat")).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: "当前项目" }));
    expect(screen.queryByText("global-bug")).toBeNull();
    expect(screen.getByText("alpha-feat")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "技能" }));
    await waitFor(() => {
      expect(screen.getByText("alpha-deploy")).toBeInTheDocument();
      expect(screen.queryByText("global-research")).toBeNull();
    });
  });

  it("保真核心回归：窗口模式重启条撤销与重启、项目常规保存、Issue 来源模式切换确认框、新建全局标签与刷新技能", async () => {
    const user = userEvent.setup();
    const onProjectUpdated = vi.fn();
    renderUnifiedSettings({ onProjectUpdated });

    // 1. 窗口模式切换 -> 重启条 -> 立即重启 -> 撤销
    await selectShadcnOption(user, screen, "窗口模式", "单窗口工作台（默认）");
    await waitFor(() => {
      expect(screen.getByText(/需要重启才能生效/)).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: "立即重启" }));
    expect(invokeCommandMock).toHaveBeenCalledWith("restart_app");
    await user.click(screen.getByRole("button", { name: "撤销" }));
    await waitFor(() => {
      expect(screen.queryByText(/需要重启才能生效/)).toBeNull();
    });

    // 2. 项目常规修改保存
    await user.click(screen.getByRole("button", { name: "项目常规" }));
    const projectNameInput = screen.getByLabelText("项目名称");
    await user.clear(projectNameInput);
    await user.type(projectNameInput, "Alpha Renamed");
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "update_project_settings",
        expect.objectContaining({
          input: expect.objectContaining({
            projectId: 1,
            name: "Alpha Renamed",
          }),
        }),
      );
      expect(onProjectUpdated).toHaveBeenCalled();
    });

    // 3. Issue 来源模式切换弹出非破坏确认框
    await user.click(screen.getByRole("button", { name: "Issue 与完成" }));
    await waitFor(() => {
      expect(screen.getByRole("radio", { name: "仅本地" })).toBeChecked();
    });
    await user.click(screen.getByRole("radio", { name: "混合" }));
    await waitFor(() => {
      expect(screen.getByText("切换到「混合」？")).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: "切换模式" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "update_project_issue_source_settings",
        expect.objectContaining({
          input: expect.objectContaining({
            projectId: 1,
            issueSourceMode: "mixed",
          }),
        }),
      );
    });

    // 4. 技能刷新按钮触发 refresh_agent_skills
    await user.click(screen.getByRole("button", { name: "技能" }));
    await waitFor(() => {
      expect(screen.getByText("global-research")).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: "刷新技能" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("refresh_agent_skills", {
        input: { projectId: 1 },
      });
    });

    // 5. 新建标签并保存
    await user.click(screen.getByRole("button", { name: "标签" }));
    await user.click(screen.getByRole("button", { name: "新建标签" }));
    const labelDialog = screen.getByRole("dialog", { name: "新建标签" });
    expect(labelDialog).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "名称" }), "urgent");
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "save_project_label",
        expect.objectContaining({
          input: expect.objectContaining({ name: "urgent" }),
        }),
      );
    });
  });

  it("智能体在每 scope 达到 30 上限时禁用新建按钮", async () => {
    const state = createDefaultBackendState();
    state.globalProfiles = Array.from({ length: 30 }, (_, index) =>
      makeProfile({ id: 1000 + index, name: `G${index}`, scope: "global" }),
    );
    state.projectProfilesByProjectId[1] = Array.from(
      { length: 30 },
      (_, index) =>
        makeProfile({
          id: 2000 + index,
          name: `P${index}`,
          scope: "project",
          projectId: 1,
        }),
    );
    setupInvokeCommandMock(state);

    renderUnifiedSettings({ activeSection: "agents" });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "新建智能体" })).toBeDisabled();
    });
  });

  it("无项目且全局智能体达到 30 上限时禁用新建按钮", async () => {
    const state = createDefaultBackendState();
    state.globalProfiles = Array.from({ length: 30 }, (_, index) =>
      makeProfile({ id: 1000 + index, name: `G${index}`, scope: "global" }),
    );
    setupInvokeCommandMock(state);

    renderUnifiedSettings({
      activeSection: "agents",
      activeProject: null,
      projects: [],
    });

    await waitFor(() => {
      expect(screen.getByText("G0")).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "新建智能体" })).toBeDisabled();
  });

  it("标签切至「全局」Scope 筛选时，与当前项目同名的全局标签仍保留覆盖态", async () => {
    const user = userEvent.setup();
    const state = createDefaultBackendState();
    state.globalLabels = [
      makeLabel({ id: 301, name: "bug", scope: "global" }),
      makeLabel({ id: 302, name: "global-only", scope: "global" }),
    ];
    state.projectLabelsByProjectId[1] = [
      makeLabel({
        id: 401,
        name: "bug",
        scope: "project",
        projectId: 1,
        color: "#3B82F6",
      }),
    ];
    setupInvokeCommandMock(state);

    renderUnifiedSettings({ activeSection: "labels" });

    await waitFor(() => {
      expect(screen.getByText("global-only")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "全局" }));

    const rows = screen.getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    const globalBugRow = rows.find((row) => row.textContent?.includes("bug"));
    const globalOnlyRow = rows.find((row) =>
      row.textContent?.includes("global-only"),
    );
    expect(globalBugRow).toBeDefined();
    expect(globalBugRow).toHaveClass("bg-muted/50");
    expect(globalOnlyRow).toBeDefined();
    expect(globalOnlyRow).not.toHaveClass("bg-muted/50");

    const globalBugButton = globalBugRow?.querySelector("button");
    expect(globalBugButton).not.toBeNull();
    await user.hover(globalBugButton ?? document.body);
    expect(
      await screen.findByText(
        "该标签被项目级同名标签覆盖，在本项目中不会被使用。",
      ),
    ).toBeInTheDocument();
  });

  it("窗口模式通过下拉框切回运行中模式时自动收起重启提示条", async () => {
    const user = userEvent.setup();
    renderUnifiedSettings({
      contextWindowMode: {
        runningWindowMode: "multi",
        savedWindowMode: "multi",
      },
    });

    await selectShadcnOption(user, screen, "窗口模式", "单窗口工作台（默认）");
    await waitFor(() => {
      expect(screen.getByText(/需要重启才能生效/)).toBeInTheDocument();
    });

    await selectShadcnOption(user, screen, "窗口模式", "多窗口独立项目");
    await waitFor(() => {
      expect(screen.queryByText(/需要重启才能生效/)).toBeNull();
    });
  });

  it("智能体分组支持新建 Agent 提交保存与编辑已有 Agent 提交保存", async () => {
    const user = userEvent.setup();
    renderUnifiedSettings({ activeSection: "agents" });

    await waitFor(() => {
      expect(screen.getByText("Global Codex")).toBeInTheDocument();
    });

    // 新建 Agent 提交保存
    await user.click(screen.getByRole("button", { name: "新建智能体" }));
    expect(
      screen.getByRole("dialog", { name: "新建智能体" }),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText("智能体配置名称"), "Fresh Codex");
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "save_agent_profile",
        expect.objectContaining({
          input: expect.objectContaining({
            name: "Fresh Codex",
            agentType: "codex",
            command: "codex",
          }),
        }),
      );
      expect(screen.queryByRole("dialog", { name: "新建智能体" })).toBeNull();
      expect(screen.getByText("Fresh Codex")).toBeInTheDocument();
    });

    // 编辑已有 Agent 提交保存
    await user.click(screen.getByRole("button", { name: "编辑 Global Codex" }));
    expect(
      screen.getByRole("dialog", { name: "编辑智能体" }),
    ).toBeInTheDocument();
    const editNameInput = screen.getByLabelText("智能体配置名称");
    await user.clear(editNameInput);
    await user.type(editNameInput, "Global Codex V2");
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "save_agent_profile",
        expect.objectContaining({
          input: expect.objectContaining({
            id: 101,
            name: "Global Codex V2",
          }),
        }),
      );
      expect(screen.queryByRole("dialog", { name: "编辑智能体" })).toBeNull();
      expect(screen.getByText("Global Codex V2")).toBeInTheDocument();
    });
  });

  it("支持受控 activeSection 与 onSectionChange，并支持 Agent 与 Label 删除确认", async () => {
    const user = userEvent.setup();
    const onSectionChange = vi.fn();

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <WindowModeProvider
          initialState={{
            runningWindowMode: "multi",
            savedWindowMode: "multi",
          }}
        >
          <UnifiedSettingsActivity
            activeSection="agents"
            onSectionChange={onSectionChange}
            activeProject={ALPHA_PROJECT}
          />
        </WindowModeProvider>
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Global Codex")).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: "删除 Global Codex" }));
    await user.click(screen.getByRole("button", { name: "确认" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("delete_agent_profile", {
        input: { id: 101 },
      });
    });

    await user.click(screen.getByRole("button", { name: "标签" }));
    expect(onSectionChange).toHaveBeenCalledWith("labels");

    rerender(
      <I18nProvider fixedLocale="zh">
        <WindowModeProvider
          initialState={{
            runningWindowMode: "multi",
            savedWindowMode: "multi",
          }}
        >
          <UnifiedSettingsActivity
            activeSection="labels"
            onSectionChange={onSectionChange}
            activeProject={ALPHA_PROJECT}
          />
        </WindowModeProvider>
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("global-bug")).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: "删除 global-bug" }));
    await user.click(screen.getByRole("button", { name: "确认" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("delete_project_label", {
        input: { id: 301 },
      });
    });
  });

  it("无项目模式下新建技能与新建标签均锁定 global scope", async () => {
    const user = userEvent.setup();
    renderUnifiedSettings({
      activeSection: "skills",
      activeProject: null,
      projects: [],
      runningWindowModeProp: "single",
    });

    await user.click(screen.getByRole("button", { name: "添加技能" }));
    expect(screen.getByRole("combobox", { name: "范围" })).toHaveTextContent(
      "全局",
    );
    await user.click(screen.getByRole("combobox", { name: "范围" }));
    expect(screen.queryByRole("option", { name: "项目" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "取消" }));

    await user.click(screen.getByRole("button", { name: "标签" }));
    await user.click(screen.getByRole("button", { name: "新建标签" }));
    expect(screen.getByRole("combobox", { name: "范围" })).toHaveTextContent(
      "全局",
    );
    await user.click(screen.getByRole("combobox", { name: "范围" }));
    expect(screen.queryByRole("option", { name: "项目" })).toBeNull();
  });

  it("在项目管理面板点击常规设置可自动切换至 project-general 并聚焦目标项目，且支持透传 onProjectRemoved", async () => {
    const user = userEvent.setup();
    const onProjectRemoved = vi.fn();
    render(
      <I18nProvider fixedLocale="zh">
        <WindowModeProvider
          initialState={{
            runningWindowMode: "single",
            savedWindowMode: "single",
          }}
        >
          <UnifiedSettingsActivity
            activeSection="projects"
            activeProject={ALPHA_PROJECT}
            projects={[ALPHA_PROJECT, BETA_PROJECT]}
            onProjectRemoved={onProjectRemoved}
            runningWindowMode="single"
          />
        </WindowModeProvider>
      </I18nProvider>,
    );

    const rows = screen.getAllByRole("row").slice(1);
    const betaRow = rows.find((row) => row.textContent?.includes("Beta Repo"))!;
    await user.click(within(betaRow).getByRole("button", { name: "常规设置" }));

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "项目常规" }),
      ).toBeInTheDocument();
      expect(screen.getByDisplayValue("Beta Repo")).toBeInTheDocument();
      expect(
        screen.getByRole("combobox", { name: "选择项目" }),
      ).toHaveTextContent("Beta Repo");
    });

    await user.click(screen.getByRole("button", { name: "项目管理" }));
    const rowsAgain = screen.getAllByRole("row").slice(1);
    const betaRowAgain = rowsAgain.find((row) =>
      row.textContent?.includes("Beta Repo"),
    )!;
    await user.click(
      within(betaRowAgain).getByRole("button", { name: "移除" }),
    );
    await user.click(screen.getByRole("button", { name: "从列表移除" }));

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "remove_project_from_list",
        {
          input: { projectId: 2 },
        },
      );
      expect(onProjectRemoved).toHaveBeenCalledWith(2);
    });
  });

  it("单窗口模式在左侧菜单与右侧滚动容器外顶部渲染 deep 拖拽条，多窗口模式不渲染拖拽条", () => {
    const singleRender = renderUnifiedSettings({
      activeSection: "general",
      runningWindowModeProp: "single",
    });

    const menuStrip = singleRender.container.querySelector(
      ".settings-menu__drag-strip",
    )!;
    const contentStrip = singleRender.container.querySelector(
      ".settings-drag-strip",
    )!;
    const contentPane = singleRender.container.querySelector(
      ".settings-content-pane",
    )!;
    expect(menuStrip).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(contentStrip).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(contentPane).toHaveClass("settings-content-pane--with-drag-strip");
    expect(
      contentStrip.compareDocumentPosition(
        singleRender.container.querySelector(".settings-content")!,
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(isTauriDragRegionTarget(menuStrip)).toBe(true);
    expect(isTauriDragRegionTarget(contentStrip)).toBe(true);
    singleRender.unmount();

    const multiRender = renderUnifiedSettings({
      activeSection: "general",
      runningWindowModeProp: "multi",
    });
    expect(
      multiRender.container.querySelector(".settings-menu__drag-strip"),
    ).toBeNull();
    expect(
      multiRender.container.querySelector(".settings-drag-strip"),
    ).toBeNull();
    expect(
      multiRender.container.querySelector(".settings-content-pane"),
    ).not.toHaveClass("settings-content-pane--with-drag-strip");
  });
});
