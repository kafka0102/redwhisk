import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TFunction } from "i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import type { AgentMessageAttachment } from "../agent-session-commands";
import { createInitialState } from "../message-stream/message-stream-reducer";
import type { TurnStatus } from "../message-stream/message-stream-types";
import { AgentSessionView } from "../session-pane/agent-session-view";
import { AgentComposer } from "./agent-composer";
import { clearAgentModelsCacheForTest } from "./agent-models-cache";
import { clearAgentSlashCommandsCacheForTest } from "./agent-slash-commands-cache";
import { steerOrStartRunningTurn } from "./steer-running-turn";
import {
  deleteQueuedFollowUpEntry,
  useQueuedFollowUp,
} from "./composer-queued-follow-up";
import {
  clearComposerDraftCacheForTest,
  useAgentComposer,
  type UseAgentComposerResult,
} from "./use-agent-composer";

const dialogMocks = vi.hoisted(() => ({
  open: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: dialogMocks.open,
}));

vi.mock("../../../shared/paths/use-home-path", () => ({
  useHomePath: () => "/Users/test",
}));

vi.mock("../message-stream/agent-message-stream", () => ({
  AgentMessageStreamView: () => <div data-testid="mock-message-stream" />,
}));

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    cancelAgentTurn: vi.fn(),
    listAgentModels: vi.fn(),
    listAgentModes: vi.fn(),
    resumeAgentSession: vi.fn(),
    saveAgentAttachment: vi.fn(),
    sendAgentMessage: vi.fn(),
    setAgentModel: vi.fn(),
    setAgentThinking: vi.fn(),
    steerAgentTurn: vi.fn(),
  };
});

vi.mock("../session-create/standalone-session-commands", () => ({
  listVisibleEnabledAgentProfiles: vi.fn(async () => []),
}));

vi.mock("../../../shared/agent-skills/agent-skill-commands", () => ({
  AGENT_SKILLS_UPDATED_EVENT: "agent-skills-updated",
  listAgentSkills: vi.fn(async () => ({ skills: [] })),
  refreshAgentSkills: vi.fn(async () => ({ changedCount: 0 })),
  reconcileSavedAgentSkills: vi.fn(),
  subscribeAgentSkillsUpdated: vi.fn(() => () => {}),
}));

vi.mock("../agent-slash-commands", () => ({
  listAgentSlashCommands: vi.fn(async () => ({
    commands: [],
    status: "ready",
  })),
}));

const {
  listAgentModels,
  saveAgentAttachment,
  sendAgentMessage,
  steerAgentTurn,
} = await import("../agent-session-commands");

const sendAgentMessageMock = vi.mocked(sendAgentMessage);
const steerAgentTurnMock = vi.mocked(steerAgentTurn);
const saveAgentAttachmentMock = vi.mocked(saveAgentAttachment);
const listAgentModelsMock = vi.mocked(listAgentModels);

const fakeT = ((key: string) => key) as unknown as TFunction;

const IMAGE_ATTACHMENT: AgentMessageAttachment = {
  path: "/data/agent-attachments/10/shot.png",
  displayName: "shot.png",
  kind: "image",
};

const PDF_ATTACHMENT: AgentMessageAttachment = {
  path: "/data/agent-attachments/10/spec.pdf",
  displayName: "spec.pdf",
  kind: "pdf",
};

interface ProbeProps {
  projectId: number;
  sessionId: number;
  turnStatus: TurnStatus;
  canSteerRunningTurn?: boolean;
  onMessageSent?: (
    message: string,
    attachments?: AgentMessageAttachment[],
  ) => void;
  onState: (state: UseAgentComposerResult) => void;
}

function ComposerProbe({
  projectId,
  sessionId,
  turnStatus,
  canSteerRunningTurn,
  onMessageSent,
  onState,
}: ProbeProps) {
  const state = useAgentComposer({
    projectId,
    sessionId,
    turnStatus,
    canSteerRunningTurn,
    onMessageSent,
  });
  onState(state);
  return <div />;
}

