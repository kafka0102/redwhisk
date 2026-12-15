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
import { I18nProvider } from "../../shared/i18n/i18n";
import { selectShadcnOption } from "../../test/select-helpers";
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
};

const BETA_PROJECT: ProjectSummary = {
  id: 2,
  name: "Beta Repo",
  path: "/tmp/beta",
  worktreeLocation: "repo_internal",
  worktreeSetupCommand: "cargo check",
  recentOpenedAt: "Today",
  status: "available",
};

const GAMMA_PROJECT: ProjectSummary = {
  id: 3,
  name: "Gamma Repo",
  path: "/tmp/gamma",
  worktreeLocation: "repo_sibling",
  worktreeSetupCommand: "pnpm test",
  recentOpenedAt: "Today",
  status: "available",
};

interface MockBackendState {
  issueModeByProjectId: Record<number, "local" | "remote" | "mixed">;
}

function createDefaultBackendState(): MockBackendState {
  return {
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
      case "list_project_issue_sources":
        return [];
      case "get_issue_board_stage_settings":
        return {
          enablePlanningStage: true,
          enableBlockedStage: true,
          enableCancelledStage: true,
          planningCount: 0,
          blockedCount: 0,
          cancelledCount: 0,
        };
      case "update_issue_board_stage_settings":
        return {
          enablePlanningStage: Boolean(input.enablePlanningStage),
          enableBlockedStage: Boolean(input.enableBlockedStage),
          enableCancelledStage: Boolean(input.enableCancelledStage),
          planningCount: 0,
          blockedCount: 0,
          cancelledCount: 0,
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
}) {
  return render(
    <I18nProvider fixedLocale="zh">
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
      />
    </I18nProvider>,
  );
}

describe("UnifiedSettingsActivity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    setupInvokeCommandMock(createDefaultBackendState());
  });

  it("默认选中通用设置，可切换全部 7 个分组、不再预加载或渲染智能体/技能/标签，且支持分割线宽度调节", async () => {
    const user = userEvent.setup();
    renderUnifiedSettings();

    expect(screen.getByRole("button", { name: "通用设置" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(
      screen.getByRole("heading", { name: "通用设置" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "智能体" })).toBeNull();
    expect(screen.queryByRole("button", { name: "技能" })).toBeNull();
    expect(screen.queryByRole("button", { name: "标签" })).toBeNull();

    const preloadedCommands = invokeCommandMock.mock.calls.map(([cmd]) => cmd);
    expect(preloadedCommands).not.toContain("list_agent_profiles");
    expect(preloadedCommands).not.toContain("list_project_labels");
    expect(preloadedCommands).not.toContain("list_saved_agent_skills");
    expect(preloadedCommands).not.toContain("reconcile_saved_agent_skills");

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

    await user.click(screen.getByRole("button", { name: "Issue 看板" }));
    expect(
      screen.getByRole("heading", { name: "Issue 看板" }),
    ).toBeInTheDocument();
    expect(await screen.findByText("7 列启用")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "项目管理" }));
    expect(
      screen.getByRole("heading", { name: "项目管理" }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("table")).getByText("Alpha Repo"),
    ).toBeInTheDocument();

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

  it("有项目时默认展示项目选择器并按 singleModeProjectId → activeProject → availableProjects[0] 回退选中", async () => {
    const user = userEvent.setup();
    const { rerender } = renderUnifiedSettings({
      activeSection: "project-general",
      activeProject: ALPHA_PROJECT,
      projects: [ALPHA_PROJECT, BETA_PROJECT],
    });

    expect(
      screen.getByRole("combobox", { name: "选择项目" }),
    ).toHaveTextContent("Alpha Repo");
    expect(screen.getByDisplayValue("Alpha Repo")).toBeInTheDocument();

    await selectShadcnOption(user, screen, "选择项目", "Beta Repo");
    await waitFor(() => {
      expect(screen.getByDisplayValue("Beta Repo")).toBeInTheDocument();
    });

    rerender(
      <I18nProvider fixedLocale="zh">
        <UnifiedSettingsActivity
          activeSection="project-general"
          activeProject={ALPHA_PROJECT}
          projects={[ALPHA_PROJECT, BETA_PROJECT]}
        />
      </I18nProvider>,
    );
    expect(screen.getByDisplayValue("Beta Repo")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <UnifiedSettingsActivity
          activeSection="project-general"
          activeProject={GAMMA_PROJECT}
          projects={[ALPHA_PROJECT, GAMMA_PROJECT]}
        />
      </I18nProvider>,
    );
    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "选择项目" }),
      ).toHaveTextContent("Gamma Repo");
      expect(screen.getByDisplayValue("Gamma Repo")).toBeInTheDocument();
    });
  });

  it("activeProject 为 null 时回落 availableProjects[0]，activeProject 不在 projects 中时自动合并进列表", async () => {
    const user = userEvent.setup();
    const { unmount } = renderUnifiedSettings({
      activeSection: "project-general",
      activeProject: null,
      projects: [ALPHA_PROJECT, BETA_PROJECT],
    });

    expect(
      screen.getByRole("combobox", { name: "选择项目" }),
    ).toHaveTextContent("Alpha Repo");
    expect(screen.getByDisplayValue("Alpha Repo")).toBeInTheDocument();
    unmount();

    renderUnifiedSettings({
      activeSection: "project-general",
      activeProject: BETA_PROJECT,
      projects: [ALPHA_PROJECT],
    });

    expect(
      screen.getByRole("combobox", { name: "选择项目" }),
    ).toHaveTextContent("Beta Repo");
    await selectShadcnOption(user, screen, "选择项目", "Alpha Repo");
    await waitFor(() => {
      expect(screen.getByDisplayValue("Alpha Repo")).toBeInTheDocument();
    });
  });

  it("完全省略 activeProject 与 projects 时默认回落无项目空态且不预加载工作室资源", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider fixedLocale="zh">
        <UnifiedSettingsActivity />
      </I18nProvider>,
    );

    expect(screen.queryByRole("combobox", { name: "选择项目" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "项目常规" }));
    expect(screen.getByText("暂无项目")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Issue 与完成" }));
    expect(screen.getByText("暂无项目")).toBeInTheDocument();

    const resourceCommands = new Set([
      "list_agent_profiles",
      "list_project_labels",
      "list_saved_agent_skills",
      "reconcile_saved_agent_skills",
    ]);
    const resourceCalls = invokeCommandMock.mock.calls.filter(([cmd]) =>
      resourceCommands.has(cmd),
    );
    expect(resourceCalls).toHaveLength(0);
  });

  it("切换项目后，项目常规与 Issue 与完成同步刷新", async () => {
    const user = userEvent.setup();
    renderUnifiedSettings({
      activeSection: "project-general",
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
  });

  it("支持受控 activeSection 与 onSectionChange", async () => {
    const user = userEvent.setup();
    const onSectionChange = vi.fn();

    render(
      <I18nProvider fixedLocale="zh">
        <UnifiedSettingsActivity
          activeSection="general"
          onSectionChange={onSectionChange}
          activeProject={ALPHA_PROJECT}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Issue 看板" }));
    expect(onSectionChange).toHaveBeenCalledWith("board");
  });

  it("保真核心回归：项目常规保存与 Issue 来源模式切换确认框", async () => {
    const user = userEvent.setup();
    const onProjectUpdated = vi.fn();
    renderUnifiedSettings({ onProjectUpdated });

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
  });

  it("在项目管理面板点击常规设置可自动切换至 project-general 并聚焦目标项目，且支持透传 onProjectRemoved", async () => {
    const user = userEvent.setup();
    const onProjectRemoved = vi.fn();
    render(
      <I18nProvider fixedLocale="zh">
        <UnifiedSettingsActivity
          activeSection="projects"
          activeProject={ALPHA_PROJECT}
          projects={[ALPHA_PROJECT, BETA_PROJECT]}
          onProjectRemoved={onProjectRemoved}
        />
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

  it("设置页内部不再渲染顶栏外置拖拽条", () => {
    const settingsRender = renderUnifiedSettings({
      activeSection: "general",
    });

    expect(
      settingsRender.container.querySelector(".settings-menu__drag-strip"),
    ).toBeNull();
    expect(
      settingsRender.container.querySelector(".settings-drag-strip"),
    ).toBeNull();
    expect(
      settingsRender.container.querySelector(".settings-content-pane"),
    ).not.toHaveClass("settings-content-pane--with-drag-strip");
    expect(
      settingsRender.container.querySelector(".settings-content"),
    ).not.toBeNull();
  });
});
