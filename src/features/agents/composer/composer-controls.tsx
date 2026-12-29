// composer 控制行（纯展示）：附件图标 + 双栏 Agent/模型选择器或只读模型信息 + Think 菜单 + 发送/终止按钮 + 用量。

import { ArrowUp, LoaderCircle, Plus, Square } from "lucide-react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui";
import {
  findAgentModelByIdOrAlias,
  getAgentModelDisplayLabel,
  getAgentModelIdTooltip,
} from "../../../shared/agent-models/agent-model-label";
import { useI18n } from "../../../shared/i18n/i18n";
import type { AgentUiCapabilities } from "../agent-stream-types";
import { ComposerContextMeter } from "./composer-context-meter";
import type { AgentUsage, AgentModel } from "../agent-stream-types";
import { AgentModelPicker } from "./agent-model-picker";
import type { AgentModelPickerAgentOption } from "./agent-model-picker-types";
import type { ComposerEffort } from "./composer-types";
import { EffortSignalIcon } from "./effort-level-icon";
import {
  getEffortLevelMeta,
  resolveModelEffortSupport,
} from "./effort-level-meta";

interface ComposerControlsProps {
  capabilities: AgentUiCapabilities;
  pickerAgents: readonly AgentModelPickerAgentOption[];
  currentAgentId: number;
  models: AgentModel[];
  selectedModelId: string | null;
  isLoadingModels: boolean;
  modelsError: string | null;
  isModelReadOnly: boolean;
  allowCustomModelInput?: boolean;
  onSelectModel: (modelId: string) => void;
  onRefreshModels?: () => void;
  onModelPickerOpenChange?: (open: boolean) => void;
  effort: ComposerEffort;
  thinkOptions: readonly string[];
  onSelectEffort: (effort: ComposerEffort) => void;
  isSending: boolean;
  isSubmitting: boolean;
  /** 取消请求进行中：按钮禁用 + spinner，防止重复点击并给用户反馈。 */
  isCancelling: boolean;
  canSend: boolean;
  isReadOnly: boolean;
  onAddAttachment: () => void;
  onSubmit: () => void;
  onCancel: () => void;
  usage: AgentUsage | null;
}

const EFFORT_KEY: Record<string, string> = {
  low: "agentsFeature.effortLow",
  medium: "agentsFeature.effortMedium",
  high: "agentsFeature.effortHigh",
  xhigh: "agentsFeature.effortXhigh",
  max: "agentsFeature.effortMax",
  ultra: "agentsFeature.effortUltra",
};

export function ComposerControls({
  capabilities,
  pickerAgents,
  currentAgentId,
  models,
  selectedModelId,
  isLoadingModels,
  modelsError,
  isModelReadOnly,
  allowCustomModelInput = true,
  onSelectModel,
  onRefreshModels,
  onModelPickerOpenChange,
  effort,
  thinkOptions,
  onSelectEffort,
  isSending,
  isSubmitting,
  isCancelling,
  canSend,
  isReadOnly,
  onAddAttachment,
  onSubmit,
  onCancel,
  usage,
}: ComposerControlsProps) {
  const { messages, t } = useI18n();
  const effortLabel = (value: string): string =>
    EFFORT_KEY[value] ? t(EFFORT_KEY[value]) : value;
  const currentModel = findAgentModelByIdOrAlias(models, selectedModelId);
  const modelEffortSupport = resolveModelEffortSupport(
    currentModel,
    capabilities.supportsReasoningEffort,
    thinkOptions,
  );
  const effortValue = effort ?? modelEffortSupport.defaultEffort ?? "";
  // canShowModel 控制是否展示模型区域；isModelReadOnly（后端按第三方接口判定）
  // 与 supportsModelSwitching 决定是只读标签还是可切换双栏下拉。
  const showModelSelect =
    capabilities.canShowModel &&
    capabilities.supportsModelSwitching &&
    !isModelReadOnly;
  const showReadOnlyModel =
    capabilities.canShowModel &&
    (isModelReadOnly || !capabilities.supportsModelSwitching);
  const showThinkSelect = modelEffortSupport.showThinkSelect && !isReadOnly;
  // 遵循 ADR-0076：优先展示 displayName，其次 wireModel，再其次 modelId。
  const modelLabel =
    getAgentModelDisplayLabel(currentModel, selectedModelId) ||
    fallbackModelLabel(capabilities);
  const modelTooltip = getAgentModelIdTooltip(currentModel, selectedModelId);
  const modelPlaceholder =
    modelsError ??
    (isLoadingModels ? messages.settings.loading : messages.settings.none);

  return (
    <div className="agents-composer__controls">
      <div className="agents-composer__tools">
        <button
          type="button"
          className="agents-composer__attach"
          aria-label={messages.agentsFeature.addAttachment}
          disabled={isReadOnly}
          onClick={onAddAttachment}
        >
          <Plus aria-hidden="true" size={16} strokeWidth={2} />
        </button>

        <div className="agents-composer__selects">
          {showModelSelect ? (
            <AgentModelPicker
              id="agent-composer-model"
              ariaLabel={messages.agentsFeature.selectModel}
              mode="session"
              agents={pickerAgents}
              selectedAgentId={currentAgentId}
              selectedModelId={selectedModelId}
              models={models}
              onSelect={(_agentId, modelId) => {
                if (modelId !== "") {
                  onSelectModel(modelId);
                }
              }}
              onRefresh={onRefreshModels ? () => onRefreshModels() : undefined}
              onOpenChange={onModelPickerOpenChange}
              allowCustomInput={allowCustomModelInput}
              disabled={isReadOnly}
              isLoading={isLoadingModels}
              errorMessage={modelsError}
              placeholder={modelLabel ?? modelPlaceholder}
            />
          ) : null}

          {showReadOnlyModel && modelLabel ? (
            <span
              className="agents-composer__model-label"
              aria-label={messages.agentsFeature.currentModelType}
              title={modelTooltip}
            >
              {modelLabel}
            </span>
          ) : null}

          {showThinkSelect && (
            <Select
              value={effortValue}
              onValueChange={(value) => {
                if (typeof value === "string" && value !== "") {
                  onSelectEffort(value as ComposerEffort);
                }
              }}
              disabled={isReadOnly}
            >
              <SelectTrigger
                id="agent-composer-effort"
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
                {thinkOptions.map((option) => {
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
          )}
        </div>
      </div>

      <div className="agents-composer__actions">
        <ComposerContextMeter usage={usage} />
        {isSending ? (
          <button
            type="button"
            className="agents-composer__cancel"
            aria-label={messages.agentsFeature.cancelCurrentTurn}
            disabled={isCancelling}
            onClick={onCancel}
          >
            {isCancelling ? (
              <LoaderCircle
                aria-hidden="true"
                size={12}
                strokeWidth={2}
                className="agents-message__spinner"
              />
            ) : (
              <Square
                aria-hidden="true"
                size={12}
                strokeWidth={2}
                fill="currentColor"
              />
            )}
          </button>
        ) : null}
        {!isSending || canSend ? (
          <button
            type="button"
            className="agents-composer__send"
            aria-label={messages.agentsFeature.sendMessage}
            disabled={!canSend || isSubmitting}
            onClick={onSubmit}
          >
            <ArrowUp aria-hidden="true" size={13} strokeWidth={2} />
          </button>
        ) : null}
      </div>
    </div>
  );
}

function fallbackModelLabel(capabilities: AgentUiCapabilities): string | null {
  return capabilities.modelTypeLabel;
}
