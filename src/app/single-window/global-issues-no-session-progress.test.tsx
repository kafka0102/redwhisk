import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  advanceIssueStatus,
  listIssues,
  type IssueRecord,
} from "../../features/issues/issue-commands";
import { INITIAL_LANE_TOTALS } from "../../features/issues/issue-lane-helpers";
import type { CommandError } from "../../shared/commands/command-error";
import { I18nProvider } from "../../shared/i18n/i18n";
import {
  COMPLETION_PROGRESS_EVENT,
  type CompletionProgressEvent,
} from "../../shared/issues/completion-progress-types";
import { getIssueBoardStageSettings } from "../../shared/issues/issue-board-stage-commands";
import { DEFAULT_ISSUE_BOARD_STAGE_SETTINGS } from "../../shared/issues/issue-stages";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import { SingleWindowGlobalIssuesBoard } from "./single-window-global-issues-board";
import { makeSingleWindowProjectItem } from "./single-window-test-fixtures";
import { toSingleWindowProjectSummary } from "./single-window-types";

type EventHandler = (payload: unknown) => void;
const eventHandlers = vi.hoisted(() => new Set<EventHandler>());

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => undefined),
}));

vi.mock("../../shared/tauri-event/use-tauri-event", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../shared/tauri-event/use-tauri-event")
    >();
  const React = await import("react");
  return {
    ...actual,
    useTauriEvent: (name: string, handler: EventHandler) => {
      const ref = React.useRef(handler);
      React.useEffect(() => {
        ref.current = handler;
      });
      React.useEffect(() => {
        if (name !== COMPLETION_PROGRESS_EVENT) return;
        const wrapped: EventHandler = (payload) => ref.current(payload);
        eventHandlers.add(wrapped);
        return () => {
          eventHandlers.delete(wrapped);
        };
      }, [name]);
    },
  };
});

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

const advanceMock = vi.mocked(advanceIssueStatus);
const listIssuesMock = vi.mocked(listIssues);

function emit(payload: CompletionProgressEvent) {
  for (const handler of eventHandlers) handler(payload);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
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

function expectNonDismissibleDialog(dialog: HTMLElement): void {
  expect(within(dialog).queryByRole("button")).not.toBeInTheDocument();
  expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
}

function makeRemoteCloseError(): CommandError {
  return {
    code: "FORGE_UNAVAILABLE",
    reason: "remoteCloseFailed",
    message: "Failed",
    details: [
      {
        "@type": "RemoteClose",
        reason: "offline",
        detail: "GH #202: offline",
        failedTargets: ["GH #202"],
      },
    ],
  };
}

describe("SingleWindowGlobalIssuesBoard 无 Session 完成多步进度", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    eventHandlers.clear();
    vi.mocked(getIssueBoardStageSettings).mockResolvedValue(
      DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
    );
  });

  it("远端关闭展示 2 步进度，失败让位重试/跳过，纯本地维持单行 LoadingDialog", async () => {
    const user = userEvent.setup();
    const issue = makeIssueBoardRecord({
      id: 21,
      projectId: 1,
      title: "Global Task",
      status: "review",
      linkedSessionId: null,
    });
    const localIssue = makeIssueBoardRecord({
      id: 22,
      projectId: 1,
      title: "Local Task",
      status: "review",
      linkedSessionId: null,
    });
    listIssuesMock.mockResolvedValue({
      issues: [issue, localIssue],
      statusTotals: { ...INITIAL_LANE_TOTALS, review: 2 },
    });

    const first = deferred<IssueRecord>();
    const retry = deferred<IssueRecord>();
    const skip = deferred<IssueRecord>();
    const local = deferred<IssueRecord>();
    advanceMock
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(retry.promise)
      .mockReturnValueOnce(skip.promise)
      .mockReturnValueOnce(local.promise);

    const project = toSingleWindowProjectSummary(
      makeSingleWindowProjectItem(1, "RW"),
    );
    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowGlobalIssuesBoard
          projects={[project]}
          onCreateIssueInProject={vi.fn()}
          onOpenIssue={vi.fn()}
          onRequestAddProject={vi.fn()}
        />
      </I18nProvider>,
    );

    await screen.findByRole("button", { name: "Global Task" });
    const completedLane = screen.getByRole("region", { name: "已完成" });
    fireEvent.drop(completedLane, { dataTransfer: { getData: () => "21" } });

    const initialDialog = await waitFor(() => expectSingleDialogOverlay());
    expect(initialDialog).toHaveTextContent("正在更新状态...");
    expectNonDismissibleDialog(initialDialog);
    act(() => {
      emit({
        scope: "issue_no_session",
        projectId: 1,
        issueId: 21,
        route: "remote_close_only",
        phase: "closing_remote_issue",
        steps: ["closing_remote_issue", "committing_completion"],
        detail: "GH #202",
      });
    });
    const stepDialog = expectSingleDialogOverlay();
    expect(stepDialog).toHaveTextContent("1 / 2");
    expectNonDismissibleDialog(stepDialog);

    await act(async () => {
      first.reject(makeRemoteCloseError());
    });
    const retryDialog = await waitFor(() => expectSingleDialogOverlay());
    expect(retryDialog).toHaveTextContent("GH #202");

    await user.click(within(retryDialog).getByRole("button", { name: "确认" }));
    await waitFor(() => expect(advanceMock).toHaveBeenCalledTimes(2));
    act(() => {
      emit({
        scope: "issue_no_session",
        projectId: 1,
        issueId: 21,
        route: "remote_close_only",
        phase: "committing_completion",
        steps: ["closing_remote_issue", "committing_completion"],
      });
    });
    const step2Dialog = expectSingleDialogOverlay();
    expect(step2Dialog).toHaveTextContent("2 / 2");
    expectNonDismissibleDialog(step2Dialog);
    await act(async () => {
      retry.reject(makeRemoteCloseError());
    });

    const skipDialog = await waitFor(() => expectSingleDialogOverlay());
    await user.click(
      skipDialog.querySelector('[role="checkbox"]') as HTMLElement,
    );
    await user.click(within(skipDialog).getByRole("button", { name: "确认" }));
    await waitFor(() => expect(advanceMock).toHaveBeenCalledTimes(3));
    const skipLoadingDialog = expectSingleDialogOverlay();
    expect(skipLoadingDialog).toHaveTextContent("正在更新状态...");
    expectNonDismissibleDialog(skipLoadingDialog);
    await act(async () => {
      skip.resolve({ ...issue, status: "completed" });
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );

    // 纯本地无事件 -> 保持单行不可关闭 LoadingDialog
    fireEvent.drop(completedLane, { dataTransfer: { getData: () => "22" } });
    const localDialog = await waitFor(() => expectSingleDialogOverlay());
    expect(localDialog).toHaveTextContent("正在更新状态...");
    expectNonDismissibleDialog(localDialog);
    await act(async () => {
      local.resolve({ ...localIssue, status: "completed" });
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });
});
