// @vitest-environment jsdom
import { createRef } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { clearAgentSkillsCacheForTesting } from "../../../shared/agent-skills/use-agent-skills";
import type { MessageStreamState } from "../message-stream/message-stream-types";
import { SessionSubagentTabView } from "../session-workspace/session-subagent-tab-view";
import {
  SingleWindowDraftView,
  type SingleWindowDraftProject,
} from "../single-window/single-window-draft-view";
import { AgentComposer } from "./agent-composer";
import { UnifiedComposerShell } from "./unified-composer-shell";
import { clearAgentModelsCacheForTest } from "./agent-models-cache";
import { clearAgentSlashCommandsCacheForTest } from "./agent-slash-commands-cache";
import { clearComposerDraftCacheForTest } from "./use-agent-composer";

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
    cancelAgentTurn: vi.fn(),
    listAgentModels: vi.fn(),
    listAgentProfileModels: vi.fn(),
    saveAgentAttachment: vi.fn(),
    sendAgentMessage: vi.fn(),
    setAgentModel: vi.fn(),
    setAgentThinking: vi.fn(),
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

vi.mock("../../../shared/agent-skills/agent-skill-commands", () => ({
  AGENT_SKILLS_UPDATED_EVENT: "agent-skills-updated",
  listAgentSkills: vi.fn().mockResolvedValue({
    skills: [],
    globalStatus: "ready",
    projectStatus: "ready",
    lastError: null,
  }),
  refreshAgentSkills: vi.fn().mockResolvedValue({ changedCount: 0 }),
  reconcileSavedAgentSkills: vi.fn(),
  subscribeAgentSkillsUpdated: vi.fn(() => () => {}),
}));

vi.mock("../agent-slash-commands", () => ({
  listAgentSlashCommands: vi.fn().mockResolvedValue({
    commands: [],
    availability: "pending_connection",
  }),
}));

const {
  cancelAgentTurn,
  listAgentModels,
  listAgentProfileModels,
  saveAgentAttachment,
  sendAgentMessage,
  startStandaloneAgentSession,
} = await import("../agent-session-commands");
const { getLaunchProjectGitBranches, listVisibleEnabledAgentProfiles } =
  await import("../session-create/standalone-session-commands");

const cancelAgentTurnMock = vi.mocked(cancelAgentTurn);
const listAgentModelsMock = vi.mocked(listAgentModels);
const listAgentProfileModelsMock = vi.mocked(listAgentProfileModels);
const saveAgentAttachmentMock = vi.mocked(saveAgentAttachment);
const sendAgentMessageMock = vi.mocked(sendAgentMessage);
const startStandaloneAgentSessionMock = vi.mocked(startStandaloneAgentSession);
const getLaunchProjectGitBranchesMock = vi.mocked(getLaunchProjectGitBranches);
const listVisibleEnabledAgentProfilesMock = vi.mocked(
  listVisibleEnabledAgentProfiles,
);

const DEFAULT_MODELS_RESPONSE = {
  capabilities: {
    modelTypeLabel: "Codex",
    canShowModel: true,
    supportsModelSwitching: true,
    supportsReasoningEffort: true,
    supportsModes: true,
    supportsTuiResume: false,
  },
  models: [
    {
      modelId: "gpt-5",
      displayName: "GPT-5",
      isDefault: true,
      defaultReasoningEffort: "high",
      supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
    },
  ],
};

function renderAgentComposer(
  overrides: Partial<Parameters<typeof AgentComposer>[0]> = {},
) {
  return render(
    <I18nProvider fixedLocale="zh">
      <AgentComposer
        projectId={1}
        sessionId={11}
        turnStatus="idle"
        usage={null}
        currentModelId="gpt-5"
        {...overrides}
      />
    </I18nProvider>,
  );
}

