import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectSummary } from "../../app/app";
import { invokeCommand } from "../../shared/commands/command-client";
import { I18nProvider } from "../../shared/i18n/i18n";
import { selectShadcnOption } from "../../test/select-helpers";
import { AgentsSettingsPanel } from "./settings-agents-panel";
import { SkillsSettingsPanel } from "./settings-skills-panel";
import { getUserProfile, updateUserProfile } from "./settings-commands";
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

const invokeCommandMock = vi.mocked(invokeCommand);
const getUserProfileMock = vi.mocked(getUserProfile);
const updateUserProfileMock = vi.mocked(updateUserProfile);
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
};

function setupDefaultInvokeCommandMock(overrides?: {
  updateProjectSettings?: (input: Record<string, unknown>) => unknown;
  validateProjectRepoPath?: (input: Record<string, unknown>) => unknown;
}) {
  invokeCommandMock.mockImplementation(async (command, args) => {
    const payload = (args ?? {}) as Record<string, unknown>;
    const input = (payload.input ?? {}) as Record<string, unknown>;

    switch (command) {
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
  openDialogMock.mockReset();
  onProjectUpdated.mockReset();

  setupDefaultInvokeCommandMock();
  getUserProfileMock.mockResolvedValue({ id: 1, name: "", avatarPath: null });
  updateUserProfileMock.mockResolvedValue({
    id: 1,
    name: "",
    avatarPath: null,
  });
}

function renderUnifiedInEnglish(options?: {
  activeSection?: UnifiedSettingsSection;
  project?: ProjectSummary;
}) {
  const project = options?.project ?? DEFAULT_PROJECT;
  return render(
    <UnifiedSettingsActivity
      activeSection={options?.activeSection}
      activeProject={project}
      projects={[project]}
      onProjectUpdated={onProjectUpdated}
    />,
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
      <UnifiedSettingsActivity
        activeProject={DEFAULT_PROJECT}
        projects={[DEFAULT_PROJECT]}
        onProjectUpdated={onProjectUpdated}
      />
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

  it("keeps legacy AgentsSettingsPanel and SkillsSettingsPanel renderable until studio migration tickets land", () => {
    const { unmount } = render(
      <I18nProvider fixedLocale="zh">
        <AgentsSettingsPanel
          addForm={null}
          deletingProfileId={null}
          editingProfile={null}
          errorMessage={null}
          loadState="ready"
          profiles={[]}
          projectId={1}
          scopeProfileCounts={{ global: 0, project: 0 }}
          onAddFormChange={vi.fn()}
          onDeleteProfile={vi.fn()}
          onEditingProfileChange={vi.fn()}
          onProfileSaved={vi.fn()}
          onReorderProfiles={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("暂无智能体")).toBeInTheDocument();
    unmount();

    render(
      <I18nProvider fixedLocale="zh">
        <SkillsSettingsPanel
          addForm={null}
          deletingSkillId={null}
          editingSkill={null}
          errorMessage={null}
          loadState="ready"
          skills={[]}
          projectId={1}
          onAddFormChange={vi.fn()}
          onDeleteSkill={vi.fn()}
          onEditingSkillChange={vi.fn()}
          onSkillSaved={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("暂无技能配置")).toBeInTheDocument();
  });
});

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
