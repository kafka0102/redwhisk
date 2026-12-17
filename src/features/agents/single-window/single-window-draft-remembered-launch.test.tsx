import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearAgentSkillsCacheForTesting } from "../../../shared/agent-skills/use-agent-skills";
import { getLastUsedAgentLaunch } from "../../../shared/commands/agent-launch-preference-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  deleteAgentSession,
  listAgentProfileModels,
  saveAgentAttachment,
  sendAgentMessage,
  startStandaloneAgentSession,
} from "../agent-session-commands";
import {
  getLaunchProjectGitBranches,
  listVisibleEnabledAgentProfiles,
} from "../session-create/standalone-session-commands";
import {
  resetStandaloneCreatePreferencesForTests,
  saveStandaloneCreatePreferences,
} from "../session-create/standalone-session-preferences";
import { SingleWindowDraftView } from "./single-window-draft-view";
import {
  CODEX_JSON_PROFILE,
  DEFAULT_BRANCH_LIST,
  DEMO_PROJECT,
  EMPTY_AGENT_SKILLS_RESULT,
  OPENCODE_TUI_PROFILE,
  PENDING_SLASH_COMMANDS_RESULT,
  buildSavedAttachmentResult,
  makeModelsResult,
  resolveDefaultModelsForProfile,
} from "./single-window-draft-view-test-fixtures";

const dialogMocks = vi.hoisted(() => ({
  open: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: dialogMocks.open,
}));

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    deleteAgentSession: vi.fn(),
    listAgentProfileModels: vi.fn(),
    saveAgentAttachment: vi.fn(),
    sendAgentMessage: vi.fn(),
    startStandaloneAgentSession: vi.fn(),
  };
});

vi.mock(
  "../session-create/standalone-session-commands",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../session-create/standalone-session-commands")
      >();
    return {
      ...actual,
      listVisibleEnabledAgentProfiles: vi.fn(),
      getLaunchProjectGitBranches: vi.fn(),
    };
  },
);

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

const draftTriggerMocks = vi.hoisted(() => ({
  listAgentSkills: vi.fn(),
  refreshAgentSkills: vi.fn(),
  subscribeAgentSkillsUpdated: vi.fn(() => () => {}),
  listAgentSlashCommands: vi.fn(),
}));

vi.mock("../../../shared/agent-skills/agent-skill-commands", () => ({
  AGENT_SKILLS_UPDATED_EVENT: "agent-skills-updated",
  listAgentSkills: draftTriggerMocks.listAgentSkills,
  refreshAgentSkills: draftTriggerMocks.refreshAgentSkills,
  reconcileSavedAgentSkills: vi.fn(),
  subscribeAgentSkillsUpdated: draftTriggerMocks.subscribeAgentSkillsUpdated,
}));

vi.mock("../agent-slash-commands", () => ({
  listAgentSlashCommands: draftTriggerMocks.listAgentSlashCommands,
}));

const listProfilesMock = vi.mocked(listVisibleEnabledAgentProfiles);
const getLastUsedLaunchMock = vi.mocked(getLastUsedAgentLaunch);
const getBranchesMock = vi.mocked(getLaunchProjectGitBranches);
const listModelsMock = vi.mocked(listAgentProfileModels);
const saveAttachmentMock = vi.mocked(saveAgentAttachment);
const startStandaloneMock = vi.mocked(startStandaloneAgentSession);
const sendMessageMock = vi.mocked(sendAgentMessage);
const deleteSessionMock = vi.mocked(deleteAgentSession);