beforeEach(() => {
  dialogMocks.open.mockReset();
  cancelAgentTurnMock.mockReset();
  listAgentModelsMock.mockReset();
  listAgentProfileModelsMock.mockReset();
  saveAgentAttachmentMock.mockReset();
  sendAgentMessageMock.mockReset();
  startStandaloneAgentSessionMock.mockReset();
  getLaunchProjectGitBranchesMock.mockReset();
  listVisibleEnabledAgentProfilesMock.mockReset();
  clearComposerDraftCacheForTest();
  clearAgentModelsCacheForTest();
  clearAgentSlashCommandsCacheForTest();
  clearAgentSkillsCacheForTesting();
  listAgentModelsMock.mockResolvedValue(DEFAULT_MODELS_RESPONSE);
  listAgentProfileModelsMock.mockResolvedValue(DEFAULT_MODELS_RESPONSE);
  listVisibleEnabledAgentProfilesMock.mockResolvedValue([
    {
      id: 1,
      name: "Codex",
      agentType: "codex",
      displayMode: "json",
      isDefault: true,
      enabled: true,
    } as never,
  ]);
  getLaunchProjectGitBranchesMock.mockResolvedValue({
    currentBranch: "main",
    localBranches: ["main"],
  });
  sendAgentMessageMock.mockResolvedValue(undefined);
  cancelAgentTurnMock.mockResolvedValue(undefined);
});

