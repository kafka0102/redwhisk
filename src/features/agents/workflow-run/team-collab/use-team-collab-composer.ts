import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  type CompositionEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";

import { getCommandErrorMessage } from "../../../../shared/commands/command-error";
import type { AgentMessageAttachment } from "../../../../shared/commands/standalone-agent-session-commands";
import {
  dispatchWorkflowDirective,
  type DispatchWorkflowDirectiveResponse,
} from "../../../../shared/commands/workflow-directive-commands";
import {
  steerWorkflowRunNode,
  type WorkflowRunEventRecord,
} from "../../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import { cancelAgentTurn } from "../../agent-session-commands";
import type { ComposerEffort } from "../../composer/composer-types";
import {
  detectActiveMentionQuery,
  parseDirectiveMention,
  type ActiveMentionQuery,
} from "./team-collab-steps-and-composer";
import type {
  TeamCollabComposerState,
  TeamCollabDirectiveMember,
} from "./team-collab-types";
import { useTeamCollabAttachments } from "./use-team-collab-attachments";
import type { AddPendingSteerInput } from "./use-team-collab-events";
import { useTeamCollabModelPicker } from "./use-team-collab-model-picker";

const EMPTY_MEMBERS: readonly TeamCollabDirectiveMember[] = [];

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
  mentionQuery: ActiveMentionQuery | null;
  highlightedIndex: number;
}

