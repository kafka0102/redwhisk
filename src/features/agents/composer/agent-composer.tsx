// Agent composer 顶层组件：基于 UnifiedComposerShell 组合会话运行态能力、附件、控制行与排队追问。
//
// 规范遵循（agent-development-rules.md）：
// - L188：composer 是 Codex Session View 底部固定输入框
// - L213：模型前端只发 command；不可用时只展示只读模型信息
// - L214：上下文窗口用量来自 usage_updated 事件 → props.usage

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { Paperclip, X } from "lucide-react";

import { findAgentModelByIdOrAlias } from "../../../shared/agent-models/agent-model-label";
import { useI18n } from "../../../shared/i18n/i18n";
import { listVisibleEnabledAgentProfiles } from "../session-create/standalone-session-commands";
import { useAgentComposer } from "./use-agent-composer";
import { useAgentModels } from "./use-agent-models";
import {
  buildSessionPickerAgents,
  type AgentModelPickerAgentOption,
} from "./agent-model-picker-types";
import { ComposerControls } from "./composer-controls";
import type { AgentComposerProps } from "./composer-types";
import {
  UnifiedComposerShell,
  type UnifiedComposerErrorItem,
} from "./unified-composer-shell";
import { resolveModelEffortSupport } from "./effort-level-meta";
import { useComposerTriggerMenu } from "./use-composer-trigger-menu";

const DEFAULT_THINK_OPTIONS = ["low", "medium", "high", "xhigh"] as const;

