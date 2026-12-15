import { ArrowUp, LoaderCircle, Square } from "lucide-react";
import {
  useEffect,
  useReducer,
  useRef,
  type CompositionEvent,
  type KeyboardEvent,
  type ReactElement,
} from "react";

import { getCommandErrorMessage } from "../../../../shared/commands/command-error";
import {
  steerWorkflowRunNode,
  type WorkflowRunEventRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import { cancelAgentTurn } from "../../agent-session-commands";
import type { ComposerTriggerMenuProps } from "../../composer/composer-trigger-menu";
import {
  UnifiedComposerShell,
  type UnifiedComposerErrorItem,
} from "../../composer/unified-composer-shell";
import type {
  TeamCollabComposerReason,
  TeamCollabComposerState,
} from "./team-collab-types";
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

const EMPTY_ATTACHMENTS = [] as const;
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

function isImeKeyEvent(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
  const native = event.nativeEvent;
  return (
    native.isComposing === true ||
    native.keyCode === 229 ||
    native.key === "Process" ||
    native.key === "Unidentified"
  );
}

interface ComposerLocalState {
  text: string;
  isSubmitting: boolean;
  isCancelling: boolean;
  submitError: string | null;
}

const INITIAL_COMPOSER_STATE: ComposerLocalState = {
  text: "",
  isSubmitting: false,
  isCancelling: false,
  submitError: null,
};

type ComposerLocalAction =
  | { type: "reset" }
  | { type: "patch"; patch: Partial<ComposerLocalState> };

function composerLocalReducer(
  state: ComposerLocalState,
  action: ComposerLocalAction,
): ComposerLocalState {
  if (action.type === "reset") {
    return INITIAL_COMPOSER_STATE;
  }
  return { ...state, ...action.patch };
}

/**
 * 小队协作流底部统一 Composer：复用 UnifiedComposerShell 实现 steer / interactive_idle / disabled 五态交互。
 */
export function TeamCollabComposer({
  projectId,
  runId,
  composerState,
  activeSlotAttempt = 1,
  onPendingSteerAdd,
  onPendingSteerConfirm,
  onPendingSteerFail,
  onNoticeError,
}: TeamCollabComposerProps): ReactElement {
  const { messages, t } = useI18n();
  const [{ text, isSubmitting, isCancelling, submitError }, dispatch] =
    useReducer(composerLocalReducer, INITIAL_COMPOSER_STATE);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const isComposingRef = useRef(false);
  const clientSeqRef = useRef(0);
  const epochRef = useRef(0);

  useEffect(() => {
    const nextEpoch = epochRef.current + 1;
    epochRef.current = nextEpoch;
    isComposingRef.current = false;
    dispatch({ type: "reset" });
    return () => {
      epochRef.current = nextEpoch + 1;
    };
  }, [projectId, runId]);

  const isSteerMode = composerState.mode === "steer";
  const isDisabled = composerState.disabled;
  const targetName = composerState.targetMemberName ?? "";
  const canSend = !isDisabled && !isSubmitting && text.trim().length > 0;
  const cancelSessionId =
    isSteerMode &&
    composerState.targetSessionId != null &&
    composerState.targetSessionId > 0
      ? composerState.targetSessionId
      : null;

  const placeholder = isDisabled
    ? t("agentsFeature.workflowRun.composerDisabledPlaceholder")
    : isSteerMode
      ? t("agentsFeature.workflowRun.composerSteerPlaceholder", {
          target: targetName,
        })
      : t("agentsFeature.workflowRun.composerInteractivePlaceholder", {
          target: targetName,
        });

  const readOnlyReason =
    composerState.reason !== "steer_ready" &&
    composerState.reason !== "interactive_ready"
      ? t(DISABLED_REASON_I18N_KEY[composerState.reason])
      : null;

  const errors: UnifiedComposerErrorItem[] = submitError
    ? [{ id: "collab-steer-error", text: submitError, role: "alert" }]
    : [];

  const handleSubmit = async (): Promise<void> => {
    const trimmed = text.trim();
    if (isDisabled || isSubmitting || !composerState.targetNodeId || !trimmed) {
      return;
    }
    const requestEpoch = epochRef.current;
    clientSeqRef.current += 1;
    const clientId = `collab-steer-${Date.now()}-${clientSeqRef.current}`;
    const nodeId = composerState.targetNodeId;
    dispatch({
      type: "patch",
      patch: { submitError: null, text: "", isSubmitting: true },
    });
    onPendingSteerAdd?.({
      clientId,
      nodeId,
      attempt: activeSlotAttempt,
      message: trimmed,
      targetMemberName: targetName,
    });

    try {
      const res = await steerWorkflowRunNode({
        runId,
        nodeId,
        message: trimmed,
      });
      if (epochRef.current !== requestEpoch) return;
      onPendingSteerConfirm?.(res.event, clientId);
    } catch (error: unknown) {
      if (epochRef.current !== requestEpoch) return;
      const message = getCommandErrorMessage(error, t);
      onPendingSteerFail?.(clientId, message);
      dispatch({ type: "patch", patch: { submitError: message } });
    } finally {
      if (epochRef.current === requestEpoch) {
        dispatch({ type: "patch", patch: { isSubmitting: false } });
      }
    }
  };

  const handleCancel = async (sessionId: number): Promise<void> => {
    const requestEpoch = epochRef.current;
    dispatch({ type: "patch", patch: { isCancelling: true } });
    try {
      await cancelAgentTurn({
        projectId,
        sessionId,
      });
    } catch (error: unknown) {
      if (epochRef.current !== requestEpoch) return;
      const message = getCommandErrorMessage(error, t);
      dispatch({ type: "patch", patch: { submitError: message } });
      onNoticeError?.(message);
    } finally {
      if (epochRef.current === requestEpoch) {
        dispatch({ type: "patch", patch: { isCancelling: false } });
      }
    }
  };

  const handleCompositionStart = (
    _event: CompositionEvent<HTMLTextAreaElement>,
  ): void => {
    isComposingRef.current = true;
  };

  const handleCompositionEnd = (
    _event: CompositionEvent<HTMLTextAreaElement>,
  ): void => {
    isComposingRef.current = false;
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (isComposingRef.current || isImeKeyEvent(event)) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void handleSubmit();
    }
  };

  return (
    <div className="tf-composer">
      <UnifiedComposerShell
        attachments={[...EMPTY_ATTACHMENTS]}
        controls={
          <div className="agents-composer__controls">
            <div className="agents-composer__tools" />
            <div className="agents-composer__actions">
              {cancelSessionId !== null ? (
                <button
                  aria-label={messages.agentsFeature.cancelCurrentTurn}
                  className="agents-composer__cancel"
                  disabled={isCancelling}
                  type="button"
                  onClick={() => void handleCancel(cancelSessionId)}
                >
                  {isCancelling ? (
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
                disabled={!canSend}
                type="button"
                onClick={() => void handleSubmit()}
              >
                <ArrowUp aria-hidden="true" size={13} strokeWidth={2} />
              </button>
            </div>
          </div>
        }
        errors={errors}
        isReadOnly={isDisabled}
        placeholder={placeholder}
        readOnlyReason={readOnlyReason}
        steerTargetName={isSteerMode ? targetName : null}
        text={text}
        textareaRef={textareaRef}
        triggerMenuProps={CLOSED_TRIGGER_MENU_PROPS}
        onCompositionEnd={handleCompositionEnd}
        onCompositionStart={handleCompositionStart}
        onRemoveAttachment={NOOP}
        onSyncCursor={NOOP}
        onTextareaChange={(nextValue) =>
          dispatch({ type: "patch", patch: { text: nextValue } })
        }
        onTextareaKeyDown={handleKeyDown}
      />
    </div>
  );
}
