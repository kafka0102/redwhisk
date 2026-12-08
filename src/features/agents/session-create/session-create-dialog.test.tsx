import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getLastUsedAgentLaunch } from "../../../shared/commands/agent-launch-preference-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  openShadcnSelect,
  selectShadcnOption,
} from "../../../test/select-helpers";
import {
  listAgentProfileModels,
  startStandaloneAgentSession,
} from "../agent-session-commands";
import {
  getLaunchProjectGitBranches,
  listVisibleEnabledAgentProfiles,
  type LaunchAgentProfile,
} from "./standalone-session-commands";
import {
  resetStandaloneCreatePreferencesForTests,
  saveStandaloneCreatePreferences,
} from "./standalone-session-preferences";
import { SessionCreateDialog } from "./session-create-dialog";

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    listAgentProfileModels: vi.fn(),
    startStandaloneAgentSession: vi.fn(),
  };
});

vi.mock("./standalone-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./standalone-session-commands")>();
  return {
    ...actual,
    listVisibleEnabledAgentProfiles: vi.fn(),
    getLaunchProjectGitBranches: vi.fn(),
  };
});

vi.mock(
  "../../../shared/commands/agent-launch-preference-commands",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../shared/commands/agent-launch-preference-commands")
      >();
    return {
      ...actual,
      getLastUsedAgentLaunch: vi.fn(),
    };
  },
);

const listProfilesMock = vi.mocked(listVisibleEnabledAgentProfiles);
const getLastUsedLaunchMock = vi.mocked(getLastUsedAgentLaunch);
const getBranchesMock = vi.mocked(getLaunchProjectGitBranches);
const listModelsMock = vi.mocked(listAgentProfileModels);
const startStandaloneMock = vi.mocked(startStandaloneAgentSession);

const CODEX_PROFILE: LaunchAgentProfile = {
  id: 101,
  name: "Codex Main",
  agentType: "codex",
  scope: "global",
  projectId: null,
  displayMode: "json",
  enabled: true,
  displayOrder: 0,
};

const OPENCODE_TUI_PROFILE: LaunchAgentProfile = {
  id: 102,
  name: "OpenCode TUI",
  agentType: "opencode",
  scope: "project",
  projectId: 1,
  displayMode: "tui",
  enabled: true,
  displayOrder: 1,
};

