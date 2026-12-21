import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearAgentSkillsCacheForTesting } from "../../../shared/agent-skills/use-agent-skills";
import { getLastUsedAgentLaunch } from "../../../shared/commands/agent-launch-preference-commands";
import { I18nProvider, useI18n } from "../../../shared/i18n/i18n";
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
  type LaunchAgentProfile,
} from "../session-create/standalone-session-commands";
import { resetStandaloneCreatePreferencesForTests } from "../session-create/standalone-session-preferences";
import {
  SingleWindowDraftView,
  type SingleWindowDraftProject,
} from "./single-window-draft-view";
import {
  CODEX_JSON_PROFILE,
  DEFAULT_BRANCH_LIST,
  DEMO_PROJECT,
  EMPTY_AGENT_SKILLS_RESULT,
  OPENCODE_TUI_PROFILE,
  PENDING_SLASH_COMMANDS_RESULT,
  buildSavedAttachmentResult,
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

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const OTHER_PROJECT: SingleWindowDraftProject = {
  id: 99,
  name: "OtherProject",
  path: "/tmp/other-project",
};

function LocaleToggleButton() {
  const { setLocale } = useI18n();
  return (
    <button
      type="button"
      onClick={() => {
        setLocale("en");
      }}
    >
      switch-locale
    </button>
  );
}

function renderDraftView(props: {
  project?: SingleWindowDraftProject;
  isVisible?: boolean;
  initialProfiles?: LaunchAgentProfile[];
  withLocaleToggle?: boolean;
}) {
  const { project = DEMO_PROJECT, withLocaleToggle = false, ...rest } = props;
  return (
    <I18nProvider initialLocale="zh">
      {withLocaleToggle ? <LocaleToggleButton /> : null}
      <SingleWindowDraftView
        project={project}
        onSessionCreated={vi.fn()}
        {...rest}
      />
    </I18nProvider>
  );
}

describe("SingleWindowDraftView keep-alive", () => {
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

  it("A4: 省略 isVisible 时默认为 true，经过 false 再省略仍可触发空配置重拉", async () => {
    listProfilesMock.mockResolvedValueOnce([]);
    const view = render(renderDraftView({}));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "当前没有已启用的智能体配置",
    );
    expect(getBranchesMock).toHaveBeenCalledWith(DEMO_PROJECT.id);
    expect(listProfilesMock).toHaveBeenCalledTimes(1);

    listProfilesMock.mockResolvedValueOnce([OPENCODE_TUI_PROFILE]);
    view.rerender(renderDraftView({ isVisible: false }));
    view.rerender(renderDraftView({}));

    await waitFor(() => {
      expect(listProfilesMock).toHaveBeenCalledTimes(2);
      expect(
        screen.getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("OpenCode");
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("A5: 已有可用 profile 时 isVisible 切换 true -> false -> true 保留 draftText、附件、workspaceMode 且不重复调用 listVisibleEnabledAgentProfiles", async () => {
    const user = userEvent.setup();
    const view = render(renderDraftView({ isVisible: true }));

    await screen.findByRole("combobox", { name: "基分支" });
    expect(listProfilesMock).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "当前分支 (main)" }));
    const input = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(input, "切走后必须保留的草稿");

    dialogMocks.open.mockResolvedValueOnce("/tmp/spec-note.txt");
    await user.click(screen.getByRole("button", { name: "添加附件" }));
    expect(await screen.findByText("spec-note.txt")).toBeInTheDocument();

    view.rerender(renderDraftView({ isVisible: false }));
    view.rerender(renderDraftView({ isVisible: true }));

    expect(input).toHaveValue("切走后必须保留的草稿");
    expect(screen.getByText("spec-note.txt")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "当前分支 (main)" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(listProfilesMock).toHaveBeenCalledTimes(1);
  });

  it("A6: 初始 profiles 为空时 isVisible 从 false -> true 重拉成功恢复可用 Agent、清 loadError 并保留 draftText", async () => {
    const user = userEvent.setup();
    listProfilesMock.mockResolvedValueOnce([]);
    const view = render(renderDraftView({ isVisible: true }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "当前没有已启用的智能体配置",
    );
    const input = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(input, "空配置期间写下的草稿");
    expect(listProfilesMock).toHaveBeenCalledTimes(1);
    expect(getLastUsedLaunchMock).toHaveBeenCalledTimes(1);

    listProfilesMock.mockResolvedValueOnce([OPENCODE_TUI_PROFILE]);
    getLastUsedLaunchMock.mockResolvedValueOnce({
      agentProfileId: OPENCODE_TUI_PROFILE.id,
      modelId: "free-model",
    });

    view.rerender(renderDraftView({ isVisible: false }));
    view.rerender(renderDraftView({ isVisible: true }));

    await waitFor(() => {
      expect(listProfilesMock).toHaveBeenCalledTimes(2);
      expect(getLastUsedLaunchMock).toHaveBeenCalledTimes(2);
      expect(
        screen.getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("OpenCode");
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(input).toHaveValue("空配置期间写下的草稿");
  });

  it("A6: 初始 profiles 为空时 isVisible 从 false -> true 重拉失败展示 loadError 并保留 draftText", async () => {
    const user = userEvent.setup();
    listProfilesMock.mockResolvedValueOnce([]);
    const view = render(renderDraftView({ isVisible: true }));

    await screen.findByRole("alert");
    const input = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(input, "重拉失败后仍保留");

    listProfilesMock.mockRejectedValueOnce(new Error("重新加载智能体失败"));
    view.rerender(renderDraftView({ isVisible: false }));
    view.rerender(renderDraftView({ isVisible: true }));

    await waitFor(() => {
      expect(listProfilesMock).toHaveBeenCalledTimes(2);
      expect(screen.getByRole("alert")).toHaveTextContent("重新加载智能体失败");
    });
    expect(input).toHaveValue("重拉失败后仍保留");
  });

  it("A6: 传入 initialProfiles 时即使为空数组，isVisible 从 false -> true 也不触发重拉", async () => {
    const view = render(
      renderDraftView({ isVisible: true, initialProfiles: [] }),
    );

    await screen.findByRole("alert");
    view.rerender(renderDraftView({ isVisible: false, initialProfiles: [] }));
    view.rerender(renderDraftView({ isVisible: true, initialProfiles: [] }));

    await act(async () => {
      await Promise.resolve();
    });
    expect(listProfilesMock).not.toHaveBeenCalled();
  });

  it("A6: 初始 profiles 加载期间 isVisible 切换 true -> false -> true 不重复触发重拉", async () => {
    const initialLoad = createDeferred<LaunchAgentProfile[]>();
    listProfilesMock.mockImplementationOnce(() => initialLoad.promise);

    const view = render(renderDraftView({ isVisible: true }));
    expect(listProfilesMock).toHaveBeenCalledTimes(1);

    view.rerender(renderDraftView({ isVisible: false }));
    view.rerender(renderDraftView({ isVisible: true }));

    await act(async () => {
      await Promise.resolve();
    });
    expect(listProfilesMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      initialLoad.resolve([CODEX_JSON_PROFILE]);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("Codex");
    });
  });

  it("A6: 初始 profiles 为空时 isVisible 从 false -> true 且 getLastUsedAgentLaunch 失败仍恢复可用 Agent 并保留 draftText", async () => {
    const user = userEvent.setup();
    listProfilesMock.mockResolvedValueOnce([]);
    const view = render(renderDraftView({ isVisible: true }));

    await screen.findByRole("alert");
    const input = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(input, "偏好失败仍恢复");

    listProfilesMock.mockResolvedValueOnce([OPENCODE_TUI_PROFILE]);
    getLastUsedLaunchMock.mockRejectedValueOnce(new Error("prefs read failed"));

    view.rerender(renderDraftView({ isVisible: false }));
    view.rerender(renderDraftView({ isVisible: true }));

    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("OpenCode");
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(input).toHaveValue("偏好失败仍恢复");
  });

  it("A6: 重拉期间卸载或切回 false 时取消，不触发晚到状态更新", async () => {
    // 场景 1：重拉期间切回 isVisible=false
    listProfilesMock.mockResolvedValueOnce([]);
    const view = render(renderDraftView({ isVisible: true }));
    await screen.findByRole("alert");

    const firstRetry = createDeferred<LaunchAgentProfile[]>();
    listProfilesMock.mockImplementationOnce(() => firstRetry.promise);

    view.rerender(renderDraftView({ isVisible: false }));
    view.rerender(renderDraftView({ isVisible: true }));

    await waitFor(() => {
      expect(listProfilesMock).toHaveBeenCalledTimes(2);
    });
    view.rerender(renderDraftView({ isVisible: false }));

    await act(async () => {
      firstRetry.resolve([CODEX_JSON_PROFILE]);
      await Promise.resolve();
    });

    expect(screen.getByRole("combobox", { name: "选择模型" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "当前没有已启用的智能体配置",
    );

    // 场景 2：重拉期间卸载
    const secondRetry = createDeferred<LaunchAgentProfile[]>();
    listProfilesMock.mockImplementationOnce(() => secondRetry.promise);

    view.rerender(renderDraftView({ isVisible: true }));
    await waitFor(() => {
      expect(listProfilesMock).toHaveBeenCalledTimes(3);
    });
    view.unmount();

    await act(async () => {
      secondRetry.resolve([CODEX_JSON_PROFILE]);
      await Promise.resolve();
    });

    expect(view.container).toBeEmptyDOMElement();
  });

  it("A6: 重拉 pending 期间切换 locale 使 t 变化，结算后加载态不卡死且忽略旧重拉结果", async () => {
    const user = userEvent.setup();
    listProfilesMock.mockResolvedValueOnce([]);
    const view = render(
      renderDraftView({ isVisible: true, withLocaleToggle: true }),
    );
    await screen.findByRole("alert");
    const input = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(input, "切换语言时保留");

    const pendingReload = createDeferred<LaunchAgentProfile[]>();
    listProfilesMock.mockImplementationOnce(() => pendingReload.promise);

    view.rerender(
      renderDraftView({ isVisible: false, withLocaleToggle: true }),
    );
    view.rerender(renderDraftView({ isVisible: true, withLocaleToggle: true }));

    await waitFor(() => {
      expect(listProfilesMock).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByRole("combobox", { name: "选择模型" })).toBeDisabled();

    const localeLoad = createDeferred<LaunchAgentProfile[]>();
    listProfilesMock.mockImplementationOnce(() => localeLoad.promise);

    await user.click(screen.getByRole("button", { name: "switch-locale" }));
    await waitFor(() => {
      expect(listProfilesMock).toHaveBeenCalledTimes(3);
    });

    await act(async () => {
      pendingReload.resolve([CODEX_JSON_PROFILE]);
      await Promise.resolve();
    });
    expect(
      screen.getByRole("combobox", { name: "Select model" }),
    ).toBeDisabled();

    await act(async () => {
      localeLoad.resolve([OPENCODE_TUI_PROFILE]);
      await Promise.resolve();
    });

    await waitFor(() => {
      const combobox = screen.getByRole("combobox", { name: "Select model" });
      expect(combobox).toBeEnabled();
      expect(combobox).toHaveTextContent("OpenCode");
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
    expect(input).toHaveValue("切换语言时保留");
  });

  it("A6: 重拉 pending 期间切换 project.id，再切至 isVisible=false 不得提前结束新项目初始加载态", async () => {
    listProfilesMock.mockResolvedValueOnce([]);
    const view = render(
      renderDraftView({ project: DEMO_PROJECT, isVisible: true }),
    );
    await screen.findByRole("alert");

    const projectAReload = createDeferred<LaunchAgentProfile[]>();
    listProfilesMock.mockImplementationOnce(() => projectAReload.promise);

    view.rerender(renderDraftView({ project: DEMO_PROJECT, isVisible: false }));
    view.rerender(renderDraftView({ project: DEMO_PROJECT, isVisible: true }));

    await waitFor(() => {
      expect(listProfilesMock).toHaveBeenNthCalledWith(2, DEMO_PROJECT.id);
    });

    const projectBLoad = createDeferred<LaunchAgentProfile[]>();
    listProfilesMock.mockImplementationOnce(() => projectBLoad.promise);

    view.rerender(renderDraftView({ project: OTHER_PROJECT, isVisible: true }));
    await waitFor(() => {
      expect(screen.getByText(OTHER_PROJECT.name)).toBeInTheDocument();
      expect(listProfilesMock).toHaveBeenNthCalledWith(3, OTHER_PROJECT.id);
    });

    view.rerender(
      renderDraftView({ project: OTHER_PROJECT, isVisible: false }),
    );

    expect(screen.getByRole("combobox", { name: "选择模型" })).toBeDisabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await act(async () => {
      projectAReload.resolve([CODEX_JSON_PROFILE]);
      await Promise.resolve();
    });
    expect(screen.getByRole("combobox", { name: "选择模型" })).toBeDisabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await act(async () => {
      projectBLoad.resolve([]);
      await Promise.resolve();
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "当前没有已启用的智能体配置",
    );
  });

  it("A6: 空配置且 isVisible 始终为 true 时切换 locale 触发依赖变化，重拉逻辑不得重复请求", async () => {
    const user = userEvent.setup();
    listProfilesMock.mockResolvedValue([]);
    render(renderDraftView({ isVisible: true, withLocaleToggle: true }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "当前没有已启用的智能体配置",
    );
    expect(listProfilesMock).toHaveBeenCalledTimes(1);
    expect(getLastUsedLaunchMock).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "switch-locale" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "No enabled agent profile is available.",
      );
    });
    expect(listProfilesMock).toHaveBeenCalledTimes(2);
    expect(getLastUsedLaunchMock).toHaveBeenCalledTimes(2);
  });
});