export const AgentComposer = memo(function AgentComposer({
  projectId,
  sessionId,
  turnStatus,
  canSteerRunningTurn = false,
  usage,
  currentModelId,
  currentEffort,
  isReadOnly = false,
  readOnlyReason,
  onBeforeSend,
  onBeforeSelectModel,
  onBeforeSetEffort,
  onMessageSent,
  agentProfileId,
  agentProfileName,
  agentType,
  agentProfiles,
  onRefreshModels,
  allowCustomModelInput = true,
  workspacePath = null,
  steerTargetName = null,
  onCustomSubmit,
}: AgentComposerProps) {
  const { messages, t } = useI18n();
  const {
    models,
    selectedModelId,
    isLoading: isLoadingModels,
    error: modelsError,
    isReadOnly: isModelReadOnly,
    capabilities,
    selectModel,
    refreshModels,
  } = useAgentModels({
    projectId,
    sessionId,
    agentProfileId,
    currentModelId,
    // 始终拉取：capabilities 与 models 同由 list_agent_models 返回；
    // 实际控件显隐由 capabilities 决定，切换权由 isReadOnly 决定。
    enabled: true,
    onBeforeSelectModel,
  });

  const [loadedProfilesState, setLoadedProfilesState] = useState<{
    projectId: number;
    profiles: readonly AgentModelPickerAgentOption[];
  } | null>(null);
  const mountedRef = useRef(true);
  const loadingProjectIdRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadedProfiles =
    loadedProfilesState?.projectId === projectId
      ? loadedProfilesState.profiles
      : null;

  const handleModelPickerOpenChange = useCallback(
    (open: boolean) => {
      if (!open || agentProfiles !== undefined) {
        return;
      }
      if (
        loadedProfiles !== null ||
        loadingProjectIdRef.current === projectId
      ) {
        return;
      }
      loadingProjectIdRef.current = projectId;
      void listVisibleEnabledAgentProfiles(projectId)
        .then((profiles) => {
          if (
            !mountedRef.current ||
            loadingProjectIdRef.current !== projectId
          ) {
            return;
          }
          loadingProjectIdRef.current = null;
          setLoadedProfilesState({ projectId, profiles });
        })
        .catch(() => {
          // 静默回退为仅展示当前 Agent 单项，不阻塞模型切换。
          if (
            !mountedRef.current ||
            loadingProjectIdRef.current !== projectId
          ) {
            return;
          }
          loadingProjectIdRef.current = null;
        });
    },
    [agentProfiles, loadedProfiles, projectId],
  );

  const effectiveProfiles = agentProfiles ?? loadedProfiles ?? undefined;

  const { agents: pickerAgents, currentAgentId } = useMemo(
    () =>
      buildSessionPickerAgents({
        agentProfiles: effectiveProfiles,
        agentProfileId,
        agentProfileName,
        agentType,
        fallbackLabel: capabilities.modelTypeLabel,
      }),
    [
      agentProfileId,
      agentProfileName,
      agentType,
      capabilities.modelTypeLabel,
      effectiveProfiles,
    ],
  );

  const {
    text,
    setText,
    attachments,
    effort,
    submitError,
    cancelToastMessage,
    isSending,
    isSubmitting,
    isCancelling,
    handleSubmit,
    handleCancel,
    handleAddAttachment,
    handleRemoveAttachment,
    handleSetEffort,
    queuedFollowUp,
    handleCancelQueuedFollowUp,
  } = useAgentComposer({
    projectId,
    sessionId,
    turnStatus,
    canSteerRunningTurn,
    currentEffort,
    isReadOnly,
    onBeforeSend,
    onBeforeSetEffort,
    onMessageSent,
    onCustomSubmit,
  });

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const triggerMenu = useComposerTriggerMenu({
    textareaRef,
    value: text,
    onChangeValue: setText,
    disabled: isReadOnly,
    agentType,
    projectId,
    sessionId,
    agentProfileId,
    workspacePath,
  });

  // Think 选项经共享能力判定解析：supportsReasoningEffort=false 时置空，Codex 空列表保留回退。
  const currentModel = useMemo(
    () => findAgentModelByIdOrAlias(models, selectedModelId),
    [models, selectedModelId],
  );
  const { thinkOptions } = useMemo(
    () =>
      resolveModelEffortSupport(
        currentModel,
        capabilities.supportsReasoningEffort,
        DEFAULT_THINK_OPTIONS,
      ),
    [capabilities.supportsReasoningEffort, currentModel],
  );

  const hasSavedAttachment = attachments.some(
    (attachment) => attachment.status === "saved",
  );
  const canSend = !isReadOnly && (text.trim() !== "" || hasSavedAttachment);
  const queuedAttachmentTitles = queuedFollowUp
    ? queuedFollowUp.attachments
        .map((attachment) => attachment.displayName)
        .join(", ")
    : "";

  const errors: UnifiedComposerErrorItem[] = [];
  if (submitError) {
    errors.push({ id: "submit-error", text: submitError, role: "status" });
  }
  if (modelsError) {
    errors.push({
      id: "models-error",
      text: messages.agentsFeature.modelLoadFailed(modelsError),
      role: "status",
    });
  }

  function handleTextareaKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (triggerMenu.handleTextareaKeyDown(event)) {
      return;
    }
    // IME 合成 / 选词确认：交由输入法处理，不触发提交。
    // 仅查 isComposing 不够——部分 WebKit（含 Tauri WKWebView）在确认候选时
    // isComposing=false，但 keyCode 仍为 229（或 key 为 Process / Unidentified）。
    if (triggerMenu.isImeEvent(event.nativeEvent)) {
      return;
    }
    // Enter 提交；Shift+Enter 保持换行。
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void handleSubmit();
    }
  }

  return (
    <UnifiedComposerShell
      steerTargetName={steerTargetName}
      triggerMenuProps={triggerMenu.menuProps}
      headerSlot={
        queuedFollowUp ? (
          <div className="agents-composer__queued" role="status">
            <span className="agents-composer__chip agents-composer__chip--queued">
              <span className="agents-composer__chip-label">
                {t("agentsFeature.queuedFollowUp")}
              </span>
              {queuedFollowUp.message ? (
                <span className="agents-composer__chip-name">
                  {queuedFollowUp.message}
                </span>
              ) : null}
              {queuedFollowUp.attachments.length > 0 ? (
                <span
                  className="agents-composer__chip-attachments"
                  title={queuedAttachmentTitles}
                >
                  <Paperclip aria-hidden="true" size={12} strokeWidth={2} />
                  <span>
                    {t("agentsFeature.queuedFollowUpAttachmentCount", {
                      count: queuedFollowUp.attachments.length,
                    })}
                  </span>
                </span>
              ) : null}
              <button
                type="button"
                className="agents-composer__chip-remove"
                aria-label={t("agentsFeature.cancelQueuedFollowUp")}
                onClick={handleCancelQueuedFollowUp}
              >
                <X aria-hidden="true" size={12} strokeWidth={2} />
              </button>
            </span>
          </div>
        ) : null
      }
      attachments={attachments}
      onRemoveAttachment={handleRemoveAttachment}
      textareaRef={textareaRef}
      text={text}
      placeholder={messages.agentsFeature.messagePlaceholder}
      onTextareaChange={triggerMenu.handleTextareaChange}
      onSyncCursor={triggerMenu.syncCursorFromTextarea}
      onCompositionStart={triggerMenu.handleCompositionStart}
      onCompositionEnd={triggerMenu.handleCompositionEnd}
      onTextareaKeyDown={handleTextareaKeyDown}
      isReadOnly={isReadOnly}
      readOnlyReason={readOnlyReason}
      errors={errors}
      toastMessage={cancelToastMessage}
      controls={
        <ComposerControls
          capabilities={capabilities}
          pickerAgents={pickerAgents}
          currentAgentId={currentAgentId}
          models={models}
          selectedModelId={selectedModelId}
          isLoadingModels={isLoadingModels}
          modelsError={modelsError}
          isModelReadOnly={isModelReadOnly}
          allowCustomModelInput={allowCustomModelInput}
          onSelectModel={(modelId) => {
            void selectModel(modelId);
          }}
          onRefreshModels={() => {
            if (onRefreshModels) {
              void onRefreshModels();
              return;
            }
            void refreshModels();
          }}
          onModelPickerOpenChange={handleModelPickerOpenChange}
          effort={effort}
          thinkOptions={thinkOptions}
          onSelectEffort={(nextEffort) => {
            void handleSetEffort(nextEffort);
          }}
          isSending={isSending}
          isSubmitting={isSubmitting}
          isCancelling={isCancelling}
          canSend={canSend}
          isReadOnly={isReadOnly}
          onSubmit={() => {
            void handleSubmit();
          }}
          onCancel={() => {
            void handleCancel();
          }}
          onAddAttachment={() => {
            void handleAddAttachment();
          }}
          usage={usage}
        />
      }
    />
  );
});
