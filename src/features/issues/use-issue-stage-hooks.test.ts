import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, useRef, type FormEvent, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import { DEFAULT_ISSUE_BOARD_STAGE_SETTINGS } from "../../shared/issues/issue-stages";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import { EMPTY_FORM, type IssueFormState } from "./issue-activity-types";
import { createIssue, listIssues, type IssueStatus } from "./issue-commands";
import {
  INITIAL_LANE_LOAD_STATE,
  INITIAL_LANE_TOTALS,
} from "./issue-lane-helpers";
import { resetIssuePageStateCacheForTests } from "./issues-activity-cache";
import { useIssueBoardData } from "./use-issue-board-data";
import { useIssueDialogLifecycle } from "./use-issue-dialog-lifecycle";

const stagesSpy = vi.hoisted(() => ({
  lastSettings: undefined as unknown,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

vi.mock("../../shared/issues/issue-stages", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../shared/issues/issue-stages")>();
  return {
    ...actual,
    getEnabledStages: (
      settings?: Parameters<typeof actual.getEnabledStages>[0],
    ) => {
      stagesSpy.lastSettings = settings;
      return actual.getEnabledStages(settings);
    },
  };
});

vi.mock("./issue-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./issue-commands")>();
  return {
    ...actual,
    createIssue: vi.fn(),
    listIssues: vi.fn(),
  };
});

const createIssueMock = vi.mocked(createIssue);
const listIssuesMock = vi.mocked(listIssues);

function wrapper({ children }: { children: ReactNode }) {
  return createElement(I18nProvider, { fixedLocale: "zh", children });
}

function submitEvent(): FormEvent<HTMLFormElement> {
  return { preventDefault: vi.fn() } as unknown as FormEvent<HTMLFormElement>;
}

function renderDialogLifecycle(options: {
  form: IssueFormState;
  enablePlanningStage?: boolean;
}) {
  return renderHook(
    ({
      form,
      enablePlanningStage,
    }: {
      form: IssueFormState;
      enablePlanningStage?: boolean;
    }) => {
      const { messages, t } = useI18n();
      const activeProjectIdRef = useRef(1);
      const previousSelectedIssueIdRef = useRef<number | null>(null);
      const titleInputRef = useRef<HTMLInputElement | null>(null);
      const cardRefs = useRef(new Map<number, HTMLButtonElement>());
      const createButtonRef = useRef<HTMLButtonElement | null>(null);
      const dialogTriggerRef = useRef<HTMLElement | null>(null);
      return useIssueDialogLifecycle({
        projectId: 1,
        requestedIssue: null,
        selectedIssue: null,
        selectedIssueId: null,
        isSaving: false,
        issues: [],
        dialogMode: "create",
        isReadOnlyEditRequested: false,
        form,
        titleError: null,
        activeProjectIdRef,
        previousSelectedIssueIdRef,
        titleInputRef,
        cardRefs,
        createButtonRef,
        dialogTriggerRef,
        setErrorMessage: vi.fn(),
        setDialogErrorMessage: vi.fn(),
        setTitleError: vi.fn(),
        setIsSaving: vi.fn(),
        setIssues: vi.fn(),
        setLaneTotals: vi.fn(),
        setSelectedIssueId: vi.fn(),
        setForm: vi.fn(),
        setDialogMode: vi.fn(),
        setIsReadOnlyEditRequested: vi.fn(),
        setAttachmentPreview: vi.fn(),
        setRunDialogIssue: vi.fn(),
        hideCompletionLoadingDialog: vi.fn(),
        saveSelectedIssueDraft: vi.fn(),
        t,
        messages,
        confirm: vi.fn().mockResolvedValue(true),
        activePane: "issues",
        prDetailOpen: false,
        setPrDetailOpen: vi.fn(),
        setBoardPane: vi.fn(),
        resetChangeRequestDetail: vi.fn(),
        ...(enablePlanningStage !== undefined ? { enablePlanningStage } : {}),
      });
    },
    { wrapper, initialProps: options },
  );
}