async function renderComposerProbe(props: Omit<ProbeProps, "onState">) {
  let latest: UseAgentComposerResult | null = null;
  const capture = (state: UseAgentComposerResult) => {
    latest = state;
  };
  const rendered = render(
    <I18nProvider fixedLocale="zh">
      <ComposerProbe {...props} onState={capture} />
    </I18nProvider>,
  );
  await act(async () => {
    await Promise.resolve();
  });
  return {
    getState: () => latest!,
    rerenderStatus: (turnStatus: TurnStatus) => {
      rendered.rerender(
        <I18nProvider fixedLocale="zh">
          <ComposerProbe {...props} turnStatus={turnStatus} onState={capture} />
        </I18nProvider>,
      );
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  clearComposerDraftCacheForTest();
  clearAgentModelsCacheForTest();
  clearAgentSlashCommandsCacheForTest();

  dialogMocks.open.mockResolvedValue(null);
  sendAgentMessageMock.mockResolvedValue(undefined);
  steerAgentTurnMock.mockResolvedValue(undefined);
  listAgentModelsMock.mockResolvedValue({
    models: [
      {
        modelId: "gpt-5",
        isDefault: true,
        supportedReasoningEfforts: [],
      },
    ],
    isReadOnly: false,
    capabilities: {
      modelTypeLabel: "Codex",
      canShowModel: true,
      supportsModelSwitching: true,
      supportsReasoningEffort: false,
      supportsModes: false,
      supportsTuiResume: false,
    },
  });
  saveAgentAttachmentMock.mockImplementation(async ({ displayName }) => ({
    path: `/data/agent-attachments/10/${displayName}`,
    displayName,
    kind: displayName.endsWith(".png")
      ? "image"
      : displayName.endsWith(".pdf")
        ? "pdf"
        : "text",
  }));
});

describe("steerOrStartRunningTurn 附件透传", () => {
  it("Steer 成功且存在附件时将 attachments 透传给 onMessageSent", async () => {
    const onMessageSent = vi.fn();
    const outcome = await steerOrStartRunningTurn({
      projectId: 1,
      sessionId: 10,
      message: "看图",
      attachments: [IMAGE_ATTACHMENT],
      onMessageSent,
      t: fakeT,
    });

    expect(outcome).toEqual({ kind: "steered" });
    expect(onMessageSent).toHaveBeenCalledWith("看图", [IMAGE_ATTACHMENT]);
  });

  it("noSteerableTurn 回落 sendAgentMessage 且存在附件时将 attachments 透传给 onMessageSent", async () => {
    steerAgentTurnMock.mockRejectedValueOnce({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: "No steerable turn",
      reason: "noSteerableTurn",
    });
    const onMessageSent = vi.fn();
    const outcome = await steerOrStartRunningTurn({
      projectId: 1,
      sessionId: 10,
      message: "",
      attachments: [PDF_ATTACHMENT],
      onMessageSent,
      t: fakeT,
    });

    expect(outcome).toEqual({ kind: "started" });
    expect(onMessageSent).toHaveBeenCalledWith("", [PDF_ATTACHMENT]);
  });

  it("无附件时 Steer 成功仅传单参数 message 给 onMessageSent", async () => {
    const onMessageSent = vi.fn();
    await steerOrStartRunningTurn({
      projectId: 1,
      sessionId: 10,
      message: "纯文本",
      attachments: [],
      onMessageSent,
      t: fakeT,
    });

    expect(onMessageSent).toHaveBeenCalledWith("纯文本");
  });
});

describe("useAgentComposer 纯附件发送与附件透传", () => {
  it("空文本 + saved 附件可正常发送并向 onMessageSent 透传附件", async () => {
    const onMessageSent = vi.fn();
    dialogMocks.open.mockResolvedValueOnce("/tmp/shot.png");
    const { getState } = await renderComposerProbe({
      projectId: 1,
      sessionId: 10,
      turnStatus: "idle",
      onMessageSent,
    });

    await act(async () => {
      await getState().handleAddAttachment();
    });
    await act(async () => {
      await getState().handleSubmit();
    });

    expect(sendAgentMessageMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
      message: "",
      attachments: [IMAGE_ATTACHMENT],
    });
    expect(onMessageSent).toHaveBeenCalledWith("", [IMAGE_ATTACHMENT]);
    expect(getState().attachments).toEqual([]);
  });

  it("空文本且仅有 error 附件时禁止发送", async () => {
    const onMessageSent = vi.fn();
    dialogMocks.open.mockResolvedValueOnce("/tmp/bad.png");
    saveAgentAttachmentMock.mockRejectedValueOnce(new Error("保存失败"));
    const { getState } = await renderComposerProbe({
      projectId: 1,
      sessionId: 10,
      turnStatus: "idle",
      onMessageSent,
    });

    await act(async () => {
      await getState().handleAddAttachment();
    });
    await act(async () => {
      await getState().handleSubmit();
    });

    expect(sendAgentMessageMock).not.toHaveBeenCalled();
    expect(onMessageSent).not.toHaveBeenCalled();
  });

  it("空文本且存在 saving 附件时阻止发送并提示上传中", async () => {
    let releaseSave!: () => void;
    dialogMocks.open.mockResolvedValueOnce("/tmp/wait.png");
    saveAgentAttachmentMock.mockReturnValueOnce(
      new Promise((resolve) => {
        releaseSave = () =>
          resolve({
            path: "/data/agent-attachments/10/wait.png",
            displayName: "wait.png",
            kind: "image",
          });
      }),
    );
    const { getState } = await renderComposerProbe({
      projectId: 1,
      sessionId: 10,
      turnStatus: "idle",
    });

    let addPromise!: Promise<void>;
    act(() => {
      addPromise = getState().handleAddAttachment();
    });
    await waitFor(() => {
      expect(getState().attachments).toHaveLength(1);
    });
    await act(async () => {
      await getState().handleSubmit();
    });

    expect(sendAgentMessageMock).not.toHaveBeenCalled();
    expect(getState().submitError).toBeTruthy();

    await act(async () => {
      releaseSave();
      await addPromise;
    });
  });

  it("空文本同时有 error 与 saved 附件时仅发送 saved 附件", async () => {
    const onMessageSent = vi.fn();
    dialogMocks.open
      .mockResolvedValueOnce("/tmp/bad.png")
      .mockResolvedValueOnce("/tmp/spec.pdf");
    saveAgentAttachmentMock
      .mockRejectedValueOnce(new Error("损坏文件"))
      .mockResolvedValueOnce({
        path: PDF_ATTACHMENT.path,
        displayName: PDF_ATTACHMENT.displayName,
        kind: PDF_ATTACHMENT.kind,
      });
    const { getState } = await renderComposerProbe({
      projectId: 1,
      sessionId: 10,
      turnStatus: "idle",
      onMessageSent,
    });

    await act(async () => {
      await getState().handleAddAttachment();
      await getState().handleAddAttachment();
    });
    await act(async () => {
      await getState().handleSubmit();
    });

    expect(sendAgentMessageMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
      message: "",
      attachments: [PDF_ATTACHMENT],
    });
    expect(onMessageSent).toHaveBeenCalledWith("", [PDF_ATTACHMENT]);
  });

  it("running 且支持 Steer 时纯附件直接插入当前 Turn 并透传 onMessageSent", async () => {
    const onMessageSent = vi.fn();
    dialogMocks.open.mockResolvedValueOnce("/tmp/shot.png");
    const { getState } = await renderComposerProbe({
      projectId: 1,
      sessionId: 10,
      turnStatus: "running",
      canSteerRunningTurn: true,
      onMessageSent,
    });

    await act(async () => {
      await getState().handleAddAttachment();
    });
    await act(async () => {
      await getState().handleSubmit();
    });

    expect(steerAgentTurnMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
      message: "",
      attachments: [IMAGE_ATTACHMENT],
    });
    expect(onMessageSent).toHaveBeenCalledWith("", [IMAGE_ATTACHMENT]);
  });

  it("running 且不支持 Steer 时纯附件入队，Turn 结束后自动发出并透传 onMessageSent", async () => {
    const onMessageSent = vi.fn();
    dialogMocks.open.mockResolvedValueOnce("/tmp/shot.png");
    const { getState, rerenderStatus } = await renderComposerProbe({
      projectId: 1,
      sessionId: 10,
      turnStatus: "running",
      canSteerRunningTurn: false,
      onMessageSent,
    });

    await act(async () => {
      await getState().handleAddAttachment();
    });
    await act(async () => {
      await getState().handleSubmit();
    });

    expect(sendAgentMessageMock).not.toHaveBeenCalled();
    expect(getState().queuedFollowUp?.message).toBe("");
    expect(getState().queuedFollowUp?.attachments).toHaveLength(1);

    rerenderStatus("idle");
    await waitFor(() => {
      expect(getState().queuedFollowUp).toBeNull();
      expect(onMessageSent).toHaveBeenCalledWith("", [IMAGE_ATTACHMENT]);
    });
    expect(sendAgentMessageMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
      message: "",
      attachments: [IMAGE_ATTACHMENT],
    });
  });

  it("未传 onMessageSent 时纯附件发送不抛错", async () => {
    dialogMocks.open.mockResolvedValueOnce("/tmp/shot.png");
    const { getState } = await renderComposerProbe({
      projectId: 1,
      sessionId: 10,
      turnStatus: "idle",
    });

    await act(async () => {
      await getState().handleAddAttachment();
    });
    await act(async () => {
      await getState().handleSubmit();
    });

    expect(sendAgentMessageMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
      message: "",
      attachments: [IMAGE_ATTACHMENT],
    });
    expect(getState().submitError).toBeNull();
  });

  it("useQueuedFollowUp 在 isReadOnly 或 submitLockRef 已锁定时不发出排队追问", async () => {
    const submitLockRef = { current: false };
    const baseProps = {
      projectId: 1,
      sessionId: 88,
      isSending: true,
      isReadOnly: false,
      submitLockRef,
      setIsSubmitting: vi.fn(),
      setSubmitError: vi.fn(),
      setText: vi.fn(),
      setAttachments: vi.fn(),
      onBeforeSend: undefined,
      onMessageSent: undefined,
      t: fakeT,
    };
    const { result, rerender } = renderHook(
      (props) => useQueuedFollowUp(props),
      { initialProps: baseProps },
    );

    act(() => {
      result.current.enqueueFollowUp("待发追问", []);
    });
    rerender({ ...baseProps, isSending: false, isReadOnly: true });
    await act(async () => {
      await Promise.resolve();
    });
    expect(sendAgentMessageMock).not.toHaveBeenCalled();
    expect(result.current.queuedFollowUp).toEqual({
      message: "待发追问",
      attachments: [],
    });

    submitLockRef.current = true;
    rerender({ ...baseProps, isSending: false, isReadOnly: false });
    await act(async () => {
      await Promise.resolve();
    });
    expect(sendAgentMessageMock).not.toHaveBeenCalled();
    expect(result.current.queuedFollowUp).toEqual({
      message: "待发追问",
      attachments: [],
    });

    // 模拟会话删除（clearComposerDraft）先清除了缓存项，解锁后 flush 直接早退不发消息。
    submitLockRef.current = false;
    deleteQueuedFollowUpEntry(88);
    rerender({
      ...baseProps,
      isSending: false,
      isReadOnly: false,
      submitLockRef: { current: false },
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(sendAgentMessageMock).not.toHaveBeenCalled();
  });
});

