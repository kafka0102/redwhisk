import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  advanceIssueStatus,
  listIssues,
  type IssueRecord,
} from "../../features/issues/issue-commands";
import { INITIAL_LANE_TOTALS } from "../../features/issues/issue-lane-helpers";
import type { CommandError } from "../../shared/commands/command-error";
import { I18nProvider } from "../../shared/i18n/i18n";
import { getIssueBoardStageSettings } from "../../shared/issues/issue-board-stage-commands";
import { DEFAULT_ISSUE_BOARD_STAGE_SETTINGS } from "../../shared/issues/issue-stages";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import { SingleWindowGlobalIssuesBoard } from "./single-window-global-issues-board";
import { makeSingleWindowProjectItem } from "./single-window-test-fixtures";
import { toSingleWindowProjectSummary } from "./single-window-types";
import { useGlobalIssuesBoardData } from "./use-global-issues-board-data";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => undefined),
}));

vi.mock("../../features/issues/issue-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../features/issues/issue-commands")
    >();
  return {
    ...actual,
    advanceIssueStatus: vi.fn(),
    listIssues: vi.fn(),
  };
});

vi.mock(
  "../../shared/issues/issue-board-stage-commands",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../shared/issues/issue-board-stage-commands")
      >();
    return {
      ...actual,
      getIssueBoardStageSettings: vi.fn(
        async () => DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
      ),
    };
  },
);

const advanceIssueStatusMock = vi.mocked(advanceIssueStatus);
const listIssuesMock = vi.mocked(listIssues);

function makeRemoteCloseError(
  reason: string,
  detail: string,
  failedTargets: string[],
): CommandError {
  return {
    code: "FORGE_UNAVAILABLE",
    reason: "remoteCloseFailed",
    message: "Failed to close remote issue(s) before completion.",
    details: [
      {
        "@type": "RemoteClose",
        reason,
        detail,
        failedTargets,
      },
      {
        "@type": "Cause",
        message: detail,
      },
    ],
  };
}

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