describe("UnifiedComposerShell & AgentComposer", () => {
  it("renders steer bar only when steerTargetName is non-empty and non-whitespace", async () => {
    const { container, rerender } = renderAgentComposer();

    await screen.findByRole("combobox", { name: "选择模型" });
    expect(container.querySelector(".composer-steer-bar")).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentComposer
          projectId={1}
          sessionId={11}
          turnStatus="idle"
          usage={null}
          currentModelId="gpt-5"
          steerTargetName="审查者 A"
        />
      </I18nProvider>,
    );
    const steerBar = container.querySelector(".composer-steer-bar");
    expect(steerBar).not.toBeNull();
    expect(steerBar).toHaveTextContent("插话给 审查者 A");

    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentComposer
          projectId={1}
          sessionId={11}
          turnStatus="idle"
          usage={null}
          currentModelId="gpt-5"
          steerTargetName="   "
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".composer-steer-bar")).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentComposer
          projectId={1}
          sessionId={11}
          turnStatus="idle"
          usage={null}
          currentModelId="gpt-5"
          steerTargetName={null}
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".composer-steer-bar")).toBeNull();
  });

  it("uses onCustomSubmit when provided (supporting text or saved attachment and clearing state) and defaults to sendAgentMessage when omitted", async () => {
    const user = userEvent.setup();
    const onCustomSubmit = vi.fn().mockResolvedValue(undefined);
    dialogMocks.open.mockResolvedValueOnce("/tmp/spec.md");
    saveAgentAttachmentMock.mockResolvedValueOnce({
      path: "/data/att/spec.md",
      displayName: "spec.md",
      kind: "text",
    });

    const { rerender } = renderAgentComposer({
      onCustomSubmit,
      turnStatus: "idle",
    });
    await screen.findByRole("combobox", { name: "选择模型" });

    // 无文本也无附件时禁用发送且 Enter 不触发提交
    const sendButton = screen.getByRole("button", { name: "发送消息" });
    expect(sendButton).toBeDisabled();
    const textarea = screen.getByRole("textbox", { name: "消息输入" });
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onCustomSubmit).not.toHaveBeenCalled();

    // 仅添加已落盘附件（无文本）即可经 onCustomSubmit 提交并清理附件
    await user.click(screen.getByRole("button", { name: "添加附件" }));
    expect(await screen.findByText("spec.md")).toBeInTheDocument();
    expect(sendButton).toBeEnabled();
    await user.click(sendButton);

    await waitFor(() =>
      expect(screen.queryByText("spec.md")).not.toBeInTheDocument(),
    );
    expect(onCustomSubmit).toHaveBeenCalledTimes(1);
    expect(onCustomSubmit).toHaveBeenLastCalledWith({
      message: "",
      attachments: [
        expect.objectContaining({
          displayName: "spec.md",
          savedPath: "/data/att/spec.md",
          status: "saved",
        }),
      ],
    });

    // running 态下带文本也可走 onCustomSubmit 而不走默认排队/发送，且在提交中重复 Enter 不并发触发
    let resolveInFlight: () => void = () => {};
    const deferredSubmit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveInFlight = resolve;
        }),
    );

    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentComposer
          projectId={1}
          sessionId={11}
          turnStatus="running"
          usage={null}
          currentModelId="gpt-5"
          onCustomSubmit={deferredSubmit}
        />
      </I18nProvider>,
    );

    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "继续重构",
    );
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "消息输入" }), {
      key: "Enter",
    });
    expect(deferredSubmit).toHaveBeenCalledTimes(1);
    expect(sendAgentMessageMock).not.toHaveBeenCalled();

    resolveInFlight();
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "消息输入" })).toHaveValue(""),
    );

    // 先写入非空文本再切换只读态，确保锁死 use-agent-composer.ts 的 isReadOnly || 守卫
    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "不可提交内容",
    );
    expect(screen.getByRole("textbox", { name: "消息输入" })).toHaveValue(
      "不可提交内容",
    );

    // isReadOnly 时即便有输入与 onCustomSubmit，Enter 也不触发提交且发送按钮 disabled
    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentComposer
          projectId={1}
          sessionId={11}
          turnStatus="idle"
          usage={null}
          currentModelId="gpt-5"
          isReadOnly={true}
          onCustomSubmit={deferredSubmit}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("textbox", { name: "消息输入" })).toHaveValue(
      "不可提交内容",
    );
    expect(screen.getByRole("button", { name: "发送消息" })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("textbox", { name: "消息输入" }), {
      key: "Enter",
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(deferredSubmit).toHaveBeenCalledTimes(1);

    // 省略 onCustomSubmit 时走默认会话发送（恢复可编辑后清空残留输入）
    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentComposer
          projectId={1}
          sessionId={12}
          turnStatus="idle"
          usage={null}
          currentModelId="gpt-5"
        />
      </I18nProvider>,
    );
    await user.clear(screen.getByRole("textbox", { name: "消息输入" }));
    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "默认发送",
    );
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "消息输入" })).toHaveValue(""),
    );
    expect(sendAgentMessageMock).toHaveBeenCalledTimes(1);
    expect(sendAgentMessageMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 12,
      message: "默认发送",
      attachments: [],
    });

    // onCustomSubmit 失败时保留输入并展示错误
    const failingSubmit = vi
      .fn()
      .mockRejectedValueOnce(new Error("自定义发送失败"));
    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentComposer
          projectId={1}
          sessionId={13}
          turnStatus="idle"
          usage={null}
          currentModelId="gpt-5"
          onCustomSubmit={failingSubmit}
        />
      </I18nProvider>,
    );
    const input = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(input, "保留输入");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    expect(await screen.findByText("自定义发送失败")).toBeInTheDocument();
    expect(input).toHaveValue("保留输入");
  });

  it("enables send and allows Enter submission when onCustomSubmit is omitted and only saved attachments exist", async () => {
    const user = userEvent.setup();
    dialogMocks.open.mockResolvedValueOnce("/tmp/only-attachment.md");
    saveAgentAttachmentMock.mockResolvedValueOnce({
      path: "/data/att/only-attachment.md",
      displayName: "only-attachment.md",
      kind: "text",
    });

    renderAgentComposer({
      turnStatus: "idle",
      isReadOnly: false,
    });
    await screen.findByRole("combobox", { name: "选择模型" });

    const textarea = screen.getByRole("textbox", { name: "消息输入" });
    expect(textarea).toHaveValue("");

    await user.click(screen.getByRole("button", { name: "添加附件" }));
    expect(await screen.findByText("only-attachment.md")).toBeInTheDocument();

    expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled();

    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => {
      expect(sendAgentMessageMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 11,
        message: "",
        attachments: [
          {
            path: "/data/att/only-attachment.md",
            displayName: "only-attachment.md",
            kind: "text",
          },
        ],
      });
    });
  });

  it("UnifiedComposerShell merges custom className and defaults error role to status", () => {
    const textareaRef = createRef<HTMLTextAreaElement>();
    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <UnifiedComposerShell
          className="custom-shell"
          triggerMenuProps={{
            open: false,
            kind: "skill",
            skills: [],
            commands: [],
            highlightedIndex: 0,
            onHighlightIndex: vi.fn(),
            onSelectSkill: vi.fn(),
            onSelectCommand: vi.fn(),
          }}
          attachments={[]}
          onRemoveAttachment={vi.fn()}
          textareaRef={textareaRef}
          text=""
          placeholder="输入"
          onTextareaChange={vi.fn()}
          onSyncCursor={vi.fn()}
          onCompositionStart={vi.fn()}
          onCompositionEnd={vi.fn()}
          onTextareaKeyDown={vi.fn()}
          errors={[{ id: "default-role", text: "普通错误" }]}
          controls={<div />}
        />
      </I18nProvider>,
    );

    const form = container.querySelector("form.agents-composer.rw-composer");
    expect(form).toHaveClass("custom-shell");
    const statusError = screen.getByRole("status");
    expect(statusError).toHaveTextContent("普通错误");
  });

  it("UnifiedComposerShell does not render notice when isReadOnly is false even with non-empty readOnlyReason", () => {
    const textareaRef = createRef<HTMLTextAreaElement>();
    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <UnifiedComposerShell
          triggerMenuProps={{
            open: false,
            kind: "skill",
            skills: [],
            commands: [],
            highlightedIndex: 0,
            onHighlightIndex: vi.fn(),
            onSelectSkill: vi.fn(),
            onSelectCommand: vi.fn(),
          }}
          attachments={[]}
          onRemoveAttachment={vi.fn()}
          textareaRef={textareaRef}
          text=""
          placeholder="输入"
          onTextareaChange={vi.fn()}
          onSyncCursor={vi.fn()}
          onCompositionStart={vi.fn()}
          onCompositionEnd={vi.fn()}
          onTextareaKeyDown={vi.fn()}
          isReadOnly={false}
          readOnlyReason="只读原因"
          controls={<div />}
        />
      </I18nProvider>,
    );

    expect(container.querySelector(".agents-composer__notice")).toBeNull();
    expect(screen.queryByText("只读原因")).not.toBeInTheDocument();
  });

  it("supports attachment add/remove, read-only blocking, and running turn cancel via UnifiedComposerShell", async () => {
    const user = userEvent.setup();
    dialogMocks.open.mockResolvedValueOnce("/tmp/notes.txt");
    saveAgentAttachmentMock.mockResolvedValueOnce({
      path: "/data/att/notes.txt",
      displayName: "notes.txt",
      kind: "text",
    });

    const { container, rerender } = renderAgentComposer({
      turnStatus: "running",
      isReadOnly: false,
    });
    await screen.findByRole("combobox", { name: "选择模型" });
    expect(container.querySelector(".rw-composer")).not.toBeNull();

    // 添加再移除附件
    await user.click(screen.getByRole("button", { name: "添加附件" }));
    expect(await screen.findByText("notes.txt")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "移除附件 notes.txt" }),
    );
    expect(screen.queryByText("notes.txt")).not.toBeInTheDocument();

    // 运行中取消
    await user.click(screen.getByRole("button", { name: "终止当前任务" }));
    expect(cancelAgentTurnMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 11,
    });

    // 只读态拦截输入与附件
    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentComposer
          projectId={1}
          sessionId={11}
          turnStatus="idle"
          usage={null}
          currentModelId="gpt-5"
          isReadOnly={true}
          readOnlyReason="会话已归档"
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("textbox", { name: "消息输入" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "添加附件" })).toBeDisabled();
    expect(screen.getByText("会话已归档")).toBeInTheDocument();
  });
});