describe("AgentComposer 纯附件 canSend 与排队追问附件摘要", () => {
  it("isReadOnly 时即便有文本仍禁用发送按钮", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <AgentComposer
          projectId={1}
          sessionId={19}
          turnStatus="idle"
          usage={null}
          currentModelId="gpt-5"
          isReadOnly={false}
        />
      </I18nProvider>,
    );

    await screen.findByRole("combobox", { name: "选择模型" });
    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "已输入",
    );
    expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled();

    rerender(
      <I18nProvider fixedLocale="zh">
        <AgentComposer
          projectId={1}
          sessionId={19}
          turnStatus="idle"
          usage={null}
          currentModelId="gpt-5"
          isReadOnly={true}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "发送消息" })).toBeDisabled();
  });
  it("空文本 + error 附件保持发送按钮禁用且 Enter 不触发发送", async () => {
    const user = userEvent.setup();
    dialogMocks.open.mockResolvedValueOnce("/tmp/bad.png");
    saveAgentAttachmentMock.mockRejectedValueOnce(new Error("失败"));

    render(
      <I18nProvider fixedLocale="zh">
        <AgentComposer
          projectId={1}
          sessionId={20}
          turnStatus="idle"
          usage={null}
          currentModelId="gpt-5"
        />
      </I18nProvider>,
    );

    await screen.findByRole("combobox", { name: "选择模型" });
    await user.click(screen.getByRole("button", { name: "添加附件" }));
    expect(await screen.findByText("bad.png")).toBeInTheDocument();

    expect(screen.getByRole("button", { name: "发送消息" })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("textbox", { name: "消息输入" }), {
      key: "Enter",
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(sendAgentMessageMock).not.toHaveBeenCalled();
  });

  it("空文本 + saved 附件时启用发送按钮，Enter 直接发送附件且无旧提示", async () => {
    const user = userEvent.setup();
    const onMessageSent = vi.fn();
    dialogMocks.open.mockResolvedValueOnce("/tmp/shot.png");

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <AgentComposer
          projectId={1}
          sessionId={21}
          turnStatus="idle"
          usage={null}
          currentModelId="gpt-5"
          onMessageSent={onMessageSent}
        />
      </I18nProvider>,
    );

    await screen.findByRole("combobox", { name: "选择模型" });
    await user.click(screen.getByRole("button", { name: "添加附件" }));
    expect(await screen.findByText("shot.png")).toBeInTheDocument();
    expect(
      container.querySelector(".agents-composer__attachments"),
    ).not.toHaveAttribute("data-pending");
    expect(
      container.querySelector(".agents-composer__attachments-hint"),
    ).toBeNull();

    const sendButton = screen.getByRole("button", { name: "发送消息" });
    expect(sendButton).toBeEnabled();
    fireEvent.keyDown(screen.getByRole("textbox", { name: "消息输入" }), {
      key: "Enter",
    });

    await waitFor(() => {
      expect(sendAgentMessageMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 21,
        message: "",
        attachments: [IMAGE_ATTACHMENT],
      });
    });
    expect(onMessageSent).toHaveBeenCalledWith("", [IMAGE_ATTACHMENT]);
  });

  it("排队追问 chip 在文本+多附件、纯附件、纯文本三态下正确展示附件摘要与 title", async () => {
    const user = userEvent.setup();
    dialogMocks.open
      .mockResolvedValueOnce("/tmp/shot.png")
      .mockResolvedValueOnce("/tmp/spec.pdf");

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <AgentComposer
          projectId={1}
          sessionId={22}
          turnStatus="running"
          usage={null}
          currentModelId="gpt-5"
        />
      </I18nProvider>,
    );

    await screen.findByRole("combobox", { name: "选择模型" });
    const attachButton = screen.getByRole("button", { name: "添加附件" });
    await user.click(attachButton);
    await screen.findByText("shot.png");
    await user.click(attachButton);
    await screen.findByText("spec.pdf");
    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "请对比两份附件",
    );
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    const chipWithText = container.querySelector(
      ".agents-composer__chip--queued",
    );
    expect(chipWithText).not.toBeNull();
    expect(
      chipWithText?.querySelector(".agents-composer__chip-name"),
    ).toHaveTextContent("请对比两份附件");
    const badgeTwo = chipWithText?.querySelector(
      ".agents-composer__chip-attachments",
    );
    expect(badgeTwo).toHaveTextContent("2 个附件");
    expect(badgeTwo).toHaveAttribute("title", "shot.png, spec.pdf");

    // 纯附件覆盖排队：不渲染空正文节点，但清晰展示附件摘要与 title
    dialogMocks.open.mockResolvedValueOnce("/tmp/shot.png");
    await user.click(attachButton);
    await screen.findByText("shot.png");
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    const chipAttachmentOnly = container.querySelector(
      ".agents-composer__chip--queued",
    );
    expect(
      chipAttachmentOnly?.querySelector(".agents-composer__chip-name"),
    ).toBeNull();
    const badgeOne = chipAttachmentOnly?.querySelector(
      ".agents-composer__chip-attachments",
    );
    expect(badgeOne).toHaveTextContent("1 个附件");
    expect(badgeOne).toHaveAttribute("title", "shot.png");

    // 纯文本覆盖排队：不渲染附件摘要徽标
    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "只有文字",
    );
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    const chipTextOnly = container.querySelector(
      ".agents-composer__chip--queued",
    );
    expect(
      chipTextOnly?.querySelector(".agents-composer__chip-name"),
    ).toHaveTextContent("只有文字");
    expect(
      chipTextOnly?.querySelector(".agents-composer__chip-attachments"),
    ).toBeNull();
  });

  it("英文环境下排队追问附件摘要使用英文文案", async () => {
    const user = userEvent.setup();
    dialogMocks.open.mockResolvedValueOnce("/tmp/shot.png");

    const { container } = render(
      <I18nProvider fixedLocale="en">
        <AgentComposer
          projectId={1}
          sessionId={23}
          turnStatus="running"
          usage={null}
          currentModelId="gpt-5"
        />
      </I18nProvider>,
    );

    await screen.findByRole("combobox", { name: "Select model" });
    await user.click(screen.getByRole("button", { name: "Add attachment" }));
    await screen.findByText("shot.png");
    await user.click(screen.getByRole("button", { name: "Send message" }));

    const badge = container.querySelector(
      ".agents-composer__chip--queued .agents-composer__chip-attachments",
    );
    expect(badge).toHaveTextContent("1 attached");
    expect(badge).toHaveAttribute("title", "shot.png");
  });
});

