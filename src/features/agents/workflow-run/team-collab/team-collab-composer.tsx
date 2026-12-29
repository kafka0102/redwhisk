import { ArrowUp, LoaderCircle, Plus, Square } from "lucide-react";
import { useRef, type ReactElement } from "react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui";
import type { DispatchWorkflowDirectiveResponse } from "../../../../shared/commands/workflow-directive-commands";
import type { WorkflowRunEventRecord } from "../../../../shared/commands/workflow-run-commands";
import {
  findAgentModelByIdOrAlias,
  getAgentModelDisplayLabel,
  getAgentModelIdTooltip,
} from "../../../../shared/agent-models/agent-model-label";
import { useI18n } from "../../../../shared/i18n/i18n";
import { AgentModelPicker } from "../../composer/agent-model-picker";
import type { ComposerEffort } from "../../composer/composer-types";
import type { ComposerTriggerMenuProps } from "../../composer/composer-trigger-menu";
import { EffortSignalIcon } from "../../composer/effort-level-icon";
import { getEffortLevelMeta } from "../../composer/effort-level-meta";
import {
  UnifiedComposerShell,
  type UnifiedComposerErrorItem,
} from "../../composer/unified-composer-shell";
import { TeamCollabMentionMenu } from "./team-collab-mention-menu";
import type {
  TeamCollabComposerReason,
  TeamCollabComposerState,
} from "./team-collab-types";
import { useTeamCollabComposer } from "./use-team-collab-composer";
import type { AddPendingSteerInput } from "./use-team-collab-events";

export interface TeamCollabComposerProps {
  projectId: number;
  runId: number;
  composerState: TeamCollabComposerState;
  activeSlotAttempt?: number;
  activeSessionEffort?: ComposerEffort;
  onPendingSteerAdd?: (input: AddPendingSteerInput) => void;
  onPendingSteerConfirm?: (
    event: WorkflowRunEventRecord,
    matchedClientId?: string,
  ) => void;
  onPendingSteerFail?: (clientId: string, errorMessage: string) => void;
  onDirectiveDispatched?: (response: DispatchWorkflowDirectiveResponse) => void;
  onNoticeError?: (message: string) => void;
}

const EFFORT_KEY: Record<string, string> = {
  low: "agentsFeature.effortLow",
  medium: "agentsFeature.effortMedium",
  high: "agentsFeature.effortHigh",
  xhigh: "agentsFeature.effortXhigh",
  max: "agentsFeature.effortMax",
  ultra: "agentsFeature.effortUltra",
};

const DISABLED_REASON_I18N_KEY: Record<
  Exclude<
    TeamCollabComposerReason,
    "steer_ready" | "interactive_ready" | "directive_leader_ready"
  >,
  string
> = {
  tui_mode: "agentsFeature.workflowRun.composerReasonTuiMode",
  provider_unsupported:
    "agentsFeature.workflowRun.composerReasonProviderUnsupported",
  run_failed_parked: "agentsFeature.workflowRun.composerReasonRunFailedParked",
  run_waiting_approval:
    "agentsFeature.workflowRun.composerReasonRunWaitingApproval",
  run_completed_review:
    "agentsFeature.workflowRun.composerReasonRunCompletedReview",
  run_terminal: "agentsFeature.workflowRun.composerReasonRunTerminal",
  no_running_node: "agentsFeature.workflowRun.composerReasonNoRunningNode",
  non_steerable_node:
    "agentsFeature.workflowRun.composerReasonNonSteerableNode",
  synthetic_or_missing_session:
    "agentsFeature.workflowRun.composerReasonSessionMissing",
  no_detail: "agentsFeature.workflowRun.composerReasonNoDetail",
};

const NOOP = (): void => {};

const CLOSED_TRIGGER_MENU_PROPS: ComposerTriggerMenuProps = {
  open: false,
  kind: "skill",
  skills: [],
  commands: [],
  highlightedIndex: 0,
  onHighlightIndex: NOOP,
  onSelectSkill: NOOP,
  onSelectCommand: NOOP,
};

/**
 * 小队协作流底部统一 Composer：复用 UnifiedComposerShell 实现 steer / interactive_idle / `@成员` Directive / disabled 多态交互。
 */
