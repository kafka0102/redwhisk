import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  steerWorkflowRunNode,
  type WorkflowRunEventRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { I18nProvider } from "../../../../shared/i18n/i18n";
import type { Locale } from "../../../../shared/i18n/i18n-constants";
import { cancelAgentTurn } from "../../agent-session-commands";
import {
  TeamCollabComposer,
  type TeamCollabComposerProps,
} from "./team-collab-composer";
import type { TeamCollabComposerState } from "./team-collab-types";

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
  };
});

const steerWorkflowRunNodeMock = vi.mocked(steerWorkflowRunNode);
const cancelAgentTurnMock = vi.mocked(cancelAgentTurn);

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
  steerWorkflowRunNodeMock.mockReset();
  cancelAgentTurnMock.mockReset();
  cancelAgentTurnMock.mockResolvedValue(undefined);
});

describe("TeamCollabComposer", () => {
  it("steer 模式：显示插话条、支持 Enter/点击提交回执闭环、IME/Shift+Enter/空白拦截以及停止回合", async () => {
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

    expect(container.querySelector(".composer-steer-bar")).toHaveTextContent(
      "插话给 开发者",
    );
    const textarea = screen.getByRole("textbox", { name: "消息输入" });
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
    expect(onPendingSteerAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        nodeId: "n1",
        attempt: 2,
        message: "补一条单测",
        targetMemberName: "开发者",
      }),
    );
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
          reason: "run_not_running",
        }),
        expected: /暂停或已结束/,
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
      const { unmount } = renderComposer(
        { composerState: item.state },
        item.locale ?? "zh",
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
});
