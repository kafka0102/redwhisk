// Agent composer 顶层组件：组合 textarea + 附件行 + 控制行。
//
// 布局：底部固定输入栏，flex column。textarea 在上，附件行居中（有附件时），
// 控制行在下。
//
// 规范遵循（agent-development-rules.md）：
// - L188：composer 是 Codex Session View 底部固定输入框
// - L213：模型前端只发 command；不可用时只展示只读模型信息
// - L214：上下文窗口用量来自 usage_updated 事件 → props.usage

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";

import { Textarea } from "@/components/ui";
import { useI18n } from "../../../shared/i18n/i18n";
import { listVisibleEnabledAgentProfiles } from "../session-create/standalone-session-commands";
import { useAgentComposer } from "./use-agent-composer";
import { useAgentModels } from "./use-agent-models";
import {
  buildSessionPickerAgents,
  type AgentModelPickerAgentOption,
} from "./agent-model-picker-types";
import { ComposerAttachments } from "./composer-attachments";
import { ComposerControls } from "./composer-controls";
import { ComposerTriggerMenu } from "./composer-trigger-menu";
import type { AgentComposerProps } from "./composer-types";
import { useComposerTriggerMenu } from "./use-composer-trigger-menu";

/** textarea 最大高度（px），超过后内部滚动而非无限撑高。 */
const TEXTAREA_MAX_HEIGHT_PX = 160;

export function AgentComposer({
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

  // Think 选项取当前模型的 supportedReasoningEfforts，空则回退常见取值。
  const thinkOptions = useMemo(() => {
    const currentModel = models.find(
      (model) => model.modelId === selectedModelId,
    );
    const supported = currentModel?.supportedReasoningEfforts ?? [];
    if (supported.length > 0) {
      return supported;
    }
    return ["low", "medium", "high", "xhigh"];
  }, [models, selectedModelId]);

  const canSend = text.trim() !== "" && !isReadOnly;

  return (
    <form
      className="agents-composer"
      aria-label={messages.agentsFeature.messageInputForm}
      onSubmit={(event) => {
        // 防御：拦截表单默认提交，提交统一走 handleSubmit
        // （发送按钮或 textarea 快捷键，见 onKeyDown）。
        event.preventDefault();
      }}
    >
      <ComposerTriggerMenu {...triggerMenu.menuProps} />
      {queuedFollowUp ? (
        <div className="agents-composer__queued" role="status">
          <span className="agents-composer__chip agents-composer__chip--queued">
            <span className="agents-composer__chip-label">
              {t("agentsFeature.queuedFollowUp")}
            </span>
            <span className="agents-composer__chip-name">
              {queuedFollowUp.message}
            </span>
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
      ) : null}
      <ComposerAttachments
        attachments={attachments}
        onRemove={handleRemoveAttachment}
      />
      <Textarea
        ref={textareaRef}
        className="agents-composer__textarea"
        aria-label={messages.agentsFeature.messageInput}
        placeholder={messages.agentsFeature.messagePlaceholder}
        value={text}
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
        onKeyDown={(event) => {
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
        }}
        disabled={isReadOnly}
        rows={3}
        style={{ maxHeight: TEXTAREA_MAX_HEIGHT_PX }}
      />
      {isReadOnly && readOnlyReason ? (
        <p className="agents-composer__notice" role="status">
          {readOnlyReason}
        </p>
      ) : null}
      {submitError ? (
        <p className="agents-composer__error" role="status">
          {submitError}
        </p>
      ) : null}
      {modelsError ? (
        <p className="agents-composer__error" role="status">
          {messages.agentsFeature.modelLoadFailed(modelsError)}
        </p>
      ) : null}
      {cancelToastMessage ? (
        <div
          className="agents-composer__toast"
          role="status"
          aria-live="polite"
        >
          {cancelToastMessage}
        </div>
      ) : null}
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
    </form>
  );
}
