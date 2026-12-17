import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentSkillRecord } from "../../../shared/agent-skills/agent-skill-commands";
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
import type { AgentSlashCommand } from "../agent-slash-commands";
import {
  getLaunchProjectGitBranches,
  listVisibleEnabledAgentProfiles,
  type LaunchAgentProfile,
} from "../session-create/standalone-session-commands";
import { resetStandaloneCreatePreferencesForTests } from "../session-create/standalone-session-preferences";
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

describe("SingleWindowDraftView - 附件与输入触发菜单", () => {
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
