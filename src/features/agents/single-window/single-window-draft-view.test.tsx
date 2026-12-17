import { listen } from "@tauri-apps/api/event";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getLastUsedAgentLaunch } from "../../../shared/commands/agent-launch-preference-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { selectShadcnOption } from "../../../test/select-helpers";
import { isTauriDragRegionTarget } from "../../../test/tauri-drag-region";
import {
  STANDALONE_SESSION_START_PROGRESS_EVENT,
  deleteAgentSession,
  listAgentProfileModels,
  saveAgentAttachment,
  sendAgentMessage,
  startStandaloneAgentSession,
  type StandaloneSessionStartProgressEvent,
} from "../agent-session-commands";
import {
  getLaunchProjectGitBranches,
  listVisibleEnabledAgentProfiles,
  type LaunchAgentProfile,
} from "../session-create/standalone-session-commands";
import {
  getStandaloneCreatePreferences,
  resetStandaloneCreatePreferencesForTests,
  saveStandaloneCreatePreferences,
} from "../session-create/standalone-session-preferences";
import { clearAgentSkillsCacheForTesting } from "../../../shared/agent-skills/use-agent-skills";
import type { AgentSkillRecord } from "../../../shared/agent-skills/agent-skill-commands";
import type { AgentSlashCommand } from "../agent-slash-commands";
import {
  SingleWindowDraftView,
  type SingleWindowDraftProject,
} from "./single-window-draft-view";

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

const listProfilesMock = vi.mocked(listVisibleEnabledAgentProfiles);
const getLastUsedLaunchMock = vi.mocked(getLastUsedAgentLaunch);
const getBranchesMock = vi.mocked(getLaunchProjectGitBranches);
const listModelsMock = vi.mocked(listAgentProfileModels);
const saveAttachmentMock = vi.mocked(saveAgentAttachment);
const startStandaloneMock = vi.mocked(startStandaloneAgentSession);
const sendMessageMock = vi.mocked(sendAgentMessage);
const deleteSessionMock = vi.mocked(deleteAgentSession);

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

const DEMO_PROJECT: SingleWindowDraftProject = {
  id: 42,
  name: "RedWhisk",
  path: "/tmp/redwhisk",
  worktreeSetupCommand: "pnpm install",
};

const CODEX_JSON_PROFILE: LaunchAgentProfile = {
  id: 101,
  name: "Codex",
  agentType: "codex",
  scope: "global",
  projectId: null,
  displayMode: "json",
  enabled: true,
  displayOrder: 0,
};

const OPENCODE_TUI_PROFILE: LaunchAgentProfile = {
  id: 102,
  name: "OpenCode",
  agentType: "opencode",
  scope: "project",
  projectId: 42,
  displayMode: "tui",
  enabled: true,
  displayOrder: 1,
};

function makeModelsResult(
  models: Array<{
    modelId: string;
    wireModel?: string;
    isDefault?: boolean;
    costTier?: "free" | "paid";
  }>,
) {
  return {
    models: models.map((item) => ({
      modelId: item.modelId,
      ...(item.wireModel !== undefined ? { wireModel: item.wireModel } : {}),
      isDefault: item.isDefault ?? false,
      costTier: item.costTier,
      supportedReasoningEfforts: [],
    })),
    isReadOnly: false,
    capabilities: {
      modelTypeLabel: "Model",
      canShowModel: true,
      supportsModelSwitching: true,
      supportsReasoningEffort: true,
      supportsModes: true,
      supportsTuiResume: true,
    },
  };
}

