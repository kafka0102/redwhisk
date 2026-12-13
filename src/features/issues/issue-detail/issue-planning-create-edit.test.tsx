import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, type RefObject } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  getIssueBoardStageSettings,
  type IssueBoardStageSettingsRecord,
} from "../../../shared/issues/issue-board-stage-commands";
import { DEFAULT_ISSUE_BOARD_STAGE_SETTINGS } from "../../../shared/issues/issue-stages";
import { makeIssueBoardRecord } from "../../../test/issue-fixture";
import { openShadcnSelect } from "../../../test/select-helpers";
import type { IssueFormState } from "../issue-activity-types";
import {
  advanceIssueStatus,
  createIssue,
  deleteIssue,
  listIssues,
} from "../issue-commands";
import { getIssueSyncStatus } from "../issue-mirror-commands";
import { IssuesActivity } from "../issues-activity";
import { resetIssuePageStateCacheForTests } from "../issues-activity-cache";
import { INITIAL_LANE_TOTALS } from "../issue-lane-helpers";
import { isDirectEditableBacklog } from "./issue-detail-mode";
import { IssueEditablePage } from "./issue-editable-page";
import { IssueLabelsPicker } from "./issue-labels-picker";

vi.mock(
  "../../../shared/issues/issue-board-stage-commands",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../shared/issues/issue-board-stage-commands")
      >();
    return {
      ...actual,
      getIssueBoardStageSettings: vi.fn(),
    };
  },
);

vi.mock("../../settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings: vi.fn(async () => ({
    projectId: 1,
    issueSourceMode: "local",
    issueDisplayMode: "board",
    issueSyncScope: "all_open",
    issueSyncLabel: null,
    issueSyncEnabled: false,
    issueSyncIntervalSeconds: 90,
    issueWritebackCloseOnComplete: false,
    issueWritebackCloseOnPrMerge: false,
    issueWritebackComment: false,
    issueCreateSource: "local",
    localIssueCount: 0,
    remoteIssueCount: 0,
    connection: {
      provider: null,
      hostUrl: null,
      repoPath: null,
      login: null,
      cliInstalled: false,
      cliAuthenticated: false,
      authStatus: "unknown",
      checkedAt: 0,
    },
  })),
  updateProjectIssueSourceSettings: vi.fn(),
}));

vi.mock("../issue-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../issue-commands")>();
  return {
    ...actual,
    advanceIssueStatus: vi.fn(),
    createIssue: vi.fn(),
    deleteIssue: vi.fn(),
    listIssues: vi.fn(),
  };
});

vi.mock("../issue-mirror-commands", () => ({
  ISSUE_SYNC_CHANGED_EVENT: "issue-sync-changed",
  getIssueSyncStatus: vi.fn(),
  syncProjectIssues: vi.fn(),
}));

vi.mock("../change-request-commands", () => ({
  CHANGE_REQUEST_SYNC_CHANGED_EVENT: "change-request-sync-changed",
  listProjectChangeRequests: vi.fn(async () => ({
    items: [],
    openCount: 0,
    closedCount: 0,
    tabCount: 0,
    syncStatus: null,
  })),
  syncProjectChangeRequests: vi.fn(async () => ({
    outcome: "skipped",
    errorCode: null,
  })),
}));

vi.mock("../../settings/settings-commands", () => ({
  listAgentProfiles: vi.fn(async () => ({ profiles: [] })),
  listProjectLabels: vi.fn(async () => ({ labels: [] })),
  listSavedAgentSkills: vi.fn(async () => ({ skills: [] })),
}));

vi.mock("../../agents/agent-session-commands", () => ({
  listAgentSessions: vi.fn(async () => ({ sessions: [] })),
}));

const getStageSettingsMock = vi.mocked(getIssueBoardStageSettings);
const createIssueMock = vi.mocked(createIssue);
const advanceIssueStatusMock = vi.mocked(advanceIssueStatus);
const deleteIssueMock = vi.mocked(deleteIssue);
const listIssuesMock = vi.mocked(listIssues);
const getIssueSyncStatusMock = vi.mocked(getIssueSyncStatus);

