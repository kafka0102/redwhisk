import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import {
  pullProjectWorktree,
  type BranchSyncStatus,
} from "../../shared/workspace/workspace-commands";
import type { ChangesConflictContext } from "./changes-conflict-resolution";
import { CodeWorkspaceChangesView } from "./code-workspace-changes-view";

const branchSyncState = vi.hoisted(() => ({
  value: null as BranchSyncStatus | null,
}));

vi.mock("../../shared/workspace/workspace-changes-panels", () => ({
  WorkspaceChangesPanels: ({
    onSyncChanges,
  }: {
    onSyncChanges?: () => void;
  }) => (
    <div>
      <div>Changes View</div>
      {onSyncChanges ? (
        <button type="button" onClick={onSyncChanges}>
          sync-changes
        </button>
      ) : null}
    </div>
  ),
}));

vi.mock("../../shared/workspace/workspace-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../shared/workspace/workspace-commands")
    >();
  return {
    ...actual,
    pullProjectWorktree: vi.fn(),
  };
});

vi.mock("./use-code-workspace-changes", () => ({
  useCodeWorkspaceChanges: () => ({
    changes: [],
    branchSync: branchSyncState.value,
    isChangesLoading: false,
    changesErrorMessage: null,
    isChangesUnavailable: false,
    commitHistory: [],
    isCommitHistoryLoading: false,
    commitHistoryErrorMessage: null,
    isWorktree: false,
    hasMoreCommitHistory: false,
    isLoadingMoreCommitHistory: false,
    loadMoreCommitHistoryErrorMessage: null,
    refreshChanges: () => {},
    refreshCommitHistory: () => {},
    loadMoreCommitHistory: () => {},
  }),
}));

vi.mock("./use-changes-auto-refresh", () => ({
  useWorktreeRunningSession: () => false,
  useChangesAutoRefresh: () => {},
}));

const pullMock = vi.mocked(pullProjectWorktree);

describe("CodeWorkspaceChangesView", () => {
  beforeEach(() => {
    window.localStorage.clear();
    branchSyncState.value = null;
    pullMock.mockReset();
    pullMock.mockResolvedValue(undefined);
  });

  it("renders the changes panels for the sidebar slot", () => {
    render(
      <I18nProvider initialLocale="en">
        <CodeWorkspaceChangesView
          projectId={1}
          selectedRootWorkspacePath="/tmp/redwhisk"
          uncommittedExpanded={true}
          committedExpanded={true}
          onToggleUncommitted={() => {}}
          onToggleCommitted={() => {}}
          onOpenChangedFile={() => {}}
          onOpenCommittedChangedFile={() => {}}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("Changes View")).toBeInTheDocument();
  });

  it("forwards currentBranch and onConflict to useSyncChangesAction when sync hits conflict", async () => {
    const user = userEvent.setup();
    const onConflict = vi.fn();
    branchSyncState.value = { upstream: "origin/main", ahead: 0, behind: 1 };
    pullMock.mockRejectedValue({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: "pull conflict",
      reason: "pullAbortedDueToConflict",
    });

    render(
      <I18nProvider initialLocale="zh">
        <CodeWorkspaceChangesView
          projectId={1}
          selectedRootWorkspacePath="/tmp/redwhisk"
          isProjectRoot={true}
          currentBranch="feat/x"
          onConflict={onConflict}
          uncommittedExpanded={true}
          committedExpanded={true}
          onToggleUncommitted={() => {}}
          onToggleCommitted={() => {}}
          onOpenChangedFile={() => {}}
          onOpenCommittedChangedFile={() => {}}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "sync-changes" }));
    const confirmDialog = await screen.findByRole("dialog");
    await user.click(
      within(confirmDialog).getByRole("button", { name: "确定" }),
    );

    await waitFor(() => {
      expect(onConflict).toHaveBeenCalledWith({
        kind: "pull_conflict",
        currentBranch: "feat/x",
        upstream: "origin/main",
        shouldPush: false,
      } satisfies ChangesConflictContext);
    });
  });

  it("defaults omitted currentBranch to null and falls back to AlertDialog when onConflict is omitted", async () => {
    const user = userEvent.setup();
    branchSyncState.value = { upstream: "origin/main", ahead: 0, behind: 1 };
    pullMock.mockRejectedValue({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: "pull conflict",
      reason: "pullAbortedDueToConflict",
    });

    // 1. 省略 currentBranch 但传 onConflict -> currentBranch 默认为 null
    const onConflict = vi.fn();
    const first = render(
      <I18nProvider initialLocale="zh">
        <CodeWorkspaceChangesView
          projectId={1}
          selectedRootWorkspacePath="/tmp/redwhisk"
          isProjectRoot={true}
          onConflict={onConflict}
          uncommittedExpanded={true}
          committedExpanded={true}
          onToggleUncommitted={() => {}}
          onToggleCommitted={() => {}}
          onOpenChangedFile={() => {}}
          onOpenCommittedChangedFile={() => {}}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "sync-changes" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "确定",
      }),
    );
    await waitFor(() => {
      expect(onConflict).toHaveBeenCalledWith({
        kind: "pull_conflict",
        currentBranch: null,
        upstream: "origin/main",
        shouldPush: false,
      });
    });
    first.unmount();

    // 2. 省略 onConflict -> 仍弹 AlertDialog
    render(
      <I18nProvider initialLocale="zh">
        <CodeWorkspaceChangesView
          projectId={1}
          selectedRootWorkspacePath="/tmp/redwhisk"
          isProjectRoot={true}
          uncommittedExpanded={true}
          committedExpanded={true}
          onToggleUncommitted={() => {}}
          onToggleCommitted={() => {}}
          onOpenChangedFile={() => {}}
          onOpenCommittedChangedFile={() => {}}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "sync-changes" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "确定",
      }),
    );
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "拉取存在冲突，已中止拉取，工作区保持干净。",
    );
  });
});
