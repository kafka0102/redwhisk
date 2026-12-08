import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { launchStandaloneSessionWithLastUsedAgent } from "../../shared/agents/auto-launch-standalone-session";
import { I18nProvider } from "../../shared/i18n/i18n";
import type { ChangesConflictContext } from "./changes-conflict-resolution";
import { useChangesConflictResolution } from "./use-changes-conflict-resolution";

vi.mock("../../shared/agents/auto-launch-standalone-session", () => ({
  launchStandaloneSessionWithLastUsedAgent: vi.fn(),
}));

const launchMock = vi.mocked(launchStandaloneSessionWithLastUsedAgent);

function Host({
  context,
  onOpenAgentSession,
  onRequestReady,
}: {
  context: ChangesConflictContext;
  onOpenAgentSession?: (sessionId: number, projectId: number) => void;
  onRequestReady?: (
    request: (nextContext: ChangesConflictContext) => Promise<void>,
  ) => void;
}) {
  const { requestConflictResolution, conflictDialogs } =
    useChangesConflictResolution({
      projectId: 7,
      onOpenAgentSession,
    });

  useEffect(() => {
    onRequestReady?.(requestConflictResolution);
  }, [onRequestReady, requestConflictResolution]);

  return (
    <>
      <button
        type="button"
        onClick={() => {
          void requestConflictResolution(context);
        }}
      >
        trigger-conflict
      </button>
      {conflictDialogs}
    </>
  );
}

const pullPushContext: ChangesConflictContext = {
  kind: "pull_conflict",
  currentBranch: "main",
  upstream: "origin/main",
  shouldPush: true,
};

