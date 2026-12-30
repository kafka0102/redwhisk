import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import {
  advanceIssueStatus,
  completeIssueFlow,
  getIssueWorktreeStatus,
  type IssueRecord,
} from "./issue-commands";
import { useIssueCompletionFlow } from "./use-issue-completion-flow";

vi.mock("./issue-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./issue-commands")>();
  return {
    ...actual,
    advanceIssueStatus: vi.fn(),
    completeIssueFlow: vi.fn(),
    deleteIssue: vi.fn(),
    deleteIssueWorktree: vi.fn(),
    getIssueWorktreeStatus: vi.fn(),
    markIssueReview: vi.fn(),
  };
});

const advanceIssueStatusMock = vi.mocked(advanceIssueStatus);
const completeIssueFlowMock = vi.mocked(completeIssueFlow);
const getIssueWorktreeStatusMock = vi.mocked(getIssueWorktreeStatus);

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

function renderCompletionFlow(
  selectedIssue: IssueRecord | null,
  isSaving = false,
) {
  const confirm = vi.fn();
  const setDialogErrorMessage = vi.fn();
  const setIsSaving = vi.fn();
  const setIsAdvancingStatus = vi.fn();
  const setDialogMode = vi.fn();
  const setRunDialogIssue = vi.fn();
  const projectId = selectedIssue?.projectId ?? 1;
  const activeProjectIdRef = { current: projectId };
  const dirtyWorkspaceDecisionRef = { current: null };

  const setForm = vi.fn();
  const rendered = renderHook(
    () => {
      const { locale, messages, t } = useI18n();
      return useIssueCompletionFlow({
        projectId,
        locale,
        selectedIssue,
        isSaving,
        issues: selectedIssue ? [makeIssueBoardRecord(selectedIssue)] : [],
        isEditablePageOpen: false,
        activeProjectIdRef,
        dirtyWorkspaceDecisionRef,
        setDialogErrorMessage,
        setTitleError: vi.fn(),
        setIsSaving,
        setIsAdvancingStatus,
        setDeletingIssueTarget: vi.fn(),
        setIssues: vi.fn(),
        setLaneTotals: vi.fn(),
        setSelectedIssueId: vi.fn(),
        setForm,
        setDialogMode,
        setIsReadOnlyEditRequested: vi.fn(),
        setAttachmentPreview: vi.fn(),
        setRunDialogIssue,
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
    setDialogMode,
    setForm,
    setIsSaving,
    setRunDialogIssue,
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

  it("selectedIssue 为空、isSaving 为 true 或目标状态与当前相同时直接早退", async () => {
    const nullFlow = renderCompletionFlow(null);
    await act(async () => {
      await nullFlow.result.current.handleAdvanceStatus("review");
    });
    expect(advanceIssueStatusMock).not.toHaveBeenCalled();

    const issue = makeIssueBoardRecord({ id: 29, status: "backlog" });
    const savingFlow = renderCompletionFlow(issue, true);
    await act(async () => {
      await savingFlow.result.current.handleAdvanceStatus("review");
    });
    expect(advanceIssueStatusMock).not.toHaveBeenCalled();

    const sameStatusFlow = renderCompletionFlow(issue, false);
    await act(async () => {
      await sameStatusFlow.result.current.handleAdvanceStatus("backlog");
    });
    expect(advanceIssueStatusMock).not.toHaveBeenCalled();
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

describe("useIssueCompletionFlow 7 阶段流转与确认规则", () => {
  beforeEach(() => {
    advanceIssueStatusMock.mockReset();
    completeIssueFlowMock.mockReset();
    getIssueWorktreeStatusMock.mockReset();
  });

  it("planning -> backlog 为向前推进，不触发回退或 worktree 确认直接调用 advanceIssueStatus", async () => {
    const issue = makeIssueBoardRecord({ id: 31, status: "planning" });
    advanceIssueStatusMock.mockResolvedValueOnce({
      ...issue,
      status: "backlog",
    });
    const { result, confirm, setDialogMode, setForm } =
      renderCompletionFlow(issue);

    await act(async () => {
      await result.current.handleAdvanceStatus("backlog");
    });

    expect(confirm).not.toHaveBeenCalled();
    expect(getIssueWorktreeStatusMock).not.toHaveBeenCalled();
    expect(advanceIssueStatusMock).toHaveBeenCalledWith({
      projectId: issue.projectId,
      issueId: issue.id,
      targetStatus: "backlog",
    });
    expect(setDialogMode).not.toHaveBeenCalled();
    expect(setForm).toHaveBeenCalledWith(
      expect.objectContaining({ title: issue.title }),
    );
  });

  it("切入 planning：带 running/非 running 会话均弹清理确认；无会话由 backlog 退回弹常规确认；cancelled 无会话直接推进", async () => {
    const runningIssue = makeIssueBoardRecord({
      id: 32,
      status: "running",
      linkedSessionId: 201,
      linkedSessionStatus: "running",
    });
    const runningFlow = renderCompletionFlow(runningIssue);
    runningFlow.confirm.mockResolvedValueOnce(false);
    await act(async () => {
      await runningFlow.result.current.handleAdvanceStatus("planning");
    });
    expect(runningFlow.confirm).toHaveBeenCalledWith({
      message:
        "当前 issue 正在执行，是否终止并清理关联会话与日志后退回至待规划？",
    });
    expect(advanceIssueStatusMock).not.toHaveBeenCalled();

    const stoppedIssue = makeIssueBoardRecord({
      id: 33,
      status: "review",
      linkedSessionId: 202,
      linkedSessionStatus: "stopped",
    });
    advanceIssueStatusMock.mockResolvedValueOnce({
      ...stoppedIssue,
      status: "planning",
      linkedSessionId: null,
      linkedSessionStatus: null,
    });
    const stoppedFlow = renderCompletionFlow(stoppedIssue);
    stoppedFlow.confirm.mockResolvedValueOnce(true);
    await act(async () => {
      await stoppedFlow.result.current.handleAdvanceStatus("planning");
    });
    expect(stoppedFlow.confirm).toHaveBeenCalledWith({
      message:
        "当前 issue 存在关联会话，退回至待规划将清理关联会话与日志，确定继续吗？",
    });
    expect(advanceIssueStatusMock).toHaveBeenCalledWith({
      projectId: stoppedIssue.projectId,
      issueId: stoppedIssue.id,
      targetStatus: "planning",
    });
    expect(stoppedFlow.setDialogMode).not.toHaveBeenCalled();
    expect(stoppedFlow.setForm).toHaveBeenCalledWith(
      expect.objectContaining({ title: stoppedIssue.title }),
    );

    advanceIssueStatusMock.mockReset();
    const backlogIssue = makeIssueBoardRecord({ id: 34, status: "backlog" });
    const backlogFlow = renderCompletionFlow(backlogIssue);
    backlogFlow.confirm.mockResolvedValueOnce(false);
    await act(async () => {
      await backlogFlow.result.current.handleAdvanceStatus("planning");
    });
    expect(backlogFlow.confirm).toHaveBeenCalledWith({
      message: "确定要回退到 待规划 阶段吗？",
    });
    expect(advanceIssueStatusMock).not.toHaveBeenCalled();

    const cancelledNoSession = makeIssueBoardRecord({
      id: 35,
      status: "cancelled",
      linkedSessionId: null,
    });
    advanceIssueStatusMock.mockResolvedValueOnce({
      ...cancelledNoSession,
      status: "planning",
    });
    const reopenCancelledFlow = renderCompletionFlow(cancelledNoSession);
    await act(async () => {
      await reopenCancelledFlow.result.current.handleAdvanceStatus("planning");
    });
    expect(reopenCancelledFlow.confirm).not.toHaveBeenCalled();
    expect(advanceIssueStatusMock).toHaveBeenCalledWith({
      projectId: cancelledNoSession.projectId,
      issueId: cancelledNoSession.id,
      targetStatus: "planning",
    });
  });

  it("切入 blocked：带 running Session 弹暂停确认（取消不调 API）；无活进程直接推进；blocked -> running/review 不弹回退确认", async () => {
    const runningIssue = makeIssueBoardRecord({
      id: 36,
      status: "running",
      linkedSessionId: 203,
      linkedSessionStatus: "running",
    });
    const cancelFlow = renderCompletionFlow(runningIssue);
    cancelFlow.confirm.mockResolvedValueOnce(false);
    await act(async () => {
      await cancelFlow.result.current.handleAdvanceStatus("blocked");
    });
    expect(cancelFlow.confirm).toHaveBeenCalledWith({
      message:
        "当前 issue 正在执行，标记为已阻塞将暂停运行中的会话（保留记录与日志），确定继续吗？",
    });
    expect(advanceIssueStatusMock).not.toHaveBeenCalled();

    advanceIssueStatusMock.mockResolvedValueOnce({
      ...runningIssue,
      status: "blocked",
      linkedSessionStatus: "stopped",
    });
    cancelFlow.confirm.mockResolvedValueOnce(true);
    await act(async () => {
      await cancelFlow.result.current.handleAdvanceStatus("blocked");
    });
    expect(advanceIssueStatusMock).toHaveBeenCalledWith({
      projectId: runningIssue.projectId,
      issueId: runningIssue.id,
      targetStatus: "blocked",
    });

    advanceIssueStatusMock.mockReset();
    const reviewNoLive = makeIssueBoardRecord({
      id: 37,
      status: "review",
      linkedSessionId: 204,
      linkedSessionStatus: "stopped",
    });
    advanceIssueStatusMock.mockResolvedValueOnce({
      ...reviewNoLive,
      status: "blocked",
    });
    const reviewToBlockedFlow = renderCompletionFlow(reviewNoLive);
    await act(async () => {
      await reviewToBlockedFlow.result.current.handleAdvanceStatus("blocked");
    });
    expect(reviewToBlockedFlow.confirm).not.toHaveBeenCalled();
    expect(advanceIssueStatusMock).toHaveBeenCalledTimes(1);

    advanceIssueStatusMock.mockReset();
    const blockedIssue = makeIssueBoardRecord({
      id: 38,
      status: "blocked",
      linkedSessionId: 205,
      linkedSessionStatus: "stopped",
    });
    advanceIssueStatusMock.mockResolvedValue({
      ...blockedIssue,
      status: "running",
    });
    const blockedFlow = renderCompletionFlow(blockedIssue);
    await act(async () => {
      await blockedFlow.result.current.handleAdvanceStatus("running");
      await blockedFlow.result.current.handleAdvanceStatus("review");
    });
    expect(blockedFlow.confirm).not.toHaveBeenCalled();
    expect(advanceIssueStatusMock).toHaveBeenNthCalledWith(1, {
      projectId: blockedIssue.projectId,
      issueId: blockedIssue.id,
      targetStatus: "running",
    });
    expect(advanceIssueStatusMock).toHaveBeenNthCalledWith(2, {
      projectId: blockedIssue.projectId,
      issueId: blockedIssue.id,
      targetStatus: "review",
    });
  });

  it("切入 cancelled：带 Session 弹关闭确认并走 advanceIssueStatus（不走完成合并流）；无 Session 直接取消", async () => {
    const withSession = makeIssueBoardRecord({
      id: 39,
      status: "running",
      linkedSessionId: 206,
      linkedSessionStatus: "running",
    });
    const cancelPromptFlow = renderCompletionFlow(withSession);
    cancelPromptFlow.confirm.mockResolvedValueOnce(false);
    await act(async () => {
      await cancelPromptFlow.result.current.handleAdvanceStatus("cancelled");
    });
    expect(cancelPromptFlow.confirm).toHaveBeenCalledWith({
      message:
        "取消当前 issue 将关闭关联会话并保留历史记录（不合并代码），确定继续吗？",
    });
    expect(advanceIssueStatusMock).not.toHaveBeenCalled();
    expect(completeIssueFlowMock).not.toHaveBeenCalled();

    advanceIssueStatusMock.mockResolvedValueOnce({
      ...withSession,
      status: "cancelled",
      linkedSessionStatus: "closed",
    });
    cancelPromptFlow.confirm.mockResolvedValueOnce(true);
    await act(async () => {
      await cancelPromptFlow.result.current.handleAdvanceStatus("cancelled");
    });
    expect(advanceIssueStatusMock).toHaveBeenCalledWith({
      projectId: withSession.projectId,
      issueId: withSession.id,
      targetStatus: "cancelled",
    });
    expect(completeIssueFlowMock).not.toHaveBeenCalled();

    advanceIssueStatusMock.mockReset();
    const withoutSession = makeIssueBoardRecord({
      id: 40,
      status: "backlog",
      linkedSessionId: null,
    });
    advanceIssueStatusMock.mockResolvedValueOnce({
      ...withoutSession,
      status: "cancelled",
    });
    const directCancelFlow = renderCompletionFlow(withoutSession);
    await act(async () => {
      await directCancelFlow.result.current.handleAdvanceStatus("cancelled");
    });
    expect(directCancelFlow.confirm).not.toHaveBeenCalled();
    expect(advanceIssueStatusMock).toHaveBeenCalledWith({
      projectId: withoutSession.projectId,
      issueId: withoutSession.id,
      targetStatus: "cancelled",
    });
  });

  it("completed 与 cancelled 禁用流转在 hook 入口被拦截且 completed -> running 仅在可续接时打开运行弹框", async () => {
    const cancelled = makeIssueBoardRecord({ id: 41, status: "cancelled" });
    const cancelledFlow = renderCompletionFlow(cancelled);
    await act(async () => {
      await cancelledFlow.result.current.handleAdvanceStatus("running");
      await cancelledFlow.result.current.handleAdvanceStatus("review");
      await cancelledFlow.result.current.handleAdvanceStatus("blocked");
      await cancelledFlow.result.current.handleAdvanceStatus("completed");
    });
    expect(advanceIssueStatusMock).not.toHaveBeenCalled();
    expect(cancelledFlow.confirm).not.toHaveBeenCalled();

    const completedResumable = makeIssueBoardRecord({
      id: 42,
      status: "completed",
      linkedSessionId: 207,
      linkedSessionStatus: "closed",
      linkedSessionDisplayMode: "json",
      linkedSessionProviderSessionId: "thread-42",
      linkedSessionAgentType: "codex",
    });
    const completedFlow = renderCompletionFlow(completedResumable);
    await act(async () => {
      await completedFlow.result.current.handleAdvanceStatus("planning");
      await completedFlow.result.current.handleAdvanceStatus("blocked");
      await completedFlow.result.current.handleAdvanceStatus("cancelled");
      await completedFlow.result.current.handleAdvanceStatus("running");
    });
    expect(advanceIssueStatusMock).not.toHaveBeenCalled();
    expect(completedFlow.setRunDialogIssue).toHaveBeenCalledWith(
      completedResumable,
    );
  });

  it("running 状态切入 completed 在确认弹窗点击取消时中止，不触发完成流", async () => {
    const runningIssue = makeIssueBoardRecord({
      id: 43,
      status: "running",
      linkedSessionId: 208,
      linkedSessionStatus: "running",
    });
    const flow = renderCompletionFlow(runningIssue);
    flow.confirm.mockResolvedValueOnce(false);

    await act(async () => {
      await flow.result.current.handleAdvanceStatus("completed");
    });

    expect(flow.confirm).toHaveBeenCalledWith({
      message: "当前 issue 正在执行，是否标记为完成？",
    });
    expect(completeIssueFlowMock).not.toHaveBeenCalled();
    expect(flow.setIsSaving).not.toHaveBeenCalled();
  });
});
