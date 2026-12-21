import { useMemo, useRef, type KeyboardEvent, type ReactElement } from "react";
import { GitBranch, Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StepProgressDialog } from "@/components/ui/step-progress-dialog";
import { useI18n } from "../../../shared/i18n/i18n";
import { getProjectIconColor } from "../../../shared/project/project-icon-color";
import { AgentModelPicker } from "../composer/agent-model-picker";
import { UnifiedComposerShell } from "../composer/unified-composer-shell";
import { useComposerTriggerMenu } from "../composer/use-composer-trigger-menu";
import type { LaunchAgentProfile } from "../session-create/standalone-session-commands";
import {
  useSingleWindowDraft,
  type SingleWindowDraftProject,
} from "./use-single-window-draft";
import "./single-window-draft.css";

export type { SingleWindowDraftProject };

export interface SingleWindowDraftViewProps {
  project: SingleWindowDraftProject;
  initialProfiles?: LaunchAgentProfile[];
  isVisible?: boolean;
  onSessionCreated: (
    sessionId: number,
    projectId: number,
  ) => void | Promise<void>;
  onSubmitError?: (message: string) => void;
  onOpenSettings?: () => void;
}

/**
 * 单窗口工作台本地 Draft 视图：纯前端内存态，未发送首条消息前不落库、不入列，
 * 顶栏仅展示项目徽标与 Worktree/当前分支切换（无右侧抽屉），底部挂载双栏
 * Agent + Model 联合下拉选择器。
 */
