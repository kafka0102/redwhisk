import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import { listIssues } from "./issue-commands";
import { useIssueRunDialog } from "./use-issue-run-dialog";

vi.mock("./issue-commands", async (orig) => {
  const actual = await orig<typeof import("./issue-commands")>();
  return { ...actual, listIssues: vi.fn() };
});

vi.mock("./use-issue-session-start-progress", () => ({
  useIssueSessionStartProgressMessage: () => "",
}));

const listIssuesMock = vi.mocked(listIssues);

const STATUS_TOTALS = {
  planning: 0,
  backlog: 0,
  running: 1,
  review: 0,
  blocked: 0,
  completed: 0,
  cancelled: 0,
};

const wrapper = ({ children }: { children: ReactNode }) => (
  <I18nProvider fixedLocale="en">{children}</I18nProvider>
);

function setupHook(omitOnOpen = false) {
  const activeProjectIdRef = { current: 1 };
  const setErrorMessage = vi.fn();
  const onOpenAgentsActivity = vi.fn();

  const { result } = renderHook(
    () => {
      const { messages, t } = useI18n();
      return useIssueRunDialog({
        projectId: 1,
        selectedIssue: null,
        isSaving: false,
        activeProjectIdRef,
        setIssues: vi.fn(),
        setSelectedIssueId: vi.fn(),
        setForm: vi.fn(),
        setDialogErrorMessage: vi.fn(),
        setTitleError: vi.fn(),
        setIsSaving: vi.fn(),
        setDialogMode: vi.fn(),
        setIsReadOnlyEditRequested: vi.fn(),
        setLaneLoadState: vi.fn(),
        setLaneTotals: vi.fn(),
        setErrorMessage,
        setRunDialogIssue: vi.fn(),
        saveSelectedIssueDraft: vi.fn(),
        confirm: vi.fn().mockResolvedValue(true),
        t,
        messages,
        ...(omitOnOpen ? {} : { onOpenAgentsActivity }),
        dialogMode: null,
        startingIssueId: null,
      });
    },
    { wrapper },
  );

  return {
    result,
    activeProjectIdRef,
    setErrorMessage,
    onOpenAgentsActivity,
  };
}

describe("useIssueRunDialog handleRunStarted", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sessionId 为 null 且 runId 非空时导航到 -runId（含 listIssues 失败兜底与项目切换忽略）", async () => {
    listIssuesMock.mockResolvedValueOnce({
      issues: [
        {
          id: 42,
          number: 42,
          projectId: 1,
          title: "Non-AI first node",
          description: "",
          attachments: [],
          labels: [],
          status: "running",
          linkedSessionId: null,
          linkedSessionStatus: null,
          linkedSessionAttention: null,
          linkedSessionLogPath: null,
          linkedSessionLatestOutput: null,
          linkedSessionAgentProfileId: null,
          linkedSessionDisplayMode: null,
          linkedSessionProviderSessionId: null,
          linkedSessionAgentType: null,
          createdAt: 1,
          updatedAt: 1,
          statusChangedAt: 1,
          parentIssueId: null,
          stage: 0,
        },
      ],
      statusTotals: STATUS_TOTALS,
    });

    const {
      result,
      activeProjectIdRef,
      setErrorMessage,
      onOpenAgentsActivity,
    } = setupHook();
    await act(async () => {
      await result.current.handleRunStarted({
        issueId: 42,
        sessionId: null,
        runId: 77,
      });
    });

    expect(onOpenAgentsActivity).toHaveBeenCalledWith(-77);
    expect(setErrorMessage).not.toHaveBeenCalled();

    listIssuesMock.mockRejectedValueOnce(new Error("refresh fail"));
    await act(async () => {
      await result.current.handleRunStarted({
        issueId: 42,
        sessionId: null,
        runId: 88,
      });
    });
    expect(setErrorMessage).toHaveBeenCalledWith("refresh fail");
    expect(onOpenAgentsActivity).toHaveBeenCalledWith(-88);

    // 切换项目后忽略陈旧回调
    listIssuesMock.mockResolvedValueOnce({
      issues: [],
      statusTotals: STATUS_TOTALS,
    });
    activeProjectIdRef.current = 999;
    await act(async () => {
      await result.current.handleRunStarted({
        issueId: 42,
        sessionId: null,
        runId: 99,
      });
    });
    expect(onOpenAgentsActivity).toHaveBeenCalledTimes(2);
  });

  it("sessionId 与 runId 均为空且 listIssues 无 linkedSessionId 时报错 issues.agentSessionOpenMissing，省略 onOpenAgentsActivity 不抛错", async () => {
    listIssuesMock.mockResolvedValue({
      issues: [],
      statusTotals: STATUS_TOTALS,
    });
    const { result, setErrorMessage, onOpenAgentsActivity } = setupHook();

    await act(async () => {
      await result.current.handleRunStarted({
        issueId: 42,
        sessionId: null,
      });
    });

    expect(onOpenAgentsActivity).not.toHaveBeenCalled();
    expect(setErrorMessage).toHaveBeenCalledTimes(1);
    expect(setErrorMessage).toHaveBeenCalledWith(
      "No openable session was returned after starting the agent session.",
    );

    const noHandler = setupHook(true);
    await act(async () => {
      await noHandler.result.current.handleRunStarted({
        issueId: 42,
        sessionId: 101,
      });
    });
    expect(noHandler.setErrorMessage).not.toHaveBeenCalled();
  });
});
