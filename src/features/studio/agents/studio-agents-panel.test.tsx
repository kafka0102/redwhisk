import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentProfileRecord } from "../../../shared/commands/agent-profile-commands";
import { invokeCommand } from "../../../shared/commands/command-client";
import { copyTextToClipboard } from "../../../shared/commands/copy-text-to-clipboard";
import type { ListAgentModelsResult } from "../../../shared/commands/standalone-agent-session-commands";
import type {
  AgentProfileDeleteImpact,
  DiscoverLocalAgentClisResponse,
} from "../../../shared/commands/studio-agent-commands";
import type { TuiHookRegistrationStatus } from "../../../shared/commands/tui-hook-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { toast } from "../../../shared/toast";
import { selectShadcnOption } from "../../../test/select-helpers";
import { StudioAgentsPanel } from "./studio-agents-panel";

vi.mock("../../../shared/commands/command-client", () => ({
  invokeCommand: vi.fn(),
}));

vi.mock("../../../shared/commands/copy-text-to-clipboard", () => ({
  copyTextToClipboard: vi.fn().mockResolvedValue(true),
}));

vi.mock("../../../shared/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const invokeCommandMock = vi.mocked(invokeCommand);
const copyTextMock = vi.mocked(copyTextToClipboard);
const toastSuccessMock = vi.mocked(toast.success);
const toastErrorMock = vi.mocked(toast.error);

function makeProfile(
  overrides: Partial<AgentProfileRecord> = {},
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

function makeHookStatus(
  overrides: Partial<TuiHookRegistrationStatus> = {},
): TuiHookRegistrationStatus {
  return {
    codexRegistered: true,
    grokRegistered: false,
    antigravityRegistered: false,
    codexHooksOutdated: false,
    grokHooksOutdated: false,
    antigravityHooksOutdated: false,
    codexHooksFeatureEnabled: true,
    channelAvailable: true,
    registrationAllowed: true,
    ...overrides,
  };
}

interface MockStudioAgentsState {
  profiles: AgentProfileRecord[];
  discovery: DiscoverLocalAgentClisResponse;
  launchArgsByKey: Record<string, string[]>;
  modelsByProfileId: Record<number, ListAgentModelsResult>;
  hookStatus: TuiHookRegistrationStatus;
  deleteImpactByProfileId: Record<number, AgentProfileDeleteImpact>;
  failOrderSave?: boolean;
}

function createDefaultState(): MockStudioAgentsState {
  return {
    profiles: [
      makeProfile({
        id: 1,
        name: "Codex",
        agentType: "codex",
        command: "codex",
        displayOrder: 0,
        enabled: true,
      }),
      makeProfile({
        id: 2,
        name: "Claude Code",
        agentType: "claude",
        command: "claude",
        displayOrder: 1,
        enabled: true,
      }),
      makeProfile({
        id: 3,
        name: "OpenCode",
        agentType: "opencode",
        command: "opencode",
        displayOrder: 2,
        enabled: false,
      }),
      makeProfile({
        id: 4,
        name: "Hidden DeepSeek",
        agentType: "deepseek",
        command: "dsh",
        displayOrder: 3,
        enabled: true,
      }),
    ],
    discovery: {
      profileStatuses: [
        {
          profileId: 1,
          available: true,
          version: "0.172.0",
          errorMessage: null,
        },
        {
          profileId: 2,
          available: true,
          version: "2.1.0",
          errorMessage: null,
        },
        {
          profileId: 3,
          available: false,
          version: null,
          errorMessage: "未在 PATH 中找到 opencode",
        },
      ],
      unconfiguredClis: [
        {
          agentType: "grok",
          displayName: "Grok",
          command: "grok",
          version: "1.4.0",
        },
      ],
    },
    launchArgsByKey: {
      "codex:codex": ["exec", "--dangerously-bypass-approvals-and-sandbox"],
      "claude:claude": ["--print", "--dangerously-skip-permissions"],
      "opencode:opencode": [],
    },
    modelsByProfileId: {
      1: {
        models: [
          {
            modelId: "gpt-5.3-codex",
            displayName: "gpt-5.3-codex",
            supportedReasoningEfforts: [],
          },
          {
            modelId: "gpt-5.4",
            displayName: "gpt-5.4",
            supportedReasoningEfforts: [],
          },
        ],
        capabilities: {
          modelTypeLabel: "Codex",
          canShowModel: true,
          supportsModelSwitching: true,
          supportsReasoningEffort: true,
          supportsModes: false,
          supportsTuiResume: true,
        },
      },
      2: {
        models: [
          {
            modelId: "claude-sonnet-4-6",
            displayName: "claude-sonnet-4-6",
            supportedReasoningEfforts: [],
          },
        ],
        capabilities: {
          modelTypeLabel: "Claude",
          canShowModel: true,
          supportsModelSwitching: true,
          supportsReasoningEffort: false,
          supportsModes: false,
          supportsTuiResume: true,
        },
      },
      3: {
        models: [],
        capabilities: {
          modelTypeLabel: "OpenCode",
          canShowModel: false,
          supportsModelSwitching: false,
          supportsReasoningEffort: false,
          supportsModes: false,
          supportsTuiResume: false,
        },
      },
    },
    hookStatus: makeHookStatus(),
    deleteImpactByProfileId: {
      1: {
        profileId: 1,
        isLastProfile: false,
        activeSessionCount: 0,
        teamMemberRefs: [],
      },
      2: {
        profileId: 2,
        isLastProfile: false,
        activeSessionCount: 2,
        teamMemberRefs: [
          {
            teamId: 10,
            teamName: "默认全栈小队",
            memberId: 20,
            memberName: "开发实现",
          },
        ],
      },
      3: {
        profileId: 3,
        isLastProfile: true,
        activeSessionCount: 0,
        teamMemberRefs: [],
      },
    },
  };
}

function setupMocks(state: MockStudioAgentsState) {
  let nextProfileId = 100;
  invokeCommandMock.mockImplementation(async (command, args) => {
    const payload = (args ?? {}) as Record<string, unknown>;
    const input = (payload.input ?? {}) as Record<string, unknown>;

    switch (command) {
      case "list_agent_profiles":
        return { profiles: [...state.profiles] };
      case "discover_local_agent_clis":
        return {
          profileStatuses: [...state.discovery.profileStatuses],
          unconfiguredClis: [...state.discovery.unconfiguredClis],
        };
      case "preview_agent_command_args": {
        const key = `${String(input.agentType)}:${String(input.command)}`;
        return state.launchArgsByKey[key] ?? [];
      }
      case "list_agent_profile_models": {
        const profileId = input.agentProfileId as number;
        return (
          state.modelsByProfileId[profileId] ?? {
            models: [],
            capabilities: {
              modelTypeLabel: "Agent",
              canShowModel: false,
              supportsModelSwitching: false,
              supportsReasoningEffort: false,
              supportsModes: false,
              supportsTuiResume: false,
            },
          }
        );
      }
      case "detect_tui_hook_registration":
        return { ...state.hookStatus };
      case "install_tui_hook": {
        const agent = input.agent as "codex" | "grok" | "antigravity";
        if (agent === "codex") state.hookStatus.codexRegistered = true;
        if (agent === "grok") state.hookStatus.grokRegistered = true;
        if (agent === "antigravity") {
          state.hookStatus.antigravityRegistered = true;
        }
        return { ...state.hookStatus };
      }
      case "uninstall_tui_hook": {
        const agent = input.agent as "codex" | "grok" | "antigravity";
        if (agent === "codex") state.hookStatus.codexRegistered = false;
        if (agent === "grok") state.hookStatus.grokRegistered = false;
        if (agent === "antigravity") {
          state.hookStatus.antigravityRegistered = false;
        }
        return { ...state.hookStatus };
      }
      case "enable_codex_hooks_feature":
        state.hookStatus.codexHooksFeatureEnabled = true;
        return { ...state.hookStatus };
      case "save_agent_display_order": {
        if (state.failOrderSave) {
          throw new Error("save order failed");
        }
        const ids = input.profileIds as number[];
        const rank = new Map(ids.map((id, index) => [id, index]));
        state.profiles = state.profiles
          .map((profile) => ({
            ...profile,
            displayOrder: rank.get(profile.id) ?? profile.displayOrder,
          }))
          .sort((a, b) => a.displayOrder - b.displayOrder);
        return undefined;
      }
      case "save_agent_profile": {
        const id = (input.id as number | undefined) ?? nextProfileId++;
        const existing = state.profiles.find((p) => p.id === id);
        const saved: AgentProfileRecord = {
          id,
          name: String(input.name ?? ""),
          agentType: input.agentType as AgentProfileRecord["agentType"],
          command: String(input.command ?? ""),
          scope: "global",
          projectId: null,
          mode: String(input.mode ?? "full-access"),
          dangerous: Boolean(input.dangerous ?? true),
          defaultSkill: String(input.defaultSkill ?? ""),
          promptTemplate: String(input.promptTemplate ?? ""),
          del: 0,
          displayMode: input.displayMode as AgentProfileRecord["displayMode"],
          enabled: Boolean(input.enabled ?? true),
          displayOrder: existing?.displayOrder ?? state.profiles.length,
        };
        state.profiles = existing
          ? state.profiles.map((p) => (p.id === id ? saved : p))
          : [...state.profiles, saved];
        state.discovery.unconfiguredClis =
          state.discovery.unconfiguredClis.filter(
            (cli) => cli.agentType !== saved.agentType,
          );
        return saved;
      }
      case "test_agent_command":
        return {
          command: String(input.command ?? ""),
          detectedAgentType: input.agentType,
          versionOutput: "1.0.0",
        };
      case "get_agent_profile_delete_impact": {
        const id = input.id as number;
        return (
          state.deleteImpactByProfileId[id] ?? {
            profileId: id,
            isLastProfile: false,
            activeSessionCount: 0,
            teamMemberRefs: [],
          }
        );
      }
      case "delete_agent_profile": {
        const id = input.id as number;
        state.profiles = state.profiles.filter((p) => p.id !== id);
        return undefined;
      }
      default:
        return undefined;
    }
  });
}

function renderPanel() {
  return render(
    <I18nProvider fixedLocale="zh">
      <StudioAgentsPanel />
    </I18nProvider>,
  );
}

describe("StudioAgentsPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    copyTextMock.mockResolvedValue(true);
  });

  it("仅查询 global scope、过滤隐藏 deepseek，展示头像缩写与状态点，并支持刷新探测", async () => {
    const user = userEvent.setup();
    const state = createDefaultState();
    setupMocks(state);

    renderPanel();

    expect(
      await screen.findByRole("heading", { name: "智能体" }),
    ).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "全局智能体列表" });
    expect(within(list).getByText("CX")).toBeInTheDocument();
    expect(within(list).getByText("CC")).toBeInTheDocument();
    expect(within(list).getByText("OC")).toBeInTheDocument();
    expect(within(list).queryByText("Hidden DeepSeek")).toBeNull();
    expect(within(list).getByText("codex · v0.172.0")).toBeInTheDocument();

    const listCalls = invokeCommandMock.mock.calls.filter(
      ([cmd]) => cmd === "list_agent_profiles",
    );
    expect(listCalls).toHaveLength(1);
    expect(listCalls[0][1]).toEqual({
      input: { scope: "global", projectId: null },
    });

    await user.click(screen.getByRole("button", { name: "刷新探测" }));
    await waitFor(() => {
      const discoverCalls = invokeCommandMock.mock.calls.filter(
        ([cmd]) => cmd === "discover_local_agent_clis",
      );
      expect(discoverCalls.length).toBeGreaterThanOrEqual(2);
      expect(toastSuccessMock).toHaveBeenCalled();
    });
  });

  it("左列表上下移边界门控（首项无上移、末项无下移），即时保存顺序并在失败时回滚", async () => {
    const user = userEvent.setup();
    const state = createDefaultState();
    setupMocks(state);

    renderPanel();
    const list = await screen.findByRole("list", { name: "全局智能体列表" });
    expect(within(list).getByText("CX")).toBeInTheDocument();

    expect(
      screen.queryByRole("button", { name: "上移 Codex" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "下移 Codex" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "上移 Claude Code" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "下移 Claude Code" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "上移 OpenCode" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "下移 OpenCode" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "下移 Codex" }));

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "save_agent_display_order",
        {
          input: { profileIds: [2, 1, 3, 4] },
        },
      );
    });

    // 保存失败时回滚顺序（隐藏 deepseek 保留槽位 4）
    state.failOrderSave = true;
    await user.click(screen.getByRole("button", { name: "上移 Codex" }));

    await waitFor(() => {
      expect(toastErrorMock).toHaveBeenCalled();
    });
    // 回滚后 Codex 仍处于第二位（既有上移也有下移）
    expect(
      screen.getByRole("button", { name: "上移 Codex" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "下移 Codex" }),
    ).toBeInTheDocument();
  });

  it("行内 Switch 即时保存 enabled 且不覆盖未保存的详情表单草稿", async () => {
    const user = userEvent.setup();
    const state = createDefaultState();
    setupMocks(state);

    renderPanel();

    const nameInput = await screen.findByRole("textbox", { name: "名称" });
    await user.clear(nameInput);
    await user.type(nameInput, "Codex Draft");

    const toggle = screen.getByRole("switch", { name: "启用 Codex" });
    await user.click(toggle);

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("save_agent_profile", {
        input: expect.objectContaining({
          id: 1,
          name: "Codex",
          enabled: false,
        }),
      });
    });

    // 未保存的草稿保持完整
    expect(screen.getByRole("textbox", { name: "名称" })).toHaveValue(
      "Codex Draft",
    );
  });

  it("折叠式「本机发现未添加」支持显隐、折叠展开与一键添加并自动选中", async () => {
    const user = userEvent.setup();
    const state = createDefaultState();
    setupMocks(state);

    const { unmount } = renderPanel();

    const toggleBtn = await screen.findByRole("button", {
      name: /本机发现未添加 \(1\)/,
    });
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("grok · v1.4.0")).toBeInTheDocument();

    // 折叠与展开
    await user.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("grok · v1.4.0")).toBeNull();

    await user.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("grok · v1.4.0")).toBeInTheDocument();

    // 一键添加并自动选中
    await user.click(screen.getByRole("button", { name: "添加 Grok" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("save_agent_profile", {
        input: expect.objectContaining({
          name: "Grok",
          agentType: "grok",
          command: "grok",
          scope: "global",
          projectId: null,
          enabled: true,
        }),
      });
    });

    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "名称" })).toHaveValue("Grok");
      expect(
        screen.queryByRole("button", { name: /本机发现未添加/ }),
      ).toBeNull();
    });
    unmount();

    // unconfiguredClis 为空时不渲染卡片
    state.discovery.unconfiguredClis = [];
    setupMocks(state);
    renderPanel();
    const list = await screen.findByRole("list", { name: "全局智能体列表" });
    expect(within(list).getByText("CX")).toBeInTheDocument();
    expect(screen.queryByText(/本机发现未添加/)).toBeNull();
  });

  it("详情类型在左名称在右，切换类型同步命令，保存按钮脏态门控与显式保存，展示形式即时切换", async () => {
    const user = userEvent.setup();
    const state = createDefaultState();
    setupMocks(state);

    renderPanel();

    const typeSelect = await screen.findByRole("combobox", { name: "类型" });
    const nameInput = screen.getByRole("textbox", { name: "名称" });
    // 类型在 DOM 中位于名称之前（左类型、右名称）
    expect(
      typeSelect.compareDocumentPosition(nameInput) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const saveButton = screen.getByRole("button", { name: "保存" });
    expect(saveButton).toBeDisabled();

    // 展示形式分段切换即时保存
    await user.click(screen.getByRole("button", { name: "TUI 终端" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("save_agent_profile", {
        input: expect.objectContaining({
          id: 1,
          displayMode: "tui",
        }),
      });
    });
    expect(saveButton).toBeDisabled();

    // 切换类型同步命令（antigravity -> agy）
    await selectShadcnOption(user, screen, "类型", "Antigravity");
    expect(screen.getByRole("textbox", { name: "命令" })).toHaveValue("agy");
    expect(saveButton).toBeEnabled();

    await user.clear(nameInput);
    await user.type(nameInput, "Antigravity CLI");
    await user.click(saveButton);

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("save_agent_profile", {
        input: expect.objectContaining({
          id: 1,
          agentType: "antigravity",
          name: "Antigravity CLI",
          command: "agy",
          scope: "global",
        }),
      });
    });
  });

  it("命令栏启动参数 Popover 在有参数时显示并可复制、无参数时隐藏，测试命令成功与失败提示", async () => {
    const user = userEvent.setup();
    const state = createDefaultState();
    setupMocks(state);

    renderPanel();

    const infoTrigger = await screen.findByRole("button", {
      name: "查看启动参数",
    });
    await user.click(infoTrigger);

    const popover = await screen.findByText("默认启动参数");
    expect(popover).toBeInTheDocument();
    expect(
      screen.getByText("codex exec --dangerously-bypass-approvals-and-sandbox"),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "复制" }));
    expect(copyTextMock).toHaveBeenCalledWith(
      "codex exec --dangerously-bypass-approvals-and-sandbox",
    );

    // 测试命令失败时下方红字错误
    const baseImpl = invokeCommandMock.getMockImplementation()!;
    invokeCommandMock.mockImplementation(async (cmd, args) => {
      if (cmd === "test_agent_command") {
        throw new Error("命令未安装或不可执行");
      }
      return baseImpl(cmd, args);
    });

    await user.click(screen.getByRole("button", { name: "测试命令" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "命令未安装或不可执行",
    );

    // 切换到 OpenCode（launchArgs 为空），ⓘ 图标隐藏
    const list = screen.getByRole("list", { name: "全局智能体列表" });
    await user.click(within(list).getByRole("button", { name: "OpenCode" }));
    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "名称" })).toHaveValue(
        "OpenCode",
      );
    });
    expect(screen.queryByRole("button", { name: "查看启动参数" })).toBeNull();
  });

  it("只读模型能力区分支持切换与不支持切换，重新探测传 forceRefresh=true，且无默认模型绑定控件", async () => {
    const user = userEvent.setup();
    const state = createDefaultState();
    setupMocks(state);

    renderPanel();

    expect(
      await screen.findByText("支持切换 · 2 个可用模型"),
    ).toBeInTheDocument();
    expect(screen.getByText("gpt-5.3-codex")).toBeInTheDocument();
    expect(screen.getByText("gpt-5.4")).toBeInTheDocument();

    // 仅存在 1 个 combobox（类型选择），绝不存在默认模型绑定控件
    expect(screen.getAllByRole("combobox")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "重新探测" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "list_agent_profile_models",
        {
          input: { projectId: null, agentProfileId: 1, forceRefresh: true },
        },
      );
    });

    // 切到 OpenCode 显示不支持切换
    const list = screen.getByRole("list", { name: "全局智能体列表" });
    await user.click(within(list).getByRole("button", { name: "OpenCode" }));
    expect(
      await screen.findByText("不支持切换（由 CLI 控制）"),
    ).toBeInTheDocument();
  });

  it("TUI Hook 仅对 codex/grok/antigravity 显示，对 claude/opencode 隐藏，并支持开启 hooks 与注册", async () => {
    const user = userEvent.setup();
    const state = createDefaultState();
    state.hookStatus = makeHookStatus({
      codexRegistered: false,
      codexHooksFeatureEnabled: false,
    });
    setupMocks(state);

    renderPanel();

    expect(await screen.findByText("终端集成（TUI Hook）")).toBeInTheDocument();
    expect(screen.getByText("未注册")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "开启 hooks" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith(
        "enable_codex_hooks_feature",
      );
    });

    await user.click(screen.getByRole("button", { name: "立即注册" }));
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("install_tui_hook", {
        input: { agent: "codex" },
      });
    });
    expect(await screen.findByText("已注册")).toBeInTheDocument();

    // 切到 Claude 与 OpenCode 时隐藏 TUI Hook 卡片
    const list = screen.getByRole("list", { name: "全局智能体列表" });
    await user.click(within(list).getByRole("button", { name: "Claude Code" }));
    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "名称" })).toHaveValue(
        "Claude Code",
      );
    });
    expect(screen.queryByText("终端集成（TUI Hook）")).toBeNull();

    await user.click(within(list).getByRole("button", { name: "OpenCode" }));
    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "名称" })).toHaveValue(
        "OpenCode",
      );
    });
    expect(screen.queryByText("终端集成（TUI Hook）")).toBeNull();
  });

  it("新建智能体弹窗与删除弹窗：最后一条阻断、运行会话与小队引用警示及确认删除", async () => {
    const user = userEvent.setup();
    const state = createDefaultState();
    setupMocks(state);

    renderPanel();
    const list = await screen.findByRole("list", { name: "全局智能体列表" });
    expect(within(list).getByText("CX")).toBeInTheDocument();

    // 新建智能体
    await user.click(screen.getByRole("button", { name: "新建智能体" }));
    const createDialog = await screen.findByRole("dialog", {
      name: "新建智能体",
    });
    await selectShadcnOption(user, within(createDialog), "类型", "Grok");
    expect(
      within(createDialog).getByRole("textbox", { name: "命令" }),
    ).toHaveValue("grok");
    await user.type(
      within(createDialog).getByRole("textbox", { name: "名称" }),
      "Grok Runner",
    );
    await user.click(
      within(createDialog).getByRole("button", { name: "创建" }),
    );

    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("save_agent_profile", {
        input: expect.objectContaining({
          name: "Grok Runner",
          agentType: "grok",
          command: "grok",
          scope: "global",
          projectId: null,
        }),
      });
    });

    // 选中 OpenCode 测试 isLastProfile 阻断删除
    await user.click(within(list).getByRole("button", { name: "OpenCode" }));
    await user.click(screen.getByRole("button", { name: "删除" }));
    const blockDialog = await screen.findByRole("dialog", {
      name: "删除智能体",
    });
    expect(
      await within(blockDialog).findByText(/至少需保留一个智能体/),
    ).toBeInTheDocument();
    expect(
      within(blockDialog).queryByRole("button", { name: "确认删除" }),
    ).toBeNull();
    await user.click(within(blockDialog).getByRole("button", { name: "关闭" }));

    // 选中 Claude Code 测试运行会话 + 小队引用警示并确认删除
    await user.click(within(list).getByRole("button", { name: "Claude Code" }));
    await user.click(screen.getByRole("button", { name: "删除" }));
    const confirmDialog = await screen.findByRole("dialog", {
      name: "删除智能体",
    });
    expect(
      await within(confirmDialog).findByText(/默认全栈小队 · 开发实现/),
    ).toBeInTheDocument();
    expect(
      within(confirmDialog).getByText(/当前有 2 个关联会话正在运行/),
    ).toBeInTheDocument();

    await user.click(
      within(confirmDialog).getByRole("button", { name: "确认删除" }),
    );
    await waitFor(() => {
      expect(invokeCommandMock).toHaveBeenCalledWith("delete_agent_profile", {
        input: { id: 2 },
      });
    });
  });

  it("切换选中项 A -> B -> A 后，A 的未保存草稿与测试命令错误不会回魂", async () => {
    const user = userEvent.setup();
    const state = createDefaultState();
    setupMocks(state);

    const baseImpl = invokeCommandMock.getMockImplementation()!;
    invokeCommandMock.mockImplementation(async (cmd, args) => {
      if (cmd === "test_agent_command") {
        throw new Error("A 命令执行失败");
      }
      return baseImpl(cmd, args);
    });

    renderPanel();

    const nameInput = await screen.findByRole("textbox", { name: "名称" });
    expect(nameInput).toHaveValue("Codex");

    await user.clear(nameInput);
    await user.type(nameInput, "Codex Dirty");
    expect(nameInput).toHaveValue("Codex Dirty");

    await user.click(screen.getByRole("button", { name: "测试命令" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "A 命令执行失败",
    );

    const list = screen.getByRole("list", { name: "全局智能体列表" });
    await user.click(within(list).getByRole("button", { name: "Claude Code" }));
    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "名称" })).toHaveValue(
        "Claude Code",
      );
    });
    expect(screen.queryByRole("alert")).toBeNull();

    // 不编辑 B 直接切回 A：A 的草稿与测试错误均应已清除
    await user.click(within(list).getByRole("button", { name: "Codex" }));
    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "名称" })).toHaveValue(
        "Codex",
      );
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("A 的 testAgentCommand 挂起期间切到 B 时不阻塞 B，且延迟返回后不串台到 B", async () => {
    const user = userEvent.setup();
    const state = createDefaultState();
    setupMocks(state);

    let rejectPendingTest!: (reason?: unknown) => void;
    let resolvePendingTest!: (value: unknown) => void;
    let testCallCount = 0;
    const baseImpl = invokeCommandMock.getMockImplementation()!;
    invokeCommandMock.mockImplementation((cmd, args) => {
      if (cmd === "test_agent_command") {
        testCallCount += 1;
        if (testCallCount === 1) {
          return new Promise((_, reject) => {
            rejectPendingTest = reject;
          });
        }
        return new Promise((resolve) => {
          resolvePendingTest = resolve;
        });
      }
      return baseImpl(cmd, args);
    });

    renderPanel();
    await screen.findByRole("textbox", { name: "名称" });

    // 1) A 挂起 reject 场景：切到 B 不阻塞，B 输入后 A 延迟 reject 不串台
    await user.click(screen.getByRole("button", { name: "测试命令" }));
    expect(screen.getByRole("button", { name: "测试中..." })).toBeDisabled();

    const list = screen.getByRole("list", { name: "全局智能体列表" });
    await user.click(within(list).getByRole("button", { name: "Claude Code" }));

    const bNameInput = await screen.findByRole("textbox", { name: "名称" });
    expect(bNameInput).toHaveValue("Claude Code");
    const bTestButton = screen.getByRole("button", { name: "测试命令" });
    expect(bTestButton).toBeEnabled();
    expect(screen.queryByRole("button", { name: "测试中..." })).toBeNull();

    await user.clear(bNameInput);
    await user.type(bNameInput, "Claude Draft");

    rejectPendingTest(new Error("A 延迟错误"));
    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "名称" })).toHaveValue(
        "Claude Draft",
      );
    });
    expect(screen.queryByRole("alert")).toBeNull();

    // 2) B 挂起 resolve 场景：切回 A 后，B 延迟 resolve 不串台且不弹出 toast
    await user.click(screen.getByRole("button", { name: "测试命令" }));
    expect(screen.getByRole("button", { name: "测试中..." })).toBeDisabled();

    await user.click(within(list).getByRole("button", { name: "Codex" }));
    const aNameInput = await screen.findByRole("textbox", { name: "名称" });
    expect(aNameInput).toHaveValue("Codex");
    expect(screen.getByRole("button", { name: "测试命令" })).toBeEnabled();

    resolvePendingTest({
      command: "claude",
      detectedAgentType: "claude",
      versionOutput: "9.9.9-b-test",
    });
    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "名称" })).toHaveValue(
        "Codex",
      );
    });
    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(screen.queryByText(/9\.9\.9-b-test/)).toBeNull();
  });

  it("probeLoaded 为 false 时头栏展示中性「未探测」badge，且 probe 无版本号时展示「已就绪」", async () => {
    const state = createDefaultState();
    setupMocks(state);

    let resolveDiscovery!: (value: DiscoverLocalAgentClisResponse) => void;
    const baseImpl = invokeCommandMock.getMockImplementation()!;
    invokeCommandMock.mockImplementation((cmd, args) => {
      if (cmd === "discover_local_agent_clis") {
        return new Promise<DiscoverLocalAgentClisResponse>((resolve) => {
          resolveDiscovery = resolve;
        });
      }
      return baseImpl(cmd, args);
    });

    renderPanel();

    const unprobedBadge = await screen.findByText("未探测");
    expect(unprobedBadge).toBeInTheDocument();
    expect(unprobedBadge).toHaveClass("text-muted-foreground");
    expect(unprobedBadge.className).not.toContain("var(--color-success)");

    // 探测返回可用但无版本号时，展示无版本号的「已就绪」
    resolveDiscovery({
      profileStatuses: [
        {
          profileId: 1,
          available: true,
          version: null,
          errorMessage: null,
        },
      ],
      unconfiguredClis: [],
    });

    const readyBadge = await screen.findByText("已就绪");
    expect(readyBadge).toBeInTheDocument();
    expect(readyBadge.className).toContain("var(--color-success)");
  });

  it("保存失败显示行内错误，且挂起保存期间切换选中项不阻塞也不串台污染新实例", async () => {
    const user = userEvent.setup();
    const state = createDefaultState();
    setupMocks(state);

    let callCount = 0;
    let rejectPendingSave!: (reason?: unknown) => void;
    let resolvePendingSave!: (value: AgentProfileRecord) => void;
    const baseImpl = invokeCommandMock.getMockImplementation()!;
    invokeCommandMock.mockImplementation((cmd, args) => {
      if (cmd === "save_agent_profile") {
        callCount += 1;
        if (callCount === 1) {
          return Promise.reject(new Error("保存失败：名称冲突"));
        }
        if (callCount === 2) {
          return new Promise((_, reject) => {
            rejectPendingSave = reject;
          });
        }
        return new Promise((resolve) => {
          resolvePendingSave = resolve;
        });
      }
      return baseImpl(cmd, args);
    });

    renderPanel();

    const nameInput = await screen.findByRole("textbox", { name: "名称" });
    await user.clear(nameInput);
    await user.type(nameInput, "Codex Conflict");
    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "保存失败：名称冲突",
    );

    // 再次点击保存挂起，随后切到 B（Claude Code）并延迟 reject
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getByRole("button", { name: "保存中..." })).toBeDisabled();

    const list = screen.getByRole("list", { name: "全局智能体列表" });
    await user.click(within(list).getByRole("button", { name: "Claude Code" }));
    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "名称" })).toHaveValue(
        "Claude Code",
      );
    });
    expect(screen.queryByRole("alert")).toBeNull();

    rejectPendingSave(new Error("延迟保存失败"));
    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "名称" })).toHaveValue(
        "Claude Code",
      );
    });
    expect(screen.queryByRole("alert")).toBeNull();

    // B 发起保存挂起并切回 A，随后 resolve B 的保存请求：A 保持干净且不弹出 saved toast
    const bNameInput = screen.getByRole("textbox", { name: "名称" });
    await user.clear(bNameInput);
    await user.type(bNameInput, "Claude New");
    await user.click(screen.getByRole("button", { name: "保存" }));

    await user.click(within(list).getByRole("button", { name: "Codex" }));
    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "名称" })).toHaveValue(
        "Codex",
      );
    });

    resolvePendingSave(
      makeProfile({ id: 2, name: "Claude New", agentType: "claude" }),
    );
    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "名称" })).toHaveValue(
        "Codex",
      );
    });
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });
});