export function TeamCollabComposer({
  projectId,
  runId,
  composerState,
  activeSlotAttempt = 1,
  activeSessionEffort,
  onPendingSteerAdd,
  onPendingSteerConfirm,
  onPendingSteerFail,
  onDirectiveDispatched,
  onNoticeError,
}: TeamCollabComposerProps): ReactElement {
  const { messages, t } = useI18n();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const vm = useTeamCollabComposer({
    projectId,
    runId,
    composerState,
    activeSlotAttempt,
    activeSessionEffort,
    textareaRef,
    onPendingSteerAdd,
    onPendingSteerConfirm,
    onPendingSteerFail,
    onDirectiveDispatched,
    onNoticeError,
  });

  const cancelSessionId =
    vm.isSteerMode &&
    composerState.targetSessionId != null &&
    composerState.targetSessionId > 0
      ? composerState.targetSessionId
      : null;

  const placeholder = vm.isInputReadOnly
    ? t("agentsFeature.workflowRun.composerDisabledPlaceholder")
    : vm.isLeaderMode
      ? t("agentsFeature.workflowRun.composerLeaderPlaceholder", {
          target: vm.leaderName,
        })
      : vm.isSteerDisabled && vm.canDirective
        ? t("agentsFeature.workflowRun.composerDirectivePlaceholder")
        : vm.isSteerMode
          ? t("agentsFeature.workflowRun.composerSteerPlaceholder", {
              target: vm.targetName,
            })
          : t("agentsFeature.workflowRun.composerInteractivePlaceholder", {
              target: vm.targetName,
            });

  const readOnlyReason =
    composerState.reason !== "steer_ready" &&
    composerState.reason !== "interactive_ready" &&
    composerState.reason !== "directive_leader_ready"
      ? t(DISABLED_REASON_I18N_KEY[composerState.reason])
      : null;

  const { modelPicker } = vm;
  const { capabilities, models, selectedModelId, isModelReadOnly } =
    modelPicker;
  const currentModel = findAgentModelByIdOrAlias(models, selectedModelId);
  const showModelSelect =
    vm.canDirective &&
    capabilities.canShowModel &&
    capabilities.supportsModelSwitching &&
    !isModelReadOnly;
  const showReadOnlyModel =
    vm.canDirective &&
    capabilities.canShowModel &&
    (isModelReadOnly || !capabilities.supportsModelSwitching);
  const showThinkSelect = vm.canDirective && modelPicker.showThinkSelect;
  const modelLabel =
    getAgentModelDisplayLabel(currentModel, selectedModelId) ||
    capabilities.modelTypeLabel;
  const modelTitle = getAgentModelIdTooltip(currentModel, selectedModelId);
  const modelPlaceholder =
    modelPicker.modelsError ??
    (modelPicker.isLoadingModels
      ? messages.settings.loading
      : messages.settings.none);
  const effortValue = modelPicker.selectedEffort ?? "";
  const effortLabel = (value: string): string =>
    EFFORT_KEY[value] ? t(EFFORT_KEY[value]) : value;

  const errors: UnifiedComposerErrorItem[] = vm.submitError
    ? [{ id: "collab-steer-error", text: vm.submitError, role: "alert" }]
    : [];

  const directiveNoticeSlot =
    !vm.isInputReadOnly &&
    vm.isSteerDisabled &&
    readOnlyReason &&
    !vm.parsedDirective ? (
      <p className="agents-composer__notice" role="status">
        {readOnlyReason}
      </p>
    ) : null;

  const activeMention = vm.activeMention;
  const headerSlot =
    activeMention || directiveNoticeSlot ? (
      <>
        {activeMention ? (
          <TeamCollabMentionMenu
            members={vm.filteredMembers}
            highlightedIndex={vm.safeHighlightIndex}
            onHighlightIndex={vm.setHighlightIndex}
            onSelectMember={(member) =>
              vm.insertMemberMention(member, activeMention)
            }
          />
        ) : null}
        {directiveNoticeSlot}
      </>
    ) : undefined;

  return (
    <div className="tf-composer">
      <UnifiedComposerShell
        attachments={vm.attachments}
        headerSlot={headerSlot}
        controls={
          <div className="agents-composer__controls">
            <div className="agents-composer__tools">
              <button
                aria-label={messages.agentsFeature.addAttachment}
                className="agents-composer__attach"
                disabled={!vm.canAttach}
                type="button"
                onClick={() => void vm.handleAddAttachment()}
              >
                <Plus aria-hidden="true" size={16} strokeWidth={2} />
              </button>
              <div className="agents-composer__selects">
                {showModelSelect ? (
                  <AgentModelPicker
                    id="team-collab-composer-model"
                    ariaLabel={messages.agentsFeature.selectModel}
                    mode="session"
                    agents={modelPicker.pickerAgents}
                    selectedAgentId={modelPicker.currentAgentId}
                    selectedModelId={selectedModelId}
                    models={models}
                    onSelect={(_agentId, modelId) => {
                      if (modelId !== "") {
                        modelPicker.selectModel(modelId);
                      }
                    }}
                    onRefresh={() => void modelPicker.refreshModels()}
                    disabled={vm.isInputReadOnly}
                    isLoading={modelPicker.isLoadingModels}
                    errorMessage={modelPicker.modelsError}
                    placeholder={modelLabel || modelPlaceholder}
                  />
                ) : null}
                {showReadOnlyModel && modelLabel ? (
                  <span
                    className="agents-composer__model-label"
                    aria-label={messages.agentsFeature.currentModelType}
                    title={modelTitle}
                  >
                    {modelLabel}
                  </span>
                ) : null}
                {showThinkSelect ? (
                  <Select
                    value={effortValue}
                    onValueChange={(value) => {
                      if (typeof value === "string" && value !== "") {
                        modelPicker.selectEffort(value);
                      }
                    }}
                    disabled={vm.isInputReadOnly}
                  >
                    <SelectTrigger
                      id="team-collab-composer-effort"
                      aria-label={messages.agentsFeature.thinkMode}
                      className="agents-composer__select"
                      size="sm"
                    >
                      <span
                        data-slot="select-value"
                        className="agents-composer__effort-value"
                      >
                        <EffortSignalIcon level={effortValue} />
                        <span>{effortLabel(effortValue)}</span>
                      </span>
                    </SelectTrigger>
                    <SelectContent
                      align="start"
                      className="agents-composer__menu agents-composer__effort-menu"
                    >
                      {modelPicker.thinkOptions.map((option) => {
                        const meta = getEffortLevelMeta(option);
                        const desc = t(meta.descriptionI18nKey);
                        return (
                          <SelectItem key={option} value={option} title={desc}>
                            <span className="agents-composer__effort-item">
                              <EffortSignalIcon level={option} />
                              <span className="agents-composer__effort-label">
                                {effortLabel(option)}
                              </span>
                            </span>
                            <span
                              className="agents-composer__effort-desc"
                              aria-hidden="true"
                            >
                              {desc}
                            </span>
                          </SelectItem>
                        );
                      })}
                    </SelectContent>
                  </Select>
                ) : null}
              </div>
            </div>
            <div className="agents-composer__actions">
              {cancelSessionId !== null ? (
                <button
                  aria-label={messages.agentsFeature.cancelCurrentTurn}
                  className="agents-composer__cancel"
                  disabled={vm.isCancelling}
                  type="button"
                  onClick={() => void vm.handleCancel(cancelSessionId)}
                >
                  {vm.isCancelling ? (
                    <LoaderCircle
                      aria-hidden="true"
                      className="agents-message__spinner"
                      size={12}
                      strokeWidth={2}
                    />
                  ) : (
                    <Square
                      aria-hidden="true"
                      fill="currentColor"
                      size={12}
                      strokeWidth={2}
                    />
                  )}
                </button>
              ) : null}
              <button
                aria-label={messages.agentsFeature.sendMessage}
                className="agents-composer__send"
                disabled={!vm.canSend}
                type="button"
                onClick={() => void vm.handleSubmit()}
              >
                <ArrowUp aria-hidden="true" size={13} strokeWidth={2} />
              </button>
            </div>
          </div>
        }
        errors={errors}
        isReadOnly={vm.isInputReadOnly}
        placeholder={placeholder}
        readOnlyReason={vm.isInputReadOnly ? readOnlyReason : null}
        steerTargetName={null}
        text={vm.text}
        textareaRef={textareaRef}
        triggerMenuProps={CLOSED_TRIGGER_MENU_PROPS}
        onCompositionEnd={vm.handleCompositionEnd}
        onCompositionStart={vm.handleCompositionStart}
        onRemoveAttachment={vm.handleRemoveAttachment}
        onSyncCursor={vm.syncCursor}
        onTextareaChange={vm.handleTextareaChange}
        onTextareaKeyDown={vm.handleKeyDown}
      />
    </div>
  );
}
