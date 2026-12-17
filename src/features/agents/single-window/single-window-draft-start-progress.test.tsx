import { listen } from "@tauri-apps/api/event";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearAgentSkillsCacheForTesting } from "../../../shared/agent-skills/use-agent-skills";
import { getLastUsedAgentLaunch } from "../../../shared/commands/agent-launch-preference-commands";
import { I18nProvider } from "../../../shared/i18n/i18n";
import { selectShadcnOption } from "../../../test/select-helpers";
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
import { resetStandaloneCreatePreferencesForTests } from "../session-create/standalone-session-preferences";
import { buildStandaloneSessionStartContext } from "./single-window-draft-session";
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

const listenMock = vi.mocked(listen);
const listProfilesMock = vi.mocked(listVisibleEnabledAgentProfiles);
const getLastUsedLaunchMock = vi.mocked(getLastUsedAgentLaunch);
const getBranchesMock = vi.mocked(getLaunchProjectGitBranches);
const listModelsMock = vi.mocked(listAgentProfileModels);
const saveAttachmentMock = vi.mocked(saveAgentAttachment);
const startStandaloneMock = vi.mocked(startStandaloneAgentSession);
const sendMessageMock = vi.mocked(sendAgentMessage);
const deleteSessionMock = vi.mocked(deleteAgentSession);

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

const MULTILINE_SETUP =
  "  pnpm install --frozen-lockfile  \n\n  pnpm --filter web build --very-long-flag \r\n pnpm test ";

const DEMO_PROJECT: SingleWindowDraftProject = {
  id: 42,
  name: "RedWhisk",
  path: "/tmp/redwhisk",
  worktreeSetupCommand: MULTILINE_SETUP,
};

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function captureStandaloneProgressListener() {
  const handlers = new Map<string, (event: { payload: unknown }) => void>();
  listenMock.mockImplementation(async (name, handler) => {
    handlers.set(name, handler as (event: { payload: unknown }) => void);
    return vi.fn<() => void>();
  });
  return {
    emit(payload: StandaloneSessionStartProgressEvent) {
      act(() => {
        handlers.get(STANDALONE_SESSION_START_PROGRESS_EVENT)?.({ payload });
      });
    },
  };
}

describe("buildStandaloneSessionStartContext", () => {
  it("normalizes hasWorktreeInclude and preserves draft submission metadata", () => {
    const withInclude = buildStandaloneSessionStartContext({
      workspaceMode: "worktree",
      targetBranch: "main",
      hasWorktreeInclude: true,
      worktreeSetupCommand: "pnpm install",
      displayMode: "json",
      agentName: "Codex",
      modelId: "gpt-5.3-codex",
      initialMessage: "hello",
    });
    expect(withInclude).toEqual({
      workspaceMode: "worktree",
      targetBranch: "main",
      hasWorktreeInclude: true,
      worktreeSetupCommand: "pnpm install",
      displayMode: "json",
      agentName: "Codex",
      modelId: "gpt-5.3-codex",
      initialMessage: "hello",
    });

    const withoutInclude = buildStandaloneSessionStartContext({
      workspaceMode: "current_branch",
      targetBranch: "main",
      displayMode: "tui",
      agentName: "OpenCode",
      modelId: null,
      initialMessage: "hi",
    });
    expect(withoutInclude.hasWorktreeInclude).toBe(false);
    expect(withoutInclude.worktreeSetupCommand).toBeUndefined();
  });
});

