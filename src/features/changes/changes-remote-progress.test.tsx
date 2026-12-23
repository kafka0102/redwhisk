import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { expectAlertDialog } from "../../test/alert-dialog-helpers";
import { I18nProvider } from "../../shared/i18n/i18n";
import { SYNC_CONFIRM_DISMISSED_STORAGE_KEY } from "../../shared/workspace/sync-changes";
import {
  deleteCodeWorkspaceWorktree,
  pullProjectWorktree,
  pushProjectWorktree,
  type BranchSyncStatus,
} from "../../shared/workspace/workspace-commands";
import {
  WORKSPACE_REMOTE_PROGRESS_EVENT,
  type WorkspaceRemoteProgressEvent,
} from "../../shared/workspace/workspace-remote-progress-types";
import { ChangesBranchMoreMenu } from "./changes-branch-more-menu";
import type { ChangesConflictContext } from "./changes-conflict-resolution";
import { useSyncChangesAction } from "./use-sync-changes-action";
import {
  useWorkspaceRemoteProgress,
  type UseWorkspaceRemoteProgressOptions,
} from "./use-workspace-remote-progress";

type EventListener = (payload: unknown) => void;
const listenersByEvent = new Map<string, Set<EventListener>>();

vi.mock("../../shared/tauri-event/use-tauri-event", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../shared/tauri-event/use-tauri-event")
    >();
  return {
    ...actual,
    useTauriEvent: (name: string, handler: EventListener) => {
      const handlerRef = useRef(handler);
      useEffect(() => {
        handlerRef.current = handler;
      });
      useEffect(() => {
        let set = listenersByEvent.get(name);
        if (!set) {
          set = new Set();
          listenersByEvent.set(name, set);
        }
        const listener: EventListener = (payload) =>
          handlerRef.current(payload);
        set.add(listener);
        return () => {
          set?.delete(listener);
        };
      }, [name]);
    },
  };
});

vi.mock("./checkout-branch-dialog", () => ({
  CheckoutBranchDialog: () => null,
}));
vi.mock("./create-branch-dialog", () => ({
  CreateBranchDialog: () => null,
}));
vi.mock("./merge-branch-dialog", () => ({
  MergeBranchDialog: () => null,
}));
vi.mock("./create-change-request-dialog", () => ({
  CreateChangeRequestDialog: () => null,
}));

vi.mock("../../shared/workspace/workspace-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../shared/workspace/workspace-commands")
    >();
  return {
    ...actual,
    pullProjectWorktree: vi.fn(),
    pushProjectWorktree: vi.fn(),
    deleteCodeWorkspaceWorktree: vi.fn(),
  };
});

vi.mock("../agents/agent-session-commands", () => ({
  listAgentSessions: vi.fn(async () => ({ sessions: [] })),
}));

vi.mock("../project/project-forge-commands", () => ({
  inspectProjectForge: vi.fn(async () => ({
    host: "none",
    remoteLabel: null,
    cliInstalled: false,
    cliAuthenticated: false,
    repoDefaultBranch: "main",
    completionAction: "merge_to_base",
    prTarget: "issue_base",
    prDraft: false,
    confirmCompletionAction: false,
  })),
}));