describe("SingleWindowDraftView UnifiedComposerShell integration", () => {
  it("uses UnifiedComposerShell and Plus attachment icon while supporting attach and submit", async () => {
    const user = userEvent.setup();
    dialogMocks.open.mockResolvedValueOnce("/tmp/draft-file.ts");
    startStandaloneAgentSessionMock.mockResolvedValueOnce({ sessionId: 99 });
    saveAgentAttachmentMock.mockResolvedValueOnce({
      path: "/data/att/99/draft-file.ts",
      displayName: "draft-file.ts",
      kind: "text",
    });
    const onSessionCreated = vi.fn();

    const project: SingleWindowDraftProject = {
      id: 7,
      name: "RedWhisk",
      path: "/tmp/redwhisk",
    };

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowDraftView
          project={project}
          initialProfiles={[
            {
              id: 1,
              name: "Codex",
              agentType: "codex",
              displayMode: "json",
              isDefault: true,
              enabled: true,
            } as never,
          ]}
          onSessionCreated={onSessionCreated}
        />
      </I18nProvider>,
    );

    expect(
      container.querySelector("form.agents-composer.rw-composer"),
    ).not.toBeNull();
    const attachBtn = screen.getByRole("button", { name: "添加附件" });
    expect(attachBtn.querySelector(".lucide-plus")).not.toBeNull();
    expect(attachBtn.querySelector(".lucide-paperclip")).toBeNull();

    await user.click(attachBtn);
    expect(await screen.findByText("draft-file.ts")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "移除附件 draft-file.ts" }),
    );
    expect(screen.queryByText("draft-file.ts")).not.toBeInTheDocument();

    // 保留 / 触发菜单
    await user.type(screen.getByRole("textbox", { name: "消息输入" }), "/");
    expect(
      container.querySelector(".agents-composer__trigger-menu"),
    ).not.toBeNull();
    await user.clear(screen.getByRole("textbox", { name: "消息输入" }));

    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "启动新任务",
    );
    await user.click(screen.getByRole("button", { name: "发送" }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "发送" })).toBeEnabled(),
    );
    expect(sendAgentMessageMock).toHaveBeenCalledTimes(1);
    expect(onSessionCreated).toHaveBeenCalledWith(99, 7);
  });
});

