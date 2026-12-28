import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentProfileRecord } from "../../../shared/commands/agent-profile-commands";
import { invokeCommand } from "../../../shared/commands/command-client";
import { copyTextToClipboard } from "../../../shared/commands/copy-text-to-clipboard";
import type { TuiHookRegistrationStatus } from "../../../shared/commands/tui-hook-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { toast } from "../../../shared/toast";
import { selectShadcnOption } from "../../../test/select-helpers";
import {
  formatAgentVersionLabel,
  toCommandName,
} from "./studio-agent-constants";
import { StudioAgentCreateDialog } from "./studio-agent-create-dialog";
import { StudioAgentDeleteDialog } from "./studio-agent-delete-dialog";
import { StudioAgentsPanel } from "./studio-agents-panel";
import { useStudioAgentModels } from "./use-studio-agent-models";
import { useStudioAgents } from "./use-studio-agents";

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
const toastErrorMock = vi.mocked(toast.error);

function makeProfile(
  overrides: Partial<AgentProfileRecord> = {},
): AgentProfileRecord {
  return {
    id: 1,
    name: "Grok",
    agentType: "grok",
    command: "/usr/local/bin/grok",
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
    codexRegistered: false,
    grokRegistered: true,
    antigravityRegistered: true,
    codexHooksOutdated: false,
    grokHooksOutdated: true,
    antigravityHooksOutdated: false,
    codexHooksFeatureEnabled: true,
    channelAvailable: true,
    registrationAllowed: true,
    ...overrides,
  };
}

