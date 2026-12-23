import { useMemo, useState, type KeyboardEvent } from "react";
import { Check, ChevronsUpDown, RefreshCw, Search } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { useI18n } from "../i18n/i18n";
import {
  findAgentModelByIdOrAlias,
  getAgentModelDisplayLabel,
  getAgentModelIdTooltip,
} from "./agent-model-label";

export type AgentModelCostTier = "free" | "paid";
type CostTierFilter = "all" | AgentModelCostTier;

export interface AgentModelOption {
  modelId: string;
  wireModel?: string | null;
  displayName?: string | null;
  isDefault?: boolean | null;
  costTier?: AgentModelCostTier | null;
}

export interface AgentModelComboboxProps {
  id?: string;
  ariaLabel?: string;
  models: readonly AgentModelOption[];
  value: string | null;
  onChange: (modelId: string) => void;
  loading?: boolean;
  error?: string | null;
  isReadOnly?: boolean;
  disabled?: boolean;
  onRefresh?: () => void;
  allowCustomInput?: boolean;
  placeholder?: string;
}

export function AgentModelCombobox({
  id,
  ariaLabel,
  models,
  value,
  onChange,
  loading = false,
  error = null,
  isReadOnly = false,
  disabled = false,
  onRefresh,
  allowCustomInput = true,
  placeholder,
}: AgentModelComboboxProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [costFilter, setCostFilter] = useState<CostTierFilter>("all");
  const [customModelInput, setCustomModelInput] = useState("");

  const hasCostTier = useMemo(
    () => models.some((model) => model.costTier != null),
    [models],
  );

  const activeCostFilter: CostTierFilter = hasCostTier ? costFilter : "all";

  const selectedModel = useMemo(
    () => findAgentModelByIdOrAlias(models, value) ?? null,
    [models, value],
  );

  const selectedLabel = selectedModel
    ? getAgentModelDisplayLabel(selectedModel, value)
    : value?.trim() || placeholder || t("agentModels.modelPlaceholder");
  const selectedTooltip = getAgentModelIdTooltip(selectedModel, value);

  const filteredModels = useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase();
    return models.filter((model) => {
      if (activeCostFilter !== "all" && model.costTier !== activeCostFilter) {
        return false;
      }
      if (!normalizedQuery) {
        return true;
      }
      const candidates = [model.modelId, model.wireModel, model.displayName]
        .filter(
          (item): item is string => typeof item === "string" && item.length > 0,
        )
        .map((item) => item.toLowerCase());
      return candidates.some((candidate) =>
        candidate.includes(normalizedQuery),
      );
    });
  }, [activeCostFilter, models, searchQuery]);

  function handleSelectOption(modelId: string) {
    onChange(modelId);
    setOpen(false);
  }

  function handleApplyCustomModel() {
    const trimmed = customModelInput.trim();
    if (!trimmed) {
      return;
    }
    onChange(trimmed);
    setCustomModelInput("");
    setOpen(false);
  }

  function handleCustomInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      handleApplyCustomModel();
    }
  }

  const isTriggerDisabled = disabled || (isReadOnly && !allowCustomInput);

  return (
    <div className="grid min-w-0 gap-1.5">
      <Popover
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (!nextOpen) {
            setSearchQuery("");
          }
        }}
      >
        <PopoverTrigger
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-label={ariaLabel ?? t("agentModels.selectModel")}
          title={selectedTooltip}
          disabled={isTriggerDisabled}
          className={cn(
            "flex h-8 w-full min-w-0 items-center justify-between gap-2 overflow-hidden rounded-[var(--radius-control)] border border-input bg-transparent px-2.5 text-left text-[13px] transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50",
          )}
        >
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <span className="truncate">{selectedLabel}</span>
            {selectedModel?.costTier === "free" ? (
              <Badge variant="secondary" className="shrink-0 text-[10px]">
                {t("agentModels.costFree")}
              </Badge>
            ) : null}
            {selectedModel?.costTier === "paid" ? (
              <Badge variant="outline" className="shrink-0 text-[10px]">
                {t("agentModels.costPaid")}
              </Badge>
            ) : null}
          </span>
          <ChevronsUpDown
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground"
          />
        </PopoverTrigger>

        <PopoverContent align="start" className="w-80 gap-2 p-2">
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                type="search"
                role="searchbox"
                aria-label={t("agentModels.searchAriaLabel")}
                placeholder={t("agentModels.searchPlaceholder")}
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                className="h-7 pl-7 text-xs"
              />
            </div>
            {onRefresh ? (
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                aria-label={t("agentModels.refresh")}
                title={t("agentModels.refresh")}
                disabled={loading || disabled}
                onClick={() => onRefresh()}
                className="h-7 w-7 shrink-0"
              >
                <RefreshCw
                  aria-hidden="true"
                  className={cn("size-3.5", loading && "animate-spin")}
                />
              </Button>
            ) : null}
          </div>

          {hasCostTier ? (
            <div className="flex items-center gap-1">
              {(
                [
                  { id: "all", label: t("agentModels.filterAll") },
                  { id: "free", label: t("agentModels.filterFree") },
                  { id: "paid", label: t("agentModels.filterPaid") },
                ] as const
              ).map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  aria-pressed={activeCostFilter === pill.id}
                  onClick={() => setCostFilter(pill.id)}
                  className={cn(
                    "rounded-[var(--radius-control)] border px-2 py-0.5 text-[11px] transition-colors",
                    activeCostFilter === pill.id
                      ? "border-[var(--color-border-strong)] bg-[var(--color-accent-muted)] font-medium text-[var(--color-text)]"
                      : "border-transparent text-muted-foreground hover:bg-muted",
                  )}
                >
                  {pill.label}
                </button>
              ))}
            </div>
          ) : null}

          <div
            role="listbox"
            aria-label={ariaLabel ?? t("agentModels.selectModel")}
            className="max-h-52 overflow-y-auto overscroll-contain"
          >
            {loading && filteredModels.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                {t("agentModels.loading")}
              </p>
            ) : filteredModels.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                {models.length === 0
                  ? t("agentModels.empty")
                  : t("agentModels.noMatches")}
              </p>
            ) : (
              filteredModels.map((model) => {
                const optionLabel = getAgentModelDisplayLabel(
                  model,
                  model.modelId,
                );
                const optionTooltip = getAgentModelIdTooltip(
                  model,
                  model.modelId,
                );
                const isSelected =
                  model.modelId === (selectedModel?.modelId ?? value);
                return (
                  <button
                    key={model.modelId}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    title={optionTooltip}
                    disabled={isReadOnly}
                    onClick={() => handleSelectOption(model.modelId)}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60",
                      isSelected &&
                        "bg-[var(--color-surface-muted)] font-medium",
                    )}
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-1.5">
                      <Check
                        aria-hidden="true"
                        className={cn(
                          "size-3.5 shrink-0",
                          isSelected ? "opacity-100" : "opacity-0",
                        )}
                      />
                      <span className="truncate">{optionLabel}</span>
                      {model.isDefault ? (
                        <span
                          aria-hidden="true"
                          className="shrink-0 text-[10px] text-muted-foreground"
                        >
                          {t("agentModels.defaultBadge")}
                        </span>
                      ) : null}
                    </span>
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
                    ) : null}
                    {model.costTier === "paid" ? (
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
                  </button>
                );
              })
            )}
          </div>

          {allowCustomInput && !isReadOnly ? (
            <div className="flex items-center gap-1.5 border-t border-border pt-2">
              <Input
                type="text"
                aria-label={t("agentModels.customInputAriaLabel")}
                placeholder={t("agentModels.customInputPlaceholder")}
                value={customModelInput}
                onChange={(event) => setCustomModelInput(event.target.value)}
                onKeyDown={handleCustomInputKeyDown}
                className="h-7 flex-1 text-xs"
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={customModelInput.trim().length === 0 || disabled}
                onClick={handleApplyCustomModel}
                className="h-7 shrink-0 px-2 text-xs"
              >
                {t("agentModels.applyCustomModel")}
              </Button>
            </div>
          ) : null}
        </PopoverContent>
      </Popover>

      {error ? (
        <p className="text-xs text-destructive" role="status">
          {t("agentModels.loadFailed", { message: error })}
        </p>
      ) : null}
    </div>
  );
}