describe("SessionSubagentTabView read-only boundary", () => {
  it("remains a pure read-only stream without UnifiedComposerShell or AgentComposer inputs", () => {
    const emptyState: MessageStreamState = {
      entries: [],
      turnStatus: "idle",
      usage: null,
      pendingPermissions: [],
      mode: null,
      model: null,
      effort: null,
      lastSeq: null,
      lastError: null,
      turnInterrupted: false,
      interruptedStopReason: null,
      subagentInterrupted: false,
      subagents: [],
      isInitialized: true,
      expandedEntryIds: [],
      entryLoadErrors: {},
      unclaimedUserEchoId: null,
    };

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <SessionSubagentTabView
          subagentId="sub-1"
          subagent={{
            subagentId: "sub-1",
            title: "子任务检查",
            status: "running",
            isRunning: true,
            latestSummary: null,
            lastActivityOrder: 1,
            endedOrder: null,
            startedAtMs: Date.now() - 2000,
            endedAtMs: null,
            ordinal: 1,
          }}
          streamState={emptyState}
          agentType="codex"
          isActive={true}
          sessionFileLinks={undefined}
          onBackToMain={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(container.querySelector(".rw-composer")).toBeNull();
    expect(container.querySelector(".agents-composer")).toBeNull();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });
});
