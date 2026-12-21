// Run Dialog 的启动期模型下拉（独立单元，避免继续撑大 Run Dialog 主文件）。
// 遵循 ADR-0076：优先展示 displayName，其次 wireModel，再其次 modelId；悬停提示实际 modelId。
// 展示规则（ADR-0036 第 9 条）：候选 >=2 条且列表非只读才渲染下拉；1 条 / 0 条 /
// 只读整块不渲染；加载中显示占位；加载失败显示错误文案但不阻断启动。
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

  if (error) {
    return (
      <p className="text-xs text-destructive" role="status">
        {messages.agentsFeature.modelLoadFailed(error)}
      </p>
    );
  }

  if (isLoading) {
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