export function SingleWindowDraftView({
  project,
  initialProfiles,
  isVisible,
  onSessionCreated,
  onSubmitError,
  onOpenSettings,
}: SingleWindowDraftViewProps): ReactElement {
  const { t } = useI18n();
  const draft = useSingleWindowDraft({
    project,
    initialProfiles,
    isVisible,
    onSessionCreated,
    onSubmitError,
  });

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const selectedProfile = useMemo(
    () =>
      draft.profiles.find(
        (profile) => profile.id === draft.selectedProfileId,
      ) ?? null,
    [draft.profiles, draft.selectedProfileId],
  );
  const triggerMenu = useComposerTriggerMenu({
    textareaRef,
    value: draft.draftText,
    onChangeValue: draft.setDraftText,
    disabled: selectedProfile == null || draft.isSubmitting,
    agentType: selectedProfile?.agentType ?? null,
    projectId: project.id,
    agentProfileId: selectedProfile?.id ?? null,
  });

  const projectDotColor = useMemo(
    () => getProjectIconColor(project),
    [project],
  );

  function handleTextareaKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (triggerMenu.handleTextareaKeyDown(event)) {
      return;
    }
    if (triggerMenu.isImeEvent(event.nativeEvent)) {
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (draft.canSend) {
        void draft.handleSubmit();
      }
    }
  }

  const currentBranchLabel = draft.branchState.currentBranch.trim()
    ? t("agentsFeature.draftCurrentBranchWithName", {
        branch: draft.branchState.currentBranch.trim(),
      })
    : t("agentsFeature.createSessionWorkspaceCurrentBranch");

  const showBaseBranchSelect =
    draft.workspaceMode === "worktree" &&
    draft.branchState.localBranches.length > 0;

  return (
    <section
      className="single-window-draft"
      aria-label={t("agentsFeature.draftViewAriaLabel")}
    >
      <header
        className="single-window-draft__topbar"
        data-tauri-drag-region="deep"
      >
        <div className="single-window-draft__topbar-left">
          <span className="single-window-draft__project-pill">
            <span
              className="single-window-draft__project-dot"
              style={{ backgroundColor: projectDotColor }}
              aria-hidden="true"
            />
            <span className="single-window-draft__project-name">
              {project.name}
            </span>
          </span>

          <div
            role="group"
            aria-label={t("agentsFeature.createSessionWorkspaceLabel")}
            className="single-window-draft__segmented"
            data-tauri-drag-region="false"
          >
            <button
              type="button"
              aria-pressed={draft.workspaceMode === "worktree"}
              disabled={draft.isSubmitting || draft.isLoadingBranches}
              onClick={() => draft.setWorkspaceMode("worktree")}
              className={`single-window-draft__seg-btn${
                draft.workspaceMode === "worktree"
                  ? " single-window-draft__seg-btn--active"
                  : ""
              }`}
            >
              <GitBranch aria-hidden="true" size={12} strokeWidth={2} />
              {t("agentsFeature.createSessionWorkspaceWorktree")}
            </button>
            <button
              type="button"
              aria-pressed={draft.workspaceMode === "current_branch"}
              disabled={draft.isSubmitting || draft.isLoadingBranches}
              onClick={() => draft.setWorkspaceMode("current_branch")}
              className={`single-window-draft__seg-btn${
                draft.workspaceMode === "current_branch"
                  ? " single-window-draft__seg-btn--active"
                  : ""
              }`}
            >
              {currentBranchLabel}
            </button>
          </div>

          {showBaseBranchSelect ? (
            <Select
              items={draft.branchState.localBranches.map((branch) => ({
                value: branch,
                label: branch,
              }))}
              value={draft.effectiveTargetBranch}
              onValueChange={(value) => {
                if (typeof value === "string") {
                  draft.setTargetBranch(value);
                }
              }}
            >
              <SelectTrigger
                aria-label={t("agentsFeature.createSessionBaseBranchLabel")}
                className="single-window-draft__branch-select"
                data-tauri-drag-region="false"
                disabled={draft.isLoadingBranches || draft.isSubmitting}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {draft.branchState.localBranches.map((branch) => (
                  <SelectItem key={branch} value={branch}>
                    {branch}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
        </div>
      </header>

      <div className="single-window-draft__center">
        <div className="single-window-draft__empty">
          <p className="single-window-draft__empty-hint">
            {t("agentsFeature.draftEmptyHint")}
          </p>
          {draft.hasNoEnabledProfiles ? (
            <>
              <p className="agents-composer__error" role="alert">
                {t("agentsFeature.noEnabledAgentMessage")}
              </p>
              {onOpenSettings ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onOpenSettings}
                >
                  {t("agentsFeature.goToSettings")}
                </Button>
              ) : null}
            </>
          ) : null}
          {draft.loadError ? (
            <p className="agents-composer__error" role="alert">
              {draft.loadError}
            </p>
          ) : null}
        </div>

        <UnifiedComposerShell
          triggerMenuProps={triggerMenu.menuProps}
          attachments={draft.attachments}
          onRemoveAttachment={draft.handleRemoveAttachment}
          showSavedAttachmentHint={false}
          textareaRef={textareaRef}
          text={draft.draftText}
          placeholder={t("agentsFeature.draftMessagePlaceholder")}
          onTextareaChange={triggerMenu.handleTextareaChange}
          onSyncCursor={triggerMenu.syncCursorFromTextarea}
          onCompositionStart={triggerMenu.handleCompositionStart}
          onCompositionEnd={triggerMenu.handleCompositionEnd}
          onTextareaKeyDown={handleTextareaKeyDown}
          isReadOnly={draft.isSubmitting}
          errors={
            draft.submitError
              ? [
                  {
                    id: "draft-submit-error",
                    text: draft.submitError,
                    role: "alert",
                  },
                ]
              : undefined
          }
          controls={
            <div className="agents-composer__controls">
              <div className="agents-composer__tools">
                <button
                  type="button"
                  className="agents-composer__attach"
                  disabled={draft.isSubmitting}
                  onClick={() => void draft.handleAddAttachment()}
                  aria-label={t("agentsFeature.addAttachment")}
                >
                  <Plus aria-hidden="true" size={16} strokeWidth={2} />
                </button>
                <AgentModelPicker
                  mode="draft"
                  ariaLabel={t("agentsFeature.selectModel")}
                  agents={draft.pickerAgents}
                  activeAgentId={draft.effectiveBrowsingAgentId ?? undefined}
                  selectedAgentId={draft.selectedProfileId ?? -1}
                  selectedModelId={draft.selectedModelId}
                  models={draft.browsingModelsEntry.models}
                  isLoading={draft.browsingModelsEntry.isLoading}
                  errorMessage={draft.browsingModelsEntry.error}
                  isReadOnly={draft.browsingModelsEntry.isReadOnly}
                  disabled={
                    draft.isSubmitting ||
                    draft.isLoadingProfiles ||
                    draft.profiles.length === 0
                  }
                  onActiveAgentChange={draft.handleActiveAgentChange}
                  onSelect={draft.handleSelectAgentAndModel}
                  onRefresh={draft.handleRefreshModels}
                  onOpenChange={draft.handlePickerOpenChange}
                />
              </div>

              <div className="agents-composer__actions">
                <Button
                  type="button"
                  size="sm"
                  disabled={!draft.canSend}
                  onClick={() => {
                    void draft.handleSubmit();
                  }}
                >
                  {draft.isSubmitting
                    ? t("agentsFeature.draftSending")
                    : t("agentsFeature.draftSend")}
                </Button>
              </div>
            </div>
          }
        />
      </div>
      <StepProgressDialog
        open={draft.isSubmitting}
        title={draft.startProgress.title}
        steps={draft.startProgress.steps}
        activeStepIndex={draft.startProgress.activeIndex}
      />
    </section>
  );
}