describe("SingleWindowDraftView", () => {
  beforeEach(() => {
    resetStandaloneCreatePreferencesForTests();
    clearAgentSkillsCacheForTesting();
    draftTriggerMocks.subscribeAgentSkillsUpdated.mockReturnValue(() => {});
    draftTriggerMocks.listAgentSkills.mockReset();
    draftTriggerMocks.listAgentSkills.mockResolvedValue({
      skills: [],
      globalStatus: "ready",
      projectStatus: "ready",
      lastError: null,
    });
    draftTriggerMocks.refreshAgentSkills.mockReset();
    draftTriggerMocks.refreshAgentSkills.mockResolvedValue({ changedCount: 0 });
    draftTriggerMocks.listAgentSlashCommands.mockReset();
    draftTriggerMocks.listAgentSlashCommands.mockResolvedValue({
      commands: [],
      availability: "pending_connection",
    });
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
    getBranchesMock.mockResolvedValue({
      currentBranch: "main",
      localBranches: ["main", "develop"],
    });
    listModelsMock.mockImplementation(async ({ agentProfileId }) => {
      if (agentProfileId === OPENCODE_TUI_PROFILE.id) {
        return makeModelsResult([
          { modelId: "free-model", isDefault: true, costTier: "free" },
          { modelId: "paid-model", isDefault: false, costTier: "paid" },
        ]);
      }
      return makeModelsResult([
        { modelId: "gpt-5.3-codex", isDefault: true },
        { modelId: "gpt-5.2-codex", isDefault: false },
      ]);
    });
    startStandaloneMock.mockResolvedValue({ sessionId: 501 });
    saveAttachmentMock.mockImplementation(
      async ({ sessionId, displayName }) => ({
        path: `/data/agent-attachments/${sessionId}/${displayName}`,
        displayName,
        kind: displayName.endsWith(".png") ? "image" : "generic",
      }),
    );
    sendMessageMock.mockResolvedValue(undefined);
    deleteSessionMock.mockResolvedValue({ sessionId: 501 });
  });

  it("挂载与切换配置时不调用 startStandaloneAgentSession，且不渲染右侧抽屉", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(await screen.findByText("RedWhisk")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Worktree" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(
      screen.getByRole("button", { name: "当前分支 (main)" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.getByRole("combobox", { name: "基分支" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "打开会话侧边栏" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "当前分支 (main)" }));
    expect(
      screen.queryByRole("combobox", { name: "基分支" }),
    ).not.toBeInTheDocument();
    expect(startStandaloneMock).not.toHaveBeenCalled();
  });

  it("JSON 路径发送首条消息调用 startStandaloneAgentSession + sendAgentMessage，保存偏好并触发 onSessionCreated", async () => {
    const user = userEvent.setup();
    const onSessionCreated = vi.fn();

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={onSessionCreated}
        />
      </I18nProvider>,
    );

    await screen.findByRole("combobox", { name: "基分支" });
    await selectShadcnOption(user, screen, "基分支", "develop");

    const input = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(input, "  修复登录接口超时  ");
    await user.click(screen.getByRole("button", { name: "发送" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledWith({
        projectId: 42,
        agentProfileId: 101,
        workspaceMode: "worktree",
        targetBranch: "develop",
        worktreeSetupCommand: "pnpm install",
        requestId: expect.any(String),
      });
    });
    expect(sendMessageMock).toHaveBeenCalledWith({
      projectId: 42,
      sessionId: 501,
      message: "修复登录接口超时",
    });
    expect(getStandaloneCreatePreferences(42)).toEqual({
      agentProfileId: 101,
      workspaceMode: "worktree",
    });
    expect(onSessionCreated).toHaveBeenCalledWith(501, 42);
  });

  it("Draft 态通过 AgentModelPicker 跨 Agent 选 TUI + 刷新 + 自定义模型，发送时带 initialPrompt 且不调用 sendAgentMessage", async () => {
    const user = userEvent.setup();
    const onSessionCreated = vi.fn();

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={onSessionCreated}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("gpt-5.3-codex");
    });

    await user.click(screen.getByRole("button", { name: "当前分支 (main)" }));

    // 打开双栏 AgentModelPicker 并切换到 OpenCode
    await user.click(screen.getByRole("combobox", { name: "选择模型" }));
    await user.click(screen.getByRole("button", { name: "OpenCode" }));

    await waitFor(() => {
      expect(listModelsMock).toHaveBeenCalledWith({
        projectId: 42,
        agentProfileId: 102,
      });
    });

    // 筛选免费模型
    await user.click(screen.getByRole("button", { name: "免费" }));
    expect(
      screen.getByRole("option", { name: /free-model/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: /paid-model/ }),
    ).not.toBeInTheDocument();

    // 手动刷新触发 forceRefresh: true
    await user.click(screen.getByRole("button", { name: "刷新模型" }));
    await waitFor(() => {
      expect(listModelsMock).toHaveBeenCalledWith({
        projectId: 42,
        agentProfileId: 102,
        forceRefresh: true,
      });
    });

    // 输入自定义模型 ID 并选中
    const searchbox = screen.getByRole("searchbox", { name: "搜索模型" });
    await user.type(searchbox, "custom-tui-1");
    await user.click(screen.getByRole("option", { name: /custom-tui-1/ }));

    expect(
      screen.getByRole("combobox", { name: "选择模型" }),
    ).toHaveTextContent("OpenCode");
    expect(
      screen.getByRole("combobox", { name: "选择模型" }),
    ).toHaveTextContent("custom-tui-1");

    const input = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(input, "优化构建缓存");
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledWith({
        projectId: 42,
        agentProfileId: 102,
        workspaceMode: "current_branch",
        model: "custom-tui-1",
        initialPrompt: "优化构建缓存",
        requestId: expect.any(String),
      });
    });
    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(onSessionCreated).toHaveBeenCalledWith(501, 42);
  });

  it("空白输入禁用发送，Shift+Enter 与 IME 合成回车不触发提交", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    await screen.findByText("RedWhisk");
    const sendButton = screen.getByRole("button", { name: "发送" });
    const input = screen.getByRole("textbox", { name: "消息输入" });

    expect(sendButton).toBeDisabled();
    await user.type(input, "   ");
    expect(sendButton).toBeDisabled();

    await user.clear(input);
    await user.type(input, "第一行");
    expect(sendButton).toBeEnabled();

    // Shift+Enter 换行不提交
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(startStandaloneMock).not.toHaveBeenCalled();

    // IME isComposing / keyCode 229 / key="Process" 不提交
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    fireEvent.keyDown(input, { key: "Process" });
    expect(startStandaloneMock).not.toHaveBeenCalled();
  });

  it("startStandaloneAgentSession 失败时保留输入文本与 Draft 态并展示错误", async () => {
    const user = userEvent.setup();
    const onSessionCreated = vi.fn();
    startStandaloneMock.mockRejectedValueOnce(new Error("启动 worktree 失败"));

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={onSessionCreated}
        />
      </I18nProvider>,
    );

    await screen.findByText("RedWhisk");
    const input = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(input, "帮我重构鉴权模块");
    await user.click(screen.getByRole("button", { name: "发送" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "启动 worktree 失败",
    );
    expect(input).toHaveValue("帮我重构鉴权模块");
    expect(onSessionCreated).not.toHaveBeenCalled();
  });

  it("JSON 路径建会成功但 sendAgentMessage 失败时清理孤儿会话、保留输入并展示原错误", async () => {
    const user = userEvent.setup();
    const onSessionCreated = vi.fn();
    startStandaloneMock.mockResolvedValueOnce({ sessionId: 777 });
    sendMessageMock.mockRejectedValueOnce(new Error("首条消息发送超时"));
    deleteSessionMock.mockRejectedValueOnce(
      new Error("清理失败不应覆盖原错误"),
    );

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={onSessionCreated}
        />
      </I18nProvider>,
    );

    await screen.findByText("RedWhisk");
    const input = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(input, "保留这段提示词");
    await user.click(screen.getByRole("button", { name: "发送" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "首条消息发送超时",
    );
    expect(deleteSessionMock).toHaveBeenCalledWith({
      projectId: 42,
      sessionId: 777,
      deleteWorktree: true,
    });
    expect(input).toHaveValue("保留这段提示词");
    expect(onSessionCreated).not.toHaveBeenCalled();
  });

  it("项目无已启用 Agent Profile 时提示错误、禁用发送并支持前往设置", async () => {
    const user = userEvent.setup();
    const onOpenSettings = vi.fn();
    listProfilesMock.mockResolvedValueOnce([]);

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={vi.fn()}
          onOpenSettings={onOpenSettings}
        />
      </I18nProvider>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "当前没有已启用的智能体配置",
    );
    const input = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(input, "尝试发送");
    expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "选择模型" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "前往设置" }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(startStandaloneMock).not.toHaveBeenCalled();
  });

  it("传入 initialProfiles 时直接使用传入列表且不调用 listVisibleEnabledAgentProfiles", async () => {
    const user = userEvent.setup();
    const onSessionCreated = vi.fn();

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          initialProfiles={[OPENCODE_TUI_PROFILE]}
          onSessionCreated={onSessionCreated}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("free-model");
    });

    expect(listProfilesMock).not.toHaveBeenCalled();
    expect(
      screen.getByRole("combobox", { name: "选择模型" }),
    ).toHaveTextContent("OpenCode");
    expect(
      screen.getByRole("combobox", { name: "选择模型" }),
    ).not.toHaveTextContent("Codex");

    const input = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(input, "使用预设配置启动");
    await user.click(screen.getByRole("button", { name: "发送" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 42,
          agentProfileId: OPENCODE_TUI_PROFILE.id,
          initialPrompt: "使用预设配置启动",
        }),
      );
    });
    expect(onSessionCreated).toHaveBeenCalledWith(501, 42);
  });

  it("Draft 顶栏 .single-window-draft__topbar 具备 data-tauri-drag-region='deep' 且交互控件组阻断拖拽", async () => {
    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          initialProfiles={[OPENCODE_TUI_PROFILE]}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const topbar = container.querySelector(".single-window-draft__topbar")!;
    expect(topbar).not.toBeNull();
    expect(topbar).toHaveAttribute("data-tauri-drag-region", "deep");
    expect(isTauriDragRegionTarget(topbar)).toBe(true);
    expect(
      isTauriDragRegionTarget(
        container.querySelector(".single-window-draft__project-name")!,
      ),
    ).toBe(true);

    const segmented = container.querySelector(
      ".single-window-draft__segmented",
    )!;
    expect(segmented).toHaveAttribute("data-tauri-drag-region", "false");
    expect(isTauriDragRegionTarget(segmented)).toBe(false);
    expect(
      isTauriDragRegionTarget(
        segmented.querySelector(".single-window-draft__seg-btn")!,
      ),
    ).toBe(false);

    const branchTrigger = await screen.findByRole("combobox", {
      name: "基分支",
    });
    expect(branchTrigger).toHaveAttribute("data-tauri-drag-region", "false");
    expect(isTauriDragRegionTarget(branchTrigger)).toBe(false);
  });

  it("提交期间不再展示静态灰字，改为渲染阻塞式 StepProgressDialog", async () => {
    const user = userEvent.setup();
    let resolveSubmit: ((value: { sessionId: number }) => void) | undefined;
    startStandaloneMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSubmit = resolve;
        }),
    );

    const { unmount } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    await screen.findByRole("combobox", { name: "基分支" });
    await user.type(screen.getByRole("textbox", { name: "消息输入" }), "测试");
    await user.click(screen.getByRole("button", { name: "发送" }));

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(
      screen.queryByText("正在创建 Worktree 并执行初始化命令，可能需要几十秒…"),
    ).not.toBeInTheDocument();
    const dialog1 = await screen.findByRole("dialog");
    expect(dialog1).toHaveTextContent("正在创建智能体会话…");
    expect(dialog1).toHaveTextContent("1 / 4");
    await act(async () => {
      resolveSubmit?.({ sessionId: 1 });
      await Promise.resolve();
    });
    unmount();

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );
    await screen.findByRole("combobox", { name: "基分支" });
    await user.click(screen.getByRole("button", { name: "当前分支 (main)" }));
    await user.type(screen.getByRole("textbox", { name: "消息输入" }), "测试3");
    await user.click(screen.getByRole("button", { name: "发送" }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    const dialog2 = await screen.findByRole("dialog");
    expect(dialog2).toHaveTextContent("正在创建智能体会话…");
    expect(dialog2).toHaveTextContent("1 / 2");
    await act(async () => {
      resolveSubmit?.({ sessionId: 3 });
      await Promise.resolve();
    });
  });

  it("提交尚未结束时切换页面导致卸载，失败后调用 onSubmitError；保持挂载时仅内联提示且不调 onSubmitError", async () => {
    const user = userEvent.setup();
    const onSubmitError = vi.fn();
    let rejectSubmit: ((reason?: unknown) => void) | undefined;
    startStandaloneMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectSubmit = reject;
        }),
    );

    const mounted = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={vi.fn()}
          onSubmitError={onSubmitError}
        />
      </I18nProvider>,
    );

    await screen.findByText("RedWhisk");
    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "切页后失败",
    );
    await user.click(screen.getByRole("button", { name: "发送" }));

    mounted.unmount();
    rejectSubmit?.(new Error("command not found: agy"));

    await waitFor(() => {
      expect(onSubmitError).toHaveBeenCalledWith("command not found: agy");
    });

    // 隔离反例 1：未传 onSubmitError 且卸载后失败不抛未处理异常
    startStandaloneMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectSubmit = reject;
        }),
    );
    const noCallback = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );
    await screen.findByText("RedWhisk");
    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "无回调卸载",
    );
    await user.click(screen.getByRole("button", { name: "发送" }));
    noCallback.unmount();
    rejectSubmit?.(new Error("无回调失败"));
    await Promise.resolve();

    // 隔离反例 2：未卸载时失败只显示内联 alert，不重复调 onSubmitError
    const onSubmitErrorWhileMounted = vi.fn();
    startStandaloneMock.mockRejectedValueOnce(new Error("仍在页面内失败"));
    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={vi.fn()}
          onSubmitError={onSubmitErrorWhileMounted}
        />
      </I18nProvider>,
    );
    await screen.findByText("RedWhisk");
    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "保留挂载",
    );
    await user.click(screen.getByRole("button", { name: "发送" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "仍在页面内失败",
    );
    expect(onSubmitErrorWhileMounted).not.toHaveBeenCalled();
  });

  it("AC-1: 草稿左栏切换 Agent 时保持弹窗打开，立即切换选中 Agent 并自动选中默认模型（含已缓存同步与 isModelTouched 重置）", async () => {
    const user = userEvent.setup();
    let resolveOpenCodeModels:
      | ((value: ReturnType<typeof makeModelsResult>) => void)
      | undefined;

    listModelsMock.mockImplementation(({ agentProfileId }) => {
      if (agentProfileId === OPENCODE_TUI_PROFILE.id) {
        return new Promise((resolve) => {
          resolveOpenCodeModels = resolve;
        });
      }
      return Promise.resolve(
        makeModelsResult([
          { modelId: "gpt-5.3-codex", isDefault: true },
          { modelId: "gpt-5.2-codex", isDefault: false },
        ]),
      );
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
      expect(trigger).toHaveTextContent("Codex");
      expect(trigger).toHaveTextContent("gpt-5.3-codex");
    });

    await user.click(trigger);
    const openCodeBtn = screen.getByRole("button", { name: "OpenCode" });
    await user.click(openCodeBtn);

    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("group", { name: "Agents" })).toBeInTheDocument();
    expect(trigger).toHaveTextContent("OpenCode");
    expect(trigger).not.toHaveTextContent("gpt-5.3-codex");
    expect(openCodeBtn).toHaveAttribute("aria-current", "true");
    expect(
      openCodeBtn.querySelector(".agent-model-picker__active-dot"),
    ).not.toBeNull();

    resolveOpenCodeModels?.(
      makeModelsResult([
        { modelId: "free-model", isDefault: true, costTier: "free" },
        { modelId: "paid-model", isDefault: false, costTier: "paid" },
      ]),
    );

    await waitFor(() => {
      expect(trigger).toHaveTextContent("free-model");
    });
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("option", { name: /free-model/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    const callCountAfterOpenCodeLoad = listModelsMock.mock.calls.length;

    // 切回已缓存的 Codex：应同步立即选中 Codex 及其默认模型，且不重新请求模型目录
    await user.click(screen.getByRole("button", { name: "Codex" }));
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(trigger).toHaveTextContent("Codex");
    expect(trigger).toHaveTextContent("gpt-5.3-codex");
    expect(listModelsMock.mock.calls.length).toBe(callCountAfterOpenCodeLoad);

    // 手动选中非默认模型关闭弹窗后，重开再切回已缓存的 OpenCode，应重置 isModelTouched 并自动选 free-model
    await user.click(screen.getByRole("option", { name: /gpt-5\.2-codex/ }));
    expect(trigger).toHaveTextContent("gpt-5.2-codex");

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "OpenCode" }));
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(trigger).toHaveTextContent("OpenCode");
    expect(trigger).toHaveTextContent("free-model");
  });

  it("AC-1 隔离反例: 异步加载 OpenCode 模型期间切回 Codex 并点选模型，过期请求返回不得覆盖当前选中", async () => {
    const user = userEvent.setup();
    let resolveStaleOpenCode:
      | ((value: ReturnType<typeof makeModelsResult>) => void)
      | undefined;

    listModelsMock.mockImplementation(({ agentProfileId }) => {
      if (agentProfileId === OPENCODE_TUI_PROFILE.id) {
        return new Promise((resolve) => {
          resolveStaleOpenCode = resolve;
        });
      }
      return Promise.resolve(
        makeModelsResult([
          { modelId: "gpt-5.3-codex", isDefault: true },
          { modelId: "gpt-5.2-codex", isDefault: false },
        ]),
      );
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
      expect(trigger).toHaveTextContent("Codex");
      expect(trigger).toHaveTextContent("gpt-5.3-codex");
    });

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "OpenCode" }));
    expect(trigger).toHaveTextContent("OpenCode");

    await user.click(screen.getByRole("button", { name: "Codex" }));
    await user.click(screen.getByRole("option", { name: /gpt-5\.2-codex/ }));
    expect(trigger).toHaveTextContent("Codex");
    expect(trigger).toHaveTextContent("gpt-5.2-codex");

    await act(async () => {
      resolveStaleOpenCode?.(
        makeModelsResult([
          { modelId: "free-model", isDefault: true, costTier: "free" },
        ]),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(trigger).toHaveTextContent("Codex");
    expect(trigger).toHaveTextContent("gpt-5.2-codex");
    expect(trigger).not.toHaveTextContent("OpenCode");
    expect(trigger).not.toHaveTextContent("free-model");
  });

  it("AC-1 隔离反例: 异步加载 OpenCode 期间仅切回 Codex（未手动点选模型，isModelTouched=false），过期响应不得覆盖 Codex 默认模型", async () => {
    const user = userEvent.setup();
    let resolveStaleOpenCode:
      | ((value: ReturnType<typeof makeModelsResult>) => void)
      | undefined;

    listModelsMock.mockImplementation(({ agentProfileId }) => {
      if (agentProfileId === OPENCODE_TUI_PROFILE.id) {
        return new Promise((resolve) => {
          resolveStaleOpenCode = resolve;
        });
      }
      return Promise.resolve(
        makeModelsResult([
          { modelId: "gpt-5.3-codex", isDefault: true },
          { modelId: "gpt-5.2-codex", isDefault: false },
        ]),
      );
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
      expect(trigger).toHaveTextContent("gpt-5.3-codex");
    });

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "OpenCode" }));
    await user.click(screen.getByRole("button", { name: "Codex" }));
    expect(trigger).toHaveTextContent("Codex");
    expect(trigger).toHaveTextContent("gpt-5.3-codex");

    await act(async () => {
      resolveStaleOpenCode?.(
        makeModelsResult([
          { modelId: "free-model", isDefault: true, costTier: "free" },
        ]),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(trigger).toHaveTextContent("Codex");
    expect(trigger).toHaveTextContent("gpt-5.3-codex");
    expect(trigger).not.toHaveTextContent("free-model");
  });

  it("AC-1 隔离反例: 异步加载 OpenCode 期间在 OpenCode 下点选自定义模型（isModelTouched=true），过期默认模型不得覆盖自定义模型", async () => {
    const user = userEvent.setup();
    let resolveStaleOpenCode:
      | ((value: ReturnType<typeof makeModelsResult>) => void)
      | undefined;

    listModelsMock.mockImplementation(({ agentProfileId }) => {
      if (agentProfileId === OPENCODE_TUI_PROFILE.id) {
        return new Promise((resolve) => {
          resolveStaleOpenCode = resolve;
        });
      }
      return Promise.resolve(
        makeModelsResult([{ modelId: "gpt-5.3-codex", isDefault: true }]),
      );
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
      expect(trigger).toHaveTextContent("gpt-5.3-codex");
    });

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "OpenCode" }));
    const search = screen.getByRole("searchbox", { name: "Search models" });
    await user.type(search, "custom-opencode-x{Enter}");
    expect(trigger).toHaveTextContent("OpenCode");
    expect(trigger).toHaveTextContent("custom-opencode-x");

    await act(async () => {
      resolveStaleOpenCode?.(
        makeModelsResult([
          { modelId: "free-model", isDefault: true, costTier: "free" },
        ]),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(trigger).toHaveTextContent("OpenCode");
    expect(trigger).toHaveTextContent("custom-opencode-x");
    expect(trigger).not.toHaveTextContent("free-model");
  });

  it("AC-1 隔离反例: OpenCode 模型仍在加载中切回 Codex 再切回 OpenCode，不重复请求且返回后选默认模型；空模型列表时 selectedModelId 为 null", async () => {
    const user = userEvent.setup();
    let resolveOpenCode:
      | ((value: ReturnType<typeof makeModelsResult>) => void)
      | undefined;
    let openCodeCallCount = 0;

    listModelsMock.mockImplementation(({ agentProfileId }) => {
      if (agentProfileId === OPENCODE_TUI_PROFILE.id) {
        openCodeCallCount += 1;
        return new Promise((resolve) => {
          resolveOpenCode = resolve;
        });
      }
      return Promise.resolve(
        makeModelsResult([{ modelId: "gpt-5.3-codex", isDefault: true }]),
      );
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
      expect(trigger).toHaveTextContent("gpt-5.3-codex");
    });

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "OpenCode" }));
    expect(openCodeCallCount).toBe(1);

    await user.click(screen.getByRole("button", { name: "Codex" }));
    expect(trigger).toHaveTextContent("gpt-5.3-codex");

    // OpenCode 仍在 isLoading 时再次切回 OpenCode，不应重复发请求
    await user.click(screen.getByRole("button", { name: "OpenCode" }));
    expect(openCodeCallCount).toBe(1);

    resolveOpenCode?.(
      makeModelsResult([
        { modelId: "first-fallback-model", isDefault: false },
        { modelId: "second-model", isDefault: false },
      ]),
    );
    await waitFor(() => {
      expect(trigger).toHaveTextContent("first-fallback-model");
    });
    expect(trigger).toHaveTextContent("OpenCode");
  });

  it("AC-1 隔离反例: 目标 Agent 模型列表为空时 selectedModelId 为 null，不沿用旧 Agent 模型", async () => {
    const user = userEvent.setup();
    listModelsMock.mockImplementation(async ({ agentProfileId }) => {
      if (agentProfileId === OPENCODE_TUI_PROFILE.id) {
        return makeModelsResult([]);
      }
      return makeModelsResult([{ modelId: "gpt-5.3-codex", isDefault: true }]);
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
      expect(trigger).toHaveTextContent("gpt-5.3-codex");
    });

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "OpenCode" }));

    await waitFor(() => {
      expect(screen.getByText("No models available")).toBeInTheDocument();
    });
    expect(trigger).toHaveTextContent("OpenCode");
    expect(trigger).toHaveTextContent("Default (follow agent config)");
    expect(trigger).not.toHaveTextContent("gpt-5.3-codex");

    // 切回 Codex 再切回已缓存空列表的 OpenCode，仍保持 null 占位且不携带 gpt-5.3-codex
    await user.click(screen.getByRole("button", { name: "Codex" }));
    expect(trigger).toHaveTextContent("gpt-5.3-codex");
    await user.click(screen.getByRole("button", { name: "OpenCode" }));
    expect(trigger).toHaveTextContent("OpenCode");
    expect(trigger).toHaveTextContent("Default (follow agent config)");
    expect(trigger).not.toHaveTextContent("gpt-5.3-codex");
  });

  it("AC-2: 在左栏切换 Agent 并点选模型关闭弹窗后，重开弹窗左栏与模型列表仍定位于该已选 Agent 与模型", async () => {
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

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "OpenCode" }));
    const paidOption = await screen.findByRole("option", {
      name: /paid-model/,
    });
    await user.click(paidOption);

    expect(trigger).toHaveTextContent("OpenCode");
    expect(trigger).toHaveTextContent("paid-model");

    await user.click(trigger);
    const reopenedOpenCodeBtn = screen.getByRole("button", {
      name: "OpenCode",
    });
    expect(reopenedOpenCodeBtn).toHaveAttribute("aria-current", "true");
    expect(
      reopenedOpenCodeBtn.querySelector(".agent-model-picker__active-dot"),
    ).not.toBeNull();
    expect(screen.getByRole("option", { name: /paid-model/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      screen.queryByRole("option", { name: /gpt-5\.3-codex/ }),
    ).not.toBeInTheDocument();
  });

  it("AC-1 隔离反例: 在 Agent1 点选非默认模型后切到未缓存的 Agent2，目录异步返回后仍自动选中 Agent2 默认模型", async () => {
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

    // 在 Agent1 点选非默认模型后同帧切到未缓存的 Agent2（isModelTouched 净变化 false -> true -> false 跳过 useEffect），
    // 目录异步返回后仍必须自动选中 Agent2 默认模型 free-model（锁定 isModelTouchedRef.current = false）
    await user.click(trigger);
    act(() => {
      fireEvent.click(screen.getByRole("option", { name: /gpt-5\.2-codex/ }));
      fireEvent.click(screen.getByRole("button", { name: "OpenCode" }));
    });

    await waitFor(() => {
      expect(trigger).toHaveTextContent("OpenCode");
      expect(trigger).toHaveTextContent("free-model");
    });
  });

  it("AC-1 隔离反例: 在 Agent1 点选非默认模型后切到 Agent2 且不重选模型直接提交，startStandaloneAgentSession 不携带 model 字段", async () => {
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

    // 在 Agent1 点选非默认模型使 isModelTouched = true
    await user.click(trigger);
    await user.click(screen.getByRole("option", { name: /gpt-5\.2-codex/ }));
    expect(trigger).toHaveTextContent("gpt-5.2-codex");

    // 切到 Agent2 且不点选右栏具体模型，关闭弹窗后输入文本并提交
    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "OpenCode" }));
    await waitFor(() => {
      expect(trigger).toHaveTextContent("OpenCode");
      expect(trigger).toHaveTextContent("free-model");
    });
    await user.click(trigger);

    const input = screen.getByRole("textbox", { name: "Message input" });
    await user.type(input, "切 Agent 后走默认模型");
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledTimes(1);
    });
    const submitInput = startStandaloneMock.mock.calls[0]?.[0];
    expect(submitInput).toMatchObject({
      projectId: DEMO_PROJECT.id,
      agentProfileId: OPENCODE_TUI_PROFILE.id,
      initialPrompt: "切 Agent 后走默认模型",
    });
    expect(submitInput).not.toHaveProperty("model");
  });

  it("AC-2: 切换 Agent 点选带 wireModel 的模型关闭后，触发器展示 wireModel 而非原始 modelId", async () => {
    const user = userEvent.setup();
    listModelsMock.mockImplementation(async ({ agentProfileId }) => {
      if (agentProfileId === OPENCODE_TUI_PROFILE.id) {
        return makeModelsResult([
          { modelId: "free-model", isDefault: true, costTier: "free" },
          {
            modelId: "opencode/alias-grok",
            wireModel: "grok-4.7-wire",
            isDefault: false,
            costTier: "paid",
          },
        ]);
      }
      return makeModelsResult([
        { modelId: "gpt-5.3-codex", isDefault: true },
        { modelId: "gpt-5.2-codex", isDefault: false },
      ]);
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
      expect(trigger).toHaveTextContent("Codex");
      expect(trigger).toHaveTextContent("gpt-5.3-codex");
    });

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "OpenCode" }));
    const wireOption = await screen.findByRole("option", {
      name: /grok-4\.7-wire/,
    });
    await user.click(wireOption);

    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveTextContent("OpenCode");
    expect(trigger).toHaveTextContent("grok-4.7-wire");
    expect(trigger).not.toHaveTextContent("opencode/alias-grok");
  });

  it("AC-3: 草稿态打开模型选择器弹窗不渲染底部提示区域", async () => {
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
    });

    await user.click(trigger);
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Switch agent and model freely for a new draft"),
    ).not.toBeInTheDocument();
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
    });
    expect(startStandaloneMock.mock.calls[0]?.[0]).toMatchObject({
      projectId: DEMO_PROJECT.id,
      agentProfileId: OPENCODE_TUI_PROFILE.id,
    });
    expect(startStandaloneMock.mock.calls[0]?.[0]?.model).toBeUndefined();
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
    });
    expect(startStandaloneMock.mock.calls[0]?.[0]?.agentProfileId).toBe(
      CODEX_JSON_PROFILE.id,
    );
    expect(startStandaloneMock.mock.calls[0]?.[0]?.model).toBeUndefined();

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
    });
    expect(startStandaloneMock.mock.calls[0]?.[0]).toMatchObject({
      projectId: DEMO_PROJECT.id,
      agentProfileId: OPENCODE_TUI_PROFILE.id,
    });
    expect(startStandaloneMock.mock.calls[0]?.[0]?.model).toBeUndefined();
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
    });
    expect(startStandaloneMock.mock.calls[0]?.[0]?.model).toBeUndefined();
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
    });
    expect(startStandaloneMock.mock.calls[0]?.[0]?.agentProfileId).toBe(
      OPENCODE_TUI_PROFILE.id,
    );
    expect(startStandaloneMock.mock.calls[0]?.[0]?.model).toBeUndefined();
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
    });
    expect(startStandaloneMock.mock.calls[0]?.[0]?.agentProfileId).toBe(
      OPENCODE_TUI_PROFILE.id,
    );
    expect(startStandaloneMock.mock.calls[0]?.[0]?.model).toBeUndefined();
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
    });
    expect(startStandaloneMock.mock.calls[0]?.[0]).toMatchObject({
      projectId: 43,
      agentProfileId: CODEX_JSON_PROFILE.id,
    });
    expect(startStandaloneMock.mock.calls[0]?.[0]?.model).toBeUndefined();
  });

  it("AC-10: 提交期间显示不可关闭的阻塞式 StepProgressDialog 并按进度事件与首条消息阶段推进，完成后立刻跳转", async () => {
    const user = userEvent.setup();
    const onSessionCreated = vi.fn();
    let resolveStart: ((value: { sessionId: number }) => void) | undefined;
    let resolveSend: (() => void) | undefined;
    const handlers = new Map<
      string,
      (event: { payload: StandaloneSessionStartProgressEvent }) => void
    >();
    const listenMock = vi.mocked(listen);
    listenMock.mockImplementation(async (name, handler) => {
      handlers.set(
        name,
        handler as (event: {
          payload: StandaloneSessionStartProgressEvent;
        }) => void,
      );
      return vi.fn<() => void>();
    });

    try {
      startStandaloneMock.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStart = resolve;
          }),
      );
      sendMessageMock.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveSend = resolve;
          }),
      );

      render(
        <I18nProvider fixedLocale="zh">
          <SingleWindowDraftView
            project={DEMO_PROJECT}
            onSessionCreated={onSessionCreated}
          />
        </I18nProvider>,
      );

      await screen.findByRole("combobox", { name: "基分支" });
      await user.type(
        screen.getByRole("textbox", { name: "消息输入" }),
        "实现进度加载弹窗",
      );
      await user.click(screen.getByRole("button", { name: "发送" }));

      await waitFor(() => {
        expect(startStandaloneMock).toHaveBeenCalledTimes(1);
      });
      const submittedRequestId =
        startStandaloneMock.mock.calls[0]?.[0]?.requestId;
      expect(typeof submittedRequestId).toBe("string");
      expect((submittedRequestId ?? "").trim().length).toBeGreaterThan(0);

      // 不再渲染中央静态灰字提示，而是渲染阻塞式 StepProgressDialog（无关闭按钮、Esc 不关闭）
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
      const loadingDialog = await screen.findByRole("dialog");
      expect(loadingDialog).toHaveTextContent(/正在(创建|启动).*会话/);
      expect(loadingDialog).toHaveTextContent("1 / 4");
      expect(
        screen.queryByRole("button", { name: /关闭|close/i }),
      ).not.toBeInTheDocument();

      await user.keyboard("{Escape}");
      expect(screen.getByRole("dialog")).toBeInTheDocument();

      // 不匹配的 requestId 不得影响当前 StepProgressDialog
      act(() => {
        handlers.get(STANDALONE_SESSION_START_PROGRESS_EVENT)?.({
          payload: {
            requestId: "unrelated-req",
            projectId: 42,
            phase: "running_setup_command",
          },
        });
      });
      expect(screen.getByRole("dialog")).toHaveTextContent("1 / 4");

      act(() => {
        handlers.get(STANDALONE_SESSION_START_PROGRESS_EVENT)?.({
          payload: {
            requestId: submittedRequestId!,
            projectId: 42,
            phase: "creating_worktree",
            command: "git worktree add -B sa-1 /tmp/wt/sa-1 main",
          },
        });
      });
      expect(screen.getByRole("dialog")).toHaveTextContent(
        "git worktree add -B sa-1 /tmp/wt/sa-1 main",
      );

      act(() => {
        handlers.get(STANDALONE_SESSION_START_PROGRESS_EVENT)?.({
          payload: {
            requestId: submittedRequestId!,
            projectId: 42,
            phase: "running_setup_command",
          },
        });
      });
      expect(screen.getByRole("dialog")).toHaveTextContent("2 / 4");

      act(() => {
        handlers.get(STANDALONE_SESSION_START_PROGRESS_EVENT)?.({
          payload: {
            requestId: submittedRequestId!,
            projectId: 42,
            phase: "starting_session",
          },
        });
      });
      expect(screen.getByRole("dialog")).toHaveTextContent("3 / 4");

      await act(async () => {
        resolveStart?.({ sessionId: 501 });
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(screen.getByRole("dialog")).toHaveTextContent("4 / 4");
      });

      await act(async () => {
        resolveSend?.();
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(onSessionCreated).toHaveBeenCalledWith(501, 42);
      });
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /查看.*Session/i }),
      ).not.toBeInTheDocument();
    } finally {
      listenMock.mockReset();
      listenMock.mockResolvedValue(() => {});
    }
  });

  it("AC-10: 提交失败时关闭阻塞式 StepProgressDialog 并保留草稿输入与错误提示", async () => {
    const user = userEvent.setup();
    let rejectStart: ((reason?: unknown) => void) | undefined;
    startStandaloneMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectStart = reject;
        }),
    );

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    await screen.findByRole("combobox", { name: "基分支" });
    const textarea = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(textarea, "失败后保留我");
    await user.click(screen.getByRole("button", { name: "发送" }));

    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    await act(async () => {
      rejectStart?.(new Error("setup command failed"));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(screen.getByRole("alert")).toHaveTextContent("setup command failed");
    expect(screen.getByRole("textbox", { name: "消息输入" })).toHaveValue(
      "失败后保留我",
    );
  });

  it("AC-12: JSON 草稿可添加/移除附件，发送时落盘附件并随 sendAgentMessage 发出，零多余提示文案", async () => {
    const user = userEvent.setup();
    const onSessionCreated = vi.fn();
    dialogMocks.open
      .mockResolvedValueOnce("/tmp/design.png")
      .mockResolvedValueOnce("/tmp/notes.md");

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={onSessionCreated}
        />
      </I18nProvider>,
    );

    await screen.findByRole("combobox", { name: "基分支" });
    const attachButton = screen.getByRole("button", { name: "添加附件" });
    await user.click(attachButton);
    expect(await screen.findByText("design.png")).toBeInTheDocument();

    expect(
      container.querySelector(".agents-composer__attachments-hint"),
    ).toBeNull();
    expect(
      screen.queryByText(/暂不随消息发送|TUI 模式将把附件路径拼入首条消息/),
    ).not.toBeInTheDocument();

    await user.click(attachButton);
    expect(await screen.findByText("notes.md")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "移除附件 notes.md" }));
    expect(screen.queryByText("notes.md")).not.toBeInTheDocument();

    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "请审查设计稿",
    );
    await user.click(screen.getByRole("button", { name: "发送" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledWith({
        projectId: 42,
        agentProfileId: 101,
        workspaceMode: "worktree",
        targetBranch: "main",
        worktreeSetupCommand: "pnpm install",
        requestId: expect.any(String),
      });
    });
    expect(saveAttachmentMock).toHaveBeenCalledTimes(1);
    expect(saveAttachmentMock).toHaveBeenCalledWith({
      projectId: 42,
      sessionId: 501,
      sourcePath: "/tmp/design.png",
      displayName: "design.png",
    });
    expect(sendMessageMock).toHaveBeenCalledWith({
      projectId: 42,
      sessionId: 501,
      message: "请审查设计稿",
      attachments: [
        {
          path: "/data/agent-attachments/501/design.png",
          displayName: "design.png",
          kind: "image",
        },
      ],
    });
    expect(onSessionCreated).toHaveBeenCalledWith(501, 42);
  });

  it("AC-12: JSON 草稿附件落盘失败时回滚会话并保留正文与已选附件供重试", async () => {
    const user = userEvent.setup();
    const onSessionCreated = vi.fn();
    dialogMocks.open.mockResolvedValueOnce("/tmp/design.png");
    saveAttachmentMock.mockRejectedValueOnce(new Error("磁盘已满"));

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={onSessionCreated}
        />
      </I18nProvider>,
    );

    await screen.findByRole("combobox", { name: "基分支" });
    await user.click(screen.getByRole("button", { name: "添加附件" }));
    expect(await screen.findByText("design.png")).toBeInTheDocument();

    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "重试正文",
    );
    await user.click(screen.getByRole("button", { name: "发送" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("磁盘已满");
    expect(deleteSessionMock).toHaveBeenCalledWith({
      projectId: 42,
      sessionId: 501,
      deleteWorktree: true,
    });
    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "消息输入" })).toHaveValue(
      "重试正文",
    );
    expect(screen.getByText("design.png")).toBeInTheDocument();
    expect(onSessionCreated).not.toHaveBeenCalled();
  });

  it("AC-12: TUI 草稿携带附件时随 startStandaloneAgentSession 传入 initialAttachments，零多余提示文案", async () => {
    const user = userEvent.setup();
    const onSessionCreated = vi.fn();
    dialogMocks.open.mockResolvedValueOnce("/tmp/spec.pdf");

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          initialProfiles={[OPENCODE_TUI_PROFILE]}
          onSessionCreated={onSessionCreated}
        />
      </I18nProvider>,
    );

    await screen.findByRole("combobox", { name: "选择模型" });
    await user.click(screen.getByRole("button", { name: "添加附件" }));
    expect(await screen.findByText("spec.pdf")).toBeInTheDocument();
    expect(
      screen.queryByText(/TUI 模式将把附件路径拼入首条消息|暂不随消息发送/),
    ).not.toBeInTheDocument();

    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "分析架构",
    );
    await user.click(screen.getByRole("button", { name: "发送" }));

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledWith({
        projectId: 42,
        agentProfileId: 102,
        workspaceMode: "worktree",
        targetBranch: "main",
        worktreeSetupCommand: "pnpm install",
        initialPrompt: "分析架构",
        initialAttachments: [
          {
            sourcePath: "/tmp/spec.pdf",
            displayName: "spec.pdf",
          },
        ],
        requestId: expect.any(String),
      });
    });
    expect(saveAttachmentMock).not.toHaveBeenCalled();
    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(onSessionCreated).toHaveBeenCalledWith(501, 42);
  });

  it("AC-12 隔离边界: 取消选择忽略添加、提交中禁用附件按钮、切换 project.id 清空已选附件且忽略跨项目过期选择", async () => {
    const user = userEvent.setup();
    let resolveDeferredOpen: ((value: string | null) => void) | undefined;
    let resolveStart: ((value: { sessionId: number }) => void) | undefined;

    dialogMocks.open
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("/tmp/first.png")
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveDeferredOpen = resolve;
          }),
      );

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    await screen.findByRole("combobox", { name: "基分支" });
    const attachButton = screen.getByRole("button", { name: "添加附件" });

    // 取消选择不添加任何附件
    await user.click(attachButton);
    expect(screen.queryByRole("button", { name: /移除附件/ })).toBeNull();

    // 选中附件后进入提交流程时禁用附件按钮
    await user.click(attachButton);
    expect(await screen.findByText("first.png")).toBeInTheDocument();

    // 打开异步文件对话框并在返回前切换 project.id，验证切换即清空且过期返回不污染新项目
    await user.click(attachButton);
    rerender(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={{ ...DEMO_PROJECT, id: 99, name: "OtherProject" }}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(await screen.findByText("OtherProject")).toBeInTheDocument();
    expect(screen.queryByText("first.png")).not.toBeInTheDocument();

    await act(async () => {
      resolveDeferredOpen?.("/tmp/stale-from-old-project.png");
      await Promise.resolve();
    });
    expect(
      screen.queryByText("stale-from-old-project.png"),
    ).not.toBeInTheDocument();

    startStandaloneMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStart = resolve;
        }),
    );
    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "提交锁门控",
    );
    const activeAttachButton = screen.getByRole("button", { name: "添加附件" });
    await user.click(screen.getByRole("button", { name: "发送" }));

    expect(activeAttachButton).toBeDisabled();
    await act(async () => {
      resolveStart?.({ sessionId: 612 });
      await Promise.resolve();
    });
  });

  it("Draft 支持 $ Skill 补全插入与提交，TUI 模式同样保留补全与首条透传", async () => {
    const user = userEvent.setup();
    draftTriggerMocks.listAgentSkills.mockImplementation(
      async ({ agentType }: { agentType?: string }) => {
        if (agentType === "opencode") {
          return {
            skills: [
              {
                name: "tui-helper",
                path: "/repo/.agents/skills/tui-helper/SKILL.md",
                agentType: "opencode",
                scope: "project",
                projectId: DEMO_PROJECT.id,
                sourceRoot: "/repo/.agents/skills",
                description: "OpenCode TUI helper skill",
                userInvocable: true,
                disableModelInvocation: false,
                overridesGlobal: false,
              } satisfies AgentSkillRecord,
            ],
            globalStatus: "ready",
            projectStatus: "ready",
            lastError: null,
          };
        }
        return {
          skills: [
            {
              name: "tdd",
              path: "/repo/.agents/skills/tdd/SKILL.md",
              agentType: "codex",
              scope: "project",
              projectId: DEMO_PROJECT.id,
              sourceRoot: "/repo/.agents/skills",
              description: "Test driven workflow",
              userInvocable: true,
              disableModelInvocation: false,
              overridesGlobal: false,
            } satisfies AgentSkillRecord,
          ],
          globalStatus: "ready",
          projectStatus: "ready",
          lastError: null,
        };
      },
    );

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          initialProfiles={[CODEX_JSON_PROFILE, OPENCODE_TUI_PROFILE]}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("gpt-5.3-codex");
    });

    const input = screen.getByRole("textbox", {
      name: "消息输入",
    }) as HTMLTextAreaElement;

    fireEvent.change(input, {
      target: { value: "使用 $", selectionStart: 4, selectionEnd: 4 },
    });

    await screen.findByRole("option", { name: /\$tdd/ });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("使用 $tdd ");
    expect(startStandaloneMock).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(input).toHaveFocus();
    });

    // 切换到 OpenCode TUI 模式仍可使用当前 Profile 的 Skill 提示
    await user.click(screen.getByRole("combobox", { name: "选择模型" }));
    await user.click(await screen.findByRole("button", { name: "OpenCode" }));
    await user.click(await screen.findByRole("option", { name: /free-model/ }));

    fireEvent.change(input, {
      target: { value: "run $tui", selectionStart: 8, selectionEnd: 8 },
    });

    await screen.findByRole("option", { name: /\$tui-helper/ });
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input.value).toBe("run $tui-helper ");

    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledWith(
        expect.objectContaining({
          agentProfileId: OPENCODE_TUI_PROFILE.id,
          initialPrompt: "run $tui-helper",
        }),
      );
    });
  });

  it("Draft 切换 Agent 后 / 原生命令菜单即时联动更新且不残留旧命令", async () => {
    const user = userEvent.setup();
    const claudeProfile: LaunchAgentProfile = {
      id: 103,
      name: "Claude",
      agentType: "claude",
      scope: "global",
      projectId: null,
      displayMode: "json",
      enabled: true,
      displayOrder: 2,
    };

    listModelsMock.mockResolvedValue(
      makeModelsResult([{ modelId: "default-model", isDefault: true }]),
    );
    draftTriggerMocks.listAgentSlashCommands.mockImplementation(
      async ({ agentProfileId }: { agentProfileId?: number | null }) => {
        if (agentProfileId === CODEX_JSON_PROFILE.id) {
          return {
            commands: [
              {
                name: "review",
                description: "Codex review",
                inputHint: "[target]",
                source: "built_in",
              } satisfies AgentSlashCommand,
            ],
            availability: "ready",
          };
        }
        if (agentProfileId === claudeProfile.id) {
          return {
            commands: [
              {
                name: "claude-cmd",
                description: "Claude custom command",
                inputHint: null,
                source: "project_custom",
              } satisfies AgentSlashCommand,
            ],
            availability: "ready",
          };
        }
        return {
          commands: [],
          availability: "unsupported",
        };
      },
    );

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          initialProfiles={[
            CODEX_JSON_PROFILE,
            OPENCODE_TUI_PROFILE,
            claudeProfile,
          ]}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("default-model");
    });

    const input = screen.getByRole("textbox", {
      name: "消息输入",
    }) as HTMLTextAreaElement;

    fireEvent.change(input, {
      target: { value: "/", selectionStart: 1, selectionEnd: 1 },
    });
    await screen.findByRole("option", { name: /\/review/ });

    // 切换到 OpenCode，菜单立刻转为 unsupported 空态，不再残留 /review
    await user.click(screen.getByRole("combobox", { name: "选择模型" }));
    await user.click(screen.getByRole("button", { name: "OpenCode" }));
    await user.click(
      await screen.findByRole("option", { name: /default-model/ }),
    );

    await waitFor(() => {
      expect(screen.queryByRole("option", { name: /\/review/ })).toBeNull();
      expect(
        screen.getByText("当前 Agent 不支持结构化 / 命令"),
      ).toBeInTheDocument();
    });

    // 切换到 Claude，菜单展示 Claude 的原生命令并可 Enter 插入提交
    await user.click(screen.getByRole("combobox", { name: "选择模型" }));
    await user.click(screen.getByRole("button", { name: "Claude" }));
    await user.click(
      await screen.findByRole("option", { name: /default-model/ }),
    );

    await screen.findByRole("option", { name: /\/claude-cmd/ });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("/claude-cmd ");
    expect(startStandaloneMock).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledWith(
        expect.objectContaining({
          agentProfileId: claudeProfile.id,
        }),
      );
      expect(sendMessageMock).toHaveBeenCalledWith({
        projectId: DEMO_PROJECT.id,
        sessionId: 501,
        message: "/claude-cmd",
      });
    });
  });

  it("Draft 无启用 Profile 时禁用 Skill 与 Slash Command 加载", async () => {
    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          initialProfiles={[]}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    await screen.findByText(
      "当前没有已启用的智能体配置，请先在设置中添加或启用智能体。",
    );
    expect(draftTriggerMocks.listAgentSkills).not.toHaveBeenCalled();
    expect(draftTriggerMocks.listAgentSlashCommands).not.toHaveBeenCalled();
  });

  it("Draft IME 合成中不打开菜单且 Enter 不拦截不提交", async () => {
    draftTriggerMocks.listAgentSkills.mockResolvedValue({
      skills: [
        {
          name: "tdd",
          path: "/repo/.agents/skills/tdd/SKILL.md",
          agentType: "codex",
          scope: "project",
          projectId: DEMO_PROJECT.id,
          sourceRoot: "/repo/.agents/skills",
          description: "Test driven workflow",
          userInvocable: true,
          disableModelInvocation: false,
          overridesGlobal: false,
        } satisfies AgentSkillRecord,
      ],
      globalStatus: "ready",
      projectStatus: "ready",
      lastError: null,
    });

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          initialProfiles={[CODEX_JSON_PROFILE]}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("gpt-5.3-codex");
    });

    const input = screen.getByRole("textbox", {
      name: "消息输入",
    }) as HTMLTextAreaElement;

    fireEvent.compositionStart(input);
    fireEvent.change(input, {
      target: { value: "$td", selectionStart: 3, selectionEnd: 3 },
    });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(startStandaloneMock).not.toHaveBeenCalled();
    expect(input.value).toBe("$td");

    fireEvent.compositionEnd(input, {
      target: { value: "$td", selectionStart: 3, selectionEnd: 3 },
    });
    await screen.findByRole("option", { name: /\$tdd/ });
  });

  it("Profiles 加载中（selectedProfile == null）时禁用触发菜单且不请求技能与命令", async () => {
    let resolveProfiles: ((profiles: LaunchAgentProfile[]) => void) | undefined;
    listProfilesMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveProfiles = resolve;
        }),
    );

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    const input = screen.getByRole("textbox", {
      name: "消息输入",
    }) as HTMLTextAreaElement;
    fireEvent.change(input, {
      target: { value: "$", selectionStart: 1, selectionEnd: 1 },
    });

    expect(
      container.querySelector(".agents-composer__trigger-menu"),
    ).toBeNull();
    expect(draftTriggerMocks.listAgentSkills).not.toHaveBeenCalled();
    expect(draftTriggerMocks.listAgentSlashCommands).not.toHaveBeenCalled();

    await act(async () => {
      resolveProfiles?.([CODEX_JSON_PROFILE]);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(draftTriggerMocks.listAgentSkills).toHaveBeenCalledTimes(1);
    });
    expect(
      container.querySelector(".agents-composer__trigger-menu"),
    ).not.toBeNull();
  });

  it("提交进行中（draft.isSubmitting === true）即使已选定 Profile 也立即隐藏触发菜单", async () => {
    const user = userEvent.setup();
    let rejectStart: ((error: unknown) => void) | undefined;
    startStandaloneMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectStart = reject;
        }),
    );
    draftTriggerMocks.listAgentSkills.mockResolvedValue({
      skills: [
        {
          name: "tdd",
          path: "/repo/.agents/skills/tdd/SKILL.md",
          agentType: "codex",
          scope: "project",
          projectId: DEMO_PROJECT.id,
          sourceRoot: "/repo/.agents/skills",
          description: "Test driven workflow",
          userInvocable: true,
          disableModelInvocation: false,
          overridesGlobal: false,
        } satisfies AgentSkillRecord,
      ],
      globalStatus: "ready",
      projectStatus: "ready",
      lastError: null,
    });

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          initialProfiles={[CODEX_JSON_PROFILE]}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("gpt-5.3-codex");
    });

    const input = screen.getByRole("textbox", {
      name: "消息输入",
    }) as HTMLTextAreaElement;
    fireEvent.change(input, {
      target: { value: "请执行 $", selectionStart: 5, selectionEnd: 5 },
    });

    await screen.findByRole("option", { name: /\$tdd/ });
    expect(
      container.querySelector(".agents-composer__trigger-menu"),
    ).not.toBeNull();

    await user.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => {
      expect(
        container.querySelector(".agents-composer__trigger-menu"),
      ).toBeNull();
    });

    await act(async () => {
      rejectStart?.(new Error("aborted"));
      await Promise.resolve();
    });

    await screen.findByRole("option", { name: /\$tdd/ });
  });
});