function EditableHarness({
  mode,
  form,
  selectedIssue = null,
  stageSettings,
  onFormChange = vi.fn(),
  onAdvanceStatus,
  isSaving = false,
}: {
  mode: "create" | "edit";
  form: IssueFormState;
  selectedIssue?: ReturnType<typeof makeIssueBoardRecord> | null;
  stageSettings?: IssueBoardStageSettingsRecord;
  onFormChange?: React.Dispatch<React.SetStateAction<IssueFormState>>;
  onAdvanceStatus?: (
    status:
      | "planning"
      | "backlog"
      | "running"
      | "review"
      | "blocked"
      | "completed"
      | "cancelled",
  ) => void;
  isSaving?: boolean;
}) {
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  return (
    <I18nProvider fixedLocale="zh">
      <IssueEditablePage
        availableLabels={[]}
        errorMessage={null}
        form={form}
        isLoadingLabels={false}
        isSaving={isSaving}
        labelsErrorMessage={null}
        mode={mode}
        projectId={1}
        selectedIssue={selectedIssue}
        stageSettings={stageSettings}
        titleError={null}
        titleInputRef={titleInputRef as RefObject<HTMLInputElement | null>}
        onAdvanceStatus={onAdvanceStatus}
        onCancel={vi.fn()}
        onDeleteIssue={vi.fn()}
        onDownloadAttachment={vi.fn()}
        onFormChange={onFormChange}
        onPreviewAttachment={vi.fn()}
        onRemoveAttachment={vi.fn()}
        onSelectAttachment={async () => null}
        onSubmit={vi.fn()}
      />
    </I18nProvider>
  );
}