describe("All 态全局看板远端关闭失败重试弹窗接线", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getIssueBoardStageSettings).mockResolvedValue(
      DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
    );
  });

  it("拖拽无 Session Issue 到已完成遇 remoteCloseFailed 时弹窗，支持 retry 与 skip", async () => {
    const user = userEvent.setup();
    const issue = makeIssueBoardRecord({
      id: 701,
      number: 701,
      projectId: 1,
      title: "Global Drag Remote Close",
      status: "review",
      linkedSessionId: null,
      linkedSessionStatus: null,
    });
    const completedIssue = makeIssueBoardRecord({
      ...issue,
      status: "completed",
      updatedAt: 5_000,
    });
    listIssuesMock.mockResolvedValue({
      issues: [issue],
      statusTotals: { ...INITIAL_LANE_TOTALS, review: 1 },
    });
    advanceIssueStatusMock
      .mockRejectedValueOnce(
        makeRemoteCloseError("offline", "owner/repo#701: offline", [
          "owner/repo#701",
        ]),
      )
      .mockRejectedValueOnce(
        makeRemoteCloseError("rate_limited", "owner/repo#702: rate_limited", [
          "owner/repo#702",
        ]),
      )
      .mockResolvedValueOnce(completedIssue);

    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowGlobalIssuesBoard
          projects={[
            toSingleWindowProjectSummary(makeSingleWindowProjectItem(1, "One")),
          ]}
          onOpenIssue={vi.fn()}
          onCreateIssueInProject={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    await screen.findByRole("button", { name: "Global Drag Remote Close" });
    const completedLane = screen.getByRole("region", { name: "已完成" });
    fireEvent.drop(completedLane, {
      dataTransfer: { getData: () => "701" },
    });

    const firstDialog = await screen.findByRole("dialog", {
      name: "远端 Issue 关闭失败",
    });
    expect(firstDialog).toHaveTextContent("当前网络不可用，无法连接远端平台。");
    expect(firstDialog).toHaveTextContent("owner/repo#701");

    await user.click(within(firstDialog).getByRole("button", { name: "确认" }));

    await waitFor(() => {
      expect(advanceIssueStatusMock).toHaveBeenCalledTimes(2);
    });
    expect(advanceIssueStatusMock).toHaveBeenNthCalledWith(1, {
      projectId: 1,
      issueId: 701,
      targetStatus: "completed",
    });
    expect(advanceIssueStatusMock).toHaveBeenNthCalledWith(2, {
      projectId: 1,
      issueId: 701,
      targetStatus: "completed",
    });

    const secondDialog = await screen.findByRole("dialog", {
      name: "远端 Issue 关闭失败",
    });
    expect(secondDialog).toHaveTextContent(
      "远端平台请求过于频繁，请稍后重试。",
    );
    expect(secondDialog).toHaveTextContent("owner/repo#702");
    const checkbox = within(secondDialog).getByRole("checkbox", {
      name: "重试关闭远端 Issue",
    });
    expect(checkbox).toBeChecked();
    await user.click(checkbox);
    await user.click(
      within(secondDialog).getByRole("button", { name: "确认" }),
    );

    await waitFor(() => {
      expect(advanceIssueStatusMock).toHaveBeenNthCalledWith(3, {
        projectId: 1,
        issueId: 701,
        targetStatus: "completed",
        skipRemoteClose: true,
      });
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "远端 Issue 关闭失败" }),
      ).not.toBeInTheDocument();
    });
  });

  it("弹窗挂起或请求进行中再次触发 handleMoveIssueStatus 被防重入锁忽略，不覆盖旧 resolver", async () => {
    const issueA = makeIssueBoardRecord({
      id: 710,
      projectId: 1,
      title: "Issue A",
      status: "review",
      linkedSessionId: null,
      linkedSessionStatus: null,
    });
    const issueB = makeIssueBoardRecord({
      id: 711,
      projectId: 2,
      title: "Issue B",
      status: "review",
      linkedSessionId: null,
      linkedSessionStatus: null,
    });
    listIssuesMock.mockResolvedValue({
      issues: [issueA, issueB],
      statusTotals: { ...INITIAL_LANE_TOTALS, review: 2 },
    });
    advanceIssueStatusMock
      .mockRejectedValueOnce(
        makeRemoteCloseError("offline", "owner/repo#710: offline", [
          "owner/repo#710",
        ]),
      )
      .mockResolvedValueOnce(
        makeIssueBoardRecord({ ...issueA, status: "completed", updatedAt: 9 }),
      );

    const { result } = renderHook(() => useGlobalIssuesBoardData(vi.fn()), {
      wrapper,
    });
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    let moveAPromise!: Promise<void>;
    await act(async () => {
      moveAPromise = result.current.handleMoveIssueStatus(issueA, "completed");
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(result.current.remoteCloseRetryDialog?.failedTargets).toEqual([
        "owner/repo#710",
      ]);
    });

    await act(async () => {
      await result.current.handleMoveIssueStatus(issueB, "completed");
    });
    expect(advanceIssueStatusMock).toHaveBeenCalledTimes(1);
    expect(result.current.remoteCloseRetryDialog?.failedTargets).toEqual([
      "owner/repo#710",
    ]);

    act(() => {
      result.current.resolveRemoteCloseRetryDecision("skip");
    });
    await act(async () => {
      await moveAPromise;
    });

    expect(advanceIssueStatusMock).toHaveBeenCalledTimes(2);
    expect(advanceIssueStatusMock).toHaveBeenNthCalledWith(2, {
      projectId: 1,
      issueId: 710,
      targetStatus: "completed",
      skipRemoteClose: true,
    });
    expect(result.current.issues.find((item) => item.id === 710)?.status).toBe(
      "completed",
    );
    expect(result.current.issues.find((item) => item.id === 711)?.status).toBe(
      "review",
    );
  });

  it("卸载守卫：请求返回 remoteCloseFailed 或成功后组件已卸载时不触发状态更新或告警", async () => {
    const issue = makeIssueBoardRecord({
      id: 720,
      projectId: 1,
      title: "Unmount Guard",
      status: "review",
      linkedSessionId: null,
      linkedSessionStatus: null,
    });
    listIssuesMock.mockResolvedValue({
      issues: [issue],
      statusTotals: { ...INITIAL_LANE_TOTALS, review: 1 },
    });

    let rejectFirst: (err: unknown) => void = () => undefined;
    advanceIssueStatusMock.mockImplementationOnce(
      () =>
        new Promise<IssueRecord>((_resolve, reject) => {
          rejectFirst = reject;
        }),
    );

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const first = renderHook(() => useGlobalIssuesBoardData(vi.fn()), {
      wrapper,
    });
    await waitFor(() => {
      expect(first.result.current.isLoading).toBe(false);
    });
    let firstMove!: Promise<void>;
    act(() => {
      firstMove = first.result.current.handleMoveIssueStatus(
        issue,
        "completed",
      );
    });
    await waitFor(() => {
      expect(advanceIssueStatusMock).toHaveBeenCalledTimes(1);
    });
    first.unmount();
    await act(async () => {
      rejectFirst(
        makeRemoteCloseError("offline", "owner/repo#720: offline", [
          "owner/repo#720",
        ]),
      );
      await firstMove;
    });
    expect(first.result.current.remoteCloseRetryDialog).toBeNull();

    let resolveSecond: (value: IssueRecord) => void = () => undefined;
    advanceIssueStatusMock.mockImplementationOnce(
      () =>
        new Promise<IssueRecord>((resolve) => {
          resolveSecond = resolve;
        }),
    );
    const second = renderHook(() => useGlobalIssuesBoardData(vi.fn()), {
      wrapper,
    });
    await waitFor(() => {
      expect(second.result.current.isLoading).toBe(false);
    });
    let secondMove!: Promise<void>;
    act(() => {
      secondMove = second.result.current.handleMoveIssueStatus(
        issue,
        "completed",
      );
    });
    await waitFor(() => {
      expect(advanceIssueStatusMock).toHaveBeenCalledTimes(2);
    });
    second.unmount();
    await act(async () => {
      resolveSecond(
        makeIssueBoardRecord({ ...issue, status: "completed", updatedAt: 10 }),
      );
      await secondMove;
    });

    // 非 completed 流转走普通 advanceIssueStatus 路径（且 unmount 时同样不触发请求）
    const backlogIssue = makeIssueBoardRecord({
      ...issue,
      id: 721,
      status: "backlog",
    });
    advanceIssueStatusMock.mockResolvedValueOnce(
      makeIssueBoardRecord({
        ...backlogIssue,
        status: "review",
        updatedAt: 11,
      }),
    );
    const third = renderHook(() => useGlobalIssuesBoardData(vi.fn()), {
      wrapper,
    });
    await waitFor(() => {
      expect(third.result.current.isLoading).toBe(false);
    });
    await act(async () => {
      await third.result.current.handleMoveIssueStatus(backlogIssue, "review");
    });
    expect(advanceIssueStatusMock).toHaveBeenCalledTimes(3);
    expect(advanceIssueStatusMock).toHaveBeenNthCalledWith(3, {
      projectId: 1,
      issueId: 721,
      targetStatus: "review",
    });

    const fourth = renderHook(() => useGlobalIssuesBoardData(vi.fn()), {
      wrapper,
    });
    await waitFor(() => {
      expect(fourth.result.current.isLoading).toBe(false);
    });
    let fourthMove!: Promise<void>;
    act(() => {
      fourthMove = fourth.result.current.handleMoveIssueStatus(
        issue,
        "completed",
      );
    });
    fourth.unmount();
    await act(async () => {
      await fourthMove;
    });
    expect(advanceIssueStatusMock).toHaveBeenCalledTimes(3);

    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