describe("SessionCreateDialog", () => {
  beforeEach(() => {
    resetStandaloneCreatePreferencesForTests();
    getLastUsedLaunchMock.mockReset();
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: null,
      modelId: null,
    });
    listProfilesMock.mockReset();
    getBranchesMock.mockReset();
    listModelsMock.mockReset();
    startStandaloneMock.mockReset();

    listProfilesMock.mockResolvedValue([CODEX_PROFILE, OPENCODE_TUI_PROFILE]);
    getBranchesMock.mockResolvedValue({
      currentBranch: "main",
      localBranches: ["main", "develop"],
    });
    listModelsMock.mockResolvedValue({
      models: [
        {
          modelId: "gpt-5.5",
          isDefault: true,
          supportedReasoningEfforts: [],
        },
        {
          modelId: "gpt-5.2",
          isDefault: false,
          supportedReasoningEfforts: [],
        },
      ],
      isReadOnly: false,
      capabilities: {
        modelTypeLabel: "OpenAI",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: true,
        supportsModes: true,
        supportsTuiResume: true,
      },
    });
    startStandaloneMock.mockResolvedValue({ sessionId: 888 });
  });

  it("displays JSON/TUI badges, defaults main branch to worktree, switches agent models, and submits", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onCreated = vi.fn();

    render(
      <I18nProvider fixedLocale="zh">
        <SessionCreateDialog
          open
          projectId={1}
          worktreeSetupCommand="pnpm install"
          onClose={onClose}
          onCreated={onCreated}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "新建独立会话" });

    expect(
      await within(dialog).findByRole("combobox", { name: "工作目录" }),
    ).toHaveTextContent("Worktree");
    expect(
      within(dialog).getByRole("combobox", { name: "基分支" }),
    ).toBeEnabled();
    expect(
      within(dialog).getByRole("combobox", { name: "智能体" }),
    ).toHaveTextContent("JSON");

    listModelsMock.mockResolvedValueOnce({
      models: [
        {
          modelId: "opencode/glm-5-free",
          isDefault: true,
          costTier: "free",
          supportedReasoningEfforts: [],
        },
        {
          modelId: "opencode/claude-sonnet",
          isDefault: false,
          costTier: "paid",
          supportedReasoningEfforts: [],
        },
      ],
      isReadOnly: false,
      capabilities: {
        modelTypeLabel: "OpenCode",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: false,
        supportsModes: false,
        supportsTuiResume: true,
      },
    });

    await selectShadcnOption(
      user,
      within(dialog),
      "智能体",
      "OpenCode TUI (项目) TUI",
    );

    expect(listModelsMock).toHaveBeenLastCalledWith({
      projectId: 1,
      agentProfileId: 102,
    });
    await waitFor(() =>
      expect(
        within(dialog).getByRole("combobox", { name: "模型" }),
      ).toHaveTextContent("opencode/glm-5-free"),
    );

    await selectShadcnOption(
      user,
      within(dialog),
      "模型",
      "opencode/claude-sonnet 收费",
    );

    await user.click(within(dialog).getByRole("button", { name: "启动会话" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledWith({
        projectId: 1,
        agentProfileId: 102,
        workspaceMode: "worktree",
        targetBranch: "main",
        worktreeSetupCommand: "pnpm install",
        model: "opencode/claude-sonnet",
      });
    });
    expect(onCreated).toHaveBeenCalledWith(888);
    expect(onClose).toHaveBeenCalled();
  });

  it("disables base branch when switching to current_branch and keeps dialog open on error", async () => {
    const user = userEvent.setup();
    startStandaloneMock.mockRejectedValueOnce(new Error("boom"));

    render(
      <I18nProvider fixedLocale="zh">
        <SessionCreateDialog
          open
          projectId={1}
          onClose={vi.fn()}
          onCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "新建独立会话" });
    await selectShadcnOption(user, within(dialog), "工作目录", "当前分支");

    expect(
      within(dialog).getByRole("combobox", { name: "基分支" }),
    ).toBeDisabled();

    await user.click(within(dialog).getByRole("button", { name: "启动会话" }));

    expect(await within(dialog).findByRole("status")).toHaveTextContent("boom");
    expect(startStandaloneMock).toHaveBeenCalledWith({
      projectId: 1,
      agentProfileId: 101,
      workspaceMode: "current_branch",
    });
  });

  it("triggers forceRefresh on refresh click, accepts manual model ID, and remembers preferences", async () => {
    const user = userEvent.setup();
    getBranchesMock.mockResolvedValue({
      currentBranch: "feature/x",
      localBranches: ["main", "feature/x"],
    });

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SessionCreateDialog
          open
          projectId={1}
          onClose={vi.fn()}
          onCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "新建独立会话" });
    expect(
      await within(dialog).findByRole("combobox", { name: "工作目录" }),
    ).toHaveTextContent("当前分支");

    await user.click(within(dialog).getByRole("combobox", { name: "模型" }));
    await user.click(screen.getByRole("button", { name: "刷新模型" }));
    expect(listModelsMock).toHaveBeenLastCalledWith({
      projectId: 1,
      agentProfileId: 101,
      forceRefresh: true,
    });

    const customInput = screen.getByLabelText("手动输入模型 ID");
    await user.type(customInput, "custom/grok-4{enter}");
    expect(
      within(dialog).getByRole("combobox", { name: "模型" }),
    ).toHaveTextContent("custom/grok-4");

    await selectShadcnOption(
      user,
      within(dialog),
      "智能体",
      "OpenCode TUI (项目) TUI",
    );
    await selectShadcnOption(user, within(dialog), "工作目录", "Worktree");
    await user.click(within(dialog).getByRole("button", { name: "启动会话" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledWith({
        projectId: 1,
        agentProfileId: 102,
        workspaceMode: "worktree",
        targetBranch: "feature/x",
      });
    });

    // Reopen on non-mainline branch: remembers profile 102 and worktree mode
    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionCreateDialog
          open={false}
          projectId={1}
          onClose={vi.fn()}
          onCreated={vi.fn()}
        />
      </I18nProvider>,
    );
    rerender(
      <I18nProvider fixedLocale="zh">
        <SessionCreateDialog
          open
          projectId={1}
          onClose={vi.fn()}
          onCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const reopenedDialog = await screen.findByRole("dialog", {
      name: "新建独立会话",
    });
    await waitFor(() => {
      expect(
        within(reopenedDialog).getByRole("combobox", { name: "智能体" }),
      ).toHaveTextContent("OpenCode TUI");
      expect(
        within(reopenedDialog).getByRole("combobox", { name: "工作目录" }),
      ).toHaveTextContent("Worktree");
    });
  });

  it("AC-7: 命中全局记住的 Agent 与模型时默认选中并在提交时携带 model", async () => {
    const user = userEvent.setup();
    saveStandaloneCreatePreferences(1, {
      agentProfileId: CODEX_PROFILE.id,
      workspaceMode: "worktree",
    });
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_TUI_PROFILE.id,
      modelId: "opencode/claude-sonnet",
    });
    listModelsMock.mockImplementation(async ({ agentProfileId }) => {
      if (agentProfileId === OPENCODE_TUI_PROFILE.id) {
        return {
          models: [
            {
              modelId: "opencode/glm-5-free",
              isDefault: true,
              costTier: "free",
              supportedReasoningEfforts: [],
            },
            {
              modelId: "opencode/claude-sonnet",
              isDefault: false,
              costTier: "paid",
              supportedReasoningEfforts: [],
            },
          ],
          isReadOnly: false,
          capabilities: {
            modelTypeLabel: "OpenCode",
            canShowModel: true,
            supportsModelSwitching: true,
            supportsReasoningEffort: false,
            supportsModes: false,
            supportsTuiResume: true,
          },
        };
      }
      return {
        models: [
          {
            modelId: "gpt-5.5",
            isDefault: true,
            supportedReasoningEfforts: [],
          },
        ],
        isReadOnly: false,
        capabilities: {
          modelTypeLabel: "OpenAI",
          canShowModel: true,
          supportsModelSwitching: true,
          supportsReasoningEffort: true,
          supportsModes: true,
          supportsTuiResume: true,
        },
      };
    });

    render(
      <I18nProvider fixedLocale="zh">
        <SessionCreateDialog
          open
          projectId={1}
          onClose={vi.fn()}
          onCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "新建独立会话" });
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "智能体" }),
      ).toHaveTextContent("OpenCode TUI");
      expect(
        within(dialog).getByRole("combobox", { name: "模型" }),
      ).toHaveTextContent("opencode/claude-sonnet");
    });

    await user.click(within(dialog).getByRole("button", { name: "启动会话" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 1,
          agentProfileId: OPENCODE_TUI_PROFILE.id,
          model: "opencode/claude-sonnet",
        }),
      );
    });
  });

  it("AC-7: 记住的模型不在目录时静默回退默认模型，切换 Agent 时重置模型并不携带旧模型", async () => {
    const user = userEvent.setup();
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_TUI_PROFILE.id,
      modelId: "missing-model",
    });
    listModelsMock.mockImplementation(async ({ agentProfileId }) => {
      if (agentProfileId === OPENCODE_TUI_PROFILE.id) {
        return {
          models: [
            {
              modelId: "opencode/glm-5-free",
              isDefault: true,
              supportedReasoningEfforts: [],
            },
          ],
          isReadOnly: false,
          capabilities: {
            modelTypeLabel: "OpenCode",
            canShowModel: true,
            supportsModelSwitching: true,
            supportsReasoningEffort: false,
            supportsModes: false,
            supportsTuiResume: true,
          },
        };
      }
      return {
        models: [
          {
            modelId: "gpt-5.5",
            isDefault: true,
            supportedReasoningEfforts: [],
          },
        ],
        isReadOnly: false,
        capabilities: {
          modelTypeLabel: "OpenAI",
          canShowModel: true,
          supportsModelSwitching: true,
          supportsReasoningEffort: true,
          supportsModes: true,
          supportsTuiResume: true,
        },
      };
    });

    render(
      <I18nProvider fixedLocale="zh">
        <SessionCreateDialog
          open
          projectId={1}
          onClose={vi.fn()}
          onCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "新建独立会话" });
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "智能体" }),
      ).toHaveTextContent("OpenCode TUI");
      expect(
        within(dialog).getByRole("combobox", { name: "模型" }),
      ).toHaveTextContent("opencode/glm-5-free");
    });

    await openShadcnSelect(user, within(dialog), "智能体");
    await user.click(await screen.findByRole("option", { name: /Codex Main/ }));

    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "模型" }),
      ).toHaveTextContent("gpt-5.5");
    });

    await user.click(within(dialog).getByRole("button", { name: "启动会话" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledTimes(1);
    });
    expect(startStandaloneMock.mock.calls[0]?.[0]?.agentProfileId).toBe(
      CODEX_PROFILE.id,
    );
    expect(startStandaloneMock.mock.calls[0]?.[0]?.model).toBeUndefined();
  });

  it("AC-7: 记住的模型刷新后从目录移除时静默回退默认模型且提交不携带旧模型", async () => {
    const user = userEvent.setup();
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_TUI_PROFILE.id,
      modelId: "opencode/claude-sonnet",
    });
    listModelsMock.mockResolvedValueOnce({
      models: [
        {
          modelId: "opencode/glm-5-free",
          isDefault: true,
          supportedReasoningEfforts: [],
        },
        {
          modelId: "opencode/claude-sonnet",
          isDefault: false,
          supportedReasoningEfforts: [],
        },
      ],
      isReadOnly: false,
      capabilities: {
        modelTypeLabel: "OpenCode",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: false,
        supportsModes: false,
        supportsTuiResume: true,
      },
    });

    render(
      <I18nProvider fixedLocale="zh">
        <SessionCreateDialog
          open
          projectId={1}
          onClose={vi.fn()}
          onCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "新建独立会话" });
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "模型" }),
      ).toHaveTextContent("opencode/claude-sonnet");
    });

    listModelsMock.mockResolvedValueOnce({
      models: [
        {
          modelId: "opencode/glm-5-free",
          isDefault: true,
          supportedReasoningEfforts: [],
        },
      ],
      isReadOnly: false,
      capabilities: {
        modelTypeLabel: "OpenCode",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: false,
        supportsModes: false,
        supportsTuiResume: true,
      },
    });

    await user.click(within(dialog).getByRole("combobox", { name: "模型" }));
    await user.click(await screen.findByRole("button", { name: "刷新模型" }));

    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "模型" }),
      ).toHaveTextContent("opencode/glm-5-free");
    });

    await user.click(within(dialog).getByRole("button", { name: "启动会话" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledTimes(1);
    });
    expect(startStandaloneMock.mock.calls[0]?.[0]?.model).toBeUndefined();
  });

  it("AC-7: 刷新模型目录后记住的非默认模型仍在目录时保持选中且提交仍携带该 model", async () => {
    const user = userEvent.setup();
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_TUI_PROFILE.id,
      modelId: "opencode/claude-sonnet",
    });
    listModelsMock.mockResolvedValueOnce({
      models: [
        {
          modelId: "opencode/glm-5-free",
          isDefault: true,
          supportedReasoningEfforts: [],
        },
        {
          modelId: "opencode/claude-sonnet",
          isDefault: false,
          supportedReasoningEfforts: [],
        },
      ],
      isReadOnly: false,
      capabilities: {
        modelTypeLabel: "OpenCode",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: false,
        supportsModes: false,
        supportsTuiResume: true,
      },
    });

    render(
      <I18nProvider fixedLocale="zh">
        <SessionCreateDialog
          open
          projectId={1}
          onClose={vi.fn()}
          onCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "新建独立会话" });
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "模型" }),
      ).toHaveTextContent("opencode/claude-sonnet");
    });

    listModelsMock.mockResolvedValueOnce({
      models: [
        {
          modelId: "opencode/glm-5-free",
          isDefault: true,
          supportedReasoningEfforts: [],
        },
        {
          modelId: "opencode/claude-sonnet",
          isDefault: false,
          supportedReasoningEfforts: [],
        },
        {
          modelId: "opencode/extra-model",
          isDefault: false,
          supportedReasoningEfforts: [],
        },
      ],
      isReadOnly: false,
      capabilities: {
        modelTypeLabel: "OpenCode",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: false,
        supportsModes: false,
        supportsTuiResume: true,
      },
    });

    await user.click(within(dialog).getByRole("combobox", { name: "模型" }));
    await user.click(await screen.findByRole("button", { name: "刷新模型" }));

    await waitFor(() => {
      expect(listModelsMock).toHaveBeenLastCalledWith({
        projectId: 1,
        agentProfileId: OPENCODE_TUI_PROFILE.id,
        forceRefresh: true,
      });
      expect(
        screen.getByRole("option", { name: /opencode\/extra-model/ }),
      ).toBeInTheDocument();
    });
    expect(
      within(dialog).getByRole("combobox", { name: "模型" }),
    ).toHaveTextContent("opencode/claude-sonnet");

    await user.click(within(dialog).getByRole("button", { name: "启动会话" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 1,
          agentProfileId: OPENCODE_TUI_PROFILE.id,
          model: "opencode/claude-sonnet",
        }),
      );
    });
  });

  it("AC-7: getLastUsedAgentLaunch 失败时静默降级不阻塞弹窗", async () => {
    const user = userEvent.setup();
    getLastUsedLaunchMock.mockRejectedValueOnce(
      new Error("preference read failed"),
    );

    render(
      <I18nProvider fixedLocale="zh">
        <SessionCreateDialog
          open
          projectId={1}
          onClose={vi.fn()}
          onCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "新建独立会话" });
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "智能体" }),
      ).toHaveTextContent("Codex Main");
      expect(
        within(dialog).getByRole("combobox", { name: "模型" }),
      ).toHaveTextContent("gpt-5.5");
    });
    expect(within(dialog).queryByRole("status")).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "启动会话" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledTimes(1);
    });
    expect(startStandaloneMock.mock.calls[0]?.[0]).toEqual({
      projectId: 1,
      agentProfileId: CODEX_PROFILE.id,
      workspaceMode: "worktree",
      targetBranch: "main",
    });
  });

  it("AC-7: 切换至其他 Agent 后再切回原记住 Agent（含异步竞争）不重新套用记住模型", async () => {
    const user = userEvent.setup();
    let resolveFirstOpenCode:
      | ((value: Awaited<ReturnType<typeof listAgentProfileModels>>) => void)
      | undefined;
    let resolveCodex:
      | ((value: Awaited<ReturnType<typeof listAgentProfileModels>>) => void)
      | undefined;
    let resolveSecondOpenCode:
      | ((value: Awaited<ReturnType<typeof listAgentProfileModels>>) => void)
      | undefined;

    let openCodeCallCount = 0;
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_TUI_PROFILE.id,
      modelId: "opencode/claude-sonnet",
    });
    listModelsMock.mockImplementation(({ agentProfileId }) => {
      if (agentProfileId === OPENCODE_TUI_PROFILE.id) {
        openCodeCallCount += 1;
        if (openCodeCallCount === 1) {
          return new Promise((resolve) => {
            resolveFirstOpenCode = resolve;
          });
        }
        return new Promise((resolve) => {
          resolveSecondOpenCode = resolve;
        });
      }
      return new Promise((resolve) => {
        resolveCodex = resolve;
      });
    });

    render(
      <I18nProvider fixedLocale="zh">
        <SessionCreateDialog
          open
          projectId={1}
          onClose={vi.fn()}
          onCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "新建独立会话" });
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "智能体" }),
      ).toHaveTextContent("OpenCode TUI");
    });

    await openShadcnSelect(user, within(dialog), "智能体");
    await user.click(await screen.findByRole("option", { name: /Codex Main/ }));
    await waitFor(() => {
      expect(listModelsMock).toHaveBeenCalledWith({
        projectId: 1,
        agentProfileId: CODEX_PROFILE.id,
      });
    });

    await openShadcnSelect(user, within(dialog), "智能体");
    await user.click(
      await screen.findByRole("option", { name: /OpenCode TUI/ }),
    );
    await waitFor(() => {
      expect(openCodeCallCount).toBe(2);
    });

    const openCodeModels = {
      models: [
        {
          modelId: "opencode/glm-5-free",
          isDefault: true,
          supportedReasoningEfforts: [],
        },
        {
          modelId: "opencode/claude-sonnet",
          isDefault: false,
          supportedReasoningEfforts: [],
        },
      ],
      isReadOnly: false,
      capabilities: {
        modelTypeLabel: "OpenCode",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: false,
        supportsModes: false,
        supportsTuiResume: true,
      },
    };

    await act(async () => {
      resolveFirstOpenCode?.(openCodeModels);
      resolveCodex?.({
        models: [
          {
            modelId: "gpt-5.5",
            isDefault: true,
            supportedReasoningEfforts: [],
          },
        ],
        isReadOnly: false,
        capabilities: {
          modelTypeLabel: "OpenAI",
          canShowModel: true,
          supportsModelSwitching: true,
          supportsReasoningEffort: true,
          supportsModes: true,
          supportsTuiResume: true,
        },
      });
      resolveSecondOpenCode?.(openCodeModels);
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "模型" }),
      ).toHaveTextContent("opencode/glm-5-free");
    });

    await user.click(within(dialog).getByRole("button", { name: "启动会话" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledTimes(1);
    });
    expect(startStandaloneMock.mock.calls[0]?.[0]?.agentProfileId).toBe(
      OPENCODE_TUI_PROFILE.id,
    );
    expect(startStandaloneMock.mock.calls[0]?.[0]?.model).toBeUndefined();
  });

  it("AC-7: 初始目录加载完成后切走其他 Agent 再切回原记住 Agent 不重新套用记住模型", async () => {
    const user = userEvent.setup();
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_TUI_PROFILE.id,
      modelId: "opencode/claude-sonnet",
    });
    listModelsMock.mockImplementation(async ({ agentProfileId }) => {
      if (agentProfileId === OPENCODE_TUI_PROFILE.id) {
        return {
          models: [
            {
              modelId: "opencode/glm-5-free",
              isDefault: true,
              supportedReasoningEfforts: [],
            },
            {
              modelId: "opencode/claude-sonnet",
              isDefault: false,
              supportedReasoningEfforts: [],
            },
          ],
          isReadOnly: false,
          capabilities: {
            modelTypeLabel: "OpenCode",
            canShowModel: true,
            supportsModelSwitching: true,
            supportsReasoningEffort: false,
            supportsModes: false,
            supportsTuiResume: true,
          },
        };
      }
      return {
        models: [
          {
            modelId: "gpt-5.5",
            isDefault: true,
            supportedReasoningEfforts: [],
          },
        ],
        isReadOnly: false,
        capabilities: {
          modelTypeLabel: "OpenAI",
          canShowModel: true,
          supportsModelSwitching: true,
          supportsReasoningEffort: true,
          supportsModes: true,
          supportsTuiResume: true,
        },
      };
    });

    render(
      <I18nProvider fixedLocale="zh">
        <SessionCreateDialog
          open
          projectId={1}
          onClose={vi.fn()}
          onCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "新建独立会话" });
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "模型" }),
      ).toHaveTextContent("opencode/claude-sonnet");
    });

    await openShadcnSelect(user, within(dialog), "智能体");
    await user.click(await screen.findByRole("option", { name: /Codex Main/ }));
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "模型" }),
      ).toHaveTextContent("gpt-5.5");
    });

    await openShadcnSelect(user, within(dialog), "智能体");
    await user.click(
      await screen.findByRole("option", { name: /OpenCode TUI/ }),
    );
    await waitFor(() => {
      expect(
        within(dialog).getByRole("combobox", { name: "模型" }),
      ).toHaveTextContent("opencode/glm-5-free");
    });

    await user.click(within(dialog).getByRole("button", { name: "启动会话" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledTimes(1);
    });
    expect(startStandaloneMock.mock.calls[0]?.[0]?.agentProfileId).toBe(
      OPENCODE_TUI_PROFILE.id,
    );
    expect(startStandaloneMock.mock.calls[0]?.[0]?.model).toBeUndefined();
  });
});