describe("StudioAgentDialogs and edge-case branches", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invokeCommandMock.mockResolvedValue(undefined);
    copyTextMock.mockResolvedValue(true);
  });

  it("formatAgentVersionLabel 与 toCommandName 处理空串、斜杠路径与带前缀版本", () => {
    expect(formatAgentVersionLabel("")).toBe("");
    expect(formatAgentVersionLabel(null)).toBe("");
    expect(formatAgentVersionLabel("v22.14.0")).toBe("v22.14.0");
    expect(formatAgentVersionLabel("codex-cli 0.172.0")).toBe(
      "codex-cli 0.172.0",
    );
    expect(formatAgentVersionLabel("1.2.3")).toBe("v1.2.3");

    expect(toCommandName("")).toBe("");
    expect(toCommandName("///")).toBe("///");
    expect(toCommandName("/usr/local/bin/codex")).toBe("codex");
    expect(toCommandName("C:\\bin\\agy")).toBe("agy");
  });

  it("StudioAgentCreateDialog 校验名称超长、Enter 空提交、切换展示形式、取消重置与失败提示", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onCreate = vi
      .fn()
      .mockRejectedValueOnce(new Error("duplicate name"))
      .mockResolvedValueOnce({});

    render(
      <I18nProvider fixedLocale="zh">
        <StudioAgentCreateDialog
          open={true}
          onOpenChange={onOpenChange}
          onCreate={onCreate}
        />
      </I18nProvider>,
    );

    const dialog = screen.getByRole("dialog", { name: "新建智能体" });
    const nameInput = within(dialog).getByRole("textbox", { name: "名称" });
    // Enter 空名称触发 submit 保护，不调用 onCreate
    fireEvent.submit(nameInput.closest("form")!);
    expect(onCreate).not.toHaveBeenCalled();

    // 名称超 20 字符显示错误
    await user.type(nameInput, "123456789012345678901");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "智能体名称不能超过 20 个字符。",
    );

    await user.clear(nameInput);
    await user.type(nameInput, "Claude TUI");
    await user.clear(within(dialog).getByRole("textbox", { name: "命令" }));
    await user.type(
      within(dialog).getByRole("textbox", { name: "命令" }),
      "claude-custom",
    );
    await selectShadcnOption(user, within(dialog), "展示形式", "TUI 终端");

    await user.click(within(dialog).getByRole("button", { name: "创建" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "duplicate name",
    );

    // 取消关闭触发 resetForm
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("StudioAgentDeleteDialog 处理影响加载失败、删除失败与取消关闭", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onConfirmDelete = vi.fn().mockRejectedValue(new Error("delete busy"));

    invokeCommandMock.mockImplementation(async (cmd) => {
      if (cmd === "get_agent_profile_delete_impact") {
        throw new Error("impact failed");
      }
      return undefined;
    });

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <StudioAgentDeleteDialog
          profile={makeProfile({ id: 5, name: "Grok" })}
          onClose={onClose}
          onConfirmDelete={onConfirmDelete}
        />
      </I18nProvider>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("impact failed");
    await user.click(screen.getByRole("button", { name: "关闭" }));
    expect(onClose).toHaveBeenCalled();

    // 切到新 profile 且影响查询成功，但删除失败
    invokeCommandMock.mockImplementation(async (cmd) => {
      if (cmd === "get_agent_profile_delete_impact") {
        return {
          profileId: 6,
          isLastProfile: false,
          activeSessionCount: 0,
          teamMemberRefs: [],
        };
      }
      return undefined;
    });
    rerender(
      <I18nProvider fixedLocale="zh">
        <StudioAgentDeleteDialog
          profile={makeProfile({ id: 6, name: "Claude" })}
          onClose={onClose}
          onConfirmDelete={onConfirmDelete}
        />
      </I18nProvider>,
    );

    const confirmBtn = await screen.findByRole("button", { name: "确认删除" });
    await waitFor(() => expect(confirmBtn).toBeEnabled());
    await user.click(confirmBtn);
    expect(await screen.findByRole("alert")).toHaveTextContent("delete busy");

    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(onClose).toHaveBeenCalled();

    // Escape 关闭触发 onOpenChange(false)
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it("StudioAgentsPanel 覆盖加载失败、空列表、刷新/开关/展示形式/保存失败、命令复制失败、Model 加载错误与 TUI Hook 全分支", async () => {
    const user = userEvent.setup();

    // 1. 初次加载 list_agent_profiles 失败 & discover 失败
    invokeCommandMock.mockImplementation(async (cmd) => {
      if (cmd === "list_agent_profiles") {
        throw new Error("db load error");
      }
      if (cmd === "discover_local_agent_clis") {
        throw new Error("probe error");
      }
      if (cmd === "detect_tui_hook_registration") {
        throw new Error("hook error");
      }
      return undefined;
    });

    const { unmount } = render(
      <I18nProvider fixedLocale="zh">
        <StudioAgentsPanel />
      </I18nProvider>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("db load error");
    await user.click(screen.getByRole("button", { name: "刷新探测" }));
    await waitFor(() => expect(toastErrorMock).toHaveBeenCalled());
    unmount();

    // 2. 空列表态 + 添加未配置 CLI 失败
    invokeCommandMock.mockImplementation(async (cmd) => {
      if (cmd === "list_agent_profiles") {
        return { profiles: [] };
      }
      if (cmd === "discover_local_agent_clis") {
        return {
          profileStatuses: [],
          unconfiguredClis: [
            {
              agentType: "codex",
              displayName: "Codex",
              command: "codex",
              version: null,
            },
          ],
        };
      }
      if (cmd === "save_agent_profile") {
        throw new Error("add cli failed");
      }
      return undefined;
    });

    const emptyRender = render(
      <I18nProvider fixedLocale="zh">
        <StudioAgentsPanel />
      </I18nProvider>,
    );
    expect(await screen.findByText("暂无已配置智能体")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "添加 Codex" }));
    await waitFor(() => expect(toastErrorMock).toHaveBeenCalled());
    emptyRender.unmount();

    // 3. Grok (outdated hook) & Antigravity (registered hook, channelUnavailable) & models error / empty / copy fail / save fail
    const profiles = [
      makeProfile({ id: 10, name: "Grok", agentType: "grok", command: "grok" }),
      makeProfile({
        id: 11,
        name: "Antigravity",
        agentType: "antigravity",
        command: "agy",
        displayOrder: 1,
      }),
    ];
    let hookStatus = makeHookStatus();
    let failAllHookActions = false;

    invokeCommandMock.mockImplementation(async (cmd, args) => {
      const input = ((args as Record<string, unknown>)?.input ?? {}) as Record<
        string,
        unknown
      >;
      switch (cmd) {
        case "list_agent_profiles":
          return { profiles };
        case "discover_local_agent_clis":
          return {
            profileStatuses: [
              {
                profileId: 10,
                available: true,
                version: null,
                errorMessage: null,
              },
              {
                profileId: 11,
                available: true,
                version: "2.0.0",
                errorMessage: null,
              },
            ],
            unconfiguredClis: [],
          };
        case "preview_agent_command_args":
          return ["--flag"];
        case "list_agent_profile_models":
          if (input.agentProfileId === 10) {
            throw new Error("models failed");
          }
          return {
            models: [
              { modelId: "gemini-3.5-pro", supportedReasoningEfforts: [] },
            ],
            capabilities: {
              modelTypeLabel: "Antigravity",
              canShowModel: true,
              supportsModelSwitching: true,
              supportsReasoningEffort: false,
              supportsModes: false,
              supportsTuiResume: false,
            },
          };
        case "detect_tui_hook_registration":
          if (failAllHookActions) throw new Error("recheck fail");
          return { ...hookStatus };
        case "install_tui_hook":
          if (failAllHookActions) throw new Error("install fail");
          hookStatus = makeHookStatus({ grokHooksOutdated: false });
          return { ...hookStatus };
        case "uninstall_tui_hook":
          if (failAllHookActions) throw new Error("uninstall fail");
          hookStatus = makeHookStatus({
            grokRegistered: false,
            grokHooksOutdated: false,
          });
          return { ...hookStatus };
        case "enable_codex_hooks_feature":
          throw new Error("enable fail");
        case "test_agent_command":
          return { command: String(input.command ?? ""), versionOutput: "" };
        case "save_agent_profile":
          throw new Error("save failed");
        default:
          return undefined;
      }
    });

    render(
      <I18nProvider fixedLocale="zh">
        <StudioAgentsPanel />
      </I18nProvider>,
    );

    // 自动加载失败静默显示空态且不报 role="alert"
    expect(await screen.findByText("暂无可用模型列表")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // 详情名称超长、修改命令直接触发 onCommandChange 与测试成功（无 versionOutput）
    const nameInput = screen.getByRole("textbox", { name: "名称" });
    await user.clear(nameInput);
    await user.type(nameInput, "123456789012345678901");
    expect(
      screen.getByText("智能体名称不能超过 20 个字符。"),
    ).toBeInTheDocument();
    await user.clear(nameInput);
    await user.type(nameInput, "Grok Valid");

    const cmdInput = screen.getByRole("textbox", { name: "命令" });
    await user.clear(cmdInput);
    await user.type(cmdInput, "grok-custom");
    await user.click(screen.getByRole("button", { name: "测试命令" }));
    expect(await screen.findByRole("status")).toHaveTextContent("grok-custom");

    // 测试成功且带 versionOutput
    const prevImpl = invokeCommandMock.getMockImplementation()!;
    invokeCommandMock.mockImplementation(async (cmd, args) => {
      if (cmd === "test_agent_command") {
        return {
          command: "grok-custom",
          detectedAgentType: "grok",
          versionOutput: "1.4.0",
        };
      }
      return prevImpl(cmd, args);
    });
    await user.click(screen.getByRole("button", { name: "测试命令" }));
    expect(await screen.findByRole("status")).toHaveTextContent("1.4.0");
    invokeCommandMock.mockImplementation(prevImpl);

    // 复制失败 toast
    copyTextMock.mockResolvedValueOnce(false);
    await user.click(screen.getByRole("button", { name: "查看启动参数" }));
    await user.click(screen.getByRole("button", { name: "复制" }));
    await waitFor(() => expect(toastErrorMock).toHaveBeenCalled());

    // 保存详情失败提示、展示形式失败 toast、Switch 失败 toast
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText("save failed")).toBeInTheDocument();

    // 点已选中的「结构化」无操作，点「TUI 终端」失败 toast
    await user.click(screen.getByRole("button", { name: "结构化" }));
    await user.click(screen.getByRole("button", { name: "TUI 终端" }));
    await waitFor(() => expect(toastErrorMock).toHaveBeenCalled());

    await user.click(screen.getByRole("switch", { name: "启用 Grok" }));
    await waitFor(() => expect(toastErrorMock).toHaveBeenCalled());

    // TUI Hook: outdated -> 更新 -> 卸载 -> 重新检测 -> 失败提示
    expect(screen.getByText("需更新")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "更新" }));
    expect(await screen.findByText("已注册")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "卸载" }));
    expect(await screen.findByText("未注册")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重新检测" }));

    failAllHookActions = true;
    await user.click(screen.getByRole("button", { name: "立即注册" }));
    await user.click(screen.getByRole("button", { name: "重新检测" }));
    await waitFor(() => expect(toastErrorMock).toHaveBeenCalled());

    // 切到 Antigravity（覆盖 antigravity hook 标志位 + modelId fallback）
    hookStatus = makeHookStatus({ channelAvailable: false });
    failAllHookActions = false;
    const list = screen.getByRole("list", { name: "全局智能体列表" });
    await user.click(within(list).getByRole("button", { name: "Antigravity" }));
    expect(await screen.findByText("gemini-3.5-pro")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重新检测" }));
    expect(await screen.findByText("通道不可用")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新注册" })).toBeDisabled();

    // Antigravity 的 reprobeModels 失败分支
    invokeCommandMock.mockImplementation(async (cmd) => {
      if (cmd === "list_agent_profile_models") {
        throw new Error("reprobe fail");
      }
      return undefined;
    });
    await user.click(screen.getByRole("button", { name: "重新探测" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("reprobe fail");
  });

  it("覆盖卸载竞态守卫、未完成探测态、testCommand 中途修改命令及删除最后一条后清空选中", async () => {
    const user = userEvent.setup();

    let resolveProfiles!: (value: { profiles: AgentProfileRecord[] }) => void;
    let resolveDiscover!: (value: unknown) => void;
    let resolveHooks!: (value: TuiHookRegistrationStatus) => void;
    let resolveImpact!: (value: unknown) => void;

    invokeCommandMock.mockImplementation((cmd) => {
      if (cmd === "list_agent_profiles") {
        return new Promise((resolve) => {
          resolveProfiles = resolve as typeof resolveProfiles;
        });
      }
      if (cmd === "discover_local_agent_clis") {
        return new Promise((resolve) => {
          resolveDiscover = resolve;
        });
      }
      if (cmd === "detect_tui_hook_registration") {
        return new Promise((resolve) => {
          resolveHooks = resolve as typeof resolveHooks;
        });
      }
      if (cmd === "get_agent_profile_delete_impact") {
        return new Promise((resolve) => {
          resolveImpact = resolve;
        });
      }
      return Promise.resolve(undefined);
    });

    const pendingPanel = render(
      <I18nProvider fixedLocale="zh">
        <StudioAgentsPanel />
      </I18nProvider>,
    );
    pendingPanel.unmount();

    await act(async () => {
      resolveProfiles({ profiles: [makeProfile({ id: 1 })] });
      resolveDiscover({ profileStatuses: [], unconfiguredClis: [] });
      resolveHooks(makeHookStatus());
    });

    // 卸载 reject 竞态
    invokeCommandMock.mockImplementation((cmd) => {
      if (cmd === "list_agent_profiles")
        return Promise.reject(new Error("late"));
      if (cmd === "discover_local_agent_clis") {
        return Promise.reject(new Error("late"));
      }
      if (cmd === "detect_tui_hook_registration") {
        return Promise.reject(new Error("late"));
      }
      return Promise.resolve(undefined);
    });
    const pendingFailPanel = render(
      <I18nProvider fixedLocale="zh">
        <StudioAgentsPanel />
      </I18nProvider>,
    );
    pendingFailPanel.unmount();

    // 删除弹窗卸载竞态（resolve & reject）
    invokeCommandMock.mockImplementation((cmd) => {
      if (cmd === "get_agent_profile_delete_impact") {
        return new Promise((resolve) => {
          resolveImpact = resolve;
        });
      }
      return Promise.resolve(undefined);
    });
    const d1 = render(
      <I18nProvider fixedLocale="zh">
        <StudioAgentDeleteDialog
          profile={makeProfile({ id: 9 })}
          onClose={vi.fn()}
          onConfirmDelete={vi.fn()}
        />
      </I18nProvider>,
    );
    d1.unmount();
    await act(async () => {
      resolveImpact({
        profileId: 9,
        isLastProfile: false,
        activeSessionCount: 0,
        teamMemberRefs: [],
      });
    });

    let rejectImpact!: (reason: Error) => void;
    invokeCommandMock.mockImplementation((cmd) => {
      if (cmd === "get_agent_profile_delete_impact") {
        return new Promise((_resolve, reject) => {
          rejectImpact = reject as (reason: Error) => void;
        });
      }
      return Promise.resolve(undefined);
    });
    const d2 = render(
      <I18nProvider fixedLocale="zh">
        <StudioAgentDeleteDialog
          profile={makeProfile({ id: 10 })}
          onClose={vi.fn()}
          onConfirmDelete={vi.fn()}
        />
      </I18nProvider>,
    );
    d2.unmount();
    await act(async () => {
      rejectImpact(new Error("late impact"));
    });

    // 悬停中的 probeLoaded=false、testCommand 中途改命令丢弃过期响应、model 竞态、删除唯一项清空选中
    let resolveTestCmd!: (value: unknown) => void;
    let rejectTestCmd!: (reason: Error) => void;
    let testCallCount = 0;
    let resolveModels1!: (value: unknown) => void;
    let rejectModels2!: (reason: Error) => void;
    let modelsCallCount = 0;
    let resolveArgs!: (value: string[]) => void;

    invokeCommandMock.mockImplementation((cmd) => {
      if (cmd === "list_agent_profiles") {
        return Promise.resolve({
          profiles: [
            makeProfile({
              id: 1,
              name: "Codex",
              agentType: "codex",
              command: "codex",
            }),
            makeProfile({
              id: 2,
              name: "Grok",
              agentType: "grok",
              command: "grok",
              displayOrder: 1,
            }),
          ],
        });
      }
      if (cmd === "discover_local_agent_clis") {
        return new Promise(() => {});
      }
      if (cmd === "detect_tui_hook_registration") {
        return new Promise(() => {});
      }
      if (cmd === "preview_agent_command_args") {
        return new Promise((resolve) => {
          resolveArgs = resolve as (value: string[]) => void;
        });
      }
      if (cmd === "list_agent_profile_models") {
        modelsCallCount += 1;
        if (modelsCallCount === 1) {
          return new Promise((resolve) => {
            resolveModels1 = resolve;
          });
        }
        return new Promise((_resolve, reject) => {
          rejectModels2 = reject as (reason: Error) => void;
        });
      }
      if (cmd === "test_agent_command") {
        testCallCount += 1;
        if (testCallCount === 1) {
          return new Promise((resolve) => {
            resolveTestCmd = resolve;
          });
        }
        return new Promise((_resolve, reject) => {
          rejectTestCmd = reject as (reason: Error) => void;
        });
      }
      if (cmd === "get_agent_profile_delete_impact") {
        return Promise.resolve({
          profileId: 1,
          isLastProfile: false,
          activeSessionCount: 0,
          teamMemberRefs: [],
        });
      }
      if (cmd === "delete_agent_profile") {
        return Promise.resolve(undefined);
      }
      return Promise.resolve(undefined);
    });

    const live = render(
      <I18nProvider fixedLocale="zh">
        <StudioAgentsPanel />
      </I18nProvider>,
    );
    expect(await screen.findByText("正在探测可用模型...")).toBeInTheDocument();
    expect(screen.getByText("未注册")).toBeInTheDocument();

    // testCommand 1 进行中修改命令使之过期
    await user.click(screen.getByRole("button", { name: "测试命令" }));
    await user.type(screen.getByRole("textbox", { name: "命令" }), "2");
    await act(async () => {
      resolveTestCmd({ command: "codex" });
    });

    // testCommand 2 失败前修改命令使之过期
    await user.click(screen.getByRole("button", { name: "测试命令" }));
    await user.type(screen.getByRole("textbox", { name: "命令" }), "3");
    await act(async () => {
      rejectTestCmd(new Error("stale err"));
    });

    // 切到 Grok 发起请求 2，再让请求 1 resolve（丢弃）与请求 2 reject
    const list = screen.getByRole("list", { name: "全局智能体列表" });
    await user.click(within(list).getByRole("button", { name: "Grok" }));
    await act(async () => {
      resolveModels1({
        models: [],
        capabilities: {
          modelTypeLabel: "Codex",
          canShowModel: false,
          supportsModelSwitching: false,
          supportsReasoningEffort: false,
          supportsModes: false,
          supportsTuiResume: false,
        },
      });
      rejectModels2(new Error("grok model err"));
    });
    expect(await screen.findByText("暂无可用模型列表")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // 依次删除两个 profile 直到空列表（覆盖删选中项回退下一项及删空全部）
    await user.click(screen.getByRole("button", { name: "删除" }));
    const delDialog1 = await screen.findByRole("dialog", {
      name: "删除智能体",
    });
    const confirmBtn1 = await within(delDialog1).findByRole("button", {
      name: "确认删除",
    });
    await waitFor(() => expect(confirmBtn1).toBeEnabled());
    await user.click(confirmBtn1);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "名称" })).toHaveValue(
        "Codex",
      ),
    );

    await user.click(screen.getByRole("button", { name: "删除" }));
    const delDialog2 = await screen.findByRole("dialog", {
      name: "删除智能体",
    });
    const confirmBtn2 = await within(delDialog2).findByRole("button", {
      name: "确认删除",
    });
    await waitFor(() => expect(confirmBtn2).toBeEnabled());
    await user.click(confirmBtn2);
    expect(await screen.findByText("暂无已配置智能体")).toBeInTheDocument();

    live.unmount();
    await act(async () => {
      resolveArgs([]);
    });
  });

  it("useStudioAgentModels 与 useStudioAgents 覆盖跨请求竞态、args 失败、越界排序与删除非选中项", async () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <I18nProvider fixedLocale="zh">{children}</I18nProvider>
    );

    // 1. useStudioAgentModels 竞态分支
    let rejectInit1!: (err: Error) => void;
    let resolveReprobe1!: (val: unknown) => void;
    let rejectReprobe2!: (err: Error) => void;
    let modelCall = 0;

    invokeCommandMock.mockImplementation((cmd) => {
      if (cmd === "list_agent_profile_models") {
        modelCall += 1;
        if (modelCall === 1) {
          return new Promise((_res, rej) => {
            rejectInit1 = rej as (err: Error) => void;
          });
        }
        if (modelCall === 2) {
          return Promise.resolve({
            models: [],
            capabilities: {
              modelTypeLabel: "Grok",
              canShowModel: false,
              supportsModelSwitching: false,
              supportsReasoningEffort: false,
              supportsModes: false,
              supportsTuiResume: false,
            },
          });
        }
        if (modelCall === 3) {
          return new Promise((res) => {
            resolveReprobe1 = res;
          });
        }
        if (modelCall === 4) {
          return new Promise((_res, rej) => {
            rejectReprobe2 = rej as (err: Error) => void;
          });
        }
        return Promise.resolve({
          models: [],
          capabilities: {
            modelTypeLabel: "Codex",
            canShowModel: false,
            supportsModelSwitching: false,
            supportsReasoningEffort: false,
            supportsModes: false,
            supportsTuiResume: false,
          },
        });
      }
      return Promise.resolve(undefined);
    });

    const modelsHook = renderHook(
      ({ id }: { id: number | null }) => useStudioAgentModels(id),
      { initialProps: { id: 1 as number | null }, wrapper },
    );
    modelsHook.rerender({ id: 2 });
    await act(async () => {
      rejectInit1(new Error("stale init reject"));
    });
    await waitFor(() =>
      expect(modelsHook.result.current.modelsState.status).toBe("ready"),
    );

    // reprobeModels(1) 当 modelsEntry 为 2；连续触发使 1st resolve 和 2nd reject 均过期
    act(() => {
      void modelsHook.result.current.reprobeModels(1);
    });
    act(() => {
      void modelsHook.result.current.reprobeModels(1);
    });
    act(() => {
      void modelsHook.result.current.reprobeModels(2);
    });
    await act(async () => {
      resolveReprobe1({
        models: [],
        capabilities: {
          modelTypeLabel: "Codex",
          canShowModel: false,
          supportsModelSwitching: false,
          supportsReasoningEffort: false,
          supportsModes: false,
          supportsTuiResume: false,
        },
      });
      rejectReprobe2(new Error("stale reprobe err"));
    });
    modelsHook.unmount();

    // 2. useStudioAgents: preview 失败/卸载竞态、越界 moveProfile、删除非选中 profile
    let rejectPreviewAfterUnmount!: (err: Error) => void;
    let previewCall = 0;
    invokeCommandMock.mockImplementation((cmd) => {
      if (cmd === "list_agent_profiles") {
        return Promise.resolve({
          profiles: [
            makeProfile({
              id: 1,
              name: "Codex",
              agentType: "codex",
              command: "codex",
            }),
            makeProfile({
              id: 2,
              name: "Grok",
              agentType: "grok",
              command: "grok",
              displayOrder: 1,
            }),
          ],
        });
      }
      if (cmd === "discover_local_agent_clis") {
        return Promise.resolve({ profileStatuses: [], unconfiguredClis: [] });
      }
      if (cmd === "detect_tui_hook_registration") {
        return Promise.resolve(makeHookStatus());
      }
      if (cmd === "preview_agent_command_args") {
        previewCall += 1;
        if (previewCall <= 2) {
          return Promise.reject(new Error("preview failed"));
        }
        return new Promise((_res, rej) => {
          rejectPreviewAfterUnmount = rej as (err: Error) => void;
        });
      }
      if (cmd === "list_agent_profile_models") {
        return Promise.resolve({
          models: [],
          capabilities: {
            modelTypeLabel: "Codex",
            canShowModel: false,
            supportsModelSwitching: false,
            supportsReasoningEffort: false,
            supportsModes: false,
            supportsTuiResume: false,
          },
        });
      }
      if (cmd === "delete_agent_profile") {
        return Promise.resolve(undefined);
      }
      return Promise.resolve(undefined);
    });

    const agentsHook = renderHook(() => useStudioAgents(), { wrapper });
    await waitFor(() =>
      expect(agentsHook.result.current.loadState).toBe("ready"),
    );

    await act(async () => {
      await agentsHook.result.current.moveProfile(999, 1);
      await agentsHook.result.current.deleteProfile(2);
    });
    expect(agentsHook.result.current.selectedProfileId).toBe(1);

    agentsHook.unmount();
    await act(async () => {
      rejectPreviewAfterUnmount(new Error("late preview fail"));
    });
  });
});