vi.mock("../../shared/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const pullMock = vi.mocked(pullProjectWorktree);
const pushMock = vi.mocked(pushProjectWorktree);
const deleteMock = vi.mocked(deleteCodeWorkspaceWorktree);

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function expectSingleDialogOverlay(): HTMLElement {
  expect(
    document.querySelectorAll('[data-slot="dialog-overlay"]'),
  ).toHaveLength(1);
  const dialogs = screen.getAllByRole("dialog", { hidden: true });
  expect(dialogs).toHaveLength(1);
  return dialogs[0];
}

async function clickMenuItem(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
) {
  await user.click(screen.getByRole("button", { name: "更多" }));
  const menu = await screen.findByRole("menu");
  await user.click(within(menu).getByText(label));
}

function emitRemoteProgress(payload: WorkspaceRemoteProgressEvent | unknown) {
  act(() => {
    for (const listener of listenersByEvent.get(
      WORKSPACE_REMOTE_PROGRESS_EVENT,
    ) ?? []) {
      listener(payload);
    }
  });
}

function SyncHost({
  projectId = 7,
  workspacePath = "/var/folders/tmp/repo",
  branchSync,
  onSuccess,
  onConflict,
}: {
  projectId?: number;
  workspacePath?: string | null;
  branchSync: BranchSyncStatus;
  onSuccess?: () => void;
  onConflict?: (context: ChangesConflictContext) => void;
}) {
  const { requestSync, dialogs } = useSyncChangesAction({
    projectId,
    workspacePath,
    currentBranch: "main",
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

describe("ChangesBranchMoreMenu remote progress", () => {
  beforeEach(() => {
    listenersByEvent.clear();
    localStorage.clear();
    pullMock.mockReset();
    pushMock.mockReset();
    deleteMock.mockReset();
  });

  it("switches pull from LoadingDialog to non-dismissible StepProgressDialog on matching non-canonical path and ignores noise", async () => {
    const user = userEvent.setup();
    const pendingPull = deferred();
    pullMock.mockReturnValue(pendingPull.promise);
    const nonCanonicalPath = "/var/folders/abc/repo";

    const { unmount } = render(
      <I18nProvider initialLocale="zh">
        <ChangesBranchMoreMenu
          projectId={7}
          selectedRoot={{
            path: nonCanonicalPath,
            branch: "main",
            isProjectRoot: true,
          }}
        />
      </I18nProvider>,
    );

    await clickMenuItem(user, "拉取");

    const initialPullDialog = screen.getByRole("dialog");
    expect(initialPullDialog).toHaveTextContent("正在拉取…");
    expect(
      within(initialPullDialog).queryByRole("button"),
    ).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
    expect(screen.queryByText("正在拉取远端更改")).not.toBeInTheDocument();

    // 跨 projectId / workspacePath / operation 均被忽略
    emitRemoteProgress({
      projectId: 99,
      workspacePath: nonCanonicalPath,
      operation: "pull",
      phase: "fetching_remote",
      steps: ["fetching_remote", "integrating_remote"],
      detail: "wrong project",
    });
    emitRemoteProgress({
      projectId: 7,
      workspacePath: "/private/var/folders/abc/repo",
      operation: "pull",
      phase: "fetching_remote",
      steps: ["fetching_remote", "integrating_remote"],
      detail: "wrong path",
    });
    emitRemoteProgress({
      projectId: 7,
      workspacePath: nonCanonicalPath,
      operation: "push",
      phase: "fetching_remote",
      steps: ["fetching_remote", "pushing_remote"],
      detail: "wrong op",
    });
    expect(screen.getByText("正在拉取…")).toBeInTheDocument();

    emitRemoteProgress({
      projectId: 7,
      workspacePath: nonCanonicalPath,
      operation: "pull",
      phase: "fetching_remote",
      steps: ["fetching_remote", "integrating_remote"],
      detail: "git fetch origin main",
    });

    await waitFor(() => {
      expect(screen.getByText("正在拉取远端更改")).toBeInTheDocument();
    });
    expect(screen.queryByText("正在拉取…")).not.toBeInTheDocument();
    const pullStepDialog = expectSingleDialogOverlay();
    expect(
      within(pullStepDialog).queryByRole("button"),
    ).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
    expect(screen.getByText("1 / 2")).toBeInTheDocument();
    expect(screen.getByText("git fetch origin main")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.getByText("正在拉取远端更改")).toBeInTheDocument();

    emitRemoteProgress({
      projectId: 7,
      workspacePath: nonCanonicalPath,
      operation: "pull",
      phase: "integrating_remote",
      steps: ["fetching_remote", "integrating_remote"],
      detail: "git rebase origin/main",
    });
    expect(screen.getByText("2 / 2")).toBeInTheDocument();
    expect(screen.getByText("git rebase origin/main")).toBeInTheDocument();

    // 乱序回退事件不倒退
    emitRemoteProgress({
      projectId: 7,
      workspacePath: nonCanonicalPath,
      operation: "pull",
      phase: "fetching_remote",
      steps: ["fetching_remote", "integrating_remote"],
      detail: "stale",
    });
    expect(screen.getByText("2 / 2")).toBeInTheDocument();

    await act(async () => {
      pendingPull.resolve();
      await pendingPull.promise;
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    unmount();
    expect(
      listenersByEvent.get(WORKSPACE_REMOTE_PROGRESS_EVENT)?.size ?? 0,
    ).toBe(0);
  });

  it("upgrades push dynamically from 2 steps to 3 steps and resets across A -> B -> A and next action", async () => {
    const user = userEvent.setup();
    const firstPush = deferred();
    const secondPush = deferred();
    pushMock
      .mockReturnValueOnce(firstPush.promise)
      .mockReturnValueOnce(secondPush.promise);

    const rootA = {
      path: "/var/folders/tmp/a",
      branch: "main",
      isProjectRoot: true,
    };
    const rootB = {
      path: "/var/folders/tmp/b",
      branch: "main",
      isProjectRoot: true,
    };

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <ChangesBranchMoreMenu projectId={7} selectedRoot={rootA} />
      </I18nProvider>,
    );

    await clickMenuItem(user, "推送");
    emitRemoteProgress({
      projectId: 7,
      workspacePath: rootA.path,
      operation: "push",
      phase: "fetching_remote",
      steps: ["fetching_remote", "pushing_remote"],
      detail: "git fetch origin",
    });
    expect(screen.getByText("1 / 2")).toBeInTheDocument();
    expect(screen.getByText("拉取远端状态")).toBeInTheDocument();

    emitRemoteProgress({
      projectId: 7,
      workspacePath: rootA.path,
      operation: "push",
      phase: "fast_forwarding",
      steps: ["fetching_remote", "fast_forwarding", "pushing_remote"],
      detail: "git merge --ff-only origin/main",
    });
    expect(screen.getByText("2 / 3")).toBeInTheDocument();
    expect(screen.getByText("快进合并上游")).toBeInTheDocument();

    emitRemoteProgress({
      projectId: 7,
      workspacePath: rootA.path,
      operation: "push",
      phase: "pushing_remote",
      steps: ["fetching_remote", "fast_forwarding", "pushing_remote"],
      detail: "git push origin HEAD:main",
    });
    expect(screen.getByText("3 / 3")).toBeInTheDocument();

    // A -> B -> A 切换复位
    rerender(
      <I18nProvider initialLocale="zh">
        <ChangesBranchMoreMenu projectId={7} selectedRoot={rootB} />
      </I18nProvider>,
    );
    rerender(
      <I18nProvider initialLocale="zh">
        <ChangesBranchMoreMenu projectId={7} selectedRoot={rootA} />
      </I18nProvider>,
    );
    expect(screen.getByText("正在推送…")).toBeInTheDocument();
    expect(screen.queryByText("正在推送本地提交")).not.toBeInTheDocument();

    await act(async () => {
      firstPush.resolve();
      await firstPush.promise;
    });

    // 下次操作无事件仍回退单行 LoadingDialog，不残留旧步骤
    await clickMenuItem(user, "推送");
    const retryPushDialog = screen.getByRole("dialog");
    expect(retryPushDialog).toHaveTextContent("正在推送…");
    expect(
      within(retryPushDialog).queryByRole("button"),
    ).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
    expect(
      screen.queryByText("git push origin HEAD:main"),
    ).not.toBeInTheDocument();

    await act(async () => {
      secondPush.resolve();
      await secondPush.promise;
    });
  });

  it("keeps single-line LoadingDialog for delete worktree even if remote progress events arrive", async () => {
    const user = userEvent.setup();
    const pendingDelete = deferred();
    deleteMock.mockReturnValue(pendingDelete.promise);

    render(
      <I18nProvider initialLocale="zh">
        <ChangesBranchMoreMenu
          projectId={7}
          selectedRoot={{
            path: "/var/folders/tmp/wt-1",
            branch: "issue-1",
            isProjectRoot: false,
          }}
        />
      </I18nProvider>,
    );

    await clickMenuItem(user, "删除");
    await user.click(screen.getByRole("button", { name: "删除" }));

    const deleteLoadingDialog = screen.getByRole("dialog");
    expect(deleteLoadingDialog).toHaveTextContent("正在删除…");
    expect(
      within(deleteLoadingDialog).queryByRole("button"),
    ).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
    emitRemoteProgress({
      projectId: 7,
      workspacePath: "/var/folders/tmp/wt-1",
      operation: "push",
      phase: "fetching_remote",
      steps: ["fetching_remote", "pushing_remote"],
      detail: "ignored",
    });
    expect(screen.getByText("正在删除…")).toBeInTheDocument();
    expect(screen.queryByText("正在推送本地提交")).not.toBeInTheDocument();

    await act(async () => {
      pendingDelete.resolve();
      await pendingDelete.promise;
    });
  });

  it("dismisses StepProgressDialog immediately on pull conflict, push diverged, and generic errors", async () => {
    const user = userEvent.setup();
    const onConflict = vi.fn();
    const pendingPull = deferred();
    const pendingPush = deferred();
    const pendingErr = deferred();
    pullMock
      .mockReturnValueOnce(pendingPull.promise)
      .mockReturnValueOnce(pendingErr.promise);
    pushMock.mockReturnValueOnce(pendingPush.promise);

    render(
      <I18nProvider initialLocale="zh">
        <ChangesBranchMoreMenu
          projectId={7}
          selectedRoot={{
            path: "/var/folders/tmp/repo",
            branch: "main",
            isProjectRoot: true,
          }}
          onConflict={onConflict}
        />
      </I18nProvider>,
    );

    await clickMenuItem(user, "拉取");
    emitRemoteProgress({
      projectId: 7,
      workspacePath: "/var/folders/tmp/repo",
      operation: "pull",
      phase: "fetching_remote",
      steps: ["fetching_remote", "integrating_remote"],
      detail: "git fetch origin main",
    });
    expect(screen.getByText("正在拉取远端更改")).toBeInTheDocument();

    await act(async () => {
      pendingPull.reject({
        code: "AGENT_SESSION_VALIDATION_FAILED",
        message: "conflict",
        reason: "pullAbortedDueToConflict",
      });
      await pendingPull.promise.catch(() => {});
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(onConflict).toHaveBeenCalledWith({
      kind: "pull_conflict",
      currentBranch: "main",
      upstream: null,
      shouldPush: false,
    });

    await clickMenuItem(user, "推送");
    emitRemoteProgress({
      projectId: 7,
      workspacePath: "/var/folders/tmp/repo",
      operation: "push",
      phase: "fetching_remote",
      steps: ["fetching_remote", "pushing_remote"],
      detail: "git fetch origin",
    });
    await act(async () => {
      pendingPush.reject({
        code: "AGENT_SESSION_VALIDATION_FAILED",
        message: "diverged",
        reason: "pushRequiresManualSync",
      });
      await pendingPush.promise.catch(() => {});
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(onConflict).toHaveBeenCalledWith({
      kind: "push_diverged",
      currentBranch: "main",
      upstream: null,
      shouldPush: true,
    });

    await clickMenuItem(user, "拉取");
    emitRemoteProgress({
      projectId: 7,
      workspacePath: "/var/folders/tmp/repo",
      operation: "pull",
      phase: "fetching_remote",
      steps: ["fetching_remote", "integrating_remote"],
      detail: "git fetch origin main",
    });
    await act(async () => {
      pendingErr.reject({
        code: "AGENT_SESSION_VALIDATION_FAILED",
        message: "network failed",
      });
      await pendingErr.promise.catch(() => {});
    });
    expect(screen.queryByText("正在拉取远端更改")).not.toBeInTheDocument();
    expectSingleDialogOverlay();
    await expectAlertDialog("network failed");
  });
});

describe("useSyncChangesAction remote progress", () => {
  beforeEach(() => {
    listenersByEvent.clear();
    localStorage.clear();
    localStorage.setItem(SYNC_CONFIRM_DISMISSED_STORAGE_KEY, "1");
    pullMock.mockReset();
    pushMock.mockReset();
  });

  it("keeps single-line LoadingDialog when ahead-only has fake display upstream name and no events", async () => {
    const user = userEvent.setup();
    const pendingPush = deferred();
    pushMock.mockReturnValue(pendingPush.promise);

    render(
      <I18nProvider initialLocale="zh">
        <SyncHost
          branchSync={{
            ahead: 2,
            behind: 0,
            upstream: "origin/main",
          }}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    const initialPushDialog = screen.getByRole("dialog");
    expect(initialPushDialog).toHaveTextContent("正在推送…");
    expect(screen.queryByText("正在推送本地提交")).not.toBeInTheDocument();
    expect(
      within(initialPushDialog).queryByRole("button"),
    ).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();

    await act(async () => {
      pendingPush.resolve();
      await pendingPush.promise;
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("merges bidirectional sync into cohesive 3 steps, swallows push fetch, and calls onSuccess on push failure", async () => {
    const user = userEvent.setup();
    const onSuccess = vi.fn();
    const onConflict = vi.fn();
    const pendingPull = deferred();
    const pendingPush = deferred();
    pullMock.mockReturnValue(pendingPull.promise);
    pushMock.mockReturnValue(pendingPush.promise);

    render(
      <I18nProvider initialLocale="zh">
        <SyncHost
          branchSync={{ ahead: 1, behind: 1, upstream: "origin/main" }}
          onSuccess={onSuccess}
          onConflict={onConflict}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    expect(screen.getByText("正在同步…")).toBeInTheDocument();

    emitRemoteProgress({
      projectId: 7,
      workspacePath: "/var/folders/tmp/repo",
      operation: "pull",
      phase: "fetching_remote",
      steps: ["fetching_remote", "integrating_remote"],
      detail: "git fetch origin main",
    });
    expect(screen.getByText("正在同步更改")).toBeInTheDocument();
    expect(screen.queryByText("正在同步…")).not.toBeInTheDocument();
    expect(screen.getByText("1 / 3")).toBeInTheDocument();
    expect(screen.getByText("拉取远端更新")).toBeInTheDocument();
    expect(screen.getByText("整合本地提交")).toBeInTheDocument();
    expect(screen.getByText("推送提交到远端")).toBeInTheDocument();

    emitRemoteProgress({
      projectId: 7,
      workspacePath: "/var/folders/tmp/repo",
      operation: "pull",
      phase: "integrating_remote",
      steps: ["fetching_remote", "integrating_remote"],
      detail: "git rebase origin/main",
    });
    expect(screen.getByText("2 / 3")).toBeInTheDocument();

    await act(async () => {
      pendingPull.resolve();
      await pendingPull.promise;
    });

    // push 阶段重复 fetching_remote 必须被吞掉：不回退、不拆 4 步
    emitRemoteProgress({
      projectId: 7,
      workspacePath: "/var/folders/tmp/repo",
      operation: "push",
      phase: "fetching_remote",
      steps: ["fetching_remote", "pushing_remote"],
      detail: "git fetch origin",
    });
    expect(screen.getByText("2 / 3")).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(3);

    emitRemoteProgress({
      projectId: 7,
      workspacePath: "/var/folders/tmp/repo",
      operation: "push",
      phase: "pushing_remote",
      steps: ["fetching_remote", "pushing_remote"],
      detail: "git push origin HEAD:main",
    });
    expect(screen.getByText("3 / 3")).toBeInTheDocument();
    expect(screen.getByText("git push origin HEAD:main")).toBeInTheDocument();

    await act(async () => {
      pendingPush.reject({
        code: "AGENT_SESSION_VALIDATION_FAILED",
        message: "diverged",
        reason: "pushRequiresManualSync",
      });
      await pendingPush.promise.catch(() => {});
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onConflict).toHaveBeenCalledWith({
      kind: "push_diverged",
      currentBranch: "main",
      upstream: "origin/main",
      shouldPush: true,
    });
  });

  it("shows 2-step pull progress in English locale for behind-only sync", async () => {
    const user = userEvent.setup();
    const pendingPull = deferred();
    pullMock.mockReturnValue(pendingPull.promise);

    render(
      <I18nProvider initialLocale="en">
        <SyncHost
          branchSync={{ ahead: 0, behind: 2, upstream: "origin/main" }}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    emitRemoteProgress({
      projectId: 7,
      workspacePath: "/var/folders/tmp/repo",
      operation: "pull",
      phase: "fetching_remote",
      steps: ["fetching_remote", "integrating_remote"],
      detail: "git fetch origin main",
    });
    expect(screen.getByText("Pulling remote changes")).toBeInTheDocument();
    expect(screen.getByText("Fetch remote updates")).toBeInTheDocument();
    expect(screen.getByText("Integrate local commits")).toBeInTheDocument();
    expect(screen.getByText("1 / 2")).toBeInTheDocument();

    await act(async () => {
      pendingPull.resolve();
      await pendingPull.promise;
    });
  });

  it("advances ahead-only sync push through 2 steps and dynamic 3 steps without LoadingDialog", async () => {
    const user = userEvent.setup();
    const firstPush = deferred();
    const secondPush = deferred();
    pushMock
      .mockReturnValueOnce(firstPush.promise)
      .mockReturnValueOnce(secondPush.promise);

    render(
      <I18nProvider initialLocale="zh">
        <SyncHost
          branchSync={{ ahead: 2, behind: 0, upstream: "origin/main" }}
        />
      </I18nProvider>,
    );

    // 第 1 次：2 步推送（fetching_remote -> pushing_remote）
    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    expect(screen.getByText("正在推送…")).toBeInTheDocument();

    emitRemoteProgress({
      projectId: 7,
      workspacePath: "/var/folders/tmp/repo",
      operation: "push",
      phase: "fetching_remote",
      steps: ["fetching_remote", "pushing_remote"],
      detail: "git fetch origin",
    });
    await waitFor(() => {
      expect(screen.getByText("正在推送本地提交")).toBeInTheDocument();
    });
    expect(screen.queryByText("正在推送…")).not.toBeInTheDocument();
    const pushStepDialog = expectSingleDialogOverlay();
    expect(
      within(pushStepDialog).queryByRole("button"),
    ).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
    expect(screen.getByText("1 / 2")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.getByText("正在推送本地提交")).toBeInTheDocument();

    emitRemoteProgress({
      projectId: 7,
      workspacePath: "/var/folders/tmp/repo",
      operation: "push",
      phase: "pushing_remote",
      steps: ["fetching_remote", "pushing_remote"],
      detail: "git push origin HEAD:main",
    });
    expect(screen.getByText("2 / 2")).toBeInTheDocument();
    expect(screen.getByText("git push origin HEAD:main")).toBeInTheDocument();

    await act(async () => {
      firstPush.resolve();
      await firstPush.promise;
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    // 第 2 次：动态升级为 3 步（fetching_remote -> fast_forwarding -> pushing_remote）
    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    expect(screen.getByText("正在推送…")).toBeInTheDocument();

    emitRemoteProgress({
      projectId: 7,
      workspacePath: "/var/folders/tmp/repo",
      operation: "push",
      phase: "fetching_remote",
      steps: ["fetching_remote", "pushing_remote"],
      detail: "git fetch origin",
    });
    expect(screen.getByText("1 / 2")).toBeInTheDocument();
    expect(screen.queryByText("正在推送…")).not.toBeInTheDocument();

    emitRemoteProgress({
      projectId: 7,
      workspacePath: "/var/folders/tmp/repo",
      operation: "push",
      phase: "fast_forwarding",
      steps: ["fetching_remote", "fast_forwarding", "pushing_remote"],
      detail: "git merge --ff-only origin/main",
    });
    expect(screen.getByText("2 / 3")).toBeInTheDocument();
    expect(screen.getByText("快进合并上游")).toBeInTheDocument();
    expect(
      screen.getByText("git merge --ff-only origin/main"),
    ).toBeInTheDocument();

    emitRemoteProgress({
      projectId: 7,
      workspacePath: "/var/folders/tmp/repo",
      operation: "push",
      phase: "pushing_remote",
      steps: ["fetching_remote", "fast_forwarding", "pushing_remote"],
      detail: "git push origin HEAD:main",
    });
    expect(screen.getByText("3 / 3")).toBeInTheDocument();
    const push3StepDialog = expectSingleDialogOverlay();
    expect(screen.queryByText("正在推送…")).not.toBeInTheDocument();
    expect(
      within(push3StepDialog).queryByRole("button"),
    ).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();

    await act(async () => {
      secondPush.resolve();
      await secondPush.promise;
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("dismisses StepProgressDialog immediately on pullAbortedDueToConflict without overlay leftovers", async () => {
    const user = userEvent.setup();
    const onSuccess = vi.fn();
    const onConflict = vi.fn();
    const pendingPull = deferred();
    pullMock.mockReturnValue(pendingPull.promise);

    render(
      <I18nProvider initialLocale="zh">
        <SyncHost
          branchSync={{ ahead: 0, behind: 2, upstream: "origin/main" }}
          onSuccess={onSuccess}
          onConflict={onConflict}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    emitRemoteProgress({
      projectId: 7,
      workspacePath: "/var/folders/tmp/repo",
      operation: "pull",
      phase: "fetching_remote",
      steps: ["fetching_remote", "integrating_remote"],
      detail: "git fetch origin main",
    });
    emitRemoteProgress({
      projectId: 7,
      workspacePath: "/var/folders/tmp/repo",
      operation: "pull",
      phase: "integrating_remote",
      steps: ["fetching_remote", "integrating_remote"],
      detail: "git rebase origin/main",
    });
    expect(screen.getByText("正在拉取远端更改")).toBeInTheDocument();
    expect(screen.getByText("2 / 2")).toBeInTheDocument();

    await act(async () => {
      pendingPull.reject({
        code: "AGENT_SESSION_VALIDATION_FAILED",
        message: "conflict",
        reason: "pullAbortedDueToConflict",
      });
      await pendingPull.promise.catch(() => {});
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(screen.queryByText("正在拉取远端更改")).not.toBeInTheDocument();
    expect(screen.queryByText("正在拉取…")).not.toBeInTheDocument();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onConflict).toHaveBeenCalledWith({
      kind: "pull_conflict",
      currentBranch: "main",
      upstream: "origin/main",
      shouldPush: false,
    });
  });

  it("dismisses StepProgressDialog immediately on generic git error leaving only AlertDialog", async () => {
    const user = userEvent.setup();
    const onSuccess = vi.fn();
    const onConflict = vi.fn();
    const pendingPull = deferred();
    pullMock.mockReturnValue(pendingPull.promise);

    render(
      <I18nProvider initialLocale="zh">
        <SyncHost
          branchSync={{ ahead: 0, behind: 1, upstream: "origin/main" }}
          onSuccess={onSuccess}
          onConflict={onConflict}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "trigger-sync" }));
    emitRemoteProgress({
      projectId: 7,
      workspacePath: "/var/folders/tmp/repo",
      operation: "pull",
      phase: "fetching_remote",
      steps: ["fetching_remote", "integrating_remote"],
      detail: "git fetch origin main",
    });
    expect(screen.getByText("正在拉取远端更改")).toBeInTheDocument();

    await act(async () => {
      pendingPull.reject({
        code: "AGENT_SESSION_VALIDATION_FAILED",
        message: "git network timeout",
      });
      await pendingPull.promise.catch(() => {});
    });

    expect(screen.queryByText("正在拉取远端更改")).not.toBeInTheDocument();
    expect(screen.queryByText("正在拉取…")).not.toBeInTheDocument();
    expectSingleDialogOverlay();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onConflict).not.toHaveBeenCalled();
    await expectAlertDialog("git network timeout");
  });
});

function HookProbe(props: UseWorkspaceRemoteProgressOptions) {
  const view = useWorkspaceRemoteProgress(props);
  return (
    <div data-testid="probe">
      {view ? `${view.title}:${view.activeIndex}` : "none"}
    </div>
  );
}

describe("useWorkspaceRemoteProgress guards", () => {
  beforeEach(() => {
    listenersByEvent.clear();
  });

  it("ignores events when mode is null, workspacePath is null, or payload is invalid", () => {
    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <HookProbe
          mode={null}
          projectId={7}
          workspacePath="/var/folders/tmp/repo"
        />
      </I18nProvider>,
    );
    emitRemoteProgress({
      projectId: 7,
      workspacePath: "/var/folders/tmp/repo",
      operation: "pull",
      phase: "fetching_remote",
      steps: ["fetching_remote", "integrating_remote"],
      detail: "git fetch origin main",
    });
    expect(screen.getByTestId("probe")).toHaveTextContent("none");

    rerender(
      <I18nProvider initialLocale="zh">
        <HookProbe mode="pull" projectId={7} workspacePath={null} />
      </I18nProvider>,
    );
    emitRemoteProgress({
      projectId: 7,
      workspacePath: null,
      operation: "pull",
      phase: "fetching_remote",
      steps: ["fetching_remote", "integrating_remote"],
      detail: "git fetch origin main",
    });
    expect(screen.getByTestId("probe")).toHaveTextContent("none");

    rerender(
      <I18nProvider initialLocale="zh">
        <HookProbe
          mode="pull"
          projectId={7}
          workspacePath="/var/folders/tmp/repo"
        />
      </I18nProvider>,
    );
    emitRemoteProgress(null);
    emitRemoteProgress({ projectId: 7 });
    expect(screen.getByTestId("probe")).toHaveTextContent("none");
  });
});
