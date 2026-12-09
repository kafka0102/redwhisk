import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectSummary } from "../../app/app";
import { invokeCommand } from "../../shared/commands/command-client";
import { I18nProvider } from "../../shared/i18n/i18n";
import { toast } from "../../shared/toast";
import { WindowModeProvider } from "../../shared/window-mode/window-mode-context";
import {
  openShadcnSelect,
  selectShadcnOption,
} from "../../test/select-helpers";
import {
  deleteAgentProfile,
  deleteProjectLabel,
  detectCodexCommand,
  getUserProfile,
  listAgentProfiles,
  listAgentSkills,
  listProjectLabels,
  listSavedAgentSkills,
  previewAgentCommandArgs,
  reconcileSavedAgentSkills,
  refreshAgentSkills,
  saveAgentDisplayOrder,
  saveAgentProfile,
  saveProjectLabel,
  testAgentCommand,
  updateUserProfile,
  type AgentProfileRecord,
  type AgentSkillListResponse,
  type ProjectLabelRecord,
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

vi.mock("../../shared/commands/command-client", () => ({
  invokeCommand: vi.fn(),
}));

vi.mock("./settings-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./settings-commands")>();
  return {
    ...actual,
    getUserProfile: vi.fn(),
    updateUserProfile: vi.fn(),
    detectCodexCommand: vi.fn(),
    deleteAgentProfile: vi.fn(),
    deleteProjectLabel: vi.fn(),
    testAgentCommand: vi.fn(),
    listAgentProfiles: vi.fn(),
    listAgentSkills: vi.fn(),
    listProjectLabels: vi.fn(),
    listSavedAgentSkills: vi.fn(),
    previewAgentCommandArgs: vi.fn(),
    reconcileSavedAgentSkills: vi.fn(),
    refreshAgentSkills: vi.fn(),
    saveAgentDisplayOrder: vi.fn(),
    saveAgentProfile: vi.fn(),
    saveProjectLabel: vi.fn(),
    detectTuiHookRegistration: vi.fn(async () => ({
      codexRegistered: false,
      grokRegistered: false,
      antigravityRegistered: false,
      codexHooksOutdated: false,
      grokHooksOutdated: false,
      antigravityHooksOutdated: false,
      codexHooksFeatureEnabled: true,
      channelAvailable: true,
      registrationAllowed: false,
    })),
    installTuiHook: vi.fn(),
    uninstallTuiHook: vi.fn(),
    enableCodexHooksFeature: vi.fn(),
  };
});