describe("SingleWindowDraftView step progress dialog", () => {
  beforeEach(() => {
    resetStandaloneCreatePreferencesForTests();
    clearAgentSkillsCacheForTesting();
    listenMock.mockReset();
    listenMock.mockResolvedValue(vi.fn<() => void>());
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
    listProfilesMock.mockResolvedValue([
      CODEX_JSON_PROFILE,
      OPENCODE_TUI_PROFILE,
    ]);
    getBranchesMock.mockReset();
    getBranchesMock.mockResolvedValue({
      currentBranch: "main",
      localBranches: ["main", "develop", "feat/with-include"],
      hasWorktreeInclude: true,
    });
    listModelsMock.mockReset();
    listModelsMock.mockImplementation(async ({ agentProfileId }) => ({
      models:
        agentProfileId === OPENCODE_TUI_PROFILE.id
          ? [
              {
                modelId: "free-model",
                isDefault: true,
                supportedReasoningEfforts: [],
              },
            ]
          : [
              {
                modelId: "gpt-5.3-codex",
                isDefault: true,
                supportedReasoningEfforts: [],
              },
            ],
      isReadOnly: false,
      capabilities: {
        modelTypeLabel: "Model",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: false,
        supportsModes: false,
        supportsTuiResume: false,
      },
    }));
    saveAttachmentMock.mockReset();
    startStandaloneMock.mockReset();
    sendMessageMock.mockReset();
    deleteSessionMock.mockReset();
    deleteSessionMock.mockResolvedValue({ sessionId: 501 });
    dialogMocks.open.mockReset();
    dialogMocks.open.mockResolvedValue(null);
  });

  it("JSON + Worktree + .worktreeinclude 渲染 5 步 StepProgressDialog，禁止关闭、折叠长多行命令与消息并完整推进", async () => {
    const user = userEvent.setup();
    const progress = captureStandaloneProgressListener();
    const pendingStart = createDeferred<{ sessionId: number }>();
    const pendingSend = createDeferred<void>();
    const onSessionCreated = vi.fn();

    startStandaloneMock.mockReturnValueOnce(pendingStart.promise);
    sendMessageMock.mockReturnValueOnce(pendingSend.promise);

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={onSessionCreated}
        />
      </I18nProvider>,
    );

    await screen.findByRole("combobox", { name: "基分支" });
    const modelTrigger = screen.getByRole("combobox", { name: "选择模型" });
    await waitFor(() => {
      expect(modelTrigger).toHaveTextContent("gpt-5.3-codex");
    });

    const multilineDraft = "实现步骤进度\n补充集成验证";
    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      multilineDraft,
    );
    await user.click(screen.getByRole("button", { name: "发送" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("button")).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();

    await user.keyboard("{Escape}");
    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    expect(overlay).not.toBeNull();
    if (overlay) {
      await user.click(overlay);
    }
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    expect(
      within(dialog).getByRole("heading", { name: "正在创建智能体会话…" }),
    ).toBeInTheDocument();
    expect(within(dialog).getByText("1 / 5")).toBeInTheDocument();

    const items = within(dialog).getAllByRole("listitem");
    expect(items.map((item) => item.dataset.stepKey)).toEqual([
      "creating_worktree",
      "copying_worktree_includes",
      "running_setup_command",
      "starting_session",
      "sending_initial_message",
    ]);
    expect(items[0]).toHaveAttribute("aria-current", "step");
    expect(within(items[0]).getByText("基于 main")).toBeInTheDocument();
    expect(within(items[1]).getByText("复制包含清单")).toBeInTheDocument();
    expect(within(items[1]).getByText(".worktreeinclude")).toBeInTheDocument();

    const foldedSetup =
      "pnpm install --frozen-lockfile ; pnpm --filter web build --very-long-flag ; pnpm test";
    const setupDetail = within(items[2]).getByText(foldedSetup);
    expect(setupDetail).toHaveClass("truncate");
    expect(setupDetail).toHaveAttribute("title", MULTILINE_SETUP.trim());

    expect(
      within(items[3]).getByText("Codex · gpt-5.3-codex"),
    ).toBeInTheDocument();

    const msgDetail = within(items[4]).getByText("实现步骤进度 ; 补充集成验证");
    expect(msgDetail).toHaveClass("truncate");
    expect(msgDetail).toHaveAttribute("title", multilineDraft);

    const submittedRequestId =
      startStandaloneMock.mock.calls[0]?.[0]?.requestId;
    expect(submittedRequestId).toEqual(expect.any(String));

    // 不匹配的 requestId 不得推进步骤
    progress.emit({
      requestId: "other-req",
      projectId: 42,
      phase: "starting_session",
    });
    expect(within(dialog).getByText("1 / 5")).toBeInTheDocument();

    const realWorktreeCmd = "git worktree add -B sa-1 '/tmp/ws dir/wt-1' main";
    progress.emit({
      requestId: submittedRequestId!,
      projectId: 42,
      phase: "creating_worktree",
      command: realWorktreeCmd,
    });
    expect(await within(dialog).findByText(realWorktreeCmd)).toHaveAttribute(
      "title",
      realWorktreeCmd,
    );
    expect(within(dialog).queryByText("基于 main")).not.toBeInTheDocument();
    expect(within(dialog).getByText("1 / 5")).toBeInTheDocument();

    progress.emit({
      requestId: submittedRequestId!,
      projectId: 42,
      phase: "copying_worktree_includes",
      command: ".worktreeinclude",
    });
    await waitFor(() =>
      expect(within(dialog).getByText("2 / 5")).toBeInTheDocument(),
    );

    progress.emit({
      requestId: submittedRequestId!,
      projectId: 42,
      phase: "running_setup_command",
      command: MULTILINE_SETUP.trim(),
    });
    await waitFor(() =>
      expect(within(dialog).getByText("3 / 5")).toBeInTheDocument(),
    );

    progress.emit({
      requestId: submittedRequestId!,
      projectId: 42,
      phase: "starting_session",
    });
    await waitFor(() =>
      expect(within(dialog).getByText("4 / 5")).toBeInTheDocument(),
    );

    await act(async () => {
      pendingStart.resolve({ sessionId: 501 });
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(within(dialog).getByText("5 / 5")).toBeInTheDocument(),
    );
    expect(within(dialog).getAllByRole("listitem")[4]).toHaveAttribute(
      "aria-current",
      "step",
    );

    await act(async () => {
      pendingSend.resolve();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(onSessionCreated).toHaveBeenCalledWith(501, 42);
  });

  it("TUI + Worktree 渲染 4 步（无发送首条消息），TUI + 当前分支渲染 1 / 1", async () => {
    const user = userEvent.setup();
    const progress = captureStandaloneProgressListener();
    const firstPending = createDeferred<{ sessionId: number }>();
    const onSessionCreated = vi.fn();

    startStandaloneMock.mockReturnValueOnce(firstPending.promise);

    const view = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={onSessionCreated}
        />
      </I18nProvider>,
    );

    await screen.findByRole("combobox", { name: "基分支" });
    await user.click(screen.getByRole("combobox", { name: "选择模型" }));
    await user.click(await screen.findByRole("button", { name: "OpenCode" }));
    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("free-model");
    });
    await user.keyboard("{Escape}");

    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "TUI Worktree 测试",
    );
    await user.click(screen.getByRole("button", { name: "发送" }));

    const dialog1 = await screen.findByRole("dialog");
    expect(within(dialog1).getByText("1 / 4")).toBeInTheDocument();
    expect(
      within(dialog1)
        .getAllByRole("listitem")
        .map((item) => item.dataset.stepKey),
    ).toEqual([
      "creating_worktree",
      "copying_worktree_includes",
      "running_setup_command",
      "starting_session",
    ]);
    expect(within(dialog1).queryByText("发送首条消息")).not.toBeInTheDocument();
    expect(
      within(dialog1).getByText("OpenCode · free-model"),
    ).toBeInTheDocument();

    const req1 = startStandaloneMock.mock.calls[0]?.[0]?.requestId;
    progress.emit({
      requestId: req1!,
      projectId: 42,
      phase: "starting_session",
    });
    await waitFor(() =>
      expect(within(dialog1).getByText("4 / 4")).toBeInTheDocument(),
    );

    await act(async () => {
      firstPending.resolve({ sessionId: 601 });
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(onSessionCreated).toHaveBeenCalledWith(601, 42);
    view.unmount();

    // TUI + 当前分支：即使 hasWorktreeInclude=true 且有 setup 命令仍仅 1 / 1
    resetStandaloneCreatePreferencesForTests();
    const secondPending = createDeferred<{ sessionId: number }>();
    startStandaloneMock.mockReturnValueOnce(secondPending.promise);

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={DEMO_PROJECT}
          onSessionCreated={onSessionCreated}
        />
      </I18nProvider>,
    );

    await screen.findByRole("combobox", { name: "基分支" });
    await user.click(screen.getByRole("button", { name: "当前分支 (main)" }));
    await user.click(screen.getByRole("combobox", { name: "选择模型" }));
    await user.click(await screen.findByRole("button", { name: "OpenCode" }));
    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "选择模型" }),
      ).toHaveTextContent("free-model");
    });
    await user.keyboard("{Escape}");

    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "TUI 当前分支测试",
    );
    await user.click(screen.getByRole("button", { name: "发送" }));

    const dialog2 = await screen.findByRole("dialog");
    expect(within(dialog2).getByText("1 / 1")).toBeInTheDocument();
    const singleItems = within(dialog2).getAllByRole("listitem");
    expect(singleItems.map((item) => item.dataset.stepKey)).toEqual([
      "starting_session",
    ]);
    expect(singleItems[0]).toHaveAttribute("aria-current", "step");

    await act(async () => {
      secondPending.resolve({ sessionId: 602 });
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("主仓无清单时动态插步 copying_worktree_includes、乱序不回退并验证英文文案", async () => {
    const user = userEvent.setup();
    const progress = captureStandaloneProgressListener();
    const pendingStart = createDeferred<{ sessionId: number }>();

    getBranchesMock.mockResolvedValue({
      currentBranch: "main",
      localBranches: ["main", "feat/with-include"],
      hasWorktreeInclude: false,
    });
    startStandaloneMock.mockReturnValueOnce(pendingStart.promise);
    sendMessageMock.mockResolvedValueOnce(undefined);

    render(
      <I18nProvider fixedLocale="en">
        <SingleWindowDraftView
          project={{ ...DEMO_PROJECT, worktreeSetupCommand: "pnpm install" }}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    await screen.findByRole("combobox", { name: "Base branch" });
    await selectShadcnOption(user, screen, "Base branch", "feat/with-include");
    await user.type(
      screen.getByRole("textbox", { name: "Message input" }),
      "Verify fallback include",
    );
    await user.click(screen.getByRole("button", { name: "Send" }));

    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("heading", { name: "Starting agent session…" }),
    ).toBeInTheDocument();
    expect(within(dialog).getByText("1 / 4")).toBeInTheDocument();
    expect(
      within(dialog).getByText("From feat/with-include"),
    ).toBeInTheDocument();
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((item) => item.dataset.stepKey),
    ).toEqual([
      "creating_worktree",
      "running_setup_command",
      "starting_session",
      "sending_initial_message",
    ]);

    const reqId = startStandaloneMock.mock.calls[0]?.[0]?.requestId;
    progress.emit({
      requestId: reqId!,
      projectId: 42,
      phase: "copying_worktree_includes",
      command: ".worktreeinclude",
    });
    await waitFor(() =>
      expect(within(dialog).getByText("2 / 5")).toBeInTheDocument(),
    );
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((item) => item.dataset.stepKey),
    ).toEqual([
      "creating_worktree",
      "copying_worktree_includes",
      "running_setup_command",
      "starting_session",
      "sending_initial_message",
    ]);
    expect(within(dialog).getByText("Copy included files")).toBeInTheDocument();

    progress.emit({
      requestId: reqId!,
      projectId: 42,
      phase: "starting_session",
    });
    await waitFor(() =>
      expect(within(dialog).getByText("4 / 5")).toBeInTheDocument(),
    );

    // 乱序旧阶段不回退但原地替换命令
    progress.emit({
      requestId: reqId!,
      projectId: 42,
      phase: "creating_worktree",
      command: "git worktree add -B sa-en /tmp/wt-en feat/with-include",
    });
    expect(
      await within(dialog).findByText(
        "git worktree add -B sa-en /tmp/wt-en feat/with-include",
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByText("4 / 5")).toBeInTheDocument();

    await act(async () => {
      pendingStart.resolve({ sessionId: 701 });
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("提交失败关闭弹窗并保留草稿与错误提示，重试从 1 / 5 重新开始不残留旧阶段", async () => {
    const user = userEvent.setup();
    const progress = captureStandaloneProgressListener();
    const firstPending = createDeferred<{ sessionId: number }>();
    const retryStart = createDeferred<{ sessionId: number }>();
    const retrySend = createDeferred<void>();

    startStandaloneMock
      .mockReturnValueOnce(firstPending.promise)
      .mockReturnValueOnce(retryStart.promise);
    sendMessageMock.mockReturnValueOnce(retrySend.promise);

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={{ ...DEMO_PROJECT, worktreeSetupCommand: "pnpm install" }}
          onSessionCreated={vi.fn()}
        />
      </I18nProvider>,
    );

    await screen.findByRole("combobox", { name: "基分支" });
    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "失败重试保留草稿",
    );
    await user.click(screen.getByRole("button", { name: "发送" }));

    const firstDialog = await screen.findByRole("dialog");
    const firstReqId = startStandaloneMock.mock.calls[0]?.[0]?.requestId;
    progress.emit({
      requestId: firstReqId!,
      projectId: 42,
      phase: "creating_worktree",
      command: "git worktree add -B sa-stale /tmp/wt-stale main",
    });
    progress.emit({
      requestId: firstReqId!,
      projectId: 42,
      phase: "running_setup_command",
      command: "pnpm install",
    });
    await waitFor(() =>
      expect(within(firstDialog).getByText("3 / 5")).toBeInTheDocument(),
    );

    await act(async () => {
      firstPending.reject(new Error("worktree setup failed"));
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "worktree setup failed",
    );
    expect(screen.getByRole("textbox", { name: "消息输入" })).toHaveValue(
      "失败重试保留草稿",
    );

    // 重试提交：从 1 / 5 与 "基于 main" 重新开始，不残留上次事件命令或阶段
    await user.click(screen.getByRole("button", { name: "发送" }));
    const retryDialog = await screen.findByRole("dialog");
    expect(within(retryDialog).getByText("1 / 5")).toBeInTheDocument();
    expect(within(retryDialog).getByText("基于 main")).toBeInTheDocument();
    expect(
      within(retryDialog).queryByText(
        "git worktree add -B sa-stale /tmp/wt-stale main",
      ),
    ).not.toBeInTheDocument();
    expect(within(retryDialog).getAllByRole("listitem")[0]).toHaveAttribute(
      "aria-current",
      "step",
    );

    // 进入末步发送首条消息失败同样关闭弹窗并回收孤儿会话
    await act(async () => {
      retryStart.resolve({ sessionId: 801 });
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(within(retryDialog).getByText("5 / 5")).toBeInTheDocument(),
    );

    await act(async () => {
      retrySend.reject(new Error("send initial failed"));
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("send initial failed");
    expect(screen.getByRole("textbox", { name: "消息输入" })).toHaveValue(
      "失败重试保留草稿",
    );
    expect(deleteSessionMock).toHaveBeenCalledWith({
      projectId: 42,
      sessionId: 801,
      deleteWorktree: true,
    });
  });
});
