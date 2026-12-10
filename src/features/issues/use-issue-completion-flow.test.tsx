import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import {
  advanceIssueStatus,
  getIssueWorktreeStatus,
  type IssueRecord,
} from "./issue-commands";
import { useIssueCompletionFlow } from "./use-issue-completion-flow";

vi.mock("./issue-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./issue-commands")>();
  return {
    ...actual,
    advanceIssueStatus: vi.fn(),
    deleteIssue: vi.fn(),
    deleteIssueWorktree: vi.fn(),
    getIssueWorktreeStatus: vi.fn(),
    markIssueReview: vi.fn(),
  };
});

const advanceIssueStatusMock = vi.mocked(advanceIssueStatus);
const getIssueWorktreeStatusMock = vi.mocked(getIssueWorktreeStatus);

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

function renderCompletionFlow(selectedIssue: IssueRecord) {
  const confirm = vi.fn();
  const setDialogErrorMessage = vi.fn();
  const setIsSaving = vi.fn();
  const setIsAdvancingStatus = vi.fn();
  const activeProjectIdRef = { current: selectedIssue.projectId };
  const dirtyWorkspaceDecisionRef = { current: null };

  const rendered = renderHook(
    () => {
      const { locale, messages, t } = useI18n();
      return useIssueCompletionFlow({
        projectId: selectedIssue.projectId,
        locale,
        selectedIssue,
        isSaving: false,
        issues: [makeIssueBoardRecord(selectedIssue)],
        isEditablePageOpen: false,
        activeProjectIdRef,
        dirtyWorkspaceDecisionRef,
        setDialogErrorMessage,
        setTitleError: vi.fn(),
        setIsSaving,
        setIsAdvancingStatus,
        setIsDeletingIssue: vi.fn(),
        setIssues: vi.fn(),
        setLaneTotals: vi.fn(),
        setSelectedIssueId: vi.fn(),
        setForm: vi.fn(),
        setDialogMode: vi.fn(),
        setIsReadOnlyEditRequested: vi.fn(),
        setAttachmentPreview: vi.fn(),
        setRunDialogIssue: vi.fn(),
        setDirtyWorkspaceDialog: vi.fn(),
        confirm,
        showAlert: vi.fn(),
        showCompletionLoadingDialog: vi.fn(),
        hideCompletionLoadingDialog: vi.fn(),
        restoreDialogTriggerFocus: vi.fn(),
        t,
        messages,
      });
    },
    { wrapper },
  );

  return {
    ...rendered,
    confirm,
    setDialogErrorMessage,
    setIsSaving,
  };
}

describe("useIssueCompletionFlow 回退确认取消与异常边界", () => {
  beforeEach(() => {
    advanceIssueStatusMock.mockReset();
    getIssueWorktreeStatusMock.mockReset();
  });

  it("退回待办首次确认取消时早退，不查询 worktree 也不保存状态", async () => {
    const issue = makeIssueBoardRecord({
      id: 21,
      status: "review",
      linkedSessionId: 101,
      linkedSessionStatus: "stopped",
    });
    const { result, confirm, setIsSaving } = renderCompletionFlow(issue);
    confirm.mockResolvedValueOnce(false);

    await act(async () => {
      await result.current.handleAdvanceStatus("backlog");
    });

    expect(confirm).toHaveBeenCalledWith({
      message: "确定要退回至待办阶段吗？",
    });
    expect(getIssueWorktreeStatusMock).not.toHaveBeenCalled();
    expect(advanceIssueStatusMock).not.toHaveBeenCalled();
    expect(setIsSaving).not.toHaveBeenCalled();
  });

  it("退回待办查询 worktree 状态失败时写入 dialogErrorMessage 并中止状态推进", async () => {
    const issue = makeIssueBoardRecord({
      id: 22,
      status: "running",
      linkedSessionId: 102,
      linkedSessionStatus: "running",
    });
    const { result, confirm, setDialogErrorMessage, setIsSaving } =
      renderCompletionFlow(issue);
    confirm.mockResolvedValueOnce(true);
    getIssueWorktreeStatusMock.mockRejectedValueOnce({
      code: "ISSUE_PERSISTENCE_FAILED",
      message: "Worktree 状态查询失败。",
    });

    await act(async () => {
      await result.current.handleAdvanceStatus("backlog");
    });

    expect(confirm).toHaveBeenCalledWith({
      message: "当前 issue 正在执行，是否终止并退回至待办？",
    });
    expect(getIssueWorktreeStatusMock).toHaveBeenCalledWith({
      projectId: issue.projectId,
      issueId: issue.id,
    });
    expect(setDialogErrorMessage).toHaveBeenCalledWith(
      "Worktree 状态查询失败。",
    );
    expect(advanceIssueStatusMock).not.toHaveBeenCalled();
    expect(setIsSaving).not.toHaveBeenCalled();
  });

  it("非 backlog 回退（review -> running）在确认取消时早退，不调用 advanceIssueStatus", async () => {
    const issue = makeIssueBoardRecord({
      id: 23,
      status: "review",
      linkedSessionId: 103,
      linkedSessionStatus: "closed",
    });
    const { result, confirm, setIsSaving } = renderCompletionFlow(issue);
    confirm.mockResolvedValueOnce(false);

    await act(async () => {
      await result.current.handleAdvanceStatus("running");
    });

    expect(confirm).toHaveBeenCalledWith({
      message: "确定要回退到 进行中 阶段吗？",
    });
    expect(advanceIssueStatusMock).not.toHaveBeenCalled();
    expect(setIsSaving).not.toHaveBeenCalled();
  });
});