vi.mock("./issue-source-commands", () => ({
  getProjectIssueSourceSettings: vi.fn(async () => ({
    projectId: 1,
    issueSourceMode: "local",
    issueDisplayMode: "board",
    issueSyncScope: "assigned_to_me",
    issueSyncLabel: null,
    issueSyncEnabled: true,
    issueSyncIntervalSeconds: 90,
    issueWritebackCloseOnComplete: true,
    issueWritebackCloseOnPrMerge: true,
    issueWritebackComment: true,
    issueCreateSource: "local",
    localIssueCount: 0,
    remoteIssueCount: 0,
    connection: {
      provider: "github",
      hostUrl: "https://github.com",
      repoPath: "acme/redwhisk",
      login: "yujianjia",
      cliInstalled: true,
      cliAuthenticated: true,
      authStatus: "ready",
      checkedAt: 1,
    },
  })),
  inspectProjectIssueConnection: vi.fn(async () => ({
    projectId: 1,
    issueSourceMode: "local",
    issueDisplayMode: "board",
    issueSyncScope: "assigned_to_me",
    issueSyncLabel: null,
    issueSyncEnabled: true,
    issueSyncIntervalSeconds: 90,
    issueWritebackCloseOnComplete: true,
    issueWritebackCloseOnPrMerge: true,
    issueWritebackComment: true,
    issueCreateSource: "local",
    localIssueCount: 0,
    remoteIssueCount: 0,
    connection: {
      provider: "github",
      hostUrl: "https://github.com",
      repoPath: "acme/redwhisk",
      login: "yujianjia",
      cliInstalled: true,
      cliAuthenticated: true,
      authStatus: "ready",
      checkedAt: 1,
    },
  })),
  updateProjectIssueSourceSettings: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("../../shared/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const invokeCommandMock = vi.mocked(invokeCommand);
const getUserProfileMock = vi.mocked(getUserProfile);
const updateUserProfileMock = vi.mocked(updateUserProfile);
const detectCodexCommandMock = vi.mocked(detectCodexCommand);
const deleteAgentProfileMock = vi.mocked(deleteAgentProfile);
const deleteProjectLabelMock = vi.mocked(deleteProjectLabel);
const testAgentCommandMock = vi.mocked(testAgentCommand);
const listAgentProfilesMock = vi.mocked(listAgentProfiles);
const listAgentSkillsMock = vi.mocked(listAgentSkills);
const listSavedAgentSkillsMock = vi.mocked(listSavedAgentSkills);
const reconcileSavedAgentSkillsMock = vi.mocked(reconcileSavedAgentSkills);
const refreshAgentSkillsMock = vi.mocked(refreshAgentSkills);
const listProjectLabelsMock = vi.mocked(listProjectLabels);
const saveAgentDisplayOrderMock = vi.mocked(saveAgentDisplayOrder);
const saveAgentProfileMock = vi.mocked(saveAgentProfile);
const saveProjectLabelMock = vi.mocked(saveProjectLabel);
const previewAgentCommandArgsMock = vi.mocked(previewAgentCommandArgs);
const toastSuccessMock = vi.mocked(toast.success);
const toastErrorMock = vi.mocked(toast.error);
const { open } = await import("@tauri-apps/plugin-dialog");
const openDialogMock = vi.mocked(open);
const onProjectUpdated = vi.fn();

const DEFAULT_PROJECT: ProjectSummary = {
  id: 1,
  name: "RedWhisk",
  path: "/tmp/redwhisk",
  worktreeLocation: "repo_sibling",
  worktreeSetupCommand: "",
  recentOpenedAt: "Today",
  status: "available",
  hasOpenWindow: true,
};

const projectProfile: AgentProfileRecord = {
  id: 1,
  name: "Project Codex",
  agentType: "codex",
  command: "/usr/local/bin/codex",
  scope: "project",
  projectId: 1,
  mode: "full-auto",
  dangerous: true,
  defaultSkill: "",
  promptTemplate: "",
  del: 0,
  displayMode: "json",
  enabled: true,
  displayOrder: 1,
};

const globalProfile: AgentProfileRecord = {
  id: 2,
  name: "Global Codex",
  agentType: "codex",
  command: "/usr/local/bin/codex",
  scope: "global",
  projectId: null,
  mode: "full-auto",
  dangerous: true,
  defaultSkill: "",
  promptTemplate: "",
  del: 0,
  displayMode: "json",
  enabled: true,
  displayOrder: 2,
};

const legacyPromptProfile: AgentProfileRecord = {
  ...globalProfile,
  id: 3,
  name: "Legacy Prompt Codex",
  promptTemplate: "Keep this legacy prompt",
  displayOrder: 3,
};

const projectLabel: ProjectLabelRecord = {
  id: 11,
  name: "Urgent",
  scope: "project",
  projectId: 1,
  color: "#E11D48",
  workflowSkill: "codex-project",
  del: 0,
};

const globalLabel: ProjectLabelRecord = {
  id: 12,
  name: "Shared",
  scope: "global",
  projectId: null,
  color: "#3B82F6",
  workflowSkill: null,
  del: 0,
};

function setupDefaultInvokeCommandMock(overrides?: {
  updateProjectSettings?: (input: Record<string, unknown>) => unknown;
  validateProjectRepoPath?: (input: Record<string, unknown>) => unknown;
}) {
  invokeCommandMock.mockImplementation(async (command, args) => {
    const payload = (args ?? {}) as Record<string, unknown>;
    const input = (payload.input ?? {}) as Record<string, unknown>;

    switch (command) {
      case "get_window_mode":
        return { runningWindowMode: "multi", savedWindowMode: "multi" };
      case "set_app_theme":
        return undefined;
      case "get_update_status":
        return {
          shouldShowPrompt: false,
          currentVersion: "0.0.3",
          hasUpdate: false,
          latestVersion: "0.0.3",
          releaseUrl: null,
          ignoredVersion: null,
          snoozeUntil: null,
          checkedAt: null,
          errorCode: null,
        };
      case "get_project_completion_card":
      case "inspect_project_forge":
        return {
          host: "github",
          remoteLabel: "acme/redwhisk",
          cliInstalled: true,
          cliAuthenticated: true,
          repoDefaultBranch: "main",
          completionAction: "merge_to_base",
          prTarget: "issue_base",
          prDraft: false,
          confirmCompletionAction: true,
        };
      case "update_project_settings":
        if (overrides?.updateProjectSettings) {
          return overrides.updateProjectSettings(input);
        }
        return {
          id: (input.projectId as number) ?? 1,
          name: (input.name as string) ?? "RedWhisk",
          repoPath: (input.repoPath as string) ?? "/tmp/redwhisk",
          worktreeLocation:
            (input.worktreeLocation as string) ?? "repo_sibling",
          worktreeSetupCommand: (input.worktreeSetupCommand as string) ?? "",
          completionAction: "merge_to_base",
          prTarget: "issue_base",
          prDraft: true,
          confirmCompletionAction: false,
          createdAt: 1_780_624_800_000,
          lastOpenedAt: 1_780_628_400_000,
          codeWorkspaces: [],
        };
      case "validate_project_repo_path":
        if (overrides?.validateProjectRepoPath) {
          return overrides.validateProjectRepoPath(input);
        }
        return {
          repoPath: input.repoPath as string,
          suggestedName: (input.repoPath as string).split("/").pop() ?? "repo",
          host: "none",
          completionAction: "merge_to_base",
          confirmCompletionAction: false,
        };
      default:
        return undefined;
    }
  });
}

function setupDefaultSettingsMocks() {
  vi.useRealTimers();
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.style.removeProperty("--content-font-size");
  vi.stubGlobal("matchMedia", createMatchMedia(false));
  invokeCommandMock.mockReset();
  getUserProfileMock.mockReset();
  updateUserProfileMock.mockReset();
  detectCodexCommandMock.mockReset();
  deleteAgentProfileMock.mockReset();
  deleteProjectLabelMock.mockReset();
  testAgentCommandMock.mockReset();
  listAgentProfilesMock.mockReset();
  listAgentSkillsMock.mockReset();
  listSavedAgentSkillsMock.mockReset();
  reconcileSavedAgentSkillsMock.mockReset();
  refreshAgentSkillsMock.mockReset();
  listProjectLabelsMock.mockReset();
  saveAgentDisplayOrderMock.mockReset();
  saveAgentProfileMock.mockReset();
  saveProjectLabelMock.mockReset();
  previewAgentCommandArgsMock.mockReset();
  toastSuccessMock.mockReset();
  toastErrorMock.mockReset();
  openDialogMock.mockReset();
  onProjectUpdated.mockReset();

  setupDefaultInvokeCommandMock();
  getUserProfileMock.mockResolvedValue({ id: 1, name: "", avatarPath: null });
  updateUserProfileMock.mockResolvedValue({
    id: 1,
    name: "",
    avatarPath: null,
  });
  detectCodexCommandMock.mockResolvedValue({
    command: "/usr/local/bin/codex",
  });
  testAgentCommandMock.mockResolvedValue({
    command: "/usr/local/bin/codex",
  });
  previewAgentCommandArgsMock.mockImplementation(async ({ agentType }) => {
    if (agentType === "opencode" || agentType === "grok") return [];
    return ["--dangerously-skip", "--json"];
  });
  saveAgentDisplayOrderMock.mockResolvedValue(undefined);
  deleteAgentProfileMock.mockResolvedValue(undefined);
  deleteProjectLabelMock.mockResolvedValue(undefined);
  listAgentProfilesMock.mockImplementation(async ({ scope }) => {
    if (scope === "project") return { profiles: [projectProfile] };
    return { profiles: [globalProfile] };
  });
  listProjectLabelsMock.mockImplementation(async ({ scope }) => {
    if (scope === "project") return { labels: [projectLabel] };
    return { labels: [globalLabel] };
  });
  listAgentSkillsMock.mockImplementation(async ({ agentType, projectId }) =>
    skillResponse([
      {
        name: `${agentType ?? "codex"}-global`,
        path: `/home/me/.agents/skills/${agentType ?? "codex"}-global/SKILL.md`,
        agentType: agentType ?? "codex",
        scope: "global",
        projectId: null,
        sourceRoot: "/home/me/.agents/skills",
        description: null,
        userInvocable: true,
        disableModelInvocation: false,
        overridesGlobal: false,
      },
      ...(projectId === null
        ? []
        : [
            {
              name: `${agentType ?? "codex"}-project`,
              path: `/repo/.agents/skills/${agentType ?? "codex"}-project/SKILL.md`,
              agentType: agentType ?? "codex",
              scope: "project" as const,
              projectId: projectId ?? null,
              sourceRoot: "/repo/.agents/skills",
              description: null,
              userInvocable: true,
              disableModelInvocation: false,
              overridesGlobal: false,
            },
          ]),
    ]),
  );
  listSavedAgentSkillsMock.mockImplementation(async ({ scope }) => ({
    skills:
      scope === "project"
        ? []
        : [
            {
              id: 1,
              name: "codex-global",
              scope: "global",
              projectId: null,
              skillPaths: [
                {
                  agentType: "codex",
                  path: "/home/me/.agents/skills/codex-global/SKILL.md",
                },
              ],
            },
          ],
  }));
  reconcileSavedAgentSkillsMock.mockResolvedValue({ changedCount: 0 });
  refreshAgentSkillsMock.mockResolvedValue({ changedCount: 0 });
}

function renderUnifiedInEnglish(options?: {
  activeSection?: UnifiedSettingsSection;
  project?: ProjectSummary;
}) {
  const project = options?.project ?? DEFAULT_PROJECT;
  return render(
    <WindowModeProvider
      initialState={{
        runningWindowMode: "multi",
        savedWindowMode: "multi",
      }}
    >
      <UnifiedSettingsActivity
        activeSection={options?.activeSection}
        activeProject={project}
        projects={[project]}
        onProjectUpdated={onProjectUpdated}
      />
    </WindowModeProvider>,
  );
}

function renderUnifiedInChinese(options?: {
  fixedLocale?: "zh";
  initialLocale?: "zh";
}) {
  return render(
    <I18nProvider
      fixedLocale={options?.fixedLocale}
      initialLocale={options?.initialLocale}
    >
      <WindowModeProvider
        initialState={{
          runningWindowMode: "multi",
          savedWindowMode: "multi",
        }}
      >
        <UnifiedSettingsActivity
          activeProject={DEFAULT_PROJECT}
          projects={[DEFAULT_PROJECT]}
          onProjectUpdated={onProjectUpdated}
        />
      </WindowModeProvider>
    </I18nProvider>,
  );
}

describe("UnifiedSettingsActivity global panels regression", () => {
  beforeEach(() => {
    setupDefaultSettingsMocks();
  });

  afterEach(() => {
    document.documentElement.style.removeProperty("--content-font-size");
  });

  it("applies Light theme by default in Chinese and exposes shared sidebar width", () => {
    renderUnifiedInChinese({ fixedLocale: "zh" });

    expect(
      screen.getByRole("navigation", { name: "设置菜单" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "通用设置" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(document.documentElement).toHaveAttribute("data-theme", "light");
    const splitter = screen.getByRole("separator", {
      name: "调整设置菜单宽度",
    });
    expect(splitter).toHaveAttribute("aria-valuemin", "180");
    expect(splitter).toHaveAttribute("aria-valuemax", "420");
    expect(splitter).toHaveAttribute("aria-valuenow", "230");
  });

  it("opens the About section with product identity and version check control", async () => {
    const user = userEvent.setup();
    renderUnifiedInChinese({ fixedLocale: "zh" });

    await user.click(screen.getByRole("button", { name: "关于" }));

    expect(screen.getByRole("button", { name: "关于" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(
      screen.getByRole("heading", { name: "RedWhisk" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "检查更新" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/以 Issue 为核心的本地 AI Coding 工作台/),
    ).toBeInTheDocument();
  });

  it("saves the Profile username after a 300ms debounce", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderUnifiedInChinese({ fixedLocale: "zh" });

    await user.click(screen.getByRole("button", { name: "个人资料" }));

    expect(
      screen.getByRole("heading", { name: "个人资料" }),
    ).toBeInTheDocument();
    const nameInput = screen.getByRole("textbox", { name: "用户名" });
    await user.type(nameInput, "RedWhisk");
    expect(updateUserProfileMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(300);

    expect(updateUserProfileMock).toHaveBeenCalledWith({ name: "RedWhisk" });
  });

  it("renders the bundled image as the default avatar and saves picked avatar", async () => {
    const user = userEvent.setup();
    openDialogMock.mockResolvedValue("/tmp/avatar.jpg");
    updateUserProfileMock.mockResolvedValue({
      name: "",
      id: 1,
      avatarPath: "/Users/alice/.redwhisk/avatars/profile.png",
    });
    renderUnifiedInChinese({ fixedLocale: "zh" });

    await user.click(screen.getByRole("button", { name: "个人资料" }));

    const avatar = screen
      .getByRole("button", { name: "选择头像" })
      .querySelector("img");
    if (!avatar) {
      throw new Error("默认头像未渲染");
    }
    expect(avatar).toHaveAttribute(
      "src",
      expect.stringContaining("default_user_profile.png"),
    );

    await user.click(screen.getByRole("button", { name: "选择头像" }));
    expect(openDialogMock).toHaveBeenCalledWith({
      directory: false,
      filters: [
        {
          extensions: ["png", "jpg", "jpeg", "webp"],
          name: "图片",
        },
      ],
      multiple: false,
    });
    expect(updateUserProfileMock).toHaveBeenCalledWith({
      avatarSourcePath: "/tmp/avatar.jpg",
    });
  });

  it("renders language preference in Chinese and switches UI language to English", async () => {
    const user = userEvent.setup();
    renderUnifiedInChinese({ initialLocale: "zh" });

    expect(screen.getByRole("heading", { name: "语言" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "语言" })).toHaveTextContent(
      "简体中文",
    );

    await selectShadcnOption(user, screen, "语言", "English");

    expect(
      screen.getByRole("heading", { name: "Language" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("combobox", { name: "Language" }),
    ).toHaveTextContent("English");
  });

  it("ignores stored English locale preference when fixedLocale is zh", () => {
    window.localStorage.setItem("redwhisk.locale", "en");

    renderUnifiedInChinese({ fixedLocale: "zh" });

    expect(
      screen.getByRole("heading", { name: "通用设置" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "General" })).toBeNull();
  });

  it("persists Dark and System themes and updates document root data-theme", async () => {
    const user = userEvent.setup();
    renderUnifiedInChinese({ fixedLocale: "zh" });

    expect(screen.getByRole("button", { name: "浅色" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(screen.getByRole("button", { name: "深色" }));
    expect(screen.getByRole("button", { name: "深色" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(window.localStorage.getItem("redwhisk.theme")).toBe("dark");
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");

    vi.stubGlobal("matchMedia", createMatchMedia(true));
    await user.click(screen.getByRole("button", { name: "跟随系统" }));
    expect(screen.getByRole("button", { name: "跟随系统" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(window.localStorage.getItem("redwhisk.theme")).toBe("system");
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
  });

  it("renders default content font size 14 and persists changed font size 16", async () => {
    const user = userEvent.setup();
    renderUnifiedInChinese({ fixedLocale: "zh" });

    expect(
      screen.getByRole("heading", { name: "内容字号" }),
    ).toBeInTheDocument();
    const fontSelect = screen.getByRole("combobox", { name: "内容字号" });
    expect(fontSelect).toHaveTextContent("14");
    expect(fontSelect).toHaveClass("w-[200px]");
    expect(
      document.documentElement.style.getPropertyValue("--content-font-size"),
    ).toBe("14px");

    await selectShadcnOption(user, screen, "内容字号", "16");

    expect(
      screen.getByRole("combobox", { name: "内容字号" }),
    ).toHaveTextContent("16");
    expect(window.localStorage.getItem("redwhisk.content-font-size")).toBe(
      "16",
    );
    expect(
      document.documentElement.style.getPropertyValue("--content-font-size"),
    ).toBe("16px");
  });
});

describe("UnifiedSettingsActivity project panels regression", () => {
  beforeEach(() => {
    setupDefaultSettingsMocks();
  });

  it("exposes splitter keyboard navigation and mouse drag resize with global drag cleanup", async () => {
    const user = userEvent.setup();
    renderUnifiedInEnglish();

    const splitter = screen.getByRole("separator", {
      name: "Resize settings menu",
    });
    expect(splitter).toHaveAttribute("aria-orientation", "vertical");
    expect(splitter).toHaveAttribute("aria-valuemin", "180");
    expect(splitter).toHaveAttribute("aria-valuemax", "420");
    expect(splitter).toHaveAttribute("aria-valuenow", "230");

    splitter.focus();
    await user.keyboard("{ArrowRight}");
    expect(splitter).toHaveAttribute("aria-valuenow", "246");
    await user.keyboard("{ArrowLeft}");
    expect(splitter).toHaveAttribute("aria-valuenow", "230");
    await user.keyboard("{End}");
    expect(splitter).toHaveAttribute("aria-valuenow", "420");
    await user.keyboard("{Home}");
    expect(splitter).toHaveAttribute("aria-valuenow", "180");

    await userEvent.pointer([
      { keys: "[MouseRight>]", target: splitter, coords: { clientX: 200 } },
      { keys: "[/MouseRight]" },
    ]);
    expect(splitter).toHaveAttribute("aria-valuenow", "180");
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");

    await userEvent.pointer([
      { keys: "[MouseLeft>]", target: splitter, coords: { clientX: 200 } },
      { target: window.document.body, coords: { clientX: 500 } },
    ]);
    expect(splitter).toHaveAttribute("aria-valuenow", "420");
    expect(document.body.style.cursor).toBe("col-resize");
    expect(document.body.style.userSelect).toBe("none");

    await userEvent.pointer([
      { target: window.document.body, coords: { clientX: -80 } },
    ]);
    expect(splitter).toHaveAttribute("aria-valuenow", "180");

    window.dispatchEvent(new Event("blur"));
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");
  });

  it("shows Issues & completion without legacy title, sync time, or refresh button", async () => {
    const user = userEvent.setup();
    renderUnifiedInEnglish();

    await user.click(
      await screen.findByRole("button", { name: "Issues & completion" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Issues & completion" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("项目设置")).not.toBeInTheDocument();
    expect(screen.queryByText(/last sync/i)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Refresh$/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Local" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Project general" }));
    expect(await screen.findByLabelText("Project Name")).toBeInTheDocument();
  });

  it("renders labels table, workflow skill options, navigation to skills, edit, delete, and shadowed sorting", async () => {
    const user = userEvent.setup();
    saveProjectLabelMock.mockResolvedValue(projectLabel);
    listSavedAgentSkillsMock.mockImplementation(async ({ scope }) => {
      if (scope === "project") return { skills: [] };
      return {
        skills: [
          {
            id: 1,
            name: "label-skill-a",
            scope: "global",
            projectId: null,
            skillPaths: [
              {
                agentType: "codex",
                path: "/home/me/.agents/skills/label-skill-a/SKILL.md",
              },
            ],
          },
          {
            id: 2,
            name: "label-skill-b",
            scope: "global",
            projectId: null,
            skillPaths: [
              {
                agentType: "codex",
                path: "/home/me/.agents/skills/label-skill-b/SKILL.md",
              },
            ],
          },
        ],
      };
    });

    renderUnifiedInEnglish({ activeSection: "labels" });

    expect(
      await screen.findByRole("button", { name: "Urgent" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "New label" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: "Name" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: "Scope" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: "Color" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: "Workflow Skills" }),
    ).toBeInTheDocument();
    expect(screen.getByText("#E11D48")).toBeInTheDocument();
    expect(screen.getByText("Shared")).toBeInTheDocument();
    expect(screen.getAllByText("—")).toHaveLength(1);

    // 新建标签弹窗与工作流技能下拉
    await user.click(screen.getByRole("button", { name: "New label" }));
    expect(
      screen.getByRole("dialog", { name: "New label" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveAttribute(
      "autocapitalize",
      "none",
    );
    expect(screen.getByLabelText("Scope")).toHaveTextContent("Global");
    expect(screen.getByLabelText("Color")).toHaveValue("#e11d48");

    await openShadcnSelect(user, screen, "Workflow Skill");
    expect(
      await screen.findByRole("option", { name: "label-skill-a" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "label-skill-b" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "codex-project" }),
    ).not.toBeInTheDocument();
    expect(
      document.querySelector('[data-slot="select-separator"]'),
    ).not.toBeNull();

    // 从 Workflow Skill 跳转到 Skills
    await user.click(
      await screen.findByRole("option", { name: "Manage skills" }),
    );
    expect(
      screen.queryByRole("dialog", { name: "New label" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Skills" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Skills" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // 切回 Labels 测试编辑与删除
    await user.click(screen.getByRole("button", { name: "Labels" }));
    await user.click(await screen.findByRole("button", { name: "Urgent" }));
    expect(
      screen.getByRole("dialog", { name: "Edit label" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close" }));

    await user.click(screen.getByRole("button", { name: "Edit Urgent" }));
    expect(
      screen.getByRole("dialog", { name: "Edit label" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close" }));

    await user.click(screen.getByRole("button", { name: "Delete Urgent" }));
    expect(
      screen.getByRole("dialog", {
        name: 'Are you sure you want to delete Agent Profile "Urgent"?',
      }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() =>
      expect(deleteProjectLabelMock).toHaveBeenCalledWith({ id: 11 }),
    );
    expect(screen.queryByText("Urgent")).not.toBeInTheDocument();
    expect(toastSuccessMock).toHaveBeenCalledWith("Deleted successfully");
  });

  it("sorts labels project-first by recency and dims global labels shadowed by project labels", async () => {
    const user = userEvent.setup();
    listProjectLabelsMock.mockImplementation(async ({ scope }) => {
      if (scope === "project") {
        return {
          labels: [
            {
              id: 20,
              name: "bug",
              scope: "project",
              projectId: 1,
              color: "#E11D48",
              workflowSkill: null,
              del: 0,
            },
            {
              id: 11,
              name: "Urgent",
              scope: "project",
              projectId: 1,
              color: "#E11D48",
              workflowSkill: null,
              del: 0,
            },
          ],
        };
      }
      return {
        labels: [
          {
            id: 12,
            name: "bug",
            scope: "global",
            projectId: null,
            color: "#3B82F6",
            workflowSkill: null,
            del: 0,
          },
          {
            id: 13,
            name: "Shared",
            scope: "global",
            projectId: null,
            color: "#3B82F6",
            workflowSkill: null,
            del: 0,
          },
        ],
      };
    });

    renderUnifiedInEnglish({ activeSection: "labels" });

    const rows = (await screen.findAllByRole("row")).slice(1);
    const rowInfo = rows.map((row) => {
      const cells = row.querySelectorAll("td");
      return {
        element: row,
        name: cells[0]?.textContent?.trim() ?? "",
        scope: cells[1]?.textContent?.trim() ?? "",
      };
    });

    expect(rowInfo.map((row) => row.name)).toEqual([
      "bug",
      "Urgent",
      "Shared",
      "bug",
    ]);

    const globalBug = rowInfo.find(
      (row) => row.name === "bug" && row.scope === "Global",
    );
    expect(globalBug?.element).toHaveClass("bg-muted/50");
    const sharedGlobal = rowInfo.find(
      (row) => row.name === "Shared" && row.scope === "Global",
    );
    expect(sharedGlobal?.element).not.toHaveClass("bg-muted/50");

    const globalBugButton = globalBug?.element.querySelector("button");
    expect(globalBugButton).not.toBeNull();
    await user.hover(globalBugButton ?? document.body);
    expect(
      await screen.findByText(/overridden by a project-level label/i),
    ).toBeInTheDocument();
  });

  it("handles Skills edit dialog, Supported agents, Not detected, silent reconcile, and refresh states", async () => {
    const user = userEvent.setup();
    const deferred: {
      resolve: ((value: { changedCount: number }) => void) | undefined;
    } = { resolve: undefined };
    refreshAgentSkillsMock.mockImplementation(
      () =>
        new Promise<{ changedCount: number }>((resolve) => {
          deferred.resolve = resolve;
        }),
    );

    renderUnifiedInEnglish({ activeSection: "skills" });

    await waitFor(() => {
      expect(reconcileSavedAgentSkillsMock).toHaveBeenCalledWith({
        scope: "project",
        projectId: 1,
      });
      expect(reconcileSavedAgentSkillsMock).toHaveBeenCalledWith({
        scope: "global",
        projectId: null,
      });
    });
    expect(toastSuccessMock).not.toHaveBeenCalled();

    expect(
      await screen.findByRole("button", { name: "Refresh skills" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Add skill" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: "Supported agents" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Codex")).toBeInTheDocument();
    expect(screen.queryByText("Not detected")).not.toBeInTheDocument();

    // 操作列编辑与名称点击编辑
    await user.click(
      await screen.findByRole("button", { name: "Edit codex-global" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Edit skill" });
    expect(dialog.className).toContain("max-w-[712px]");
    expect(
      screen.queryByRole("button", { name: "Close" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    await user.click(screen.getByRole("button", { name: "codex-global" }));
    expect(
      screen.getByRole("dialog", { name: "Edit skill" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    // 刷新技能：不可关闭扫描弹窗 + 刷新后新支持代理出现
    await user.click(screen.getByRole("button", { name: "Refresh skills" }));
    expect(screen.getByText("Scanning skills…")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /close/i }),
    ).not.toBeInTheDocument();

    listSavedAgentSkillsMock.mockImplementation(async ({ scope }) => ({
      skills:
        scope === "project"
          ? []
          : [
              {
                id: 1,
                name: "codex-global",
                scope: "global",
                projectId: null,
                skillPaths: [
                  {
                    agentType: "codex",
                    path: "/home/me/.agents/skills/codex-global/SKILL.md",
                  },
                  {
                    agentType: "opencode",
                    path: "/home/me/.agents/skills/codex-global/SKILL.md",
                  },
                ],
              },
            ],
    }));

    deferred.resolve!({ changedCount: 0 });
    await waitFor(() => {
      expect(toastSuccessMock).toHaveBeenCalledWith("Skills refreshed");
    });
    await waitFor(() => {
      expect(screen.queryByText("Scanning skills…")).not.toBeInTheDocument();
    });
    expect(await screen.findByText("OpenCode")).toBeInTheDocument();

    // 刷新带变更数提示
    refreshAgentSkillsMock.mockResolvedValueOnce({ changedCount: 3 });
    await user.click(screen.getByRole("button", { name: "Refresh skills" }));
    await waitFor(() => {
      expect(toastSuccessMock).toHaveBeenCalledWith(
        "Skills refreshed. Support info updated for 3 skill(s).",
      );
    });

    // 刷新失败提示错误 toast
    refreshAgentSkillsMock.mockRejectedValueOnce(new Error("scan failed"));
    await user.click(screen.getByRole("button", { name: "Refresh skills" }));
    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalled();
    });
  });

  it("shows Not detected when a saved skill has empty paths", async () => {
    listSavedAgentSkillsMock.mockImplementation(async ({ scope }) => ({
      skills:
        scope === "project"
          ? []
          : [
              {
                id: 2,
                name: "missing-skill",
                scope: "global",
                projectId: null,
                skillPaths: [],
              },
            ],
    }));

    renderUnifiedInEnglish({ activeSection: "skills" });
    expect(await screen.findByText("Not detected")).toBeInTheDocument();
  });

  it("renders Agents table columns, DeepSeek hiding, empty state, and command args tooltip", async () => {
    const user = userEvent.setup();
    const opencodeProfile: AgentProfileRecord = {
      ...globalProfile,
      id: 60,
      name: "OpenCode TUI",
      agentType: "opencode",
      command: "opencode",
      displayMode: "tui",
      enabled: false,
      displayOrder: 3,
    };
    const deepseekProfile: AgentProfileRecord = {
      ...globalProfile,
      id: 30,
      name: "Hidden DeepSeek",
      agentType: "deepseek",
      command: "dsh",
      displayOrder: 2,
    };
    listAgentProfilesMock.mockImplementation(async ({ scope }) => {
      if (scope === "project") return { profiles: [projectProfile] };
      return { profiles: [deepseekProfile, opencodeProfile] };
    });

    renderUnifiedInEnglish({ activeSection: "agents" });
    const table = await screen.findByRole("table", {
      name: "Configured agents",
    });

    expect(
      screen.getByRole("columnheader", { name: "Type" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: "Name" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: "Command" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: "Display mode" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: "Enabled" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: "Scope" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: "Order" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: "Actions" }),
    ).toBeInTheDocument();

    expect(agentRowNames(agentTableRows())).toEqual([
      "Project Codex",
      "OpenCode TUI",
    ]);
    expect(
      screen.queryByRole("button", { name: "Hidden DeepSeek" }),
    ).not.toBeInTheDocument();
    expect(
      within(table).getByRole("cell", { name: "JSON" }),
    ).toBeInTheDocument();
    expect(
      within(table).getByRole("cell", { name: "TUI" }),
    ).toBeInTheDocument();
    expect(
      within(table).getByRole("cell", { name: "Yes" }),
    ).toBeInTheDocument();
    expect(within(table).getByRole("cell", { name: "No" })).toBeInTheDocument();
    expect(agentTableRows()[1]).toHaveClass("bg-muted/50");

    await waitFor(() => expect(previewAgentCommandArgsMock).toHaveBeenCalled());
    expect(
      screen.getAllByRole("button", { name: "Launch arguments" }),
    ).toHaveLength(1);
    await user.hover(screen.getByRole("button", { name: "Launch arguments" }));
    expect(
      await screen.findByText("--dangerously-skip --json"),
    ).toBeInTheDocument();
  });

  it("shows No agents when lists are empty or only DeepSeek profiles exist", async () => {
    listAgentProfilesMock.mockResolvedValue({
      profiles: [
        {
          ...globalProfile,
          id: 30,
          name: "Hidden DeepSeek",
          agentType: "deepseek",
          command: "dsh",
        },
      ],
    });

    const { unmount } = renderUnifiedInEnglish({ activeSection: "agents" });
    expect(await screen.findAllByText("No agents")).toHaveLength(1);
    expect(
      screen.queryByRole("table", { name: "Configured agents" }),
    ).not.toBeInTheDocument();
    unmount();

    listAgentProfilesMock.mockResolvedValue({ profiles: [] });
    renderUnifiedInEnglish({ activeSection: "agents" });
    expect(await screen.findAllByText("No agents")).toHaveLength(1);
  });

  it("supports drag reordering, skips no-op drop, preserves hidden DeepSeek slot, and rolls back on save failure", async () => {
    const codex: AgentProfileRecord = {
      ...projectProfile,
      id: 11,
      name: "Visible Codex",
      displayOrder: 1,
    };
    const deepseek: AgentProfileRecord = {
      ...globalProfile,
      id: 22,
      name: "Hidden DeepSeek",
      agentType: "deepseek",
      command: "dsh",
      displayOrder: 2,
    };
    const grok: AgentProfileRecord = {
      ...globalProfile,
      id: 33,
      name: "Visible Grok",
      agentType: "grok",
      command: "grok",
      displayOrder: 3,
    };
    listAgentProfilesMock.mockImplementation(async ({ scope }) => {
      if (scope === "project") return { profiles: [codex] };
      return { profiles: [deepseek, grok] };
    });

    renderUnifiedInEnglish({ activeSection: "agents" });
    await screen.findByRole("table", { name: "Configured agents" });
    await screen.findByRole("button", { name: "Reorder Visible Codex" });
    await screen.findByRole("button", { name: "Reorder Visible Grok" });

    // 原地释放不触发保存
    dragAgentRow("Visible Codex", "Visible Codex");
    expect(saveAgentDisplayOrderMock).not.toHaveBeenCalled();

    // 拖拽越过隐藏 DeepSeek，保持 DeepSeek 槽位不变
    const dragged = reorderHandle("Visible Codex");
    pointAtAgentRow("Visible Grok");
    fireEvent.pointerDown(dragged, { button: 0, pointerId: 1, clientY: 0 });
    fireEvent.pointerMove(dragged, { pointerId: 1, clientX: 8, clientY: 40 });
    expect(agentRowNames(agentTableRows())).toEqual([
      "Visible Grok",
      "Visible Codex",
    ]);
    expect(saveAgentDisplayOrderMock).not.toHaveBeenCalled();
    fireEvent.pointerUp(dragged, { pointerId: 1, clientX: 8, clientY: 40 });

    await waitFor(() =>
      expect(saveAgentDisplayOrderMock).toHaveBeenCalledWith({
        profileIds: [33, 22, 11],
      }),
    );
    await waitFor(() =>
      expect(agentRowNames(agentTableRows())).toEqual([
        "Visible Grok",
        "Visible Codex",
      ]),
    );

    // 保存排序失败时回滚顺序并展示状态错误
    saveAgentDisplayOrderMock.mockRejectedValueOnce(new Error("disk full"));
    dragAgentRow("Visible Grok", "Visible Codex");
    expect(
      await screen.findByRole("status", { name: "Settings status" }),
    ).toHaveTextContent(
      "Couldn't save agent order. The previous order was restored.",
    );
    expect(agentRowNames(agentTableRows())).toEqual([
      "Visible Grok",
      "Visible Codex",
    ]);
  });

  it("handles Agent creation, Antigravity TUI creation, manual command testing, editing, scope move, deletion, and keyboard shortcuts", async () => {
    const user = userEvent.setup();
    saveAgentProfileMock.mockResolvedValue({
      ...globalProfile,
      id: 90,
      name: "Newest Agent",
      command: "codex",
      displayOrder: 99,
    });

    renderUnifiedInEnglish({ activeSection: "agents" });
    await screen.findByRole("table", { name: "Configured agents" });

    // 快捷键 Enter / Space 与点击名称打开编辑弹窗
    const editBtn = screen.getByRole("button", { name: "Edit Project Codex" });
    editBtn.focus();
    await user.keyboard("{Enter}");
    expect(
      screen.getByRole("heading", { name: "Edit Agent" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close" }));

    const globalBtn = screen.getByRole("button", { name: "Edit Global Codex" });
    globalBtn.focus();
    await user.keyboard(" ");
    expect(
      screen.getByRole("heading", { name: "Edit Agent" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close" }));

    await user.click(screen.getByRole("button", { name: "Project Codex" }));
    expect(
      screen.getByRole("heading", { name: "Edit Agent" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close" }));

    // 精简新建表单 + 命令 basename + 追加末尾
    await user.click(screen.getByRole("button", { name: "New agent" }));
    expect(await screen.findByLabelText("Agent command")).toHaveValue("codex");
    expect(screen.queryByLabelText("Prompt template")).not.toBeInTheDocument();
    await user.type(
      screen.getByLabelText("Agent profile name"),
      "Newest Agent",
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(saveAgentProfileMock).toHaveBeenCalled());
    expect(agentRowNames(agentTableRows())).toEqual([
      "Project Codex",
      "Global Codex",
      "Newest Agent",
    ]);

    // 取消删除不触发删除，确认后软删
    await user.click(
      screen.getByRole("button", { name: "Delete Project Codex" }),
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(deleteAgentProfileMock).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("button", { name: "Delete Project Codex" }),
    );
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() =>
      expect(deleteAgentProfileMock).toHaveBeenCalledWith({ id: 1 }),
    );
    expect(screen.queryByText("Project Codex")).not.toBeInTheDocument();
    expect(toastSuccessMock).toHaveBeenCalledWith("Deleted successfully");
  });

  it("supports Antigravity JSON/TUI creation and keeps manually entered command path after testing", async () => {
    const user = userEvent.setup();
    listAgentProfilesMock.mockResolvedValue({ profiles: [] });
    testAgentCommandMock.mockResolvedValue({
      command: "/opt/codex/bin/codex",
      detectedAgentType: "codex",
      versionOutput: "codex-cli 0.172.0",
    });
    saveAgentProfileMock.mockResolvedValue({
      ...globalProfile,
      id: 42,
      name: "My Antigravity",
      agentType: "antigravity",
      command: "/opt/codex/bin/codex",
      displayMode: "tui",
    });

    renderUnifiedInEnglish({ activeSection: "agents" });
    await user.click(await screen.findByRole("button", { name: "New agent" }));
    await selectShadcnOption(user, screen, "Agent type", "Antigravity");
    expect(screen.getByLabelText("Display mode")).toHaveTextContent("JSON");
    await selectShadcnOption(user, screen, "Display mode", "TUI");
    expect(screen.getByLabelText("Display mode")).toHaveTextContent("TUI");

    const commandInput = await screen.findByLabelText("Agent command");
    fireEvent.change(commandInput, {
      target: { value: "/opt/codex/bin/codex" },
    });
    fireEvent.change(screen.getByLabelText("Agent profile name"), {
      target: { value: "My Antigravity" },
    });
    await user.click(screen.getByRole("button", { name: "Test" }));
    expect(testAgentCommandMock).toHaveBeenCalledWith({
      agentType: "antigravity",
      command: "/opt/codex/bin/codex",
    });
    expect(screen.getByLabelText("Agent command")).toHaveValue(
      "/opt/codex/bin/codex",
    );

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(saveAgentProfileMock).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "My Antigravity",
          agentType: "antigravity",
          command: "/opt/codex/bin/codex",
          displayMode: "tui",
        }),
      ),
    );
  });

  it("preserves legacy promptTemplate and moves edited global agent to project scope without stale rows", async () => {
    const user = userEvent.setup();
    listAgentProfilesMock.mockImplementation(async ({ scope }) => {
      if (scope === "project") return { profiles: [] };
      return { profiles: [legacyPromptProfile] };
    });
    saveAgentProfileMock.mockResolvedValue({
      ...legacyPromptProfile,
      scope: "project",
      projectId: 1,
    });

    renderUnifiedInEnglish({ activeSection: "agents" });
    await user.click(
      await screen.findByRole("button", { name: "Edit Legacy Prompt Codex" }),
    );
    expect(screen.queryByLabelText("Prompt template")).not.toBeInTheDocument();
    await user.click(screen.getByRole("combobox", { name: "Scope" }));
    await user.click(screen.getByRole("option", { name: "Project" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(saveAgentProfileMock).toHaveBeenCalledWith(
        expect.objectContaining({
          id: legacyPromptProfile.id,
          scope: "project",
          projectId: 1,
          promptTemplate: "Keep this legacy prompt",
        }),
      ),
    );
    const table = screen.getByRole("table", { name: "Configured agents" });
    expect(
      within(table).getAllByRole("button", {
        name: "Edit Legacy Prompt Codex",
      }),
    ).toHaveLength(1);
    expect(
      within(table).getByRole("cell", { name: "Project" }),
    ).toBeInTheDocument();
    expect(
      within(table).queryByRole("cell", { name: "Global" }),
    ).not.toBeInTheDocument();
  });

  it("reloads agents and clears open agent dialogs when activeProject id changes", async () => {
    const user = userEvent.setup();
    let resolveProject2:
      | ((value: { profiles: AgentProfileRecord[] }) => void)
      | undefined;
    listAgentProfilesMock.mockImplementation(({ scope, projectId }) => {
      if (scope === "project" && projectId === 2) {
        return new Promise((resolve) => {
          resolveProject2 = resolve;
        });
      }
      if (scope === "project")
        return Promise.resolve({ profiles: [projectProfile] });
      return Promise.resolve({ profiles: [globalProfile] });
    });

    const project2: ProjectSummary = {
      ...DEFAULT_PROJECT,
      id: 2,
      name: "Agents Lab",
      path: "/tmp/agents-lab",
    };

    const { rerender } = renderUnifiedInEnglish({ activeSection: "agents" });
    await screen.findByText("Project Codex");
    await user.click(screen.getByRole("button", { name: "New agent" }));
    expect(
      screen.getByRole("heading", { name: "New agent" }),
    ).toBeInTheDocument();

    rerender(
      <WindowModeProvider
        initialState={{
          runningWindowMode: "multi",
          savedWindowMode: "multi",
        }}
      >
        <UnifiedSettingsActivity
          activeSection="agents"
          activeProject={project2}
          projects={[DEFAULT_PROJECT, project2]}
          onProjectUpdated={onProjectUpdated}
        />
      </WindowModeProvider>,
    );

    expect(
      screen.queryByRole("heading", { name: "New agent" }),
    ).not.toBeInTheDocument();
    await waitFor(() =>
      expect(listAgentProfilesMock).toHaveBeenCalledWith({
        scope: "project",
        projectId: 2,
      }),
    );
    expect(screen.queryByText("Project Codex")).not.toBeInTheDocument();
    resolveProject2?.({ profiles: [] });
    await screen.findByText("Global Codex");
  });

  it("saves worktree location, project name, valid git directory, and blocks invalid repo path in Project general", async () => {
    const user = userEvent.setup();
    const updateCalls: Array<Record<string, unknown>> = [];
    setupDefaultInvokeCommandMock({
      updateProjectSettings: (input) => {
        updateCalls.push(input);
        return {
          id: 1,
          name: input.name,
          repoPath: input.repoPath,
          worktreeLocation: input.worktreeLocation,
          worktreeSetupCommand: input.worktreeSetupCommand,
          completionAction: "merge_to_base",
          prTarget: "issue_base",
          prDraft: true,
          confirmCompletionAction: false,
          createdAt: 1,
          lastOpenedAt: 2,
          codeWorkspaces: [],
        };
      },
    });

    renderUnifiedInEnglish({ activeSection: "project-general" });

    // 空 setup command 提示 placeholder
    expect(screen.getByLabelText("Worktree setup after creation")).toHaveValue(
      "",
    );
    expect(
      screen.getByLabelText("Worktree setup after creation"),
    ).toHaveAttribute(
      "placeholder",
      "Enter initialization steps to run after creating the worktree",
    );

    // 修改 worktreeLocation 与 projectName 保存
    await selectShadcnOption(
      user,
      screen,
      "Worktree path",
      "/tmp/redwhisk/.worktrees",
    );
    await user.clear(screen.getByLabelText("Project Name"));
    await user.type(screen.getByLabelText("Project Name"), "RedWhisk Desktop");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(updateCalls).toContainEqual({
        projectId: 1,
        name: "RedWhisk Desktop",
        repoPath: "/tmp/redwhisk",
        worktreeLocation: "repo_internal",
        worktreeSetupCommand: "",
      }),
    );
    expect(onProjectUpdated).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1, name: "RedWhisk Desktop" }),
    );

    // 选择有效 git 目录同步更新 repoPath 与 worktree path options
    openDialogMock.mockResolvedValueOnce("/tmp/other-repo");
    await user.click(screen.getByRole("button", { name: "Choose folder" }));
    expect(await screen.findByLabelText("Repository path")).toHaveValue(
      "/tmp/other-repo",
    );
    expect(screen.getByLabelText("Worktree path")).toHaveTextContent(
      "/tmp/other-repo/.worktrees",
    );
  });

  it("shows repository validation errors in Project general and blocks save", async () => {
    const user = userEvent.setup();
    const updateCalls: Array<Record<string, unknown>> = [];
    openDialogMock.mockResolvedValueOnce("/tmp/plain-dir");
    setupDefaultInvokeCommandMock({
      updateProjectSettings: (input) => {
        updateCalls.push(input);
        return undefined;
      },
      validateProjectRepoPath: () =>
        Promise.reject({
          code: "PROJECT_REPO_NOT_GIT_REPOSITORY",
          message: "所选目录不是 Git Repository。",
        }),
    });

    renderUnifiedInEnglish({ activeSection: "project-general" });
    await user.click(screen.getByRole("button", { name: "Choose folder" }));

    expect(
      await screen.findByRole("status", { name: "General Settings status" }),
    ).toHaveTextContent("The selected directory is not a Git repository.");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(updateCalls).toHaveLength(0);
  });

  it("uses a detected worktree setup command as the textarea value in Project general", () => {
    renderUnifiedInEnglish({
      activeSection: "project-general",
      project: {
        ...DEFAULT_PROJECT,
        name: "Go Service",
        path: "/tmp/go-service",
      },
    });

    expect(screen.getByLabelText("Worktree setup after creation")).toHaveValue(
      "go mod download",
    );
  });
});

function agentTableRows(): HTMLElement[] {
  return within(screen.getByRole("table", { name: "Configured agents" }))
    .getAllByRole("row")
    .slice(1);
}

function agentRowNames(rows: HTMLElement[]): string[] {
  return rows.map((row) => {
    const editButton = Array.from(row.querySelectorAll("button")).find(
      (button) => button.getAttribute("aria-label")?.startsWith("Edit "),
    );
    return editButton?.getAttribute("aria-label")?.replace(/^Edit /, "") ?? "";
  });
}

function reorderHandle(name: string): HTMLElement {
  return screen.getByRole("button", { name: `Reorder ${name}` });
}

function pointAtAgentRow(name: string): void {
  const targetRow = reorderHandle(name).closest("tr");
  if (!targetRow) {
    throw new Error(`missing row for ${name}`);
  }
  document.elementsFromPoint = () => [targetRow];
}

function dragAgentRow(draggedName: string, targetName: string): void {
  const dragged = reorderHandle(draggedName);
  pointAtAgentRow(targetName);
  fireEvent.pointerDown(dragged, { button: 0, pointerId: 1, clientY: 0 });
  fireEvent.pointerMove(dragged, { pointerId: 1, clientX: 8, clientY: 40 });
  fireEvent.pointerUp(dragged, { pointerId: 1, clientX: 8, clientY: 40 });
}

function skillResponse(
  skills: AgentSkillListResponse["skills"],
): AgentSkillListResponse {
  return {
    skills,
    globalStatus: "ready",
    projectStatus: "ready",
    lastError: null,
  };
}

function createMatchMedia(matches: boolean) {
  return vi.fn().mockImplementation((query: string) => ({
    addEventListener: vi.fn(),
    addListener: vi.fn(),
    dispatchEvent: vi.fn(),
    matches,
    media: query,
    onchange: null,
    removeEventListener: vi.fn(),
    removeListener: vi.fn(),
  }));
}
