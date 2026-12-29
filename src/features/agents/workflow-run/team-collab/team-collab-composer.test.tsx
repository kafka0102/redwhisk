import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { open } from "@tauri-apps/plugin-dialog";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  steerWorkflowRunNode,
  type WorkflowRunEventRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import type { Locale } from "../../../../shared/i18n/i18n-constants";
import {
  cancelAgentTurn,
  saveAgentAttachment,
} from "../../agent-session-commands";
import {
  TeamCollabComposer,
  type TeamCollabComposerProps,
} from "./team-collab-composer";
import type { TeamCollabComposerState } from "./team-collab-types";
import { useTeamCollabComposer } from "./use-team-collab-composer";

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

vi.mock("../../../../shared/commands/workflow-run-commands", async (orig) => {
  const actual =
    await orig<
      typeof import("../../../../shared/commands/workflow-run-commands")
    >();
  return {
    ...actual,
    steerWorkflowRunNode: vi.fn(),
  };
});

vi.mock("../../agent-session-commands", async (orig) => {
  const actual = await orig<typeof import("../../agent-session-commands")>();
  return {
    ...actual,
    cancelAgentTurn: vi.fn(),
    saveAgentAttachment: vi.fn(),
  };
});

const openMock = vi.mocked(open);
const steerWorkflowRunNodeMock = vi.mocked(steerWorkflowRunNode);
const cancelAgentTurnMock = vi.mocked(cancelAgentTurn);
const saveAgentAttachmentMock = vi.mocked(saveAgentAttachment);

function makeComposerState(
  overrides: Partial<TeamCollabComposerState> = {},
): TeamCollabComposerState {
  return {
    mode: "steer",
    disabled: false,
    targetNodeId: "n1",
    targetSessionId: 501,
    targetMemberName: "开发者",
    targetAgentType: "codex",
    targetDisplayMode: "json",
    reason: "steer_ready",
    ...overrides,
  };
}

function renderComposer(
  props: Partial<TeamCollabComposerProps> = {},
  locale: Locale = "zh",
) {
  return render(
    <I18nProvider fixedLocale={locale}>
      <TeamCollabComposer
        projectId={1}
        runId={10}
        composerState={makeComposerState()}
        {...props}
      />
    </I18nProvider>,
  );
}

beforeEach(() => {
  openMock.mockReset();
  steerWorkflowRunNodeMock.mockReset();
  cancelAgentTurnMock.mockReset();
  cancelAgentTurnMock.mockResolvedValue(undefined);
  saveAgentAttachmentMock.mockReset();
});

