import { Check, Plus, X } from "lucide-react";
import { useMemo, useState, type ReactElement } from "react";

import {
  Badge,
  Button,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui";
import { useI18n } from "../../../shared/i18n/i18n";

interface OrderedMultiSelectItem {
  id: number;
  label: string;
  subLabel?: string;
}

interface OrderedMultiSelectChipsProps {
  items: readonly OrderedMultiSelectItem[];
  selectedIds: readonly number[];
  onChange: (nextIds: number[]) => void;
  addButtonLabel: string;
  searchPlaceholder: string;
  emptyText: string;
  removeAriaLabel?: (label: string) => string;
  primaryBadgeVariant?: "running" | "review";
}

export function OrderedMultiSelectChips({
  items,
  selectedIds,
  onChange,
  addButtonLabel,
  searchPlaceholder,
  emptyText,
  removeAriaLabel,
  primaryBadgeVariant = "running",
}: OrderedMultiSelectChipsProps): ReactElement {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  const itemsById = useMemo(
    () => new Map(items.map((item) => [item.id, item])),
    [items],
  );

  const selectedItems = useMemo(
    () =>
      selectedIds.flatMap((id) => {
        const matched = itemsById.get(id);
        return matched ? [matched] : [];
      }),
    [itemsById, selectedIds],
  );

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const filteredItems = useMemo(() => {
    const keyword = searchQuery.trim().toLowerCase();
    if (!keyword) {
      return items;
    }
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(keyword) ||
        (item.subLabel?.toLowerCase().includes(keyword) ?? false),
    );
  }, [items, searchQuery]);

  function handleToggle(id: number) {
    if (selectedSet.has(id)) {
      onChange(selectedIds.filter((selectedId) => selectedId !== id));
      return;
    }
    onChange([...selectedIds, id]);
  }

  const primaryClassName =
    primaryBadgeVariant === "review"
      ? "border-[var(--color-lane-review-marker)]/35 bg-[var(--color-lane-review)] text-[var(--color-lane-review-marker)]"
      : "border-[var(--color-lane-running-marker)]/35 bg-[var(--color-lane-running)] text-[var(--color-lane-running-marker)]";

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {selectedItems.map((item, index) => {
        const displayLabel =
          selectedItems.length > 1 ? `${index + 1}. ${item.label}` : item.label;
        const removeLabel = removeAriaLabel
          ? removeAriaLabel(item.label)
          : t("studio.removeChip", { label: item.label });

        return (
          <Badge
            key={item.id}
            variant={index === 0 ? "outline" : "secondary"}
            className={
              index === 0 ? `gap-1 pr-1 ${primaryClassName}` : "gap-1 pr-1"
            }
          >
            <span>{displayLabel}</span>
            <button
              type="button"
              aria-label={removeLabel}
              className="inline-flex size-3.5 items-center justify-center rounded-full hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              onClick={() =>
                onChange(selectedIds.filter((id) => id !== item.id))
              }
            >
              <X className="size-2.5" aria-hidden="true" />
            </button>
          </Badge>
        );
      })}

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
          render={
            <Button
              type="button"
              size="xs"
              variant="outline"
              aria-expanded={open}
              className="h-5 gap-1 rounded-full px-2 text-xs font-medium"
            />
          }
        >
          <Plus className="size-3" aria-hidden="true" />
          <span>{addButtonLabel}</span>
        </PopoverTrigger>

        <PopoverContent align="start" className="w-64 gap-1.5 p-2">
          <Input
            aria-label={searchPlaceholder}
            placeholder={searchPlaceholder}
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
          />

          <div
            role="listbox"
            aria-label={addButtonLabel}
            className="flex max-h-56 flex-col gap-0.5 overflow-y-auto"
          >
            {filteredItems.length === 0 ? (
              <div className="px-2 py-2 text-xs text-muted-foreground">
                {emptyText}
              </div>
            ) : (
              filteredItems.map((item) => {
                const isSelected = selectedSet.has(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className="flex w-full items-center gap-1.5 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-xs hover:bg-accent aria-selected:bg-accent aria-selected:font-semibold"
                    onClick={() => handleToggle(item.id)}
                  >
                    <Check
                      className={
                        isSelected
                          ? "size-3.5 shrink-0 text-primary"
                          : "size-3.5 shrink-0 opacity-0"
                      }
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1 truncate">
                      {item.label}
                    </span>
                    {item.subLabel ? (
                      <span className="shrink-0 text-[11px] text-muted-foreground">
                        {item.subLabel}
                      </span>
                    ) : null}
                  </button>
                );
              })
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
