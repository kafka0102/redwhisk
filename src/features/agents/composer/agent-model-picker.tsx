// Composer 双栏「Agent + 模型」联合下拉选择器。
//
// 对标交互原型与 design-guide.md：黑白灰 1px 边框、无渐变无卡片阴影，
// 基于 `@/components/ui/popover` 向上弹出。
// - mode="draft"：左栏任意已启用 Agent 均可点击切换右栏目录，可自由选择 (agentProfileId, modelId)。
// - mode="session"：当前会话 Agent 正常可选；其他不同 Agent 置为不可跨切态（aria-disabled="true"）
//   并附跨 Agent Handoff 规划中说明，点击不切换右栏也不触发选择。

import {
  useMemo,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from "react";
import { Check, ChevronDown, Lock, RefreshCw, Search } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  findAgentModelByIdOrAlias,
  getAgentModelIdTooltip,
} from "../../../shared/agent-models/agent-model-label";
import { useI18n } from "../../../shared/i18n/i18n";
import { getAgentLogoSrc } from "../agent-visuals";
import {
  filterPickerModels,
  getPickerModelLabel,
  hasPickerCostTier,
  resolveCustomModelCandidate,
  sortPickerAgents,
  type AgentModelCostFilter,
  type AgentModelPickerAgentOption,
  type AgentModelPickerMode,
  type AgentModelPickerModelOption,
} from "./agent-model-picker-types";

export interface AgentModelPickerProps {
  id?: string;
  ariaLabel?: string;
  mode: AgentModelPickerMode;
  agents: readonly AgentModelPickerAgentOption[];
  /** 左栏正在浏览的 Agent Profile ID（Draft 态可受控；未传默认等于 selectedAgentId）。 */
  activeAgentId?: number;
  /** 当前已选中的会话/草稿 Agent Profile ID（左栏带绿点状态标记）。 */
  selectedAgentId: number;
  /** 当前选中的模型 ID。 */
  selectedModelId: string | null;
  /** 右栏展示的候选模型列表（对应当前浏览的 Agent）。 */
  models: readonly AgentModelPickerModelOption[];
  /** Draft 态点击左栏不同 Agent 切换右栏目录。 */
  onActiveAgentChange?: (agentProfileId: number) => void;
  /** 选中某个 (agentProfileId, modelId) 组合。 */
  onSelect: (agentProfileId: number, modelId: string) => void;
  /** 手动刷新当前右栏模型目录；传入时显示刷新按钮。 */
  onRefresh?: (agentProfileId: number) => void;
  /** Popover 展开/收起回调。 */
  onOpenChange?: (open: boolean) => void;
  /** 是否允许在搜索框无精确匹配时使用自定义模型 ID（默认 true）。 */
  allowCustomInput?: boolean;
  /** 只读态：保留触发器查看但不允许选择或自定义。 */
  isReadOnly?: boolean;
  disabled?: boolean;
  isLoading?: boolean;
  errorMessage?: string | null;
  placeholder?: string;
  className?: string;
}