describe("TeamCollabComposer", () => {
  it("steer 模式：不渲染插话提示条与快捷键提示、支持 Enter/点击提交回执闭环、IME/Shift+Enter/空白拦截以及停止回合", async () => {
    const user = userEvent.setup();
    const onPendingSteerAdd = vi.fn();
    const onPendingSteerConfirm = vi.fn();
    const onPendingSteerFail = vi.fn();

    const confirmedEvent: WorkflowRunEventRecord = {
      seq: 9,
      runId: 10,
      issueId: 40,
      projectId: 1,
      nodeId: "n1",
      eventType: "user_steer",
      attempt: 2,
      reworkCount: 1,
      payload: {
        message: "补一条单测",
        targetMemberName: "开发者",
        deliveryMode: "steered",
      },
      createdAt: 2000,
    };
    steerWorkflowRunNodeMock.mockResolvedValue({
      event: confirmedEvent,
      deliveryMode: "steered",
    });

    // steer 模式但 targetSessionId <= 0 时不显示停止按钮，且提交期间防重入
    let resolveSteer!: (val: {
      event: WorkflowRunEventRecord;
      deliveryMode: "steered" | "sent";
    }) => void;
    steerWorkflowRunNodeMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSteer = resolve;
        }),
    );
    const { unmount: unmountPending } = renderComposer({
      composerState: makeComposerState({
        mode: "steer",
        targetSessionId: 0,
      }),
    });
    expect(screen.queryByRole("button", { name: "终止当前任务" })).toBeNull();
    const pendingBox = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(pendingBox, "第一次");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    expect(screen.getByRole("button", { name: "发送消息" })).toBeDisabled();
    await user.type(pendingBox, "重入校验");
    expect(screen.getByRole("button", { name: "发送消息" })).toBeDisabled();
    resolveSteer({
      event: {
        seq: 11,
        runId: 10,
        issueId: 40,
        projectId: 1,
        nodeId: "n1",
        eventType: "user_steer",
        attempt: 1,
        reworkCount: 0,
        payload: {},
        createdAt: 2200,
      },
      deliveryMode: "steered",
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled(),
    );
    unmountPending();
    steerWorkflowRunNodeMock.mockClear();

    const { container } = renderComposer({
      activeSlotAttempt: 2,
      onPendingSteerAdd,
      onPendingSteerConfirm,
      onPendingSteerFail,
    });

    expect(container.querySelector(".composer-steer-bar")).toBeNull();
    expect(container.querySelector(".composer-steer-bar__hint")).toBeNull();
    expect(container).not.toHaveTextContent(
      /Shift\+Enter|⌘\+Enter|Ctrl\+Enter|Enter 发送/,
    );
    const textarea = screen.getByRole("textbox", { name: "消息输入" });
    expect(textarea).toHaveAttribute("placeholder", "向 开发者 发送消息…");
    expect(textarea).toBeEnabled();
    const sendBtn = screen.getByRole("button", { name: "发送消息" });
    expect(sendBtn).toBeDisabled();

    // Shift+Enter 与 IME 合成均不提交
    await user.type(textarea, "   ");
    expect(sendBtn).toBeDisabled();
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(steerWorkflowRunNodeMock).not.toHaveBeenCalled();

    await user.clear(textarea);
    await user.type(textarea, "补一条单测");
    expect(sendBtn).toBeEnabled();

    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });
    expect(steerWorkflowRunNodeMock).not.toHaveBeenCalled();

    fireEvent.compositionStart(textarea);
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(steerWorkflowRunNodeMock).not.toHaveBeenCalled();
    fireEvent.compositionEnd(textarea);

    fireEvent.keyDown(textarea, { key: "Enter", keyCode: 229 });
    fireEvent.keyDown(textarea, { key: "Process" });
    fireEvent.keyDown(textarea, { key: "Unidentified" });
    const composingEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(composingEnter, "isComposing", { value: true });
    fireEvent(textarea, composingEnter);
    expect(steerWorkflowRunNodeMock).not.toHaveBeenCalled();

    // 正常 Enter 提交
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() =>
      expect(steerWorkflowRunNodeMock).toHaveBeenCalledWith({
        runId: 10,
        nodeId: "n1",
        message: "补一条单测",
      }),
    );
    expect("attachments" in steerWorkflowRunNodeMock.mock.calls[0][0]).toBe(
      false,
    );
    expect(onPendingSteerAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        nodeId: "n1",
        attempt: 2,
        message: "补一条单测",
        targetMemberName: "开发者",
      }),
    );
    expect("attachments" in onPendingSteerAdd.mock.calls[0][0]).toBe(false);
    const clientId = onPendingSteerAdd.mock.calls[0][0].clientId as string;
    await waitFor(() =>
      expect(onPendingSteerConfirm).toHaveBeenCalledWith(
        confirmedEvent,
        clientId,
      ),
    );
    expect(onPendingSteerFail).not.toHaveBeenCalled();
    expect(textarea).toHaveValue("");

    // 停止按钮调用 cancelAgentTurn
    await user.click(screen.getByRole("button", { name: "终止当前任务" }));
    expect(cancelAgentTurnMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 501,
    });
  });

  it("steer 提交失败时调用 onPendingSteerFail 并展示错误提示", async () => {
    const user = userEvent.setup();
    const onPendingSteerAdd = vi.fn();
    const onPendingSteerFail = vi.fn();
    steerWorkflowRunNodeMock.mockRejectedValue(new Error("steer rejected"));

    renderComposer({
      onPendingSteerAdd,
      onPendingSteerFail,
    });

    const textarea = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(textarea, "修正路径");
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() =>
      expect(onPendingSteerFail).toHaveBeenCalledWith(
        expect.any(String),
        "steer rejected",
      ),
    );
    expect(onPendingSteerAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        nodeId: "n1",
        attempt: 1,
        message: "修正路径",
      }),
    );
    expect(screen.getByText("steer rejected")).toBeInTheDocument();
  });

  it("interactive_idle 模式：不渲染 steer bar 与停止按钮，开放常规提交", async () => {
    const user = userEvent.setup();
    steerWorkflowRunNodeMock.mockResolvedValue({
      event: {
        seq: 10,
        runId: 10,
        issueId: 40,
        projectId: 1,
        nodeId: "n-inter",
        eventType: "user_steer",
        attempt: 1,
        reworkCount: 0,
        payload: {},
        createdAt: 2100,
      },
      deliveryMode: "sent",
    });

    const { container } = renderComposer({
      composerState: makeComposerState({
        mode: "interactive_idle",
        disabled: false,
        targetNodeId: "n-inter",
        targetSessionId: 502,
        targetMemberName: "架构师",
        targetAgentType: "claude",
        reason: "interactive_ready",
      }),
    });

    expect(container.querySelector(".composer-steer-bar")).toBeNull();
    expect(container.querySelector(".composer-steer-bar__hint")).toBeNull();
    expect(container).not.toHaveTextContent(
      /Shift\+Enter|⌘\+Enter|Ctrl\+Enter|Enter 发送/,
    );
    expect(screen.queryByRole("button", { name: "终止当前任务" })).toBeNull();
    const textarea = screen.getByRole("textbox", { name: "消息输入" });
    expect(textarea).toBeEnabled();

    await user.type(textarea, "继续细化方案");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() =>
      expect(steerWorkflowRunNodeMock).toHaveBeenCalledWith({
        runId: 10,
        nodeId: "n-inter",
        message: "继续细化方案",
      }),
    );
  });

  it("disabled_unsupported 与 disabled_status 5 种禁用原因均禁用输入并展示对应原因", () => {
    const reasons: Array<{
      state: TeamCollabComposerState;
      expected: RegExp;
      locale?: Locale;
    }> = [
      {
        state: makeComposerState({
          mode: "disabled_unsupported",
          disabled: true,
          targetDisplayMode: "tui",
          reason: "tui_mode",
        }),
        expected: /TUI/,
      },
      {
        state: makeComposerState({
          mode: "disabled_unsupported",
          disabled: true,
          targetAgentType: "claude",
          reason: "provider_unsupported",
        }),
        expected: /不支持运行中插话/,
      },
      {
        state: makeComposerState({
          mode: "disabled_status",
          disabled: true,
          targetNodeId: null,
          targetSessionId: null,
          targetMemberName: null,
          reason: "run_failed_parked",
        }),
        expected: /重试此节点/,
      },
      {
        state: makeComposerState({
          mode: "disabled_status",
          disabled: true,
          targetNodeId: null,
          targetSessionId: null,
          targetMemberName: null,
          reason: "no_running_node",
        }),
        expected: /运行中的阶段/,
      },
      {
        state: makeComposerState({
          mode: "disabled_status",
          disabled: true,
          targetSessionId: null,
          reason: "non_steerable_node",
        }),
        expected: /脚本|不支持对话/,
      },
      {
        state: makeComposerState({
          mode: "disabled_status",
          disabled: true,
          targetSessionId: null,
          reason: "synthetic_or_missing_session",
        }),
        expected: /会话尚未就绪/,
      },
      {
        state: makeComposerState({
          mode: "disabled_status",
          disabled: true,
          targetNodeId: null,
          targetSessionId: null,
          targetMemberName: null,
          reason: "no_detail",
        }),
        expected: /not loaded/i,
        locale: "en",
      },
    ];

    for (const item of reasons) {
      const { container, unmount } = renderComposer(
        { composerState: item.state },
        item.locale ?? "zh",
      );
      expect(container.querySelector(".composer-steer-bar")).toBeNull();
      expect(container.querySelector(".composer-steer-bar__hint")).toBeNull();
      expect(container).not.toHaveTextContent(
        /Shift\+Enter|⌘\+Enter|Ctrl\+Enter|Enter 发送|Send on Enter/i,
      );
      const textarea = screen.getByRole("textbox", {
        name: item.locale === "en" ? "Message input" : "消息输入",
      });
      expect(textarea).toBeDisabled();
      expect(screen.getByRole("status")).toHaveTextContent(item.expected);
      unmount();
    }
  });

  it("同一宿主切换 runId（Run 10 -> Run 20 -> Run 10）清空输入草稿与提交错误", async () => {
    const user = userEvent.setup();
    steerWorkflowRunNodeMock.mockRejectedValueOnce(new Error("run 10 err"));

    const { rerender } = renderComposer({ runId: 10 });
    const box = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(box, "触发报错");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("run 10 err"),
    );

    await user.type(box, "Run 10 未发草稿");
    expect(box).toHaveValue("Run 10 未发草稿");

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={20}
          composerState={makeComposerState()}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("textbox", { name: "消息输入" })).toHaveValue("");
    expect(screen.queryByText("run 10 err")).toBeNull();

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={10}
          composerState={makeComposerState()}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("textbox", { name: "消息输入" })).toHaveValue("");
    expect(screen.queryByText("run 10 err")).toBeNull();
  });

  it("steerWorkflowRunNode 与 cancelAgentTurn 挂起期间 unmount 或切换 runId，旧请求 settle 不再触发回调或污染新状态", async () => {
    const user = userEvent.setup();
    const onPendingSteerConfirm = vi.fn();
    const onPendingSteerFail = vi.fn();
    const onNoticeError = vi.fn();

    // 1. steer pending -> unmount -> resolve / reject
    let resolveSteerUnmount!: (val: {
      event: WorkflowRunEventRecord;
      deliveryMode: "steered" | "sent";
    }) => void;
    steerWorkflowRunNodeMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSteerUnmount = resolve;
        }),
    );
    const { unmount: unmountSteerResolve } = renderComposer({
      onPendingSteerConfirm,
    });
    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "卸载前发送",
    );
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    unmountSteerResolve();
    resolveSteerUnmount({
      event: {
        seq: 20,
        runId: 10,
        issueId: 40,
        projectId: 1,
        nodeId: "n1",
        eventType: "user_steer",
        attempt: 1,
        reworkCount: 0,
        payload: {},
        createdAt: 3000,
      },
      deliveryMode: "steered",
    });
    await Promise.resolve();
    expect(onPendingSteerConfirm).not.toHaveBeenCalled();

    let rejectSteerUnmount!: (err: Error) => void;
    steerWorkflowRunNodeMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectSteerUnmount = reject;
        }),
    );
    const { unmount: unmountSteerReject } = renderComposer({
      onPendingSteerFail,
    });
    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "卸载前失败",
    );
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    unmountSteerReject();
    rejectSteerUnmount(new Error("late steer err"));
    await Promise.resolve();
    expect(onPendingSteerFail).not.toHaveBeenCalled();

    // 2. steer pending -> 切换 runId(10 -> 20) -> Run 20 发起新提交 -> Run 10 resolve/reject 均被忽略
    let resolveSteer10!: (val: {
      event: WorkflowRunEventRecord;
      deliveryMode: "steered" | "sent";
    }) => void;
    let resolveSteer20!: (val: {
      event: WorkflowRunEventRecord;
      deliveryMode: "steered" | "sent";
    }) => void;
    steerWorkflowRunNodeMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSteer10 = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSteer20 = resolve;
          }),
      );

    const { rerender, unmount: unmountSwitch } = renderComposer({
      runId: 10,
      onPendingSteerConfirm,
      onPendingSteerFail,
      onNoticeError,
    });
    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "Run 10 消息",
    );
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={20}
          composerState={makeComposerState()}
          onPendingSteerConfirm={onPendingSteerConfirm}
          onPendingSteerFail={onPendingSteerFail}
          onNoticeError={onNoticeError}
        />
      </I18nProvider>,
    );
    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "Run 20 消息",
    );
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    expect(screen.getByRole("button", { name: "发送消息" })).toBeDisabled();

    resolveSteer10({
      event: {
        seq: 21,
        runId: 10,
        issueId: 40,
        projectId: 1,
        nodeId: "n1",
        eventType: "user_steer",
        attempt: 1,
        reworkCount: 0,
        payload: {},
        createdAt: 3100,
      },
      deliveryMode: "steered",
    });
    await Promise.resolve();
    expect(onPendingSteerConfirm).not.toHaveBeenCalled();
    // Run 20 仍处于提交中，Run 10 的 finally 不得提前复位 Run 20 的 isSubmitting
    expect(screen.getByRole("button", { name: "发送消息" })).toBeDisabled();

    resolveSteer20({
      event: {
        seq: 22,
        runId: 20,
        issueId: 40,
        projectId: 1,
        nodeId: "n1",
        eventType: "user_steer",
        attempt: 1,
        reworkCount: 0,
        payload: {},
        createdAt: 3200,
      },
      deliveryMode: "steered",
    });
    await waitFor(() => expect(onPendingSteerConfirm).toHaveBeenCalledTimes(1));

    // Run 20 上再次 steer 并切回 Run 30，随后 Run 20 reject 不得污染 Run 30
    let rejectSteer20!: (err: Error) => void;
    steerWorkflowRunNodeMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectSteer20 = reject;
        }),
    );
    await user.type(
      screen.getByRole("textbox", { name: "消息输入" }),
      "Run 20 即将失败",
    );
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={30}
          composerState={makeComposerState()}
          onPendingSteerConfirm={onPendingSteerConfirm}
          onPendingSteerFail={onPendingSteerFail}
          onNoticeError={onNoticeError}
        />
      </I18nProvider>,
    );
    rejectSteer20(new Error("stale steer error"));
    await Promise.resolve();
    expect(onPendingSteerFail).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();

    // 3. cancelAgentTurn pending -> 切换 runId(30 -> 40) -> Run 40 发起新 cancel -> Run 30 resolve 不得清掉 Run 40 取消态
    let resolveCancel30!: () => void;
    let resolveCancel40!: () => void;
    cancelAgentTurnMock
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveCancel30 = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveCancel40 = resolve;
          }),
      );
    await user.click(screen.getByRole("button", { name: "终止当前任务" }));
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={40}
          composerState={makeComposerState()}
          onPendingSteerConfirm={onPendingSteerConfirm}
          onPendingSteerFail={onPendingSteerFail}
          onNoticeError={onNoticeError}
        />
      </I18nProvider>,
    );
    const cancelBtn40 = screen.getByRole("button", { name: "终止当前任务" });
    expect(cancelBtn40).toBeEnabled();
    await user.click(cancelBtn40);
    expect(cancelBtn40).toBeDisabled();

    resolveCancel30();
    await Promise.resolve();
    expect(cancelBtn40).toBeDisabled();

    resolveCancel40();
    await waitFor(() => expect(cancelBtn40).toBeEnabled());

    // 4. cancelAgentTurn pending -> 切换 runId(40 -> 50) -> Run 40 reject 不得触发 onNoticeError
    let rejectCancel40!: (err: Error) => void;
    cancelAgentTurnMock.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectCancel40 = reject;
        }),
    );
    await user.click(cancelBtn40);
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={50}
          composerState={makeComposerState()}
          onPendingSteerConfirm={onPendingSteerConfirm}
          onPendingSteerFail={onPendingSteerFail}
          onNoticeError={onNoticeError}
        />
      </I18nProvider>,
    );
    rejectCancel40(new Error("stale cancel error"));
    await Promise.resolve();
    expect(onNoticeError).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
    unmountSwitch();

    // 5. cancelAgentTurn pending -> unmount -> reject
    let rejectCancelUnmount!: (err: Error) => void;
    cancelAgentTurnMock.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectCancelUnmount = reject;
        }),
    );
    const { unmount: unmountCancel } = renderComposer({
      onNoticeError,
    });
    await user.click(screen.getByRole("button", { name: "终止当前任务" }));
    unmountCancel();
    rejectCancelUnmount(new Error("unmount cancel error"));
    await Promise.resolve();
    expect(onNoticeError).not.toHaveBeenCalled();
  });

  it("canAttach 门控双侧反例：仅当 !isSteerDisabled && targetSessionId != null && targetSessionId > 0 时启用 + 按钮", async () => {
    // 0. 顺带校验英文 locale steer placeholder 与干净外壳
    const { container: enContainer, unmount: unmountEn } = renderComposer(
      {
        composerState: makeComposerState({
          disabled: false,
          targetSessionId: 501,
        }),
      },
      "en",
    );
    expect(enContainer.querySelector(".composer-steer-bar")).toBeNull();
    expect(
      screen.getByRole("textbox", { name: "Message input" }),
    ).toHaveAttribute("placeholder", "Send a message to 开发者…");
    expect(
      screen.getByRole("button", { name: "Add attachment" }),
    ).toBeEnabled();
    unmountEn();

    // 1. 合法启用
    const { rerender, unmount } = renderComposer({
      composerState: makeComposerState({
        disabled: false,
        targetSessionId: 501,
      }),
    });
    const attachBtn = screen.getByRole("button", { name: "添加附件" });
    expect(attachBtn).toBeEnabled();
    expect(attachBtn).toHaveClass("agents-composer__attach");
    expect(attachBtn.closest(".agents-composer__tools")).not.toBeNull();

    // 2. 固定 targetSessionId > 0 为真，仅 isSteerDisabled = true（含仅可发 @指令）禁用
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={10}
          composerState={makeComposerState({
            mode: "disabled_status",
            disabled: true,
            canSendDirective: true,
            directiveMembers: [
              {
                id: 101,
                name: "开发者",
                abbr: "DV",
                avatarColor: "#2563eb",
                isLeader: false,
              },
            ],
            targetSessionId: 501,
            reason: "run_failed_parked",
          })}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "添加附件" })).toBeDisabled();

    // 3. 固定 !isSteerDisabled 为真，targetSessionId = null 禁用
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={10}
          composerState={makeComposerState({
            disabled: false,
            targetSessionId: null,
          })}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "添加附件" })).toBeDisabled();

    // 4. 固定 !isSteerDisabled 与 targetSessionId != null 为真，targetSessionId = 0 禁用
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={10}
          composerState={makeComposerState({
            disabled: false,
            targetSessionId: 0,
          })}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "添加附件" })).toBeDisabled();
    unmount();

    // 5. 直接通过 hook 验证 canAttach=false 时调用 handleAddAttachment 早退且不触发 open
    const textareaRef = { current: null };
    const { result } = renderHook(
      () =>
        useTeamCollabComposer({
          projectId: 1,
          runId: 10,
          composerState: makeComposerState({
            disabled: false,
            targetSessionId: 0,
          }),
          activeSlotAttempt: 1,
          textareaRef,
        }),
      {
        wrapper: ({ children }) => (
          <I18nProvider fixedLocale="zh">{children}</I18nProvider>
        ),
      },
    );
    expect(result.current.canAttach).toBe(false);
    await act(async () => {
      await result.current.handleAddAttachment();
    });
    expect(openMock).not.toHaveBeenCalled();
  });

  it("附件生命周期：取消/非字符串无副作用、saving->saved 覆写路径类型且不显示已保存提示、saving->error 告警与按 id 移除", async () => {
    const user = userEvent.setup();
    const { container } = renderComposer();
    const attachBtn = screen.getByRole("button", { name: "添加附件" });

    // 取消选择与非字符串返回无副作用
    openMock.mockResolvedValueOnce(null);
    await user.click(attachBtn);
    expect(openMock).toHaveBeenCalledWith({
      directory: false,
      multiple: false,
      title: "选择附件",
    });
    openMock.mockResolvedValueOnce(["/tmp/multi.png"] as unknown as string);
    await user.click(attachBtn);
    expect(saveAgentAttachmentMock).not.toHaveBeenCalled();
    expect(container.querySelector(".agents-composer__attachments")).toBeNull();

    // 第 1 个附件：saving -> saved（后端返回值覆盖 displayName / savedPath / kind，且不渲染已保存提示）
    let resolveSave1!: (res: {
      path: string;
      displayName: string;
      kind: "image" | "pdf" | "word" | "text" | "generic";
    }) => void;
    openMock.mockResolvedValueOnce("/tmp/raw/preview.png");
    saveAgentAttachmentMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSave1 = resolve;
        }),
    );

    await user.click(attachBtn);
    await waitFor(() => {
      expect(
        container.querySelector('[data-status="saving"]'),
      ).toHaveTextContent("preview.png");
      expect(saveAgentAttachmentMock).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 501,
        sourcePath: "/tmp/raw/preview.png",
        displayName: "preview.png",
      });
    });
    expect(
      container.querySelector(".agents-composer__chip-spinner"),
    ).not.toBeNull();
    expect(
      container.querySelector(".agents-composer__attachments-hint"),
    ).toBeNull();
    expect(
      container.querySelector(".agents-composer__attachments"),
    ).not.toHaveAttribute("data-pending");

    await act(async () => {
      resolveSave1({
        path: "/app/data/saved-doc.pdf",
        displayName: "saved-doc.pdf",
        kind: "pdf",
      });
      await Promise.resolve();
    });

    const savedChip = container.querySelector('[data-status="saved"]');
    expect(savedChip).not.toBeNull();
    expect(savedChip).toHaveTextContent("saved-doc.pdf");
    expect(savedChip).toHaveAttribute("title", "/app/data/saved-doc.pdf");
    expect(
      container.querySelector(".agents-composer__attachments-hint"),
    ).toBeNull();
    expect(screen.queryByText(/附件已保存/)).toBeNull();

    // 第 2 个附件：已存在 1 个 saved 时成功落盘（覆盖 map 非目标分支）
    openMock.mockResolvedValueOnce("/tmp/raw/notes.txt");
    saveAgentAttachmentMock.mockResolvedValueOnce({
      path: "/app/data/notes.txt",
      displayName: "notes.txt",
      kind: "text",
    });
    await user.click(attachBtn);
    await waitFor(() =>
      expect(container.querySelectorAll('[data-status="saved"]')).toHaveLength(
        2,
      ),
    );

    // 第 3 个附件：saving -> error（在已有芯片共存下覆盖 catch map 目标与非目标分支）
    let rejectSave3!: (err: Error) => void;
    openMock.mockResolvedValueOnce("/tmp/raw/broken.bin");
    saveAgentAttachmentMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectSave3 = reject;
        }),
    );
    await user.click(attachBtn);
    await waitFor(() =>
      expect(
        container.querySelector('[data-status="saving"]'),
      ).toHaveTextContent("broken.bin"),
    );

    await act(async () => {
      rejectSave3(new Error("disk full"));
      await Promise.resolve();
    });
    const errorChip = container.querySelector('[data-status="error"]');
    expect(errorChip).not.toBeNull();
    expect(errorChip).toHaveClass("agents-composer__chip--error");
    expect(errorChip).toHaveAttribute("title", "disk full");

    // 点击移除其中一个已保存附件，其余附件不受影响
    await user.click(
      screen.getByRole("button", { name: "移除附件 saved-doc.pdf" }),
    );
    expect(screen.queryByText("saved-doc.pdf")).toBeNull();
    expect(screen.getByText("notes.txt")).toBeInTheDocument();
    expect(screen.getByText("broken.bin")).toBeInTheDocument();
  });

  it("提交门控与发送：saving 阻塞、纯附件空文本禁止发送、带 saved 附件提交透传与失败保留错误", async () => {
    const user = userEvent.setup();
    const onPendingSteerAdd = vi.fn();
    const onPendingSteerConfirm = vi.fn();
    const onPendingSteerFail = vi.fn();

    const { container } = renderComposer({
      activeSlotAttempt: 3,
      onPendingSteerAdd,
      onPendingSteerConfirm,
      onPendingSteerFail,
    });
    const attachBtn = screen.getByRole("button", { name: "添加附件" });
    const textarea = screen.getByRole("textbox", { name: "消息输入" });
    const sendBtn = screen.getByRole("button", { name: "发送消息" });

    // 1. saving 附件存在 + 有文本：允许点击发送但阻塞提交并展示上传中告警
    let resolveSaving!: (res: {
      path: string;
      displayName: string;
      kind: "image" | "pdf" | "word" | "text" | "generic";
    }) => void;
    openMock.mockResolvedValueOnce("/tmp/screen.png");
    saveAgentAttachmentMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSaving = resolve;
        }),
    );
    await user.click(attachBtn);
    await user.type(textarea, "请查看截图");
    expect(sendBtn).toBeEnabled();
    await user.click(sendBtn);
    expect(screen.getByRole("alert")).toHaveTextContent("附件正在上传，请稍候");
    expect(steerWorkflowRunNodeMock).not.toHaveBeenCalled();
    expect(onPendingSteerAdd).not.toHaveBeenCalled();
    expect(textarea).toHaveValue("请查看截图");

    // 完成后清空文本：仅含 saved 附件且文本为空时不可发送
    await act(async () => {
      resolveSaving({
        path: "/app/att/screen.png",
        displayName: "screen.png",
        kind: "image",
      });
      await Promise.resolve();
    });
    await user.clear(textarea);
    expect(sendBtn).toBeDisabled();
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(steerWorkflowRunNodeMock).not.toHaveBeenCalled();

    // 追加一个失败附件：提交时应只过滤发送 saved 附件，不发送 error 附件
    openMock.mockResolvedValueOnce("/tmp/bad.dat");
    saveAgentAttachmentMock.mockRejectedValueOnce(new Error("read denied"));
    await user.click(attachBtn);
    await waitFor(() =>
      expect(container.querySelector('[data-status="error"]')).not.toBeNull(),
    );

    const confirmedEvent: WorkflowRunEventRecord = {
      seq: 31,
      runId: 10,
      issueId: 40,
      projectId: 1,
      nodeId: "n1",
      eventType: "user_steer",
      attempt: 3,
      reworkCount: 0,
      payload: { message: "结合截图定位" },
      createdAt: 4000,
    };
    steerWorkflowRunNodeMock.mockResolvedValueOnce({
      event: confirmedEvent,
      deliveryMode: "steered",
    });

    await user.type(textarea, "结合截图定位");
    await user.click(sendBtn);

    const expectedAttachments = [
      {
        path: "/app/att/screen.png",
        displayName: "screen.png",
        kind: "image",
      },
    ];
    await waitFor(() =>
      expect(steerWorkflowRunNodeMock).toHaveBeenCalledWith({
        runId: 10,
        nodeId: "n1",
        message: "结合截图定位",
        attachments: expectedAttachments,
      }),
    );
    expect(onPendingSteerAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        nodeId: "n1",
        attempt: 3,
        message: "结合截图定位",
        targetMemberName: "开发者",
        attachments: expectedAttachments,
      }),
    );
    await waitFor(() => {
      expect(onPendingSteerConfirm).toHaveBeenCalled();
      expect(textarea).toHaveValue("");
    });
    expect(container.querySelector(".agents-composer__attachments")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();

    // 2. 带附件提交失败时保留错误提示与 onPendingSteerFail
    openMock.mockResolvedValueOnce("/tmp/fail-case.md");
    saveAgentAttachmentMock.mockResolvedValueOnce({
      path: "/app/att/fail-case.md",
      displayName: "fail-case.md",
      kind: "text",
    });
    await user.click(attachBtn);
    await waitFor(() =>
      expect(
        container.querySelector('[data-status="saved"]'),
      ).toHaveTextContent("fail-case.md"),
    );
    steerWorkflowRunNodeMock.mockRejectedValueOnce(new Error("send failed"));
    await user.type(textarea, "重试带附件");
    await user.click(sendBtn);

    await waitFor(() => {
      expect(onPendingSteerFail).toHaveBeenCalledWith(
        expect.any(String),
        "send failed",
      );
      expect(screen.getByRole("alert")).toHaveTextContent("send failed");
    });
    expect(container.querySelector(".agents-composer__attachments")).toBeNull();
  });

  it("epoch 隔离：同 runId 仅切 targetSessionId 只清附件不误清草稿文本，挂起中 A->B(pending)->A、切 runId/projectId 与卸载均丢弃过期回调", async () => {
    const user = userEvent.setup();
    const { container, rerender, unmount } = renderComposer({
      projectId: 1,
      runId: 10,
      composerState: makeComposerState({ targetSessionId: 501 }),
    });

    // 1. 先添加一个 saved 附件并输入草稿文本，仅切换 targetSessionId 501 -> 502
    openMock.mockResolvedValueOnce("/tmp/a.png");
    saveAgentAttachmentMock.mockResolvedValueOnce({
      path: "/app/a.png",
      displayName: "a.png",
      kind: "image",
    });
    await user.click(screen.getByRole("button", { name: "添加附件" }));
    await waitFor(() =>
      expect(container.querySelector('[data-status="saved"]')).not.toBeNull(),
    );
    const textarea = screen.getByRole("textbox", { name: "消息输入" });
    await user.type(textarea, "保留中的草稿文本");

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={10}
          composerState={makeComposerState({ targetSessionId: 502 })}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("textbox", { name: "消息输入" })).toHaveValue(
      "保留中的草稿文本",
    );
    expect(container.querySelector(".agents-composer__attachments")).toBeNull();

    // 2. open() 挂起期间切换 targetSessionId，open 返回字符串时丢弃并不调 saveAgentAttachment
    let resolveOpen!: (val: string | null) => void;
    openMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOpen = resolve;
        }),
    );
    await user.click(screen.getByRole("button", { name: "添加附件" }));
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={10}
          composerState={makeComposerState({ targetSessionId: 503 })}
        />
      </I18nProvider>,
    );
    await act(async () => {
      resolveOpen("/tmp/stale-open.png");
      await Promise.resolve();
    });
    expect(saveAgentAttachmentMock).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".agents-composer__attachments")).toBeNull();

    // 3. saveAgentAttachment() 挂起期间 A(503) -> B(504) -> A(503) 切回同 sessionId，过期 resolve 与 reject 均按 epoch 丢弃
    let resolveSaveA!: (res: {
      path: string;
      displayName: string;
      kind: "image" | "pdf" | "word" | "text" | "generic";
    }) => void;
    let rejectSaveA!: (err: Error) => void;
    openMock.mockResolvedValueOnce("/tmp/race-resolve.png");
    saveAgentAttachmentMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSaveA = resolve;
        }),
    );
    await user.click(screen.getByRole("button", { name: "添加附件" }));
    await waitFor(() =>
      expect(container.querySelector('[data-status="saving"]')).not.toBeNull(),
    );

    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={10}
          composerState={makeComposerState({ targetSessionId: 504 })}
        />
      </I18nProvider>,
    );
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={10}
          composerState={makeComposerState({ targetSessionId: 503 })}
        />
      </I18nProvider>,
    );
    await act(async () => {
      resolveSaveA({
        path: "/app/stale.png",
        displayName: "stale.png",
        kind: "image",
      });
      await Promise.resolve();
    });
    expect(container.querySelector(".agents-composer__attachments")).toBeNull();

    openMock.mockResolvedValueOnce("/tmp/race-reject.png");
    saveAgentAttachmentMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectSaveA = reject;
        }),
    );
    await user.click(screen.getByRole("button", { name: "添加附件" }));
    await waitFor(() =>
      expect(container.querySelector('[data-status="saving"]')).not.toBeNull(),
    );
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={1}
          runId={20}
          composerState={makeComposerState({ targetSessionId: 503 })}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("textbox", { name: "消息输入" })).toHaveValue("");
    await act(async () => {
      rejectSaveA(new Error("stale reject"));
      await Promise.resolve();
    });
    expect(container.querySelector(".agents-composer__attachments")).toBeNull();

    // 4. projectId 切换与组件 unmount 丢弃在途回调
    let resolveProjectSwitch!: (res: {
      path: string;
      displayName: string;
      kind: "image" | "pdf" | "word" | "text" | "generic";
    }) => void;
    openMock.mockResolvedValueOnce("/tmp/proj-switch.png");
    saveAgentAttachmentMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveProjectSwitch = resolve;
        }),
    );
    await user.click(screen.getByRole("button", { name: "添加附件" }));
    await waitFor(() =>
      expect(container.querySelector('[data-status="saving"]')).not.toBeNull(),
    );
    rerender(
      <I18nProvider fixedLocale="zh">
        <TeamCollabComposer
          projectId={2}
          runId={20}
          composerState={makeComposerState({ targetSessionId: 503 })}
        />
      </I18nProvider>,
    );
    await act(async () => {
      resolveProjectSwitch({
        path: "/app/proj1.png",
        displayName: "proj1.png",
        kind: "image",
      });
      await Promise.resolve();
    });
    expect(container.querySelector(".agents-composer__attachments")).toBeNull();

    let rejectUnmount!: (err: Error) => void;
    openMock.mockResolvedValueOnce("/tmp/unmount.png");
    saveAgentAttachmentMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectUnmount = reject;
        }),
    );
    await user.click(screen.getByRole("button", { name: "添加附件" }));
    await waitFor(() =>
      expect(container.querySelector('[data-status="saving"]')).not.toBeNull(),
    );
    unmount();
    await act(async () => {
      rejectUnmount(new Error("after unmount"));
      await Promise.resolve();
    });
  });
});
