import { ArrowUp, LoaderCircle, Plus, Square } from "lucide-react";
import { useRef, type ReactElement } from "react";

import type { DispatchWorkflowDirectiveResponse } from "../../../../shared/commands/workflow-directive-commands";
import type { WorkflowRunEventRecord } from "../../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import type { ComposerTriggerMenuProps } from "../../composer/composer-trigger-menu";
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
  onPendingSteerAdd?: (input: AddPendingSteerInput) => void;
  onPendingSteerConfirm?: (
    event: WorkflowRunEventRecord,
    matchedClientId?: string,
  ) => void;
  onPendingSteerFail?: (clientId: string, errorMessage: string) => void;
  onDirectiveDispatched?: (response: DispatchWorkflowDirectiveResponse) => void;
  onNoticeError?: (message: string) => void;
}

const DISABLED_REASON_I18N_KEY: Record<
  Exclude<TeamCollabComposerReason, "steer_ready" | "interactive_ready">,
  string
> = {
  tui_mode: "agentsFeature.workflowRun.composerReasonTuiMode",
  provider_unsupported:
    "agentsFeature.workflowRun.composerReasonProviderUnsupported",
  run_not_running: "agentsFeature.workflowRun.composerReasonRunNotRunning",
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
    composerState.reason !== "interactive_ready"
      ? t(DISABLED_REASON_I18N_KEY[composerState.reason])
      : null;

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
        showSavedAttachmentHint={false}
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
