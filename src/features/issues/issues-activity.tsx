import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  updateIssue,
  type DirtyWorkspaceOption,
  type IssueRecord,
  type IssueStatus,
} from "./issue-commands";
import { IssueAttachmentPreviewDialog } from "./issue-form/issue-attachment-preview-dialog";
import { IssueCompletionPrompts } from "./issue-completion/issue-completion-prompts";
import {
  EMPTY_FORM,
  type AttachmentPreviewState,
  type IssueFormState,
} from "./issue-activity-types";
import {
  type LaneLoadStateMap,
  type LaneTotalsMap,
  INITIAL_LANE_LOAD_STATE,
  INITIAL_LANE_TOTALS,
} from "./issue-lane-helpers";
import { readInitialIssuePageState } from "./issue-page-restore";
import {
  buildIssueDescription,
  canRunIssueFor,
  markdownToExcerpt,
  serializeAttachments,
} from "./issue-form/issue-description-serializer";
import { useIssueAttachments } from "./use-issue-attachments";
import {
  type DirtyWorkspaceDialogState,
  useIssueCompletionFlow,
} from "./use-issue-completion-flow";
import { useIssueDialogLifecycle } from "./use-issue-dialog-lifecycle";
import { type RunDialogIssue, useIssueRunDialog } from "./use-issue-run-dialog";
import type { IssueBoardPane } from "./issue-board-header";
import { useChangeRequestData } from "./use-change-request-data";
import { reloadIssueBoard } from "./issue-board-reload";
import {
  IssuesActivityBoard,
  IssuesActivityHeader,
} from "./issues-activity-board";
import {
  useChangeRequestNavigation,
  type ChangeRequestRef,
} from "./use-change-request-navigation";
import { IssuesActivityReadonlySlot } from "./issues-activity-readonly-slot";
import type { IssueBoardRecord } from "./issue-mirror-commands";
import { useIssueSyncChrome } from "./use-issue-sync-chrome";
import { useIssueLabelCatalog } from "./use-issue-label-catalog";
import { IssueRunDialog } from "./issue-run/issue-run-dialog";
import { LoadingDialog } from "@/components/ui/loading-dialog";
import { useAlertDialog } from "@/components/ui/use-alert-dialog";
import { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import {
  issuePageStateCache,
  markIssueCreateRequestApplied,
  shouldApplyIssueCreateRequest,
} from "./issues-activity-cache";
import { useI18n } from "../../shared/i18n/i18n";
import { useIssueBoardStageSettings } from "../../shared/issues/use-issue-board-stage-settings";
import { type IssueOpenRequest } from "./issue-open-request";
import { useIssueBoardData } from "./use-issue-board-data";

// 详情编辑 / 只读页含 Quill 与 react-markdown，按需 chunk，避免项目窗口冷启动
// 同步解析重依赖（看板首屏不需要编辑器与 Markdown 渲染栈）。
const IssueEditablePage = lazy(async () => {
  const module = await import("./issue-detail/issue-editable-page");
  return { default: module.IssueEditablePage };
});

interface IssuesActivityProps {
  projectId: number;
  projectName?: string | null;
  onOpenAgentsActivity?: (sessionId: number) => void;
  onOpenChangeRequest?: (ref: ChangeRequestRef) => void;
  onOpenProjectSettingsLabels?: () => void;
  onOpenProjectSettings?: () => void;
  requestedIssue?: IssueOpenRequest | number | null;
  requestedIssueId?: number | null;
  createRequestToken?: number | null;
  worktreeSetupCommand?: string;
  issuesReturnSignal?: number;
  onReturnSignalExit?: () => void;
  hideBoardHeader?: boolean;
  onCloseToParent?: () => void;
  externalPaneRequest?: { pane: IssueBoardPane; token: number } | null;
  onExternalPaneApplied?: (pane: IssueBoardPane) => void;
  requestedChangeRequest?: ChangeRequestRef | null;
  onRequestedChangeRequestConsumed?: () => void;
  dragRegion?: boolean;
}

export function IssuesActivity({
  projectId,
  projectName = null,
  onOpenAgentsActivity,
  onOpenChangeRequest,
  onOpenProjectSettingsLabels,
  onOpenProjectSettings,
  requestedIssue = null,
  requestedIssueId: legacyRequestedIssueId = null,
  createRequestToken = null,
  worktreeSetupCommand = "",
  issuesReturnSignal = 0,
  onReturnSignalExit,
  hideBoardHeader = false,
  onCloseToParent,
  externalPaneRequest = null,
  onExternalPaneApplied,
  requestedChangeRequest = null,
  onRequestedChangeRequestConsumed,
  dragRegion = false,
}: IssuesActivityProps) {
  const { locale, messages, t } = useI18n();
  const { settings: stageSettings } = useIssueBoardStageSettings();
  const initialPageState = readInitialIssuePageState({
    projectId,
    requestedIssue,
    legacyRequestedIssueId,
    createRequestToken,
    hasRequestedChangeRequest: Boolean(requestedChangeRequest),
  });
  const { hasRequestedIssue, openIntent, openRequestToken, requestedIssueId } =
    initialPageState;
  const [issues, setIssues] = useState<IssueBoardRecord[]>(
    initialPageState.issues,
  );
  const [selectedIssueId, setSelectedIssueId] = useState(
    initialPageState.selectedIssueId,
  );
  const [dialogMode, setDialogMode] = useState(initialPageState.dialogMode);
  const [isReadOnlyEditRequested, setIsReadOnlyEditRequested] = useState(
    initialPageState.isReadOnlyEditRequested,
  );
  // 删除 Issue / 切换状态期间显示阻塞式 LoadingDialog，避免用户误以为提交无响应。
  const [isDeletingIssue, setIsDeletingIssue] = useState(false);
  const [isAdvancingStatus, setIsAdvancingStatus] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [attachmentPreview, setAttachmentPreview] =
    useState<AttachmentPreviewState | null>(null);
  const [runDialogIssue, setRunDialogIssue] = useState<RunDialogIssue | null>(
    null,
  );
  const [form, setForm] = useState<IssueFormState>(initialPageState.form);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [laneLoadState, setLaneLoadState] = useState<LaneLoadStateMap>(
    INITIAL_LANE_LOAD_STATE,
  );
  const [laneTotals, setLaneTotals] =
    useState<LaneTotalsMap>(INITIAL_LANE_TOTALS);
  const [dialogErrorMessage, setDialogErrorMessage] = useState<string | null>(
    null,
  );
  const [titleError, setTitleError] = useState<string | null>(null);
  const [isCompletionLoading, setIsCompletionLoading] = useState(false);
  const [
    isCompletionLoadingDialogDismissed,
    setIsCompletionLoadingDialogDismissed,
  ] = useState(false);
  const [dirtyWorkspaceDialog, setDirtyWorkspaceDialog] =
    useState<DirtyWorkspaceDialogState | null>(null);
  const activeProjectIdRef = useRef(projectId);
  const {
    availableLabels: currentAvailableLabels,
    labelsErrorMessage: currentLabelsErrorMessage,
    isLoadingLabels,
  } = useIssueLabelCatalog(projectId, activeProjectIdRef, t);
  const reloadMirroredIssues = useCallback(
    () =>
      reloadIssueBoard(
        projectId,
        "all",
        setIssues,
        setLaneTotals,
        activeProjectIdRef,
      ),
    [projectId],
  );
  const {
    sourceMode,
    provider,
    showCreate,
    issueBoard,
    toolbar: issueSyncToolbar,
  } = useIssueSyncChrome(projectId, reloadMirroredIssues, () =>
    setErrorMessage(t("issues.displayModeSaveFailed")),
  );
  const changeRequestNav = useChangeRequestNavigation({
    requestedChangeRequest,
    onRequestedChangeRequestConsumed,
  });
  const [prDetailOpen, setPrDetailOpen] = useState(false);
  const hasExternalChangeRequestHandler = Boolean(onOpenChangeRequest);
  const activePane: IssueBoardPane = hasExternalChangeRequestHandler
    ? "issues"
    : changeRequestNav.boardPane;
  const changeRequestData = useChangeRequestData({
    autoSyncEnabled:
      !hasExternalChangeRequestHandler &&
      dialogMode == null &&
      activePane === "pullRequests",
    enabled:
      !hasExternalChangeRequestHandler &&
      (!hideBoardHeader || activePane === "pullRequests"),
    projectId,
    sourceMode,
  });
  const loadingMoreRef = useRef<Set<IssueStatus>>(new Set());
  const previousSelectedIssueIdRef = useRef<number | null>(
    initialPageState.previousSelectedIssueId,
  );
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const cardRefs = useRef(new Map<number, HTMLButtonElement>());
  const createButtonRef = useRef<HTMLButtonElement | null>(null);
  const dialogTriggerRef = useRef<HTMLElement | null>(null);
  const dirtyWorkspaceDecisionRef = useRef<
    ((decision: DirtyWorkspaceOption, branchName: string | null) => void) | null
  >(null);
  const { confirm, confirmationDialog } = useConfirmDialog();
  const { alertDialog, showAlert } = useAlertDialog();

  const showCompletionLoadingDialog = useCallback(() => {
    setIsCompletionLoadingDialogDismissed(false);
    setIsCompletionLoading(true);
  }, []);

  const hideCompletionLoadingDialog = useCallback(() => {
    setIsCompletionLoading(false);
    setIsCompletionLoadingDialogDismissed(false);
  }, []);

  useEffect(() => {
    activeProjectIdRef.current = projectId;
  }, [projectId]);

  useEffect(() => {
    if (!dialogMode) {
      issuePageStateCache.delete(projectId);
      return;
    }

    const issueSnapshot =
      issues.find((issue) => issue.id === selectedIssueId) ??
      issuePageStateCache.get(projectId)?.issueSnapshot ??
      null;
    issuePageStateCache.set(projectId, {
      dialogMode,
      form,
      previousSelectedIssueId: previousSelectedIssueIdRef.current,
      selectedIssueId,
      isReadOnlyEditRequested,
      issueSnapshot,
    });
  }, [
    dialogMode,
    form,
    isReadOnlyEditRequested,
    issues,
    projectId,
    selectedIssueId,
  ]);

  function saveSelectedIssueDraft(
    requestProjectId: number,
    issueId: number,
  ): Promise<IssueRecord> {
    return updateIssue({
      projectId: requestProjectId,
      issueId,
      title: form.title,
      description: buildIssueDescription(form.description, form.attachments),
      attachments: serializeAttachments(form.attachments),
      labelIds: form.labelIds,
    });
  }

  const selectedIssue = useMemo(
    () => issues.find((issue) => issue.id === selectedIssueId) ?? null,
    [issues, selectedIssueId],
  );

  useEffect(() => {
    if (!dialogMode) {
      return;
    }

    if (
      dialogMode === "create" ||
      selectedIssue?.status === "backlog" ||
      selectedIssue?.status === "planning"
    ) {
      titleInputRef.current?.focus();
    }
  }, [dialogMode, selectedIssue?.status]);

  const {
    isStartingSession,
    sessionStartingMessage,
    setIsStartingSession,
    openRunDialog,
    confirmRunIssueFromEditPage,
    openLinkedSession,
    closeRunDialog,
    handleRunStarted,
  } = useIssueRunDialog({
    projectId,
    selectedIssue,
    isSaving,
    activeProjectIdRef,
    setIssues,
    setSelectedIssueId,
    setForm,
    setDialogErrorMessage,
    setTitleError,
    setIsSaving,
    setDialogMode,
    setIsReadOnlyEditRequested,
    setLaneLoadState,
    setLaneTotals,
    setErrorMessage,
    setRunDialogIssue,
    saveSelectedIssueDraft,
    confirm,
    t,
    messages,
    onOpenAgentsActivity,
    dialogMode,
    onCloseToParent,
    startingIssueId: runDialogIssue?.id ?? null,
    sourceFilter: "all",
  });
  const {
    isEditablePageOpen,
    isFormDirty,
    handleSubmit,
    handleFormChange,
    openCreateDialog,
    openIssueDialog,
    editSelectedIssue,
    closeDialog,
    exitDialogToRoot,
    handleCancelEditable,
    handleBackFromReadOnlyIssue,
    handleBoardPaneChange,
    restoreDialogTriggerFocus,
  } = useIssueDialogLifecycle({
    projectId,
    requestedIssue,
    selectedIssue,
    selectedIssueId,
    isSaving,
    issues,
    dialogMode,
    isReadOnlyEditRequested,
    form,
    titleError,
    activeProjectIdRef,
    previousSelectedIssueIdRef,
    titleInputRef,
    cardRefs,
    createButtonRef,
    dialogTriggerRef,
    setErrorMessage,
    setDialogErrorMessage,
    setTitleError,
    setIsSaving,
    setIssues,
    setLaneTotals,
    setSelectedIssueId,
    setForm,
    setDialogMode,
    setIsReadOnlyEditRequested,
    setAttachmentPreview,
    setRunDialogIssue,
    hideCompletionLoadingDialog,
    saveSelectedIssueDraft,
    t,
    messages,
    confirm,
    activePane,
    prDetailOpen,
    setPrDetailOpen,
    setBoardPane: changeRequestNav.setBoardPane,
    resetChangeRequestDetail: changeRequestNav.resetChangeRequestDetail,
    onOpenAgentsActivity,
    onCloseToParent,
    externalPaneRequest,
    onExternalPaneApplied,
    requestedChangeRequest,
    enablePlanningStage: stageSettings.enablePlanningStage,
  });

  const { lanes, issueCount, loadMoreIssues } = useIssueBoardData({
    projectId,
    sourceFilter: "all",
    openRequestToken,
    hasRequestedIssue,
    requestedIssueId,
    openIntent,
    hasRequestedChangeRequest: Boolean(requestedChangeRequest),
    issues,
    laneTotals,
    laneLoadState,
    activeProjectIdRef,
    loadingMoreRef,
    previousSelectedIssueIdRef,
    setIsLoading,
    setErrorMessage,
    setRunDialogIssue,
    setIsSaving,
    setDialogErrorMessage,
    setTitleError,
    hideCompletionLoadingDialog,
    setIsDeletingIssue,
    setIsAdvancingStatus,
    setIssues,
    setLaneLoadState,
    setLaneTotals,
    setSelectedIssueId,
    setDialogMode,
    setIsReadOnlyEditRequested,
    setForm,
    onOpenRunIntent: (issue) => openRunDialog(issue, null),
    stageSettings,
    messages,
    t,
  });

  const openCreateForTokenRef = useRef({
    projectId,
    selectedIssueId,
    openCreateDialog,
    setBoardPane: changeRequestNav.setBoardPane,
  });
  useEffect(() => {
    openCreateForTokenRef.current = {
      projectId,
      selectedIssueId,
      openCreateDialog,
      setBoardPane: changeRequestNav.setBoardPane,
    };
  });

  useEffect(() => {
    if (
      createRequestToken == null ||
      !shouldApplyIssueCreateRequest(projectId, createRequestToken)
    ) {
      return;
    }
    markIssueCreateRequestApplied(projectId, createRequestToken);
    const current = openCreateForTokenRef.current;
    // 同步预写入缓存，防止首屏异步 listIssues 结束时把新建态刷回看板。
    issuePageStateCache.set(current.projectId, {
      dialogMode: "create",
      form: EMPTY_FORM,
      previousSelectedIssueId: current.selectedIssueId,
      selectedIssueId: current.selectedIssueId,
      isReadOnlyEditRequested: false,
      issueSnapshot: null,
    });
    current.setBoardPane("issues");
    current.openCreateDialog(null);
  }, [createRequestToken, projectId]);

  const hasLinkedSession = selectedIssue?.linkedSessionId != null;
  const canOpenLinkedSession =
    hasLinkedSession && Boolean(onOpenAgentsActivity);

  // 活动栏 Issue 图标在已处于 Issues Activity 时被点击：按当前详情态返回看板。
  // 只读详情直接返回；编辑/创建态有未保存改动则保留，无改动才返回；保存中不响应。
  const previousReturnSignalRef = useRef(issuesReturnSignal);
  useEffect(() => {
    if (previousReturnSignalRef.current === issuesReturnSignal) {
      return;
    }
    previousReturnSignalRef.current = issuesReturnSignal;

    if (isSaving) {
      return;
    }
    if (dialogMode && isEditablePageOpen && isFormDirty()) {
      return;
    }
    if (onReturnSignalExit) {
      exitDialogToRoot(onReturnSignalExit);
      return;
    }
    if (!dialogMode) {
      return;
    }
    // 活动栏返回信号是外部输入：按当前详情态做一次性返回，effect 仅依赖信号值，不会触发级联渲染。
    closeDialog();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [issuesReturnSignal]);

  const {
    selectAttachment: handleSelectAttachment,
    removeAttachment: handleRemoveAttachment,
    previewAttachment: handlePreviewAttachment,
    downloadAttachment: handleDownloadAttachment,
  } = useIssueAttachments({
    projectId,
    setForm,
    setAttachmentPreview,
    setDialogErrorMessage,
    t,
    messages,
  });

  const {
    handleAdvanceIssueStatus,
    handleAdvanceStatus,
    handleReopenClosedUnmergedIssue,
    handleDeleteIssue,
    resolveDirtyWorkspaceDecision,
    closeoutDialog,
    resolveCloseoutDecision,
  } = useIssueCompletionFlow({
    projectId,
    locale,
    selectedIssue,
    isSaving,
    issues,
    isEditablePageOpen,
    activeProjectIdRef,
    dirtyWorkspaceDecisionRef,
    setDialogErrorMessage,
    setTitleError,
    setIsSaving,
    setIsAdvancingStatus,
    setIsDeletingIssue,
    setIssues,
    setLaneTotals,
    setSelectedIssueId,
    setForm,
    setDialogMode,
    setIsReadOnlyEditRequested,
    setAttachmentPreview,
    setRunDialogIssue,
    setDirtyWorkspaceDialog,
    confirm,
    showAlert,
    showCompletionLoadingDialog,
    hideCompletionLoadingDialog,
    restoreDialogTriggerFocus,
    t,
    messages,
    onOpenAgentsActivity,
    onCloseToParent,
  });

  return (
    <main
      className={`activity-surface activity-surface--issues${
        isEditablePageOpen ? " activity-surface--issues-form" : ""
      }`}
    >
      <IssuesActivityHeader
        hideBoardHeader={hideBoardHeader}
        dialogMode={dialogMode}
        activePane={activePane}
        prDetailOpen={prDetailOpen || changeRequestNav.openDetail != null}
        hasExternalChangeRequestHandler={hasExternalChangeRequestHandler}
        sourceMode={sourceMode}
        provider={provider}
        issueCount={issueCount}
        issueSyncToolbar={issueSyncToolbar}
        changeRequestData={changeRequestData}
        dragRegion={dragRegion}
        boardView={issueBoard.view}
        onBoardViewChange={(nextView) => {
          void issueBoard.onViewChange(nextView);
        }}
        searchQuery={searchQuery}
        onSearchQueryChange={setSearchQuery}
        showCreate={showCreate}
        createButtonRef={createButtonRef}
        onCreateIssue={openCreateDialog}
        onPaneChange={(nextPane) => {
          void handleBoardPaneChange(nextPane);
        }}
      />
      {dialogMode == null ? (
        <>
          <IssuesActivityBoard
            dragRegion={dragRegion}
            pane={activePane}
            projectId={projectId}
            sourceMode={sourceMode}
            provider={provider}
            changeRequestData={changeRequestData}
            resetDetailSignal={changeRequestNav.resetDetailSignal}
            onDetailOpenChange={setPrDetailOpen}
            onOpenProjectSettings={onOpenProjectSettings}
            issueBoard={issueBoard}
            searchQuery={searchQuery}
            openChangeRequest={changeRequestNav.openDetail}
            onOpenChangeRequestConsumed={changeRequestNav.consumeOpenDetail}
            onOpenLinkedIssue={(issueId) => {
              const issue = issues.find((item) => item.id === issueId);
              if (issue == null) {
                return;
              }
              setPrDetailOpen(false);
              changeRequestNav.setBoardPane("issues");
              openIssueDialog(issue, null);
            }}
            isLoading={isLoading}
            lanes={lanes}
            selectedIssueId={selectedIssueId}
            cardRefs={cardRefs}
            laneLoadState={laneLoadState}
            canRunIssue={canRunIssueFor}
            toDescriptionExcerpt={markdownToExcerpt}
            onOpenIssue={openIssueDialog}
            onRunIssue={openRunDialog}
            onLoadMore={loadMoreIssues}
            onMoveIssueStatus={(issue, targetStatus) => {
              void handleAdvanceIssueStatus(issue, targetStatus);
            }}
            stageSettings={stageSettings}
          />
          {errorMessage ? (
            <p
              className="issues-status"
              role="status"
              aria-label={messages.issues.issuesStatus}
            >
              {errorMessage}
            </p>
          ) : null}
        </>
      ) : null}

      {dialogMode && isEditablePageOpen ? (
        <Suspense
          fallback={
            <p className="activity-surface__loading" role="status">
              {messages.settings.loading}
            </p>
          }
        >
          <IssueEditablePage
            mode={dialogMode}
            form={form}
            selectedIssue={selectedIssue}
            isSaving={isSaving}
            errorMessage={dialogErrorMessage}
            titleError={titleError}
            availableLabels={currentAvailableLabels}
            isLoadingLabels={isLoadingLabels}
            labelsErrorMessage={currentLabelsErrorMessage}
            titleInputRef={titleInputRef}
            onCancel={handleCancelEditable}
            onSubmit={handleSubmit}
            onFormChange={handleFormChange}
            onSelectAttachment={handleSelectAttachment}
            onPreviewAttachment={(attachment) =>
              void handlePreviewAttachment(attachment)
            }
            onDownloadAttachment={(attachment) =>
              void handleDownloadAttachment(attachment)
            }
            onRemoveAttachment={handleRemoveAttachment}
            onDeleteIssue={handleDeleteIssue}
            onRunIssue={
              selectedIssue && canRunIssueFor(selectedIssue)
                ? (trigger) => void confirmRunIssueFromEditPage(trigger)
                : undefined
            }
            onOpenProjectLabelsSettings={onOpenProjectSettingsLabels}
            onOpenProjectSettings={onOpenProjectSettings}
            projectId={projectId}
            onAdvanceStatus={(targetStatus) =>
              void handleAdvanceStatus(targetStatus)
            }
            stageSettings={stageSettings}
            dragRegion={dragRegion}
          />
        </Suspense>
      ) : null}

      {dialogMode && !isEditablePageOpen ? (
        <IssuesActivityReadonlySlot
          key={`${selectedIssue?.projectId ?? projectId}:${selectedIssue?.id ?? selectedIssueId}`}
          form={form}
          selectedIssue={selectedIssue}
          stageSettings={stageSettings}
          isSaving={isSaving}
          errorMessage={dialogErrorMessage}
          hasLinkedSession={hasLinkedSession}
          canOpenAgentsActivity={canOpenLinkedSession}
          loadingLabel={messages.settings.loading}
          dragRegion={dragRegion}
          projectName={projectName}
          onBack={handleBackFromReadOnlyIssue}
          onOpenProjectSettings={onOpenProjectSettings}
          onPreviewAttachment={(attachment) =>
            void handlePreviewAttachment(attachment)
          }
          onDownloadAttachment={(attachment) =>
            void handleDownloadAttachment(attachment)
          }
          onAdvanceStatus={(targetStatus) =>
            void handleAdvanceStatus(targetStatus)
          }
          onReopenIssue={() => void handleReopenClosedUnmergedIssue()}
          onDeleteIssue={handleDeleteIssue}
          onEditIssue={editSelectedIssue}
          onOpenLinkedSession={openLinkedSession}
          onRunIssue={
            selectedIssue && canRunIssueFor(selectedIssue)
              ? (trigger) => void confirmRunIssueFromEditPage(trigger)
              : undefined
          }
          onOpenChangeRequest={(request) => {
            if (onOpenChangeRequest) {
              onOpenChangeRequest(request);
              return;
            }
            setDialogMode(null);
            setIsReadOnlyEditRequested(false);
            changeRequestNav.openChangeRequest(request);
          }}
        />
      ) : null}

      {runDialogIssue ? (
        <IssueRunDialog
          issue={runDialogIssue}
          projectId={projectId}
          worktreeSetupCommand={worktreeSetupCommand}
          hidden={isStartingSession}
          onClose={closeRunDialog}
          onStartAttempt={() => setIsStartingSession(true)}
          onStartError={() => setIsStartingSession(false)}
          onStarted={handleRunStarted}
        />
      ) : null}
      {isStartingSession ? (
        <LoadingDialog
          open
          dismissible={false}
          message={sessionStartingMessage}
        />
      ) : null}
      {isDeletingIssue ? (
        <LoadingDialog
          open
          dismissible={false}
          message={messages.issues.deletingIssue}
        />
      ) : null}
      {isAdvancingStatus ? (
        <LoadingDialog
          open
          dismissible={false}
          message={messages.issues.updatingStatus}
        />
      ) : null}
      {attachmentPreview ? (
        <IssueAttachmentPreviewDialog
          preview={attachmentPreview}
          onClose={() => setAttachmentPreview(null)}
        />
      ) : null}
      <LoadingDialog
        closeLabel={messages.issues.closeCompletionLoading}
        message={messages.issues.completionSubmitting}
        open={isCompletionLoading && !isCompletionLoadingDialogDismissed}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setIsCompletionLoadingDialogDismissed(true);
          }
        }}
      />
      <IssueCompletionPrompts
        dirty={dirtyWorkspaceDialog}
        closeout={closeoutDialog}
        onDirtyDecision={resolveDirtyWorkspaceDecision}
        onCloseoutDecision={resolveCloseoutDecision}
      />
      {alertDialog}
      {confirmationDialog}
    </main>
  );
}