const INITIAL_COMPOSER_STATE: ComposerLocalState = {
  text: "",
  isSubmitting: false,
  isCancelling: false,
  submitError: null,
  mentionQuery: null,
  highlightedIndex: 0,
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

export interface UseTeamCollabComposerOptions {
  projectId: number;
  runId: number;
  composerState: TeamCollabComposerState;
  activeSlotAttempt: number;
  activeSessionEffort?: ComposerEffort;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onPendingSteerAdd?: (input: AddPendingSteerInput) => void;
  onPendingSteerConfirm?: (
    event: WorkflowRunEventRecord,
    matchedClientId?: string,
  ) => void;
  onPendingSteerFail?: (clientId: string, errorMessage: string) => void;
  onDirectiveDispatched?: (response: DispatchWorkflowDirectiveResponse) => void;
  onNoticeError?: (message: string) => void;
}

/**
 * 管理小队协作 Composer 的输入草稿、`@成员` 补全与 `steerWorkflowRunNode` / `dispatchWorkflowDirective` 分流提交。
 */
export function useTeamCollabComposer({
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
}: UseTeamCollabComposerOptions) {
  const { t } = useI18n();
  const [state, dispatch] = useReducer(
    composerLocalReducer,
    INITIAL_COMPOSER_STATE,
  );
  const isComposingRef = useRef(false);
  const clientSeqRef = useRef(0);
  const epochRef = useRef(0);
  const pendingCaretRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    const caret = pendingCaretRef.current;
    if (caret == null) return;
    pendingCaretRef.current = null;
    const el = textareaRef.current;
    if (el) {
      el.focus();
      el.setSelectionRange?.(caret, caret);
    }
  }, [state.text, textareaRef]);

  useEffect(() => {
    const nextEpoch = epochRef.current + 1;
    epochRef.current = nextEpoch;
    isComposingRef.current = false;
    dispatch({ type: "reset" });
    return () => {
      epochRef.current = nextEpoch + 1;
    };
  }, [projectId, runId]);

  const directiveMembers = composerState.directiveMembers ?? EMPTY_MEMBERS;
  const canDirective =
    composerState.canSendDirective === true && directiveMembers.length > 0;
  const leaderMember = composerState.leaderMember ?? null;
  const routeAllToLeader =
    canDirective &&
    composerState.routeAllToLeader === true &&
    leaderMember !== null;
  const isLeaderMode =
    composerState.mode === "directive_leader" && routeAllToLeader;
  const isSteerMode = composerState.mode === "steer";
  const isSteerDisabled = composerState.disabled;
  const isInputReadOnly = isSteerDisabled && !canDirective;
  const targetName = composerState.targetMemberName ?? "";
  const leaderName = leaderMember?.name ?? targetName;
  const modelPicker = useTeamCollabModelPicker({
    projectId,
    runId,
    pickerMember: canDirective ? (composerState.pickerMember ?? null) : null,
    activeSessionEffort,
  });
  const {
    attachments,
    canAttach,
    handleAddAttachment,
    handleRemoveAttachment,
    clearAttachments,
  } = useTeamCollabAttachments({
    projectId,
    runId,
    targetSessionId: composerState.targetSessionId,
    isSteerDisabled: isSteerDisabled || isLeaderMode,
  });

  const parsedDirective = useMemo(
    () =>
      canDirective ? parseDirectiveMention(state.text, directiveMembers) : null,
    [canDirective, directiveMembers, state.text],
  );

  const filteredMembers = useMemo(() => {
    if (!canDirective || !state.mentionQuery) return EMPTY_MEMBERS;
    const q = state.mentionQuery.query.trim().toLowerCase();
    if (!q) return directiveMembers;
    return directiveMembers.filter(
      (m) =>
        m.name.toLowerCase().includes(q) || m.abbr.toLowerCase().includes(q),
    );
  }, [canDirective, directiveMembers, state.mentionQuery]);

  const activeMention = canDirective ? state.mentionQuery : null;
  const safeHighlightIndex =
    filteredMembers.length > 0
      ? Math.min(state.highlightedIndex, filteredMembers.length - 1)
      : 0;

  const trimmedText = state.text.trim();
  const canSend =
    !isInputReadOnly &&
    !state.isSubmitting &&
    ((isLeaderMode && trimmedText.length > 0) ||
      (canDirective && parsedDirective !== null) ||
      (!isSteerDisabled && !isLeaderMode && trimmedText.length > 0));

  const insertMemberMention = (
    member: TeamCollabDirectiveMember,
    mq: ActiveMentionQuery,
  ): void => {
    const before = state.text.slice(0, mq.startIndex);
    const after = state.text.slice(mq.endIndex);
    const insertion = `@${member.name} `;
    const nextText = `${before}${insertion}${after}`;
    pendingCaretRef.current = before.length + insertion.length;
    dispatch({
      type: "patch",
      patch: { text: nextText, mentionQuery: null, highlightedIndex: 0 },
    });
  };

  const handleSubmit = async (): Promise<void> => {
    if (isInputReadOnly || state.isSubmitting) return;
    const requestEpoch = epochRef.current;
    const trimmed = state.text.trim();

    const directiveTarget =
      routeAllToLeader && leaderMember && (isLeaderMode || parsedDirective)
        ? trimmed.length > 0
          ? { targetMemberId: leaderMember.id, prompt: trimmed }
          : null
        : canDirective && !routeAllToLeader && parsedDirective
          ? {
              targetMemberId: parsedDirective.member.id,
              prompt: parsedDirective.prompt,
            }
          : null;

    if (directiveTarget) {
      dispatch({
        type: "patch",
        patch: {
          submitError: null,
          text: "",
          mentionQuery: null,
          isSubmitting: true,
        },
      });
      try {
        const res = await dispatchWorkflowDirective({
          runId,
          targetMemberId: directiveTarget.targetMemberId,
          prompt: directiveTarget.prompt,
          ...(modelPicker.selectedModelId
            ? { model: modelPicker.selectedModelId }
            : {}),
          ...(modelPicker.directiveEffort
            ? { effort: modelPicker.directiveEffort }
            : {}),
        });
        if (epochRef.current !== requestEpoch) return;
        onDirectiveDispatched?.(res);
      } catch (error: unknown) {
        if (epochRef.current !== requestEpoch) return;
        const message = getCommandErrorMessage(error, t);
        dispatch({ type: "patch", patch: { submitError: message } });
        onNoticeError?.(message);
      } finally {
        if (epochRef.current === requestEpoch) {
          dispatch({ type: "patch", patch: { isSubmitting: false } });
        }
      }
      return;
    }

    if (
      isSteerDisabled ||
      isLeaderMode ||
      !composerState.targetNodeId ||
      !trimmed
    ) {
      return;
    }
    if (attachments.some((attachment) => attachment.status === "saving")) {
      dispatch({
        type: "patch",
        patch: { submitError: t("agentsFeature.attachmentsUploading") },
      });
      return;
    }

    const payloadAttachments: AgentMessageAttachment[] = attachments
      .filter((attachment) => attachment.status === "saved")
      .map((attachment) => ({
        path: attachment.savedPath,
        displayName: attachment.displayName,
        kind: attachment.kind,
      }));
    const attachmentsPayload =
      payloadAttachments.length > 0 ? { attachments: payloadAttachments } : {};

    clientSeqRef.current += 1;
    const clientId = `collab-steer-${Date.now()}-${clientSeqRef.current}`;
    const nodeId = composerState.targetNodeId;
    clearAttachments();
    dispatch({
      type: "patch",
      patch: {
        submitError: null,
        text: "",
        mentionQuery: null,
        isSubmitting: true,
      },
    });
    onPendingSteerAdd?.({
      clientId,
      nodeId,
      attempt: activeSlotAttempt,
      message: trimmed,
      targetMemberName: targetName,
      ...attachmentsPayload,
    });

    try {
      const res = await steerWorkflowRunNode({
        runId,
        nodeId,
        message: trimmed,
        ...attachmentsPayload,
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
      await cancelAgentTurn({ projectId, sessionId });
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

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (isComposingRef.current || isImeKeyEvent(event)) return;
    if (activeMention && filteredMembers.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        dispatch({
          type: "patch",
          patch: {
            highlightedIndex: (safeHighlightIndex + 1) % filteredMembers.length,
          },
        });
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        dispatch({
          type: "patch",
          patch: {
            highlightedIndex:
              (safeHighlightIndex - 1 + filteredMembers.length) %
              filteredMembers.length,
          },
        });
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        insertMemberMention(filteredMembers[safeHighlightIndex], activeMention);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        dispatch({ type: "patch", patch: { mentionQuery: null } });
        return;
      }
    } else if (activeMention && event.key === "Escape") {
      event.preventDefault();
      dispatch({ type: "patch", patch: { mentionQuery: null } });
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void handleSubmit();
    }
  };

  return {
    text: state.text,
    attachments,
    canAttach,
    isCancelling: state.isCancelling,
    submitError: state.submitError,
    canDirective,
    isLeaderMode,
    leaderName,
    modelPicker,
    isSteerMode,
    isSteerDisabled,
    isInputReadOnly,
    targetName,
    parsedDirective,
    filteredMembers,
    activeMention,
    safeHighlightIndex,
    canSend,
    insertMemberMention,
    handleAddAttachment,
    handleRemoveAttachment,
    handleSubmit,
    handleCancel,
    handleKeyDown,
    setHighlightIndex: (idx: number) =>
      dispatch({ type: "patch", patch: { highlightedIndex: idx } }),
    handleCompositionStart: (_event: CompositionEvent<HTMLTextAreaElement>) => {
      isComposingRef.current = true;
    },
    handleCompositionEnd: (_event: CompositionEvent<HTMLTextAreaElement>) => {
      isComposingRef.current = false;
    },
    syncCursor: () => {
      if (!canDirective) return;
      const cursor = textareaRef.current?.selectionStart ?? state.text.length;
      dispatch({
        type: "patch",
        patch: {
          mentionQuery: detectActiveMentionQuery(state.text, cursor),
          highlightedIndex: 0,
        },
      });
    },
    handleTextareaChange: (
      nextValue: string,
      selectionStart: number | null,
    ) => {
      dispatch({
        type: "patch",
        patch: {
          text: nextValue,
          mentionQuery: canDirective
            ? detectActiveMentionQuery(nextValue, selectionStart)
            : null,
          highlightedIndex: 0,
        },
      });
    },
  };
}
