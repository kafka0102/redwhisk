import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronsUpDown, Search } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { SavedAgentSkillRecord } from "../../../shared/agent-skills/managed-skill-commands";
import { useI18n } from "../../../shared/i18n/i18n";

interface SkillOptionEntry {
  key: string;
  skillId: number | null;
  label: string;
  badgeLabel: string | null;
}

export interface RunSkillComboboxProps {
  id: string;
  skills: readonly SavedAgentSkillRecord[];
  recommendedSkillIds: readonly number[];
  value: number | null;
  disabled: boolean;
  onSelect: (skillId: number | null) => void;
}

export function RunSkillCombobox({
  id,
  skills,
  recommendedSkillIds,
  value,
  disabled,
  onSelect,
}: RunSkillComboboxProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const noSkillLabel = t("issues.launchNoSkill");
  const executionSkillLabel = t("issues.executionSkill");

  const recommendedSkillSet = useMemo(
    () => new Set(recommendedSkillIds),
    [recommendedSkillIds],
  );

  const selectedSkill = useMemo(
    () => skills.find((skill) => skill.id === value) ?? null,
    [skills, value],
  );

  const options = useMemo<SkillOptionEntry[]>(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase();
    const entries: SkillOptionEntry[] = [];

    if (noSkillLabel.toLowerCase().includes(normalizedQuery)) {
      entries.push({
        key: "none",
        skillId: null,
        label: noSkillLabel,
        badgeLabel: null,
      });
    }

    for (const skill of skills) {
      if (!skill.name.toLowerCase().includes(normalizedQuery)) {
        continue;
      }
      const badgeLabel = recommendedSkillSet.has(skill.id)
        ? t("issues.launchTagRecommended")
        : skill.sourceKind === "local"
          ? t("issues.launchSkillLocal")
          : t("issues.launchSkillManaged");
      entries.push({
        key: String(skill.id),
        skillId: skill.id,
        label: skill.name,
        badgeLabel,
      });
    }

    return entries;
  }, [noSkillLabel, recommendedSkillSet, searchQuery, skills, t]);

  const activeIndex =
    options.length > 0 ? highlightedIndex % options.length : -1;
  const activeOption = activeIndex >= 0 ? options[activeIndex] : undefined;
  const activeOptionId = activeOption
    ? `${id}-option-${activeOption.key}`
    : undefined;

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
    if (!nextOpen) {
      setSearchQuery("");
      setHighlightedIndex(0);
    }
  }

  function handleSelect(skillId: number | null) {
    onSelect(skillId);
    handleOpenChange(false);
  }

  function handleSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (options.length > 0) {
        setHighlightedIndex((prev) => (prev + 1) % options.length);
      }
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (options.length > 0) {
        setHighlightedIndex(
          (prev) => (prev - 1 + options.length) % options.length,
        );
      }
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (activeOption) {
        handleSelect(activeOption.skillId);
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      handleOpenChange(false);
    }
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        id={id}
        role="combobox"
        aria-expanded={open}
        aria-label={executionSkillLabel}
        disabled={disabled}
        className="flex h-8 w-full min-w-0 items-center justify-between gap-2 overflow-hidden rounded-[var(--radius-control)] border border-input bg-transparent px-2.5 text-left text-[13px] transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <span className="truncate">
          {selectedSkill ? selectedSkill.name : noSkillLabel}
        </span>
        <ChevronsUpDown
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      </PopoverTrigger>

      <PopoverContent
        side="bottom"
        align="start"
        collisionAvoidance={{ side: "none", fallbackAxisSide: "none" }}
        initialFocus={searchInputRef}
        className="w-[var(--anchor-width)] max-h-[min(16rem,var(--available-height))] gap-1.5 overflow-hidden p-2"
      >
        <div className="relative shrink-0">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            ref={searchInputRef}
            type="search"
            role="searchbox"
            aria-label={t("issues.launchSkillSearchPlaceholder")}
            aria-activedescendant={activeOptionId}
            placeholder={t("issues.launchSkillSearchPlaceholder")}
            value={searchQuery}
            onChange={(event) => {
              setSearchQuery(event.target.value);
              setHighlightedIndex(0);
            }}
            onKeyDown={handleSearchKeyDown}
            className="h-7 pl-7 text-xs"
          />
        </div>

        <div
          role="listbox"
          aria-label={executionSkillLabel}
          className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain"
        >
          {options.length === 0 ? (
            <p className="py-3 text-center text-xs text-muted-foreground">
              {t("issues.launchSkillSearchEmpty")}
            </p>
          ) : (
            options.map((option, index) => {
              const isSelected = option.skillId === value;
              const isHighlighted = index === activeIndex;
              return (
                <button
                  key={option.key}
                  id={`${id}-option-${option.key}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-highlighted={isHighlighted ? "" : undefined}
                  onClick={() => handleSelect(option.skillId)}
                  className={cn(
                    "flex w-full items-center gap-1.5 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted",
                    isHighlighted && "bg-muted",
                    isSelected && "font-medium",
                  )}
                >
                  <Check
                    aria-hidden="true"
                    className={cn(
                      "size-3.5 shrink-0",
                      isSelected ? "opacity-100" : "opacity-0",
                    )}
                  />
                  <span className="truncate">{option.label}</span>
                  {option.badgeLabel ? (
                    <Badge
                      variant="secondary"
                      className="ml-auto shrink-0 text-[10px]"
                    >
                      {option.badgeLabel}
                    </Badge>
                  ) : null}
                </button>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