describe("useChangesConflictResolution", () => {
  beforeEach(() => {
    launchMock.mockReset();
  });

  it("cancels confirmation dialog without launching session or calling onOpenAgentSession", async () => {
    const user = userEvent.setup();
    const onOpenAgentSession = vi.fn();

    render(
      <I18nProvider initialLocale="zh">
        <Host
          context={pullPushContext}
          onOpenAgentSession={onOpenAgentSession}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "trigger-conflict" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("代码存在冲突");

    await user.click(within(dialog).getByRole("button", { name: "取消" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(launchMock).not.toHaveBeenCalled();
    expect(onOpenAgentSession).not.toHaveBeenCalled();
  });

  it("shows non-dismissible loading dialog on confirm, launches session, and calls onOpenAgentSession", async () => {
    const user = userEvent.setup();
    const onOpenAgentSession = vi.fn();
    let resolveLaunch:
      | ((value: { status: "launched"; sessionId: number }) => void)
      | undefined;
    launchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveLaunch = resolve;
        }),
    );

    render(
      <I18nProvider initialLocale="zh">
        <Host
          context={pullPushContext}
          onOpenAgentSession={onOpenAgentSession}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "trigger-conflict" }));
    const confirmDialog = await screen.findByRole("dialog");
    await user.click(
      within(confirmDialog).getByRole("button", { name: "确认" }),
    );

    const loadingHeading = await screen.findByText("正在创建智能体会话…");
    expect(loadingHeading).toBeInTheDocument();
    // 不可关闭的 LoadingDialog 不含关闭按钮
    const loadingDialog = screen.getByRole("dialog");
    expect(within(loadingDialog).queryByRole("button")).not.toBeInTheDocument();

    expect(launchMock).toHaveBeenCalledTimes(1);
    expect(launchMock).toHaveBeenCalledWith({
      projectId: 7,
      initialPrompt: expect.stringContaining("origin/main"),
    });

    resolveLaunch?.({ status: "launched", sessionId: 42 });

    await waitFor(() => {
      expect(onOpenAgentSession).toHaveBeenCalledWith(42, 7);
    });
    await waitFor(() => {
      expect(screen.queryByText("正在创建智能体会话…")).not.toBeInTheDocument();
    });
  });

  it("works cleanly when optional onOpenAgentSession prop is omitted", async () => {
    const user = userEvent.setup();
    launchMock.mockResolvedValue({ status: "launched", sessionId: 99 });

    render(
      <I18nProvider initialLocale="zh">
        <Host context={pullPushContext} />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "trigger-conflict" }));
    const confirmDialog = await screen.findByRole("dialog");
    await user.click(
      within(confirmDialog).getByRole("button", { name: "确认" }),
    );

    await waitFor(() => {
      expect(launchMock).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("shows AlertDialog when no enabled agent is available", async () => {
    const user = userEvent.setup();
    const onOpenAgentSession = vi.fn();
    launchMock.mockResolvedValue({ status: "no_enabled_agent" });

    render(
      <I18nProvider initialLocale="zh">
        <Host
          context={pullPushContext}
          onOpenAgentSession={onOpenAgentSession}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "trigger-conflict" }));
    const confirmDialog = await screen.findByRole("dialog");
    await user.click(
      within(confirmDialog).getByRole("button", { name: "确认" }),
    );

    const alertDialog = await screen.findByRole("dialog");
    expect(alertDialog).toHaveTextContent(
      "当前没有已启用的智能体配置，请先在设置中添加或启用智能体。",
    );
    expect(onOpenAgentSession).not.toHaveBeenCalled();
  });

  it("shows formatted command error AlertDialog when launch rejects", async () => {
    const user = userEvent.setup();
    const onOpenAgentSession = vi.fn();
    launchMock.mockRejectedValue({
      code: "AGENT_SESSION_PERSISTENCE_FAILED",
      message: "raw persistence error",
      reason: "startFailed",
    });

    render(
      <I18nProvider initialLocale="zh">
        <Host
          context={pullPushContext}
          onOpenAgentSession={onOpenAgentSession}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "trigger-conflict" }));
    const confirmDialog = await screen.findByRole("dialog");
    await user.click(
      within(confirmDialog).getByRole("button", { name: "确认" }),
    );

    const alertDialog = await screen.findByRole("dialog");
    expect(alertDialog).toHaveTextContent("Agent Session 启动失败。");
    expect(onOpenAgentSession).not.toHaveBeenCalled();
  });

  it("guards against same-frame and in-flight re-entry using isLaunchingRef, then allows subsequent launches", async () => {
    const user = userEvent.setup();
    const onOpenAgentSession = vi.fn();
    let resolveLaunch:
      | ((value: { status: "launched"; sessionId: number }) => void)
      | undefined;
    launchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveLaunch = resolve;
        }),
    );

    let requestFn:
      | ((nextContext: ChangesConflictContext) => Promise<void>)
      | null = null;

    render(
      <I18nProvider initialLocale="zh">
        <Host
          context={pullPushContext}
          onOpenAgentSession={onOpenAgentSession}
          onRequestReady={(fn) => {
            requestFn = fn;
          }}
        />
      </I18nProvider>,
    );

    // 同一 act 帧内连续调用两次，第二次必须被 isLaunchingRef 立即忽略（不覆盖确认框）
    act(() => {
      void requestFn?.(pullPushContext);
      void requestFn?.({
        kind: "merge_conflict",
        currentBranch: "main",
        sourceBranch: "other",
        shouldPush: false,
      });
    });

    const confirmDialog = await screen.findByRole("dialog");
    expect(confirmDialog).toHaveTextContent("代码存在冲突");
    expect(confirmDialog).not.toHaveTextContent("other");

    await user.click(
      within(confirmDialog).getByRole("button", { name: "确认" }),
    );

    expect(await screen.findByText("正在创建智能体会话…")).toBeInTheDocument();

    // launch 挂起期间再次触发也应被拦截
    act(() => {
      void requestFn?.(pullPushContext);
    });

    expect(launchMock).toHaveBeenCalledTimes(1);

    resolveLaunch?.({ status: "launched", sessionId: 55 });
    await waitFor(() => {
      expect(onOpenAgentSession).toHaveBeenCalledWith(55, 7);
    });

    // 结束后锁释放，可再次触发新一次确认框
    launchMock.mockResolvedValueOnce({ status: "launched", sessionId: 56 });
    await user.click(screen.getByRole("button", { name: "trigger-conflict" }));
    const secondDialog = await screen.findByRole("dialog");
    await user.click(
      within(secondDialog).getByRole("button", { name: "确认" }),
    );
    await waitFor(() => {
      expect(onOpenAgentSession).toHaveBeenCalledWith(56, 7);
    });
  });
});
