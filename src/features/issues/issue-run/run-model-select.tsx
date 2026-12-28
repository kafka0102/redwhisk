// Run Dialog 的启动期模型下拉（独立单元，避免继续撑大 Run Dialog 主文件）。
// 遵循 ADR-0076：优先展示 displayName，其次 wireModel，再其次 modelId；悬停提示实际 modelId。
// 展示规则：冷启动无缓存加载中渲染占位；候选 >=2 条且非只读时始终渲染下拉（手动刷新期间与失败后
// 仍保持下拉可见并在下方展示错误）；1 条 / 0 条 / 只读整块不渲染。
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AgentModelCombobox } from "../../../shared/agent-models/agent-model-combobox";
import { useI18n } from "../../../shared/i18n/i18n";
import type { AgentModel } from "../../agents/agent-stream-types";

interface RunModelSelectProps {
  models: AgentModel[];
  isReadOnly: boolean;
  selectedModelId: string | null;
  isLoading: boolean;
  error: string | null;
  disabled: boolean;
  onSelectModel: (modelId: string) => void;
  onRefresh?: () => void;
}

export function RunModelSelect({
  models,
  isReadOnly,
  selectedModelId,
  isLoading,
  error,
  disabled,
  onSelectModel,
  onRefresh,
}: RunModelSelectProps) {
  const { messages } = useI18n();

  if (isLoading && models.length === 0) {
    return (
      <div className="grid gap-1.5">
        <Label
          htmlFor="run-agent-model"
          className="text-xs text-muted-foreground"
        >
          {messages.agentsFeature.selectModel}
        </Label>
        <Select disabled value="">
          <SelectTrigger
            id="run-agent-model"
            aria-label={messages.agentsFeature.selectModel}
            className="w-full"
          >
            <SelectValue placeholder={messages.settings.loading} />
          </SelectTrigger>
          <SelectContent />
        </Select>
      </div>
    );
  }

  if (models.length < 2 || isReadOnly) {
    return null;
  }

  return (
    <div className="grid min-w-0 gap-1.5">
      <Label
        htmlFor="run-agent-model"
        className="text-xs text-muted-foreground"
      >
        {messages.agentsFeature.selectModel}
      </Label>
      <AgentModelCombobox
        id="run-agent-model"
        ariaLabel={messages.agentsFeature.selectModel}
        models={models}
        value={selectedModelId}
        onChange={onSelectModel}
        onRefresh={onRefresh}
        loading={isLoading}
        error={error}
        isReadOnly={isReadOnly}
        disabled={disabled}
        allowCustomInput={false}
      />
    </div>
  );
}
