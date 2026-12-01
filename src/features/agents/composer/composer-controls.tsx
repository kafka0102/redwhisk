// composer 控制行（纯展示）：附件图标 + 模型菜单/只读模型信息 + Think 菜单 + 发送/终止按钮 + 用量。

import { ArrowUp, LoaderCircle, Paperclip, Square } from "lucide-react";

import {
  Badge,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui";
import { useI18n } from "../../../shared/i18n/i18n";
import type { AgentUiCapabilities } from "../agent-stream-types";
import { ComposerContextMeter } from "./composer-context-meter";
import { modelWireLabel } from "../agent-model-utils";
import type { AgentUsage, AgentModel } from "../agent-stream-types";
import {
  formatOutputSourceOption,
  type OutputSourceOption,
} from "../message-stream/output-source";
import type { ComposerEffort } from "./composer-types";

interface ComposerControlsProps {
  capabilities: AgentUiCapabilities;
  models: AgentModel[];
  selectedModelId: string | null;
  isLoadingModels: boolean;
  modelsError: string | null;
  isModelReadOnly: boolean;
  onSelectModel: (modelId: string) => void;
  effort: ComposerEffort;
  thinkOptions: string[];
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
  outputSourceOptions?: OutputSourceOption[];
  selectedOutputSource?: string;
  onSelectOutputSource?: (value: string) => void;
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
  models,
  selectedModelId,
  isLoadingModels,
  modelsError,
  isModelReadOnly,
  onSelectModel,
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
  outputSourceOptions,
  selectedOutputSource = "all",
  onSelectOutputSource,
}: ComposerControlsProps) {
  const { messages, t } = useI18n();
  const effortLabel = (value: string): string =>
    EFFORT_KEY[value] ? t(EFFORT_KEY[value]) : value;
  const outputSourceLabels = {
    all: t("agentsFeature.outputSourceAll"),
    main: t("agentsFeature.outputSourceMain"),
    subagentName: (ordinal: number) =>
      t("agentsFeature.outputSourceSubagent", { ordinal }),
    running: t("agentsFeature.outputSourceRunning"),
    ended: t("agentsFeature.outputSourceEnded"),
  };
  const showOutputSource =
    outputSourceOptions !== undefined && outputSourceOptions.length > 0;
  const selectedOutputOption =
    outputSourceOptions?.find(
      (option) => option.value === selectedOutputSource,
    ) ?? outputSourceOptions?.[0];
  const currentModel = models.find(
    (model) => model.modelId === selectedModelId,
  );
  const effortValue =
    effort ?? currentModel?.defaultReasoningEffort ?? thinkOptions[0] ?? "";
  const hasModels = models.length > 0;
  // canShowModel 控制是否展示模型区域；isModelReadOnly（后端按第三方接口判定）
  // 决定是只读标签还是可切换下拉。
  const showModelSelect =
    capabilities.canShowModel &&
    capabilities.supportsModelSwitching &&
    !isModelReadOnly;
  const showReadOnlyModel =
    capabilities.canShowModel &&
    (isModelReadOnly || !capabilities.supportsModelSwitching);
  const showThinkSelect = capabilities.supportsReasoningEffort && !isReadOnly;
  // 展示发给 LLM 的模型参数（wireModel）；没有单独参数时回退模型 id。
  const modelLabel =
    modelWireLabel(currentModel, selectedModelId) ??
    fallbackModelLabel(capabilities);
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
          <Paperclip aria-hidden="true" size={16} strokeWidth={1.9} />
        </button>

        <div className="agents-composer__selects">
          {showModelSelect && (
            <Select
              value={selectedModelId ?? ""}
              onValueChange={(value) => {
                if (typeof value === "string" && value !== "") {
                  onSelectModel(value);
                }
              }}
              disabled={isReadOnly || !hasModels || isLoadingModels}
            >
              <SelectTrigger
                id="agent-composer-model"
                aria-label={messages.agentsFeature.selectModel}
                className="agents-composer__select"
                size="sm"
              >
                <span data-slot="select-value">
                  {modelLabel ?? modelPlaceholder}
                </span>
              </SelectTrigger>
              <SelectContent align="start" className="agents-composer__menu">
                {models.map((model) => (
                  <SelectItem key={model.modelId} value={model.modelId}>
                    <span className="inline-flex items-center gap-1.5">
                      <span>
                        {model.isDefault
                          ? messages.agentsFeature.defaultModelOption(
                              modelWireLabel(model, model.modelId) ??
                                model.modelId,
                            )
                          : (modelWireLabel(model, model.modelId) ??
                            model.modelId)}
                      </span>
                      {model.costTier === "free" ? (
                        <Badge
                          variant="secondary"
                          className="shrink-0 text-[10px]"
                        >
                          {t("agentModels.costFree")}
                        </Badge>
                      ) : model.costTier === "paid" ? (
                        <Badge
                          variant="outline"
                          className="shrink-0 text-[10px]"
                        >
                          {t("agentModels.costPaid")}
                        </Badge>
                      ) : null}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          {showReadOnlyModel && modelLabel ? (
            <span
              className="agents-composer__model-label"
              aria-label={messages.agentsFeature.currentModelType}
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
                <span data-slot="select-value">{effortLabel(effortValue)}</span>
              </SelectTrigger>
              <SelectContent align="start" className="agents-composer__menu">
                {thinkOptions.map((option) => (
                  <SelectItem key={option} value={option}>
                    {effortLabel(option)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          {showOutputSource && selectedOutputOption ? (
            <Select
              value={selectedOutputOption.value}
              onValueChange={(value) => {
                if (typeof value === "string" && value !== "") {
                  onSelectOutputSource?.(value);
                }
              }}
              disabled={isReadOnly}
            >
              <SelectTrigger
                id="agent-composer-output-source"
                aria-label={t("agentsFeature.outputSource")}
                className="agents-composer__select agents-composer__output-source"
                size="sm"
              >
                <span data-slot="select-value">
                  {formatOutputSourceOption(
                    selectedOutputOption,
                    outputSourceLabels,
                  )}
                </span>
              </SelectTrigger>
              <SelectContent
                align="start"
                className="agents-composer__menu agents-composer__output-source-menu"
              >
                {outputSourceOptions?.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {formatOutputSourceOption(option, outputSourceLabels)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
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
