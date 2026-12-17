import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { listWorkflowDefinitions } from "../../shared/commands/workflow-commands";
import { updateProjectSettings } from "../project/project-commands";
import { inspectProjectForge } from "../project/project-forge-commands";
import { GeneralSettingsPanel } from "./settings-general-panel";

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

vi.mock("../../shared/commands/workflow-commands", () => ({
  listWorkflowDefinitions: vi.fn(),
}));

vi.mock("../project/project-commands", () => ({
  updateProjectSettings: vi.fn(),
  validateProjectRepoPath: vi.fn(),
}));

vi.mock("../project/project-forge-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../project/project-forge-commands")>();
  return {
    ...actual,
    inspectProjectForge: vi.fn(),
  };
});

const inspectProjectForgeMock = vi.mocked(inspectProjectForge);
const listWorkflowDefinitionsMock = vi.mocked(listWorkflowDefinitions);
const updateProjectSettingsMock = vi.mocked(updateProjectSettings);

describe("general settings", () => {
  beforeEach(() => {
    inspectProjectForgeMock.mockReset();
    listWorkflowDefinitionsMock.mockReset();
    listWorkflowDefinitionsMock.mockResolvedValue({ workflows: [] });
    updateProjectSettingsMock.mockReset();
    updateProjectSettingsMock.mockResolvedValue({
      id: 1,
      name: "Renamed",
      repoPath: "/tmp/app",
      worktreeLocation: "repo_sibling",
      worktreeSetupCommand: "",
      completionAction: "merge_to_base",
      prTarget: "issue_base",
      prDraft: true,
      confirmCompletionAction: false,
      createdAt: 1,
      lastOpenedAt: 2,
      hiddenInAll: false,
      pinnedAt: null,
      lastIssueActivityAt: null,
      defaultWorkflowId: null,
      codeWorkspaces: [],
    });
  });

  it("does not show completion fields that moved to Issues", () => {
    render(
      <I18nProvider initialLocale="zh">
        <GeneralSettingsPanel
          projectId={1}
          projectName="App"
          projectPath="/tmp/app"
          worktreeLocation="repo_sibling"
          worktreeSetupCommand=""
        />
      </I18nProvider>,
    );

    expect(screen.queryByText("完成后")).not.toBeInTheDocument();
    expect(screen.queryByText("完成后动作")).not.toBeInTheDocument();
    expect(
      screen.queryByText("完成后是否确认合并方式"),
    ).not.toBeInTheDocument();
    expect(inspectProjectForgeMock).not.toHaveBeenCalled();
  });

  it("saves the project identity without completion fields", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="zh">
        <GeneralSettingsPanel
          projectId={1}
          projectName="App"
          projectPath="/tmp/app"
          worktreeLocation="repo_sibling"
          worktreeSetupCommand=""
        />
      </I18nProvider>,
    );

    await user.clear(screen.getByLabelText("项目名称"));
    await user.type(screen.getByLabelText("项目名称"), "Renamed");
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(updateProjectSettingsMock).toHaveBeenCalledWith({
        projectId: 1,
        name: "Renamed",
        repoPath: "/tmp/app",
        worktreeLocation: "repo_sibling",
        worktreeSetupCommand: "",
        defaultWorkflowId: null,
      });
    });
    const payload = updateProjectSettingsMock.mock.calls[0]?.[0];
    expect(payload).not.toHaveProperty("completionAction");
    expect(payload).not.toHaveProperty("confirmCompletionAction");
  });

  it("保存常规设置时透传 hiddenInAll、pinnedAt、lastIssueActivityAt 与 createdAt", async () => {
    const user = userEvent.setup();
    const onProjectUpdated = vi.fn();
    updateProjectSettingsMock.mockResolvedValueOnce({
      id: 1,
      name: "Renamed",
      repoPath: "/tmp/app",
      worktreeLocation: "repo_sibling",
      worktreeSetupCommand: "",
      completionAction: "merge_to_base",
      prTarget: "issue_base",
      prDraft: true,
      confirmCompletionAction: false,
      createdAt: 11111,
      lastOpenedAt: 22222,
      hiddenInAll: true,
      pinnedAt: 98765,
      lastIssueActivityAt: 54321,
      defaultWorkflowId: null,
      codeWorkspaces: [],
    });

    render(
      <I18nProvider initialLocale="zh">
        <GeneralSettingsPanel
          projectId={1}
          projectName="App"
          projectPath="/tmp/app"
          worktreeLocation="repo_sibling"
          worktreeSetupCommand=""
          onProjectUpdated={onProjectUpdated}
        />
      </I18nProvider>,
    );

    await user.clear(screen.getByLabelText("项目名称"));
    await user.type(screen.getByLabelText("项目名称"), "Renamed");
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(onProjectUpdated).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 1,
          name: "Renamed",
          hiddenInAll: true,
          pinnedAt: 98765,
          lastIssueActivityAt: 54321,
          createdAt: 11111,
        }),
      );
    });
  });

  it("支持选择与清空默认工作流并透传 defaultWorkflowId", async () => {
    const user = userEvent.setup();
    const onProjectUpdated = vi.fn();
    listWorkflowDefinitionsMock.mockResolvedValue({
      workflows: [
        {
          id: 10,
          name: "默认开发工作流",
          defaultTeamId: 1,
          templateKey: "standard",
          isDefault: true,
          nodes: [],
          boundProjectNames: [],
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: 20,
          name: "快速修复流程",
          defaultTeamId: 1,
          templateKey: "quick_fix",
          isDefault: false,
          nodes: [],
          boundProjectNames: [],
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    updateProjectSettingsMock.mockResolvedValueOnce({
      id: 1,
      name: "App",
      repoPath: "/tmp/app",
      worktreeLocation: "repo_sibling",
      worktreeSetupCommand: "",
      completionAction: "merge_to_base",
      prTarget: "issue_base",
      prDraft: true,
      confirmCompletionAction: false,
      createdAt: 1,
      lastOpenedAt: 2,
      hiddenInAll: false,
      pinnedAt: null,
      lastIssueActivityAt: null,
      defaultWorkflowId: 20,
      codeWorkspaces: [],
    });

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <GeneralSettingsPanel
          projectId={1}
          projectName="App"
          projectPath="/tmp/app"
          worktreeLocation="repo_sibling"
          worktreeSetupCommand=""
          defaultWorkflowId={null}
          onProjectUpdated={onProjectUpdated}
        />
      </I18nProvider>,
    );

    const workflowSelect = await screen.findByRole("combobox", {
      name: "默认工作流",
    });
    expect(workflowSelect).toHaveTextContent("不绑定（使用全局默认）");

    await user.click(workflowSelect);
    await user.click(
      await screen.findByRole("option", { name: "快速修复流程" }),
    );
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(updateProjectSettingsMock).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 1,
          defaultWorkflowId: 20,
        }),
      );
    });
    await waitFor(() => {
      expect(onProjectUpdated).toHaveBeenCalledWith(
        expect.objectContaining({
          defaultWorkflowId: 20,
        }),
      );
    });

    updateProjectSettingsMock.mockResolvedValueOnce({
      id: 1,
      name: "App",
      repoPath: "/tmp/app",
      worktreeLocation: "repo_sibling",
      worktreeSetupCommand: "",
      completionAction: "merge_to_base",
      prTarget: "issue_base",
      prDraft: true,
      confirmCompletionAction: false,
      createdAt: 1,
      lastOpenedAt: 2,
      hiddenInAll: false,
      pinnedAt: null,
      lastIssueActivityAt: null,
      defaultWorkflowId: null,
      codeWorkspaces: [],
    });

    rerender(
      <I18nProvider initialLocale="zh">
        <GeneralSettingsPanel
          projectId={1}
          projectName="App"
          projectPath="/tmp/app"
          worktreeLocation="repo_sibling"
          worktreeSetupCommand=""
          defaultWorkflowId={20}
          onProjectUpdated={onProjectUpdated}
        />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("combobox", { name: "默认工作流" }),
    );
    await user.click(
      await screen.findByRole("option", { name: "不绑定（使用全局默认）" }),
    );
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(updateProjectSettingsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          projectId: 1,
          defaultWorkflowId: null,
        }),
      );
    });
  });

  it("工作流列表加载失败时仍可正常显示与保存常规设置", async () => {
    const user = userEvent.setup();
    listWorkflowDefinitionsMock.mockRejectedValueOnce(new Error("db error"));

    render(
      <I18nProvider initialLocale="zh">
        <GeneralSettingsPanel
          projectId={1}
          projectName="App"
          projectPath="/tmp/app"
          worktreeLocation="repo_sibling"
          worktreeSetupCommand=""
          defaultWorkflowId={null}
        />
      </I18nProvider>,
    );

    const workflowSelect = await screen.findByRole("combobox", {
      name: "默认工作流",
    });
    expect(workflowSelect).toHaveTextContent("不绑定（使用全局默认）");

    await user.clear(screen.getByLabelText("项目名称"));
    await user.type(screen.getByLabelText("项目名称"), "Renamed");
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(updateProjectSettingsMock).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 1,
          name: "Renamed",
        }),
      );
    });
  });

  it("点击工作树初始化命令旁的帮助图标按钮后显示 .worktreeinclude 中文提示", async () => {
    const user = userEvent.setup();

    render(
      <I18nProvider initialLocale="zh">
        <GeneralSettingsPanel
          projectId={1}
          projectName="App"
          projectPath="/tmp/app"
          worktreeLocation="repo_sibling"
          worktreeSetupCommand=""
        />
      </I18nProvider>,
    );

    const helpButton = screen.getByRole("button", {
      name: "工作树初始化说明",
    });

    expect(screen.queryByText(/\.worktreeinclude/)).not.toBeInTheDocument();

    await user.click(helpButton);

    expect(await screen.findByText(/\.worktreeinclude/)).toBeVisible();
    expect(updateProjectSettingsMock).not.toHaveBeenCalled();
  });
});
