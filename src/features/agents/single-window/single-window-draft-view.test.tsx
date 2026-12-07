import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { selectShadcnOption } from "../../../test/select-helpers";
import { isTauriDragRegionTarget } from "../../../test/tauri-drag-region";
import {
  deleteAgentSession,
  listAgentProfileModels,
  sendAgentMessage,
  startStandaloneAgentSession,
} from "../agent-session-commands";
import {
  getLaunchProjectGitBranches,
  listVisibleEnabledAgentProfiles,
  type LaunchAgentProfile,
} from "../session-create/standalone-session-commands";
import {
  getStandaloneCreatePreferences,
  resetStandaloneCreatePreferencesForTests,
} from "../session-create/standalone-session-preferences";
import {
  SingleWindowDraftView,
  type SingleWindowDraftProject,
} from "./single-window-draft-view";

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    deleteAgentSession: vi.fn(),
    listAgentProfileModels: vi.fn(),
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

const listProfilesMock = vi.mocked(listVisibleEnabledAgentProfiles);
const getBranchesMock = vi.mocked(getLaunchProjectGitBranches);
const listModelsMock = vi.mocked(listAgentProfileModels);
const startStandaloneMock = vi.mocked(startStandaloneAgentSession);
const sendMessageMock = vi.mocked(sendAgentMessage);
const deleteSessionMock = vi.mocked(deleteAgentSession);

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
    isDefault?: boolean;
    costTier?: "free" | "paid";
  }>,
) {
  return {
    models: models.map((item) => ({
      modelId: item.modelId,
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
    listProfilesMock.mockReset();
    getBranchesMock.mockReset();
    listModelsMock.mockReset();
    startStandaloneMock.mockReset();
    sendMessageMock.mockReset();
    deleteSessionMock.mockReset();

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

  it("提交期间按工作区与初始化命令状态展示对应进度提示", async () => {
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

    expect(await screen.findByRole("status")).toHaveTextContent(
      "正在创建 Worktree 并执行初始化命令，可能需要几十秒…",
    );
    resolveSubmit?.({ sessionId: 1 });
    unmount();

    const noSetupRender = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={{ ...DEMO_PROJECT, worktreeSetupCommand: "" }}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );
    await screen.findByRole("combobox", { name: "基分支" });
    await user.type(screen.getByRole("textbox", { name: "消息输入" }), "测试2");
    await user.click(screen.getByRole("button", { name: "发送" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "正在创建 Worktree 并启动会话…",
    );
    resolveSubmit?.({ sessionId: 2 });
    noSetupRender.unmount();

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
    expect(await screen.findByRole("status")).toHaveTextContent(
      "正在启动会话…",
    );
    resolveSubmit?.({ sessionId: 3 });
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
});
