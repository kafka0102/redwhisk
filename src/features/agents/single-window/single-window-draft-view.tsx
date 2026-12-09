import { useMemo, useRef, type KeyboardEvent, type ReactElement } from "react";
import { GitBranch, Paperclip } from "lucide-react";

import { Button } from "@/components/ui/button";
import { LoadingDialog } from "@/components/ui/loading-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "../../../shared/i18n/i18n";
import { getProjectIconColor } from "../../../shared/project/project-icon-color";
import { AgentModelPicker } from "../composer/agent-model-picker";
import { ComposerAttachments } from "../composer/composer-attachments";
import { ComposerTriggerMenu } from "../composer/composer-trigger-menu";
import { useComposerTriggerMenu } from "../composer/use-composer-trigger-menu";
import type { LaunchAgentProfile } from "../session-create/standalone-session-commands";
import {
  useSingleWindowDraft,
  type SingleWindowDraftProject,
} from "./use-single-window-draft";
import "./single-window-draft.css";

const TEXTAREA_MAX_HEIGHT_PX = 160;

export type { SingleWindowDraftProject };

export interface SingleWindowDraftViewProps {
  project: SingleWindowDraftProject;
  initialProfiles?: LaunchAgentProfile[];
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
  onSessionCreated,
  onSubmitError,
  onOpenSettings,
}: SingleWindowDraftViewProps): ReactElement {
  const { t } = useI18n();
  const draft = useSingleWindowDraft({
    project,
    initialProfiles,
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

        <form
          className="agents-composer"
          aria-label={t("agentsFeature.messageInputForm")}
          onSubmit={(event) => {
            event.preventDefault();
          }}
        >
          <ComposerTriggerMenu {...triggerMenu.menuProps} />

          <ComposerAttachments
            attachments={draft.attachments}
            onRemove={draft.handleRemoveAttachment}
            showSavedHint={false}
          />

          <Textarea
            ref={textareaRef}
            className="agents-composer__textarea"
            aria-label={t("agentsFeature.messageInput")}
            placeholder={t("agentsFeature.draftMessagePlaceholder")}
            value={draft.draftText}
            onChange={(event) =>
              triggerMenu.handleTextareaChange(
                event.target.value,
                event.target.selectionStart,
              )
            }
            onClick={triggerMenu.syncCursorFromTextarea}
            onKeyUp={triggerMenu.syncCursorFromTextarea}
            onSelect={triggerMenu.syncCursorFromTextarea}
            onCompositionStart={triggerMenu.handleCompositionStart}
            onCompositionEnd={triggerMenu.handleCompositionEnd}
            onKeyDown={handleTextareaKeyDown}
            disabled={draft.isSubmitting}
            rows={3}
            style={{ maxHeight: TEXTAREA_MAX_HEIGHT_PX }}
          />

          {draft.submitError ? (
            <p className="agents-composer__error" role="alert">
              {draft.submitError}
            </p>
          ) : null}

          <div className="single-window-draft__composer-foot">
            <div className="single-window-draft__composer-tools">
              <button
                type="button"
                className="agents-composer__attach"
                disabled={draft.isSubmitting}
                onClick={() => void draft.handleAddAttachment()}
                aria-label={t("agentsFeature.addAttachment")}
              >
                <Paperclip aria-hidden="true" size={14} strokeWidth={2} />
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
        </form>
      </div>
      <LoadingDialog
        open={draft.isSubmitting}
        dismissible={false}
        message={draft.loadingMessage}
      />
    </section>
  );
}
