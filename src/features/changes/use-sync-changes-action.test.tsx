import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { SYNC_CONFIRM_DISMISSED_STORAGE_KEY } from "../../shared/workspace/sync-changes";
import { toast } from "../../shared/toast";
import {
  pullProjectWorktree,
  pushProjectWorktree,
  type BranchSyncStatus,
} from "../../shared/workspace/workspace-commands";
import type { ChangesConflictContext } from "./changes-conflict-resolution";
import { useSyncChangesAction } from "./use-sync-changes-action";

vi.mock("../../shared/workspace/workspace-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../shared/workspace/workspace-commands")
    >();
  return {
    ...actual,
    pullProjectWorktree: vi.fn(),
    pushProjectWorktree: vi.fn(),
  };
});

vi.mock("../../shared/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const pullMock = vi.mocked(pullProjectWorktree);
const pushMock = vi.mocked(pushProjectWorktree);
const toastSuccessMock = vi.mocked(toast.success);

function Host({
  branchSync,
  currentBranch,
  onConflict,
  onSuccess,
  workspacePath = "/tmp/repo",
}: {
  branchSync: BranchSyncStatus;
  currentBranch?: string | null;
  onConflict?: (context: ChangesConflictContext) => void;
  onSuccess?: () => void;
  workspacePath?: string | null;
}) {
  const { requestSync, dialogs } = useSyncChangesAction({
    projectId: 7,
    workspacePath,
    ...(currentBranch !== undefined ? { currentBranch } : {}),
    onSuccess,
    onConflict,
  });
  return (
    <>
      <button type="button" onClick={() => requestSync(branchSync)}>
        trigger-sync
      </button>
      {dialogs}
    </>
  );
}

function renderHost(
  branchSync: BranchSyncStatus,
  options: {
    currentBranch?: string | null;
    onConflict?: (context: ChangesConflictContext) => void;
    onSuccess?: () => void;
    workspacePath?: string | null;
  } = {},
) {
  return render(
    <I18nProvider initialLocale="zh">
      <Host
        branchSync={branchSync}
        currentBranch={options.currentBranch}
        onConflict={options.onConflict}
        onSuccess={options.onSuccess}
        workspacePath={options.workspacePath}
      />
    </I18nProvider>,
  );
}

async function expectErrorAlertDialog(expectedMessage: string) {
  const dialog = await screen.findByRole("dialog", { name: expectedMessage });
  expect(dialog).toHaveTextContent(expectedMessage);
  expect(
    within(dialog).getByRole("button", { name: "知道了" }),
  ).toBeInTheDocument();
  expect(
    dialog.querySelector('[data-slot="alert-dialog-icon"]'),
  ).toHaveAttribute("data-type", "error");
}

describe("useSyncChangesAction", () => {
  beforeEach(() => {
    window.localStorage.clear();
    pullMock.mockReset();
    pullMock.mockResolvedValue(undefined);
    pushMock.mockReset();
    pushMock.mockResolvedValue(undefined);
    toastSuccessMock.mockReset();
  });

  it("shows pull confirm, cancels without git ops", async () => {
    const user = userEvent.setup();
    renderHost({ upstream: "origin/main", ahead: 0, behind: 2 });

    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent('此操作将从 "origin/main" 中拉取提交。');
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(pullMock).not.toHaveBeenCalled();
    expect(pushMock).not.toHaveBeenCalled();
  });

  it("pull-only confirms, loads, toasts, and refreshes", async () => {
    const user = userEvent.setup();
    const onSuccess = vi.fn();
    let resolvePull: (() => void) | undefined;
    pullMock.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolvePull = resolve;
        }),
    );

    renderHost({ upstream: "origin/main", ahead: 0, behind: 2 }, { onSuccess });
    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确定" }));

    expect(await screen.findByText("正在拉取…")).toBeInTheDocument();
    expect(pullMock).toHaveBeenCalledWith({
      projectId: 7,
      workspacePath: "/tmp/repo",
    });
    expect(pushMock).not.toHaveBeenCalled();

    resolvePull?.();
    await waitFor(() => {
      expect(toastSuccessMock).toHaveBeenCalledWith("拉取成功");
    });
    expect(onSuccess).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.queryByText("正在拉取…")).not.toBeInTheDocument();
    });
  });

  it("push-only confirm message and execution", async () => {
    const user = userEvent.setup();
    renderHost({ upstream: "origin/main", ahead: 3, behind: 0 });
    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent('此操作将向 "origin/main" 推送提交。');
    await user.click(within(dialog).getByRole("button", { name: "确定" }));
    await waitFor(() => {
      expect(pushMock).toHaveBeenCalledWith({
        projectId: 7,
        workspacePath: "/tmp/repo",
      });
    });
    expect(pullMock).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(toastSuccessMock).toHaveBeenCalledWith("推送成功");
    });
  });

  it("both directions pull then push and toast sync success", async () => {
    const user = userEvent.setup();
    const order: string[] = [];
    pullMock.mockImplementation(async () => {
      order.push("pull");
    });
    pushMock.mockImplementation(async () => {
      order.push("push");
    });

    renderHost({ upstream: "origin/main", ahead: 1, behind: 2 });
    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(
      '此操作将从 "origin/main" 中拉取并向其推送提交。',
    );
    await user.click(within(dialog).getByRole("button", { name: "确定" }));
    await waitFor(() => {
      expect(order).toEqual(["pull", "push"]);
    });
    await waitFor(() => {
      expect(toastSuccessMock).toHaveBeenCalledWith("同步成功");
    });
  });

  it("stops after pull failure and does not push", async () => {
    const user = userEvent.setup();
    pullMock.mockRejectedValue(new Error("pull failed"));
    renderHost({ upstream: "origin/main", ahead: 1, behind: 2 });
    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确定" }));

    await waitFor(() => {
      expect(pullMock).toHaveBeenCalled();
    });
    expect(pushMock).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("dismiss confirm skips later dialogs and runs immediately", async () => {
    const user = userEvent.setup();
    renderHost({ upstream: "origin/main", ahead: 0, behind: 1 });
    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "确定且不再显示" }),
    );
    await waitFor(() => {
      expect(pullMock).toHaveBeenCalledTimes(1);
    });
    expect(
      window.localStorage.getItem(SYNC_CONFIRM_DISMISSED_STORAGE_KEY),
    ).toBe("1");

    await waitFor(() => {
      expect(screen.queryByText("正在拉取…")).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    expect(screen.queryByText(/此操作将/)).not.toBeInTheDocument();
    await waitFor(() => {
      expect(pullMock).toHaveBeenCalledTimes(2);
    });
  });

  it("refreshes after pull success even when push fails in both mode", async () => {
    const user = userEvent.setup();
    const onSuccess = vi.fn();
    pullMock.mockResolvedValue(undefined);
    pushMock.mockRejectedValue(new Error("push failed"));
    renderHost({ upstream: "origin/main", ahead: 1, behind: 2 }, { onSuccess });
    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确定" }));

    await waitFor(() => {
      expect(pullMock).toHaveBeenCalled();
      expect(pushMock).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalledTimes(1);
    });
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });

  it("calls onConflict with shouldPush=true when pull fails due to conflict in both-direction sync", async () => {
    const user = userEvent.setup();
    const onConflict = vi.fn();
    const onSuccess = vi.fn();
    pullMock.mockRejectedValue({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: "pull conflict",
      reason: "pullAbortedDueToConflict",
    });

    renderHost(
      { upstream: "origin/main", ahead: 1, behind: 2 },
      { currentBranch: "main", onConflict, onSuccess },
    );
    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确定" }));

    await waitFor(() => {
      expect(onConflict).toHaveBeenCalledWith({
        kind: "pull_conflict",
        currentBranch: "main",
        upstream: "origin/main",
        shouldPush: true,
      });
    });
    expect(pushMock).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("calls onConflict with shouldPush=false on pull-only conflict and defaults omitted currentBranch to null", async () => {
    const user = userEvent.setup();
    const onConflict = vi.fn();
    pullMock.mockRejectedValue({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: "pull conflict",
      reason: "pullAbortedDueToConflict",
    });

    renderHost(
      { upstream: "origin/main", ahead: 0, behind: 2 },
      { onConflict },
    );
    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确定" }));

    await waitFor(() => {
      expect(onConflict).toHaveBeenCalledWith({
        kind: "pull_conflict",
        currentBranch: null,
        upstream: "origin/main",
        shouldPush: false,
      });
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("calls onConflict on ahead-only push diverged error", async () => {
    const user = userEvent.setup();
    const onConflict = vi.fn();
    pushMock.mockRejectedValue({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: "push diverged",
      reason: "pushRequiresManualSync",
    });

    renderHost(
      { upstream: "origin/feat", ahead: 2, behind: 0 },
      { currentBranch: "feat", onConflict },
    );
    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确定" }));

    await waitFor(() => {
      expect(onConflict).toHaveBeenCalledWith({
        kind: "push_diverged",
        currentBranch: "feat",
        upstream: "origin/feat",
        shouldPush: true,
      });
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("calls onSuccess before onConflict when pull succeeds and push diverges in both-direction sync", async () => {
    const user = userEvent.setup();
    const order: string[] = [];
    const onSuccess = vi.fn(() => order.push("onSuccess"));
    const onConflict = vi.fn(() => order.push("onConflict"));
    pullMock.mockResolvedValue(undefined);
    pushMock.mockRejectedValue({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: "push diverged",
      reason: "pushRequiresManualSync",
    });

    renderHost(
      { upstream: "origin/main", ahead: 1, behind: 2 },
      { currentBranch: "main", onSuccess, onConflict },
    );
    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "确定" }));

    await waitFor(() => {
      expect(onConflict).toHaveBeenCalledWith({
        kind: "push_diverged",
        currentBranch: "main",
        upstream: "origin/main",
        shouldPush: true,
      });
    });
    expect(order).toEqual(["onSuccess", "onConflict"]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("falls back to AlertDialog when onConflict is omitted on pull conflict or action mismatches error", async () => {
    const user = userEvent.setup();

    // 1. 省略 onConflict 但遇到 pull 冲突 -> 走 AlertDialog
    pullMock.mockRejectedValue({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: "pull conflict",
      reason: "pullAbortedDueToConflict",
    });
    const first = renderHost({ upstream: "origin/main", ahead: 0, behind: 1 });
    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "确定",
      }),
    );
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "拉取存在冲突，已中止拉取，工作区保持干净。",
    );
    first.unmount();

    // 2. 提供 onConflict 但 pull 抛出了 pushRequiresManualSync（动作不匹配）-> 走 AlertDialog
    const onConflict = vi.fn();
    pullMock.mockRejectedValue({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: "push diverged",
      reason: "pushRequiresManualSync",
    });
    const second = renderHost(
      { upstream: "origin/main", ahead: 0, behind: 1 },
      { currentBranch: "main", onConflict },
    );
    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "确定",
      }),
    );
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "推送前需要手动同步：本地分支与上游已分叉或无法快进。",
    );
    expect(onConflict).not.toHaveBeenCalled();
    second.unmount();

    // 3. 提供 onConflict 但 push 抛出了 pullAbortedDueToConflict（动作不匹配）-> 走 AlertDialog
    pushMock.mockRejectedValue({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: "pull conflict",
      reason: "pullAbortedDueToConflict",
    });
    const third = renderHost(
      { upstream: "origin/main", ahead: 1, behind: 0 },
      { currentBranch: "main", onConflict },
    );
    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "确定",
      }),
    );
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "拉取存在冲突，已中止拉取，工作区保持干净。",
    );
    expect(onConflict).not.toHaveBeenCalled();
    third.unmount();
  });

  it("falls back to AlertDialog when onConflict is omitted and ahead-only push throws pushRequiresManualSync", async () => {
    const user = userEvent.setup();
    pushMock.mockRejectedValueOnce({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: "push diverged",
      reason: "pushRequiresManualSync",
    });

    renderHost({ upstream: "origin/main", ahead: 1, behind: 0 });
    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "确定",
      }),
    );

    await expectErrorAlertDialog(
      "推送前需要手动同步：本地分支与上游已分叉或无法快进。",
    );
    expect(pushMock).toHaveBeenCalledTimes(1);
    expect(pullMock).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });

  it("falls back to AlertDialog after calling onSuccess when onConflict is omitted and both-direction push throws pushRequiresManualSync", async () => {
    const user = userEvent.setup();
    const onSuccess = vi.fn();
    pullMock.mockResolvedValueOnce(undefined);
    pushMock.mockRejectedValueOnce({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: "push diverged",
      reason: "pushRequiresManualSync",
    });

    renderHost({ upstream: "origin/main", ahead: 1, behind: 2 }, { onSuccess });
    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "确定",
      }),
    );

    await expectErrorAlertDialog(
      "推送前需要手动同步：本地分支与上游已分叉或无法快进。",
    );
    expect(pullMock).toHaveBeenCalledTimes(1);
    expect(pushMock).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });

  it("falls back to AlertDialog and skips onConflict when pull fails with gitCommandFailed", async () => {
    const user = userEvent.setup();
    const onConflict = vi.fn();
    const onSuccess = vi.fn();
    pullMock.mockRejectedValueOnce({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: "Git failed",
      reason: "gitCommandFailed",
    });

    renderHost(
      { upstream: "origin/main", ahead: 0, behind: 1 },
      { currentBranch: "main", onConflict, onSuccess },
    );
    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "确定",
      }),
    );

    await expectErrorAlertDialog("Git 命令执行失败。");
    expect(onConflict).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(pushMock).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });

  it("falls back to AlertDialog and skips onConflict when push fails with gitCommandFailed", async () => {
    const user = userEvent.setup();
    const onConflict = vi.fn();
    const onSuccess = vi.fn();
    pushMock.mockRejectedValueOnce({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: "Git failed",
      reason: "gitCommandFailed",
    });

    renderHost(
      { upstream: "origin/main", ahead: 1, behind: 0 },
      { currentBranch: "main", onConflict, onSuccess },
    );
    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "确定",
      }),
    );

    await expectErrorAlertDialog("Git 命令执行失败。");
    expect(onConflict).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(pullMock).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
  });
});
