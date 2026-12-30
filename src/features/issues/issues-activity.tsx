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
import { IssueCompletionPrompts } from "./issue-completion/issue-completion-prompts";
import { IssueEditRemoteSyncRetryDialog } from "./issue-detail/issue-edit-remote-sync-retry-dialog";
import {
  saveIssueWithRemoteSyncRetry,
  useEditRemoteSyncRetryPrompt,
} from "./use-issue-edit-remote-sync-retry";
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
import { useIssuesCompletionDialogState } from "./use-issues-completion-dialog-state";
import { useIssueDeleteProgressState } from "./use-issue-delete-progress-state";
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
import { IssuesActivityRunSlot } from "./issues-activity-run-slot";
import type { IssueBoardRecord } from "./issue-mirror-commands";
import { useIssueSyncChrome } from "./use-issue-sync-chrome";
import { useIssueLabelCatalog } from "./use-issue-label-catalog";
import { CenteredLoading } from "@/components/ui/centered-loading";
import { CompletionProgressDialog } from "../../shared/issues/completion-progress-dialog";
import { useAlertDialog } from "@/components/ui/use-alert-dialog";
import { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import {
  issuePageStateCache,
  markIssueCreateRequestApplied,
  setIssuePageStateCache,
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
  projectColor?: string | null;
  projectDefaultWorkflowId?: number | null;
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
  projectColor = null,
  projectDefaultWorkflowId = null,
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
  // 删除 Issue 走分步进度弹窗，切换状态期间显示阻塞式 LoadingDialog。
  const deleteProgress = useIssueDeleteProgressState(
    messages.issues.deletingIssue,
  );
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
  const {
    startCompletion,
    showCompletionLoadingDialog,
    hideCompletionLoadingDialog,
    setWaitingAutoCommit,
    completionDialogProps,
  } = useIssuesCompletionDialogState();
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
    setIssuePageStateCache(projectId, {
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

  const {
    dialogState: editRemoteSyncRetryDialog,
    requestDecision: requestEditRemoteSyncRetryDecision,
    resolveDecision: resolveEditRemoteSyncRetryDecision,
  } = useEditRemoteSyncRetryPrompt();

  function saveSelectedIssueDraft(
    requestProjectId: number,
    issueId: number,
  ): Promise<IssueRecord> {
    const baseInput = {
      projectId: requestProjectId,
      issueId,
      title: form.title,
      description: buildIssueDescription(form.description, form.attachments),
      attachments: serializeAttachments(form.attachments),
      labelIds: form.labelIds,
    };
    return saveIssueWithRemoteSyncRetry({
      save: (skipRemoteSync) =>
        updateIssue(
          skipRemoteSync ? { ...baseInput, skipRemoteSync: true } : baseInput,
        ),
      requestDecision: (prompt) =>
        activeProjectIdRef.current !== requestProjectId
          ? Promise.resolve("cancel")
          : requestEditRemoteSyncRetryDecision(prompt),
      t,
    });
  }

  const selectedIssue = useMemo(
    () => issues.find((issue) => issue.id === selectedIssueId) ?? null,
    [issues, selectedIssueId],
  );

  const {
    projectDefaultWorkflowId: resolvedProjectDefaultWorkflowId,
    isStartingSession,
    sessionStartProgress,
    openRunDialog,
    openLinkedSession,
    closeRunDialog,
    handleStartAttempt,
    handleStartError,
    handleRunStarted,
  } = useIssueRunDialog({
    projectId,
    projectDefaultWorkflowId,
    selectedIssue,
    activeProjectIdRef,
    setIssues,
    setSelectedIssueId,
    setForm,
    setDialogErrorMessage,
    setTitleError,
    setDialogMode,
    setIsReadOnlyEditRequested,
    setLaneLoadState,
    setLaneTotals,
    setErrorMessage,
    setRunDialogIssue,
    t,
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

  useEffect(() => {
    if (isEditablePageOpen) {
      titleInputRef.current?.focus();
    }
  }, [isEditablePageOpen]);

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
    clearDeletingIssue: deleteProgress.clearDeletingIssue,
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
    setIssuePageStateCache(current.projectId, {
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
    remoteCloseRetryDialog,
    resolveRemoteCloseRetryDecision,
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
    setDeletingIssueTarget: deleteProgress.setDeletingIssueTarget,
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
    onCompletionStart: startCompletion,
    onWaitingAutoCommitChange: setWaitingAutoCommit,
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
            <CenteredLoading
              className="activity-surface__loading"
              label={messages.settings.loading}
            />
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
            onOpenProjectLabelsSettings={onOpenProjectSettingsLabels}
            onOpenProjectSettings={onOpenProjectSettings}
            projectId={projectId}
            projectName={projectName}
            projectColor={projectColor}
            stageSettings={stageSettings}
            dragRegion={dragRegion}
          />
        </Suspense>
      ) : null}

      {dialogMode && !isEditablePageOpen ? (
        <IssuesActivityReadonlySlot
          key={`${selectedIssue?.projectId ?? projectId}:${selectedIssue?.id ?? selectedIssueId}`}
          availableLabels={currentAvailableLabels}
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
              ? (trigger) => openRunDialog(selectedIssue, trigger)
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

      <IssuesActivityRunSlot
        attachmentPreview={attachmentPreview}
        deleteProgressDialogProps={deleteProgress.deleteProgressDialogProps}
        isAdvancingStatus={isAdvancingStatus}
        isStartingSession={isStartingSession}
        projectDefaultWorkflowId={resolvedProjectDefaultWorkflowId}
        projectId={projectId}
        runDialogIssue={runDialogIssue}
        sessionStartProgress={sessionStartProgress}
        updatingStatusMessage={messages.issues.updatingStatus}
        worktreeSetupCommand={worktreeSetupCommand}
        onCloseAttachmentPreview={() => setAttachmentPreview(null)}
        onCloseRunDialog={closeRunDialog}
        onStartAttempt={handleStartAttempt}
        onStartError={handleStartError}
        onStarted={handleRunStarted}
      />
      <CompletionProgressDialog {...completionDialogProps} />
      <IssueCompletionPrompts
        dirty={dirtyWorkspaceDialog}
        closeout={closeoutDialog}
        remoteCloseRetry={remoteCloseRetryDialog}
        onDirtyDecision={resolveDirtyWorkspaceDecision}
        onCloseoutDecision={resolveCloseoutDecision}
        onRemoteCloseRetryDecision={resolveRemoteCloseRetryDecision}
      />
      <IssueEditRemoteSyncRetryDialog
        state={editRemoteSyncRetryDialog}
        onDecision={resolveEditRemoteSyncRetryDecision}
      />
      {alertDialog}
      {confirmationDialog}
    </main>
  );
}