describe("useIssueDialogLifecycle 与 useIssueBoardData 阶段默认值隔离", () => {
  beforeEach(() => {
    resetIssuePageStateCacheForTests();
    stagesSpy.lastSettings = undefined;
    createIssueMock.mockReset();
    listIssuesMock.mockReset();
    listIssuesMock.mockResolvedValue({
      issues: [],
      statusTotals: INITIAL_LANE_TOTALS,
    });
  });

  it("useIssueDialogLifecycle 省略 enablePlanningStage 默认按 true 提交 planning，enablePlanningStage=false 或非 planning 时省略 status", async () => {
    createIssueMock.mockResolvedValue(
      makeIssueBoardRecord({ id: 501, number: 501, status: "planning" }),
    );

    const omittedPlanning = renderDialogLifecycle({
      form: { ...EMPTY_FORM, title: "Default Plan", initialStatus: "planning" },
    });
    await act(async () => {
      await omittedPlanning.result.current.handleSubmit(submitEvent());
    });
    expect(createIssueMock).toHaveBeenCalledWith({
      projectId: 1,
      title: "Default Plan",
      description: "",
      attachments: [],
      labelIds: [],
      status: "planning",
    });
    omittedPlanning.unmount();

    createIssueMock.mockReset();
    createIssueMock.mockResolvedValue(
      makeIssueBoardRecord({ id: 502, number: 502, status: "backlog" }),
    );
    const omittedBacklog = renderDialogLifecycle({
      form: {
        ...EMPTY_FORM,
        title: "Default Backlog",
        initialStatus: "backlog",
      },
    });
    await act(async () => {
      await omittedBacklog.result.current.handleSubmit(submitEvent());
    });
    expect(createIssueMock).toHaveBeenCalledWith({
      projectId: 1,
      title: "Default Backlog",
      description: "",
      attachments: [],
      labelIds: [],
    });
    expect(createIssueMock.mock.calls[0]?.[0]).not.toHaveProperty("status");
    omittedBacklog.unmount();

    createIssueMock.mockReset();
    createIssueMock.mockResolvedValue(
      makeIssueBoardRecord({ id: 503, number: 503, status: "backlog" }),
    );
    const disabledPlanning = renderDialogLifecycle({
      enablePlanningStage: false,
      form: {
        ...EMPTY_FORM,
        title: "Disabled Plan",
        initialStatus: "planning",
      },
    });
    await act(async () => {
      await disabledPlanning.result.current.handleSubmit(submitEvent());
    });
    expect(createIssueMock).toHaveBeenCalledWith({
      projectId: 1,
      title: "Disabled Plan",
      description: "",
      attachments: [],
      labelIds: [],
    });
    expect(createIssueMock.mock.calls[0]?.[0]).not.toHaveProperty("status");
  });

  it("useIssueBoardData 省略 stageSettings 默认返回 7 列，传入裁剪配置时返回裁剪列与计数", async () => {
    const laneTotals = {
      ...INITIAL_LANE_TOTALS,
      planning: 2,
      backlog: 3,
      running: 1,
      review: 1,
      blocked: 4,
      completed: 5,
      cancelled: 6,
    };

    const { result, rerender } = renderHook(
      ({
        stageSettings,
      }: {
        stageSettings?: {
          enablePlanningStage: boolean;
          enableBlockedStage: boolean;
          enableCancelledStage: boolean;
        };
      }) => {
        const { messages, t } = useI18n();
        const activeProjectIdRef = useRef(1);
        const loadingMoreRef = useRef(new Set<IssueStatus>());
        const previousSelectedIssueIdRef = useRef<number | null>(null);
        return useIssueBoardData({
          projectId: 1,
          sourceFilter: "all",
          openRequestToken: 0,
          hasRequestedIssue: false,
          requestedIssueId: null,
          openIntent: null,
          hasRequestedChangeRequest: false,
          issues: [],
          laneTotals,
          laneLoadState: INITIAL_LANE_LOAD_STATE,
          activeProjectIdRef,
          loadingMoreRef,
          previousSelectedIssueIdRef,
          setIsLoading: vi.fn(),
          setErrorMessage: vi.fn(),
          setRunDialogIssue: vi.fn(),
          setIsSaving: vi.fn(),
          setDialogErrorMessage: vi.fn(),
          setTitleError: vi.fn(),
          hideCompletionLoadingDialog: vi.fn(),
          setIsDeletingIssue: vi.fn(),
          setIsAdvancingStatus: vi.fn(),
          setIssues: vi.fn(),
          setLaneLoadState: vi.fn(),
          setLaneTotals: vi.fn(),
          setSelectedIssueId: vi.fn(),
          setDialogMode: vi.fn(),
          setIsReadOnlyEditRequested: vi.fn(),
          setForm: vi.fn(),
          onOpenRunIntent: vi.fn(),
          messages,
          t,
          ...(stageSettings !== undefined ? { stageSettings } : {}),
        });
      },
      { wrapper, initialProps: {} },
    );

    await waitFor(() => {
      expect(listIssuesMock).toHaveBeenCalledTimes(1);
    });
    expect(stagesSpy.lastSettings).toEqual(DEFAULT_ISSUE_BOARD_STAGE_SETTINGS);
    expect(result.current.lanes.map((lane) => lane.status)).toEqual([
      "planning",
      "backlog",
      "running",
      "review",
      "blocked",
      "completed",
      "cancelled",
    ]);
    expect(result.current.issueCount).toBe(22);

    const trimmedSettings = {
      enablePlanningStage: false,
      enableBlockedStage: false,
      enableCancelledStage: false,
    };
    rerender({ stageSettings: trimmedSettings });

    expect(stagesSpy.lastSettings).toEqual(trimmedSettings);
    expect(result.current.lanes.map((lane) => lane.status)).toEqual([
      "backlog",
      "running",
      "review",
      "completed",
    ]);
    expect(result.current.issueCount).toBe(10);
  });
});