describe("isDirectEditableBacklog 与规划态新建/编辑", () => {
  beforeEach(() => {
    resetIssuePageStateCacheForTests();
    getStageSettingsMock.mockReset();
    createIssueMock.mockReset();
    advanceIssueStatusMock.mockReset();
    deleteIssueMock.mockReset();
    listIssuesMock.mockReset();
    getIssueSyncStatusMock.mockReset();

    getIssueSyncStatusMock.mockResolvedValue({
      lastSyncedAt: null,
      syncError: null,
    });
  });

  it("isDirectEditableBacklog 仅对无 Session 的 local/remote planning 与 backlog 返回 true", () => {
    expect(isDirectEditableBacklog(null)).toBe(false);
    expect(
      isDirectEditableBacklog(
        makeIssueBoardRecord({ status: "planning", source: "local" }),
      ),
    ).toBe(true);
    expect(
      isDirectEditableBacklog(
        makeIssueBoardRecord({ status: "planning", source: "remote" }),
      ),
    ).toBe(true);
    expect(
      isDirectEditableBacklog(
        makeIssueBoardRecord({
          status: "planning",
          source: "local",
          linkedSessionId: 99,
        }),
      ),
    ).toBe(false);
    expect(
      isDirectEditableBacklog(
        makeIssueBoardRecord({
          status: "backlog",
          source: "local",
          linkedSessionId: 100,
        }),
      ),
    ).toBe(false);
    expect(
      isDirectEditableBacklog(
        makeIssueBoardRecord({ status: "blocked", source: "local" }),
      ),
    ).toBe(false);
    expect(
      isDirectEditableBacklog(
        makeIssueBoardRecord({ status: "cancelled", source: "local" }),
      ),
    ).toBe(false);
    expect(
      isDirectEditableBacklog(
        makeIssueBoardRecord({ status: "planning", source: "" }),
      ),
    ).toBe(false);
  });

  it("IssueEditablePage 在 create 态随 enablePlanningStage 显隐初始阶段选择器且编辑态隐藏", async () => {
    const user = userEvent.setup();
    const onFormChange = vi.fn();

    // 省略 stageSettings 时默认 enablePlanningStage=true，展示「初始阶段」（默认待办）
    const defaultCreate = render(
      <EditableHarness
        form={{
          title: "",
          description: "",
          attachments: [],
          labelIds: [],
        }}
        mode="create"
        onFormChange={onFormChange}
      />,
    );
    const trigger = screen.getByRole("combobox", { name: "初始阶段" });
    expect(trigger).toHaveTextContent("待办");
    await openShadcnSelect(user, screen, "初始阶段");
    await user.click(await screen.findByRole("option", { name: "待规划" }));
    expect(onFormChange).toHaveBeenCalledTimes(1);
    const updater = onFormChange.mock.calls[0]?.[0] as (
      prev: IssueFormState,
    ) => IssueFormState;
    expect(
      updater({
        title: "",
        description: "",
        attachments: [],
        labelIds: [],
        initialStatus: "backlog",
      }).initialStatus,
    ).toBe("planning");
    await openShadcnSelect(user, screen, "初始阶段");
    await user.click(await screen.findByRole("option", { name: "待办" }));
    const backToBacklogUpdater = onFormChange.mock.calls[1]?.[0] as (
      prev: IssueFormState,
    ) => IssueFormState;
    expect(
      backToBacklogUpdater({
        title: "",
        description: "",
        attachments: [],
        labelIds: [],
        initialStatus: "planning",
      }).initialStatus,
    ).toBe("backlog");
    defaultCreate.unmount();

    // enablePlanningStage=false 时隐藏选择器
    const disabledCreate = render(
      <EditableHarness
        form={{
          title: "",
          description: "",
          attachments: [],
          labelIds: [],
          initialStatus: "backlog",
        }}
        mode="create"
        stageSettings={{
          ...DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
          enablePlanningStage: false,
        }}
      />,
    );
    expect(screen.queryByRole("combobox", { name: "初始阶段" })).toBeNull();
    disabledCreate.unmount();

    // mode=edit + planning：不展示初始阶段选择器，放行删除，并仅在提供 onAdvanceStatus 时展示状态菜单
    const planningIssue = makeIssueBoardRecord({
      id: 71,
      status: "planning",
      title: "Planning Edit",
    });
    const onAdvanceStatus = vi.fn();
    const planningEdit = render(
      <EditableHarness
        form={{
          title: "Planning Edit",
          description: "",
          attachments: [],
          labelIds: [],
        }}
        mode="edit"
        selectedIssue={planningIssue}
        onAdvanceStatus={onAdvanceStatus}
      />,
    );
    expect(screen.queryByRole("combobox", { name: "初始阶段" })).toBeNull();
    expect(screen.getByRole("button", { name: "删除" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "待办" }));
    expect(onAdvanceStatus).toHaveBeenCalledWith("backlog");
    planningEdit.unmount();

    // mode=edit + planning 但省略 onAdvanceStatus：不得渲染「打开状态选项」
    const noAdvanceEdit = render(
      <EditableHarness
        form={{
          title: "Planning Without Advance",
          description: "",
          attachments: [],
          labelIds: [],
        }}
        mode="edit"
        selectedIssue={planningIssue}
      />,
    );
    expect(screen.queryByRole("button", { name: "打开状态选项" })).toBeNull();
    noAdvanceEdit.unmount();

    // mode=create 即使误带 planning selectedIssue 与 onAdvanceStatus 也不得渲染状态菜单
    const createWithPlanningIssue = render(
      <EditableHarness
        form={{
          title: "Create With Stale Planning",
          description: "",
          attachments: [],
          labelIds: [],
          initialStatus: "planning",
        }}
        mode="create"
        selectedIssue={planningIssue}
        onAdvanceStatus={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "打开状态选项" })).toBeNull();
    createWithPlanningIssue.unmount();

    // mode=edit + backlog：绝不显示「打开状态选项」
    render(
      <EditableHarness
        form={{
          title: "Backlog Edit",
          description: "",
          attachments: [],
          labelIds: [],
        }}
        mode="edit"
        selectedIssue={makeIssueBoardRecord({ id: 72, status: "backlog" })}
        onAdvanceStatus={vi.fn()}
      />,
    );
    expect(screen.queryByRole("combobox", { name: "初始阶段" })).toBeNull();
    expect(screen.queryByRole("button", { name: "打开状态选项" })).toBeNull();
  });

  it("IssuesActivity 新建态选择待规划后提交 status=planning，关闭 planning 时提交省略 status", async () => {
    const user = userEvent.setup();
    listIssuesMock.mockResolvedValue({
      issues: [],
      statusTotals: INITIAL_LANE_TOTALS,
    });
    getStageSettingsMock.mockResolvedValueOnce(
      DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
    );
    const createdPlan = makeIssueBoardRecord({
      id: 901,
      number: 901,
      status: "planning",
      title: "New Planning Task",
    });
    createIssueMock.mockResolvedValueOnce(createdPlan);

    const viewEnabled = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "新建 Issue" }));
    await user.type(await screen.findByLabelText("标题"), "New Planning Task");
    await openShadcnSelect(user, screen, "初始阶段");
    await user.click(await screen.findByRole("option", { name: "待规划" }));
    await user.click(screen.getByRole("button", { name: "创建 Issue" }));

    expect(
      await screen.findByRole("button", { name: "New Planning Task" }),
    ).toBeInTheDocument();
    expect(createIssueMock).toHaveBeenCalledWith({
      projectId: 1,
      title: "New Planning Task",
      description: "",
      attachments: [],
      labelIds: [],
      status: "planning",
    });
    viewEnabled.unmount();

    createIssueMock.mockReset();
    getStageSettingsMock.mockResolvedValueOnce({
      ...DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
      enablePlanningStage: false,
    });
    createIssueMock.mockResolvedValueOnce(
      makeIssueBoardRecord({
        id: 902,
        number: 902,
        status: "backlog",
        title: "New Backlog Task",
      }),
    );

    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "新建 Issue" }));
    await user.type(await screen.findByLabelText("标题"), "New Backlog Task");
    expect(screen.queryByRole("combobox", { name: "初始阶段" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "创建 Issue" }));

    expect(
      await screen.findByRole("button", { name: "New Backlog Task" }),
    ).toBeInTheDocument();
    expect(createIssueMock).toHaveBeenCalledWith({
      projectId: 1,
      title: "New Backlog Task",
      description: "",
      attachments: [],
      labelIds: [],
    });
  });

  it("IssuesActivity 打开 planning Issue 直接进可编辑页并支持删除与状态流转", async () => {
    const user = userEvent.setup();
    const planningIssue = makeIssueBoardRecord({
      id: 903,
      number: 903,
      status: "planning",
      title: "Editable Planning",
    });
    listIssuesMock.mockResolvedValue({
      issues: [planningIssue],
      statusTotals: { ...INITIAL_LANE_TOTALS, planning: 1 },
    });
    getStageSettingsMock.mockResolvedValue(DEFAULT_ISSUE_BOARD_STAGE_SETTINGS);
    advanceIssueStatusMock.mockResolvedValueOnce({
      ...planningIssue,
      status: "backlog",
    });

    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );

    await user.click(
      await screen.findByRole("button", { name: "Editable Planning" }),
    );
    expect(
      await screen.findByRole("form", { name: "编辑 Issue" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    await user.click(screen.getByRole("menuitem", { name: "待办" }));

    await waitFor(() => {
      expect(screen.queryByRole("form", { name: "编辑 Issue" })).toBeNull();
    });
    expect(advanceIssueStatusMock).toHaveBeenCalledWith({
      projectId: 1,
      issueId: 903,
      targetStatus: "backlog",
    });
  });

  it("IssueLabelsPicker 覆盖标签开关、加载态、错误态与外部点击收起分支", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const labelA = {
      id: 1,
      name: "Bug",
      scope: "project" as const,
      projectId: 1,
      color: "#d93025",
      workflowSkill: null,
      workflowIds: [],
      skillIds: [],
    };

    const errorView = render(
      <I18nProvider fixedLocale="zh">
        <IssueLabelsPicker
          availableLabels={[labelA]}
          isLoading={false}
          labelIds={[1]}
          labelsErrorMessage="标签加载失败"
          onChange={onChange}
          onOpenProjectLabelsSettings={vi.fn()}
        />
      </I18nProvider>,
    );
    await user.click(screen.getByRole("button", { name: "添加标签" }));
    expect(screen.getByText("标签加载失败")).toBeInTheDocument();
    errorView.unmount();

    const loadingView = render(
      <I18nProvider fixedLocale="zh">
        <IssueLabelsPicker
          availableLabels={[labelA]}
          isLoading
          labelIds={[]}
          labelsErrorMessage={null}
          onChange={onChange}
          onOpenProjectLabelsSettings={vi.fn()}
        />
      </I18nProvider>,
    );
    await user.click(screen.getByRole("button", { name: "添加标签" }));
    expect(screen.getByText("正在加载标签...")).toBeInTheDocument();
    loadingView.unmount();

    const interactiveView = render(
      <I18nProvider fixedLocale="zh">
        <div>
          <button type="button">Outside Target</button>
          <IssueLabelsPicker
            availableLabels={[labelA]}
            isLoading={false}
            labelIds={[1]}
            labelsErrorMessage={null}
            onChange={onChange}
            onOpenProjectLabelsSettings={vi.fn()}
          />
        </div>
      </I18nProvider>,
    );
    const trigger = screen.getByRole("button", { name: "添加标签" });
    await user.click(trigger);
    const option = screen.getByRole("option", { name: "Bug" });
    await user.click(option);
    expect(onChange).toHaveBeenCalledWith([]);
    // 内部点击不关闭菜单，外部 mousedown 关闭菜单
    fireEvent.mouseDown(option);
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole("button", { name: "Outside Target" }));
    expect(screen.queryByRole("listbox")).toBeNull();
    interactiveView.unmount();
  });
});
