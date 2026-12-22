import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import { tryDispatchWorkflowMergeConflictDirective } from "../../shared/issues/workflow-merge-conflict-handoff";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import { useIssueCompletionResolution } from "./use-issue-completion-resolution";

const injectMocks = vi.hoisted(() => ({
  injectSessionPromptWithResume: vi.fn(),
}));

vi.mock("../../shared/issues/workflow-merge-conflict-handoff", () => ({
  tryDispatchWorkflowMergeConflictDirective: vi.fn(),
}));

vi.mock("../agents/inject-session-prompt-with-resume", () => ({
  injectSessionPromptWithResume: injectMocks.injectSessionPromptWithResume,
}));

const dispatchHandoffMock = vi.mocked(
  tryDispatchWorkflowMergeConflictDirective,
);
const injectPromptMock = injectMocks.injectSessionPromptWithResume;

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

function renderResolution(activeProjectId = 1) {
  const activeProjectIdRef = { current: activeProjectId };
  const dirtyWorkspaceDecisionRef = { current: null };
  const setDialogErrorMessage = vi.fn();
  const setTitleError = vi.fn();
  const setForm = vi.fn();
  const setDialogMode = vi.fn();
  const setIsReadOnlyEditRequested = vi.fn();
  const setDirtyWorkspaceDialog = vi.fn();
  const onOpenAgentsActivity = vi.fn();

  const rendered = renderHook(
    () => {
      const { locale, messages, t } = useI18n();
      return useIssueCompletionResolution({
        locale,
        activeProjectIdRef,
        dirtyWorkspaceDecisionRef,
        setDialogErrorMessage,
        setTitleError,
        setForm,
        setDialogMode,
        setIsReadOnlyEditRequested,
        setDirtyWorkspaceDialog,
        confirm: vi.fn().mockResolvedValue(true),
        requestRemoteCloseRetryDecision: vi.fn().mockResolvedValue("skip"),
        showCompletionLoadingDialog: vi.fn(),
        hideCompletionLoadingDialog: vi.fn(),
        t,
        messages,
        onOpenAgentsActivity,
      });
    },
    { wrapper },
  );

  return {
    ...rendered,
    activeProjectIdRef,
    setDialogErrorMessage,
    setDialogMode,
    onOpenAgentsActivity,
  };
}

describe("useIssueCompletionResolution handOffWorktreeMergeConflict", () => {
  beforeEach(() => {
    dispatchHandoffMock.mockReset();
    injectPromptMock.mockReset();
    injectPromptMock.mockResolvedValue({
      sessionId: 201,
      providerSessionId: null,
    });
  });

  it("带 workflowRunId 时优先派发 Directive，并以 displaySessionId 跳转小队卡", async () => {
    const issue = makeIssueBoardRecord({
      id: 10,
      projectId: 1,
      linkedSessionId: 201,
    });
    dispatchHandoffMock.mockResolvedValueOnce({
      handled: true,
      runId: 55,
      displaySessionId: -55,
      directiveSessionId: 901,
    });

    const {
      result,
      setDialogErrorMessage,
      setDialogMode,
      onOpenAgentsActivity,
    } = renderResolution(1);
    await act(async () => {
      await result.current.handOffWorktreeMergeConflict(1, issue, {
        sessionId: 201,
        workflowRunId: 55,
        message: "conflict",
        targetBranch: "main",
        workspaceBranch: "feat/10",
        workspacePath: "/tmp/wt-10",
      });
    });

    expect(dispatchHandoffMock).toHaveBeenCalledWith({
      runId: 55,
      prompt: expect.any(String),
    });
    expect(injectPromptMock).not.toHaveBeenCalled();
    expect(setDialogErrorMessage).toHaveBeenCalledWith(null);
    expect(setDialogMode).toHaveBeenCalledWith(null);
    expect(onOpenAgentsActivity).toHaveBeenCalledWith(-55);
  });

  it("Directive 抛错时写入 setDialogErrorMessage 且不跳转", async () => {
    const issue = makeIssueBoardRecord({
      id: 11,
      projectId: 1,
      linkedSessionId: 202,
    });
    dispatchHandoffMock.mockRejectedValueOnce(new Error("directive error"));

    const { result, setDialogErrorMessage, onOpenAgentsActivity } =
      renderResolution(1);
    await act(async () => {
      await result.current.handOffWorktreeMergeConflict(1, issue, {
        sessionId: 202,
        workflowRunId: 56,
        message: "conflict",
      });
    });

    expect(setDialogErrorMessage).toHaveBeenCalledWith("directive error");
    expect(injectPromptMock).not.toHaveBeenCalled();
    expect(onOpenAgentsActivity).not.toHaveBeenCalled();
  });

  it("Directive 返回 handled: false 或无 workflowRunId 时回退原 sessionId 注入路径；无会话时提示错误", async () => {
    const issue = makeIssueBoardRecord({
      id: 12,
      projectId: 1,
      linkedSessionId: 203,
    });
    dispatchHandoffMock.mockResolvedValueOnce({ handled: false });
    const { result, onOpenAgentsActivity, setDialogErrorMessage } =
      renderResolution(1);

    await act(async () => {
      await result.current.handOffWorktreeMergeConflict(1, issue, {
        sessionId: 203,
        workflowRunId: 57,
        message: "conflict",
      });
    });
    expect(injectPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 1, sessionId: 203 }),
    );
    expect(onOpenAgentsActivity).toHaveBeenCalledWith(203);

    injectPromptMock.mockReset();
    onOpenAgentsActivity.mockReset();
    await act(async () => {
      await result.current.handOffWorktreeMergeConflict(1, issue, {
        sessionId: 204,
        message: "plain conflict",
      });
    });
    expect(dispatchHandoffMock).toHaveBeenCalledTimes(1);
    expect(injectPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 1, sessionId: 204 }),
    );

    const orphanIssue = makeIssueBoardRecord({
      id: 13,
      projectId: 1,
      linkedSessionId: null,
    });
    await act(async () => {
      await result.current.handOffWorktreeMergeConflict(1, orphanIssue, {
        message: "no session",
      });
    });
    expect(setDialogErrorMessage).toHaveBeenCalledWith(
      "代码合并存在冲突，但未找到可接管的智能体会话。",
    );
  });

  it("派发成功后若已切换项目则不关闭新项目弹窗也不跳转", async () => {
    const issue = makeIssueBoardRecord({
      id: 14,
      projectId: 1,
      linkedSessionId: 205,
    });
    dispatchHandoffMock.mockImplementationOnce(async () => {
      activeProjectIdRef.current = 2;
      return {
        handled: true,
        runId: 58,
        displaySessionId: 205,
        directiveSessionId: 902,
      };
    });
    const { result, activeProjectIdRef, setDialogMode, onOpenAgentsActivity } =
      renderResolution(1);

    await act(async () => {
      await result.current.handOffWorktreeMergeConflict(1, issue, {
        sessionId: 205,
        workflowRunId: 58,
        message: "conflict",
      });
    });
    expect(setDialogMode).not.toHaveBeenCalled();
    expect(onOpenAgentsActivity).not.toHaveBeenCalled();
  });
});