describe("AgentSessionView handleMessageSent 透传 attachments", () => {
  it("纯附件发送将 attachments 写入 OPTIMISTIC_USER_MESSAGE；无有效附件时省略字段", async () => {
    const user = userEvent.setup();
    const dispatch = vi.fn();
    const idleState = {
      ...createInitialState(),
      turnStatus: "idle" as const,
    };

    render(
      <I18nProvider fixedLocale="zh">
        <AgentSessionView
          agentProfileId={1}
          agentProfileName="Codex"
          agentType="codex"
          projectId={1}
          sessionId={51}
          sessionStatus="running"
          stream={{ state: idleState, dispatch }}
        />
      </I18nProvider>,
    );

    dialogMocks.open.mockResolvedValueOnce("/tmp/shot.png");
    await user.click(screen.getByRole("button", { name: "添加附件" }));
    await screen.findByText("shot.png");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "消息输入" }), {
      key: "Enter",
    });

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith({
        type: "OPTIMISTIC_USER_MESSAGE",
        text: "",
        attachments: [IMAGE_ATTACHMENT],
      });
    });

    fireEvent.change(screen.getByRole("textbox", { name: "消息输入" }), {
      target: { value: "纯文字" },
    });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "消息输入" }), {
      key: "Enter",
    });

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith({
        type: "OPTIMISTIC_USER_MESSAGE",
        text: "纯文字",
      });
    });
  });
});