describe("SingleWindowDraftView - 记住启动偏好", () => {
  beforeEach(() => {
    resetStandaloneCreatePreferencesForTests();
    clearAgentSkillsCacheForTesting();
    draftTriggerMocks.subscribeAgentSkillsUpdated.mockReturnValue(() => {});
    draftTriggerMocks.listAgentSkills.mockReset();
    draftTriggerMocks.listAgentSkills.mockResolvedValue(
      EMPTY_AGENT_SKILLS_RESULT,
    );
    draftTriggerMocks.refreshAgentSkills.mockReset();
    draftTriggerMocks.refreshAgentSkills.mockResolvedValue({ changedCount: 0 });
    draftTriggerMocks.listAgentSlashCommands.mockReset();
    draftTriggerMocks.listAgentSlashCommands.mockResolvedValue(
      PENDING_SLASH_COMMANDS_RESULT,
    );
    getLastUsedLaunchMock.mockReset();
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: null,
      modelId: null,
    });
    listProfilesMock.mockReset();
    getBranchesMock.mockReset();
    listModelsMock.mockReset();
    saveAttachmentMock.mockReset();
    startStandaloneMock.mockReset();
    sendMessageMock.mockReset();
    deleteSessionMock.mockReset();
    dialogMocks.open.mockReset();
    dialogMocks.open.mockResolvedValue(null);

    listProfilesMock.mockResolvedValue([
      CODEX_JSON_PROFILE,
      OPENCODE_TUI_PROFILE,
    ]);
    getBranchesMock.mockResolvedValue(DEFAULT_BRANCH_LIST);
    listModelsMock.mockImplementation(async ({ agentProfileId }) =>
      resolveDefaultModelsForProfile({ agentProfileId }),
    );
    startStandaloneMock.mockResolvedValue({ sessionId: 501 });
    saveAttachmentMock.mockImplementation(async ({ sessionId, displayName }) =>
      buildSavedAttachmentResult({ sessionId, displayName }),
    );
    sendMessageMock.mockResolvedValue(undefined);
    deleteSessionMock.mockResolvedValue({ sessionId: 501 });
  });

  it("AC-6: 命中全局记住的 Agent 与模型时默认选中并在未再次点击模型时发送携带 model", async () => {
    const user = userEvent.setup();
    saveStandaloneCreatePreferences(DEMO_PROJECT.id, {
      agentProfileId: CODEX_JSON_PROFILE.id,
      workspaceMode: "current_branch",
    });
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_TUI_PROFILE.id,
      modelId: "paid-model",
    });

    render(
      <I18nProvider fixedLocale="en">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const trigger = await screen.findByRole("combobox", {
      name: "Select model",
    });
    await waitFor(() => {
      expect(trigger).toHaveTextContent("OpenCode");
      expect(trigger).toHaveTextContent("paid-model");
    });

    await user.type(
      screen.getByPlaceholderText(
        "Enter an instruction, $ for skills, / for native commands…",
      ),
      "Use remembered launch",
    );
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: DEMO_PROJECT.id,
          agentProfileId: OPENCODE_TUI_PROFILE.id,
          model: "paid-model",
          initialPrompt: "Use remembered launch",
        }),
      );
    });
  });

  it("AC-6: 记住的模型不在目录时静默回退默认模型且不显示提示，发送不携带失效模型", async () => {
    const user = userEvent.setup();
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_TUI_PROFILE.id,
      modelId: "deleted-model",
    });

    render(
      <I18nProvider fixedLocale="en">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const trigger = await screen.findByRole("combobox", {
      name: "Select model",
    });
    await waitFor(() => {
      expect(trigger).toHaveTextContent("OpenCode");
      expect(trigger).toHaveTextContent("free-model");
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await user.type(
      screen.getByPlaceholderText(
        "Enter an instruction, $ for skills, / for native commands…",
      ),
      "Fallback to default",
    );
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledTimes(1);
      expect(startStandaloneMock.mock.calls[0]?.[0]).toMatchObject({
        projectId: DEMO_PROJECT.id,
        agentProfileId: OPENCODE_TUI_PROFILE.id,
      });
      expect(startStandaloneMock.mock.calls[0]?.[0]?.model).toBeUndefined();
    });
  });

  it("AC-6: 记住的 Agent 不可用回退项目偏好且切换 Agent 后清除记住模型覆写", async () => {
    const user = userEvent.setup();
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_TUI_PROFILE.id,
      modelId: "paid-model",
    });

    const { unmount } = render(
      <I18nProvider fixedLocale="en">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const trigger = await screen.findByRole("combobox", {
      name: "Select model",
    });
    await waitFor(() => {
      expect(trigger).toHaveTextContent("OpenCode");
      expect(trigger).toHaveTextContent("paid-model");
    });

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "Codex" }));

    await waitFor(() => {
      expect(trigger).toHaveTextContent("Codex");
      expect(trigger).toHaveTextContent("gpt-5.3-codex");
    });

    await user.type(
      screen.getByPlaceholderText(
        "Enter an instruction, $ for skills, / for native commands…",
      ),
      "After switching agent",
    );
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledTimes(1);
      expect(startStandaloneMock.mock.calls[0]?.[0]?.agentProfileId).toBe(
        CODEX_JSON_PROFILE.id,
      );
      expect(startStandaloneMock.mock.calls[0]?.[0]?.model).toBeUndefined();
    });

    unmount();
    startStandaloneMock.mockReset();
    saveStandaloneCreatePreferences(DEMO_PROJECT.id, {
      agentProfileId: OPENCODE_TUI_PROFILE.id,
    });
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: 999,
      modelId: "paid-model",
    });

    render(
      <I18nProvider fixedLocale="en">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const nextTrigger = await screen.findByRole("combobox", {
      name: "Select model",
    });
    await waitFor(() => {
      expect(nextTrigger).toHaveTextContent("OpenCode");
      expect(nextTrigger).toHaveTextContent("free-model");
    });
  });

  it("AC-6: getLastUsedAgentLaunch 失败时静默降级不阻塞草稿加载", async () => {
    getLastUsedLaunchMock.mockRejectedValue(
      new Error("preference read failed"),
    );

    render(
      <I18nProvider fixedLocale="en">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const trigger = await screen.findByRole("combobox", {
      name: "Select model",
    });
    await waitFor(() => {
      expect(trigger).toHaveTextContent("Codex");
      expect(trigger).toHaveTextContent("gpt-5.3-codex");
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("AC-6: 刷新后记住模型仍在目录中保持选中且提交携带 model", async () => {
    const user = userEvent.setup();
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_TUI_PROFILE.id,
      modelId: "paid-model",
    });

    render(
      <I18nProvider fixedLocale="en">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const trigger = await screen.findByRole("combobox", {
      name: "Select model",
    });
    await waitFor(() => {
      expect(trigger).toHaveTextContent("OpenCode");
      expect(trigger).toHaveTextContent("paid-model");
    });

    listModelsMock.mockResolvedValueOnce(
      makeModelsResult([
        { modelId: "free-model", isDefault: true, costTier: "free" },
        { modelId: "paid-model", isDefault: false, costTier: "paid" },
        { modelId: "extra-model", isDefault: false, costTier: "paid" },
      ]),
    );

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "Refresh models" }));

    await waitFor(() => {
      expect(listModelsMock).toHaveBeenCalledWith({
        projectId: DEMO_PROJECT.id,
        agentProfileId: OPENCODE_TUI_PROFILE.id,
        forceRefresh: true,
      });
      expect(
        screen.getByRole("option", { name: /extra-model/ }),
      ).toBeInTheDocument();
    });
    expect(trigger).toHaveTextContent("OpenCode");
    expect(trigger).toHaveTextContent("paid-model");

    await user.keyboard("{Escape}");
    await user.type(
      screen.getByPlaceholderText(
        "Enter an instruction, $ for skills, / for native commands…",
      ),
      "Keep remembered after refresh",
    );
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: DEMO_PROJECT.id,
          agentProfileId: OPENCODE_TUI_PROFILE.id,
          model: "paid-model",
          initialPrompt: "Keep remembered after refresh",
        }),
      );
    });
  });

  it("AC-6: 刷新后记住模型已被移除时静默回退默认模型且提交不携带 model", async () => {
    const user = userEvent.setup();
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_TUI_PROFILE.id,
      modelId: "paid-model",
    });

    render(
      <I18nProvider fixedLocale="en">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const trigger = await screen.findByRole("combobox", {
      name: "Select model",
    });
    await waitFor(() => {
      expect(trigger).toHaveTextContent("OpenCode");
      expect(trigger).toHaveTextContent("paid-model");
    });

    listModelsMock.mockResolvedValueOnce(
      makeModelsResult([
        { modelId: "free-model", isDefault: true, costTier: "free" },
      ]),
    );

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "Refresh models" }));

    await waitFor(() => {
      expect(listModelsMock).toHaveBeenCalledWith({
        projectId: DEMO_PROJECT.id,
        agentProfileId: OPENCODE_TUI_PROFILE.id,
        forceRefresh: true,
      });
      expect(trigger).toHaveTextContent("OpenCode");
      expect(trigger).toHaveTextContent("free-model");
    });
    expect(trigger).not.toHaveTextContent("paid-model");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await user.keyboard("{Escape}");
    await user.type(
      screen.getByPlaceholderText(
        "Enter an instruction, $ for skills, / for native commands…",
      ),
      "Fallback after refresh removal",
    );
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledTimes(1);
      expect(startStandaloneMock.mock.calls[0]?.[0]).toMatchObject({
        projectId: DEMO_PROJECT.id,
        agentProfileId: OPENCODE_TUI_PROFILE.id,
      });
      expect(startStandaloneMock.mock.calls[0]?.[0]?.model).toBeUndefined();
    });
  });

  it("AC-6: 初始未命中记住模型时刷新目录切换为新默认模型且提交不携带 model", async () => {
    const user = userEvent.setup();

    render(
      <I18nProvider fixedLocale="en">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const trigger = await screen.findByRole("combobox", {
      name: "Select model",
    });
    await waitFor(() => {
      expect(trigger).toHaveTextContent("Codex");
      expect(trigger).toHaveTextContent("gpt-5.3-codex");
    });

    listModelsMock.mockResolvedValueOnce(
      makeModelsResult([
        { modelId: "gpt-5.3-codex", isDefault: false },
        { modelId: "gpt-5.4-codex", isDefault: true },
      ]),
    );

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "Refresh models" }));

    await waitFor(() => {
      expect(trigger).toHaveTextContent("gpt-5.4-codex");
    });

    await user.keyboard("{Escape}");
    await user.type(
      screen.getByPlaceholderText(
        "Enter an instruction, $ for skills, / for native commands…",
      ),
      "Updated default after refresh",
    );
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledTimes(1);
      expect(startStandaloneMock.mock.calls[0]?.[0]?.model).toBeUndefined();
    });
  });

  it("AC-6: 切走其他 Agent（含初始目录尚未返回前异步切走）再切回原记住 Agent 不重新套用记住模型", async () => {
    const user = userEvent.setup();
    let resolveOpenCode:
      | ((value: ReturnType<typeof makeModelsResult>) => void)
      | undefined;
    let resolveCodex:
      | ((value: ReturnType<typeof makeModelsResult>) => void)
      | undefined;

    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_TUI_PROFILE.id,
      modelId: "paid-model",
    });
    listModelsMock.mockImplementation(({ agentProfileId }) => {
      if (agentProfileId === OPENCODE_TUI_PROFILE.id) {
        return new Promise((resolve) => {
          resolveOpenCode = resolve;
        });
      }
      return new Promise((resolve) => {
        resolveCodex = resolve;
      });
    });

    render(
      <I18nProvider fixedLocale="en">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const trigger = await screen.findByRole("combobox", {
      name: "Select model",
    });
    await waitFor(() => {
      expect(trigger).toHaveTextContent("OpenCode");
    });

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "Codex" }));
    expect(trigger).toHaveTextContent("Codex");

    await user.click(screen.getByRole("button", { name: "OpenCode" }));
    expect(trigger).toHaveTextContent("OpenCode");

    await act(async () => {
      resolveOpenCode?.(
        makeModelsResult([
          { modelId: "free-model", isDefault: true, costTier: "free" },
          { modelId: "paid-model", isDefault: false, costTier: "paid" },
        ]),
      );
      resolveCodex?.(
        makeModelsResult([{ modelId: "gpt-5.3-codex", isDefault: true }]),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(trigger).toHaveTextContent("OpenCode");
      expect(trigger).toHaveTextContent("free-model");
    });
    expect(trigger).not.toHaveTextContent("paid-model");

    await user.keyboard("{Escape}");
    await user.type(
      screen.getByPlaceholderText(
        "Enter an instruction, $ for skills, / for native commands…",
      ),
      "Switched back during async load",
    );
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledTimes(1);
      expect(startStandaloneMock.mock.calls[0]?.[0]?.agentProfileId).toBe(
        OPENCODE_TUI_PROFILE.id,
      );
      expect(startStandaloneMock.mock.calls[0]?.[0]?.model).toBeUndefined();
    });
  });

  it("AC-6: 初始加载完成后切走其他 Agent（已缓存）再切回原记住 Agent 不重新套用记住模型且提交不携带 model", async () => {
    const user = userEvent.setup();
    getLastUsedLaunchMock.mockResolvedValue({
      agentProfileId: OPENCODE_TUI_PROFILE.id,
      modelId: "paid-model",
    });

    render(
      <I18nProvider fixedLocale="en">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const trigger = await screen.findByRole("combobox", {
      name: "Select model",
    });
    await waitFor(() => {
      expect(trigger).toHaveTextContent("OpenCode");
      expect(trigger).toHaveTextContent("paid-model");
    });

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "Codex" }));
    await waitFor(() => {
      expect(trigger).toHaveTextContent("Codex");
      expect(trigger).toHaveTextContent("gpt-5.3-codex");
    });

    await user.click(screen.getByRole("button", { name: "OpenCode" }));
    await waitFor(() => {
      expect(trigger).toHaveTextContent("OpenCode");
      expect(trigger).toHaveTextContent("free-model");
    });
    expect(trigger).not.toHaveTextContent("paid-model");

    await user.keyboard("{Escape}");
    await user.type(
      screen.getByPlaceholderText(
        "Enter an instruction, $ for skills, / for native commands…",
      ),
      "Post-load switch back",
    );
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledTimes(1);
      expect(startStandaloneMock.mock.calls[0]?.[0]?.agentProfileId).toBe(
        OPENCODE_TUI_PROFILE.id,
      );
      expect(startStandaloneMock.mock.calls[0]?.[0]?.model).toBeUndefined();
    });
  });

  it("AC-6: 切换 project.id 时同步重置已选 Agent、浏览定位与记住模型命中状态", async () => {
    const user = userEvent.setup();
    getLastUsedLaunchMock.mockResolvedValueOnce({
      agentProfileId: OPENCODE_TUI_PROFILE.id,
      modelId: "paid-model",
    });

    const { rerender } = render(
      <I18nProvider fixedLocale="en">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const trigger = await screen.findByRole("combobox", {
      name: "Select model",
    });
    await waitFor(() => {
      expect(trigger).toHaveTextContent("OpenCode");
      expect(trigger).toHaveTextContent("paid-model");
    });

    let resolveProject43Launch:
      | ((value: {
          agentProfileId: number | null;
          modelId: string | null;
        }) => void)
      | undefined;
    getLastUsedLaunchMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveProject43Launch = resolve;
        }),
    );

    rerender(
      <I18nProvider fixedLocale="en">
        <SingleWindowDraftView
          project={{ ...DEMO_PROJECT, id: 43, name: "Project 43" }}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(trigger).not.toHaveTextContent("OpenCode");
    expect(trigger).not.toHaveTextContent("paid-model");

    await act(async () => {
      resolveProject43Launch?.({ agentProfileId: null, modelId: null });
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(trigger).toHaveTextContent("Codex");
      expect(trigger).toHaveTextContent("gpt-5.3-codex");
    });

    await user.type(
      screen.getByPlaceholderText(
        "Enter an instruction, $ for skills, / for native commands…",
      ),
      "Project 43 fresh draft",
    );
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledTimes(1);
      expect(startStandaloneMock.mock.calls[0]?.[0]).toMatchObject({
        projectId: 43,
        agentProfileId: CODEX_JSON_PROFILE.id,
      });
      expect(startStandaloneMock.mock.calls[0]?.[0]?.model).toBeUndefined();
    });
  });
});