export function AgentModelPicker({
  id,
  ariaLabel,
  mode,
  agents,
  activeAgentId,
  selectedAgentId,
  selectedModelId,
  models,
  onActiveAgentChange,
  onSelect,
  onRefresh,
  onOpenChange,
  allowCustomInput = true,
  isReadOnly = false,
  disabled = false,
  isLoading = false,
  errorMessage = null,
  placeholder,
  className,
}: AgentModelPickerProps): ReactElement {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [costFilter, setCostFilter] = useState<AgentModelCostFilter>("all");
  const [uncontrolledActiveAgentId, setUncontrolledActiveAgentId] =
    useState<number>(selectedAgentId);

  const sortedAgents = useMemo(() => sortPickerAgents(agents), [agents]);

  const resolvedActiveAgentId =
    mode === "session"
      ? selectedAgentId
      : (activeAgentId ?? uncontrolledActiveAgentId);

  const selectedAgent = useMemo(
    () =>
      sortedAgents.find((agent) => agent.id === selectedAgentId) ??
      sortedAgents[0] ??
      null,
    [selectedAgentId, sortedAgents],
  );

  const selectedModel = useMemo(
    () =>
      resolvedActiveAgentId === selectedAgentId
        ? (findAgentModelByIdOrAlias(models, selectedModelId) ?? null)
        : null,
    [models, resolvedActiveAgentId, selectedAgentId, selectedModelId],
  );

  const triggerModelLabel =
    getPickerModelLabel(selectedModel, selectedModelId) ||
    placeholder ||
    t("agentModels.modelPlaceholder");

  const hasCostTier = useMemo(() => hasPickerCostTier(models), [models]);
  const activeCostFilter: AgentModelCostFilter = hasCostTier
    ? costFilter
    : "all";

  const filteredModels = useMemo(
    () => filterPickerModels(models, searchQuery, activeCostFilter),
    [activeCostFilter, models, searchQuery],
  );

  const canUseCustomInput = allowCustomInput && !isReadOnly && !disabled;
  const customCandidate = useMemo(
    () => resolveCustomModelCandidate(models, searchQuery, canUseCustomInput),
    [canUseCustomInput, models, searchQuery],
  );

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
    if (!nextOpen) {
      setSearchQuery("");
      setCostFilter("all");
    }
    if (activeAgentId === undefined) {
      setUncontrolledActiveAgentId(selectedAgentId);
    }
    onOpenChange?.(nextOpen);
  }

  function handleSelectAgent(agentId: number) {
    if (mode === "session" && agentId !== selectedAgentId) {
      return;
    }
    if (agentId === resolvedActiveAgentId) {
      return;
    }
    if (activeAgentId === undefined) {
      setUncontrolledActiveAgentId(agentId);
    }
    setSearchQuery("");
    setCostFilter("all");
    onActiveAgentChange?.(agentId);
  }

  function handlePickModel(modelId: string) {
    if (isReadOnly || disabled) {
      return;
    }
    const targetAgentId =
      mode === "session" ? selectedAgentId : resolvedActiveAgentId;
    onSelect(targetAgentId, modelId);
    handleOpenChange(false);
  }

  function handleSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" && customCandidate !== null) {
      event.preventDefault();
      handlePickModel(customCandidate);
    }
  }

  const effectiveAriaLabel = ariaLabel ?? t("agentModels.selectModel");
  const handoffNotice = t("agentModels.crossAgentHandoffPlanned");

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        id={id}
        role="combobox"
        aria-expanded={open}
        aria-label={effectiveAriaLabel}
        title={getAgentModelIdTooltip(selectedModel, selectedModelId)}
        disabled={disabled}
        className={cn("agent-model-picker__trigger", className)}
      >
        {selectedAgent ? (
          <>
            <img
              src={getAgentLogoSrc(selectedAgent.agentType)}
              alt=""
              aria-hidden="true"
              className="agent-model-picker__trigger-icon"
            />
            {selectedAgent.name ? (
              <>
                <span className="agent-model-picker__trigger-agent">
                  {selectedAgent.name}
                </span>
                <span
                  aria-hidden="true"
                  className="agent-model-picker__trigger-sep"
                >
                  ·
                </span>
              </>
            ) : null}
          </>
        ) : null}
        <span className="agent-model-picker__trigger-model">
          {triggerModelLabel}
        </span>
        <ChevronDown
          aria-hidden="true"
          size={12}
          strokeWidth={2}
          className="agent-model-picker__trigger-chevron"
        />
      </PopoverTrigger>

      <PopoverContent
        side="top"
        align="start"
        sideOffset={6}
        className="agent-model-picker__popover"
      >
        <div className="agent-model-picker__grid">
          <div
            role="group"
            aria-label={t("agentModels.agentListAriaLabel")}
            className="agent-model-picker__agents"
          >
            {sortedAgents.map((agent) => {
              const isViewing = agent.id === resolvedActiveAgentId;
              const isSelectedAgent = agent.id === selectedAgentId;
              const isCrossAgentLocked =
                mode === "session" && agent.id !== selectedAgentId;

              return (
                <button
                  key={agent.id}
                  type="button"
                  data-agent-id={agent.id}
                  aria-current={isViewing ? "true" : undefined}
                  aria-disabled={isCrossAgentLocked ? "true" : undefined}
                  title={isCrossAgentLocked ? handoffNotice : agent.name}
                  onClick={() => handleSelectAgent(agent.id)}
                  className={cn(
                    "agent-model-picker__agent-btn",
                    isViewing && "agent-model-picker__agent-btn--active",
                    isCrossAgentLocked &&
                      "agent-model-picker__agent-btn--locked",
                  )}
                >
                  <span className="agent-model-picker__agent-main">
                    <img
                      src={getAgentLogoSrc(agent.agentType)}
                      alt=""
                      aria-hidden="true"
                      className="agent-model-picker__agent-icon"
                    />
                    <span className="agent-model-picker__agent-name">
                      {agent.name}
                    </span>
                  </span>
                  {isSelectedAgent ? (
                    <span
                      className="agent-model-picker__active-dot"
                      aria-hidden="true"
                    />
                  ) : isCrossAgentLocked ? (
                    <Lock
                      aria-hidden="true"
                      size={11}
                      strokeWidth={2}
                      className="agent-model-picker__lock-icon"
                    />
                  ) : null}
                </button>
              );
            })}
          </div>

          <div className="agent-model-picker__models">
            <div className="agent-model-picker__toolbar">
              <div className="agent-model-picker__search-wrap">
                <Search
                  aria-hidden="true"
                  className="agent-model-picker__search-icon"
                />
                <Input
                  type="search"
                  role="searchbox"
                  aria-label={t("agentModels.searchAriaLabel")}
                  placeholder={
                    canUseCustomInput
                      ? t("agentModels.searchOrCustomPlaceholder")
                      : t("agentModels.searchPlaceholder")
                  }
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  onKeyDown={handleSearchKeyDown}
                  className="agent-model-picker__search"
                />
              </div>
              {onRefresh ? (
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label={t("agentModels.refresh")}
                  title={t("agentModels.refresh")}
                  disabled={isLoading || disabled}
                  onClick={() => onRefresh(resolvedActiveAgentId)}
                  className="agent-model-picker__refresh"
                >
                  <RefreshCw
                    aria-hidden="true"
                    className={cn("size-3.5", isLoading && "animate-spin")}
                  />
                </Button>
              ) : null}
            </div>

            {hasCostTier ? (
              <div className="agent-model-picker__filters">
                {(
                  [
                    { id: "all", label: t("agentModels.filterAll") },
                    { id: "free", label: t("agentModels.filterFreeShort") },
                    { id: "paid", label: t("agentModels.filterPaid") },
                  ] as const
                ).map((pill) => (
                  <button
                    key={pill.id}
                    type="button"
                    aria-pressed={activeCostFilter === pill.id}
                    onClick={() => setCostFilter(pill.id)}
                    className={cn(
                      "agent-model-picker__filter-pill",
                      activeCostFilter === pill.id &&
                        "agent-model-picker__filter-pill--active",
                    )}
                  >
                    {pill.label}
                  </button>
                ))}
              </div>
            ) : null}

            {errorMessage ? (
              <p className="agent-model-picker__error" role="status">
                {t("agentModels.loadFailed", { message: errorMessage })}
              </p>
            ) : null}

            <div
              role="listbox"
              aria-label={effectiveAriaLabel}
              className="agent-model-picker__list"
            >
              {isLoading &&
              filteredModels.length === 0 &&
              customCandidate === null ? (
                <p className="agent-model-picker__empty">
                  {t("agentModels.loading")}
                </p>
              ) : filteredModels.length === 0 && customCandidate === null ? (
                <p className="agent-model-picker__empty">
                  {models.length === 0
                    ? t("agentModels.empty")
                    : t("agentModels.noMatches")}
                </p>
              ) : (
                <>
                  {filteredModels.map((model) => {
                    const optionLabel = getPickerModelLabel(
                      model,
                      model.modelId,
                    );
                    const isSelected =
                      resolvedActiveAgentId === selectedAgentId &&
                      model.modelId ===
                        (selectedModel?.modelId ?? selectedModelId);

                    return (
                      <button
                        key={model.modelId}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        title={getAgentModelIdTooltip(model, model.modelId)}
                        disabled={isReadOnly || disabled}
                        onClick={() => handlePickModel(model.modelId)}
                        className={cn(
                          "agent-model-picker__model-row",
                          isSelected &&
                            "agent-model-picker__model-row--selected",
                        )}
                      >
                        <span className="agent-model-picker__model-main">
                          <span className="agent-model-picker__model-id">
                            {optionLabel}
                          </span>
                          {model.isDefault ? (
                            <span
                              aria-hidden="true"
                              className="agent-model-picker__default-tag"
                            >
                              {t("agentModels.defaultBadge")}
                            </span>
                          ) : null}
                        </span>
                        <span className="agent-model-picker__model-meta">
                          {model.costTier === "free" ? (
                            <>
                              {" "}
                              <Badge
                                variant="secondary"
                                className="shrink-0 text-[10px]"
                              >
                                {t("agentModels.costFree")}
                              </Badge>
                            </>
                          ) : model.costTier === "paid" ? (
                            <>
                              {" "}
                              <Badge
                                variant="outline"
                                className="shrink-0 text-[10px]"
                              >
                                {t("agentModels.costPaid")}
                              </Badge>
                            </>
                          ) : null}
                          {isSelected ? (
                            <Check
                              aria-hidden="true"
                              size={13}
                              strokeWidth={2}
                              className="shrink-0"
                            />
                          ) : null}
                        </span>
                      </button>
                    );
                  })}

                  {customCandidate !== null ? (
                    <button
                      type="button"
                      role="option"
                      aria-selected={false}
                      disabled={disabled}
                      onClick={() => handlePickModel(customCandidate)}
                      className="agent-model-picker__model-row agent-model-picker__model-row--custom"
                    >
                      <span className="agent-model-picker__model-id">
                        {customCandidate}
                      </span>
                      <span className="agent-model-picker__model-meta">
                        {" "}
                        <Badge
                          variant="outline"
                          className="shrink-0 text-[10px]"
                        >
                          {t("agentModels.customBadge")}
                        </Badge>
                      </span>
                    </button>
                  ) : null}
                </>
              )}
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
