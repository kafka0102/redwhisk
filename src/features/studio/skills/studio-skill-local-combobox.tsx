import { ChevronDown, RefreshCw } from "lucide-react";
import { useMemo, useState, type ReactElement } from "react";

import {
  Badge,
  Button,
  Input,
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui";
import type { AgentSkillRecord } from "../../../shared/agent-skills/agent-skill-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { buildLocalSkillCandidates } from "./studio-skill-local-helpers";

interface StudioSkillLocalComboboxProps {
  availableRecords: readonly AgentSkillRecord[];
  existingSkillNames: readonly string[];
  loadState: "loading" | "ready" | "error";
  loadErrorMessage: string | null;
  isScanning: boolean;
  selectedName: string;
  onSelectName: (name: string) => void;
  onRefreshScan: () => void;
}

export function StudioSkillLocalCombobox({
  availableRecords,
  existingSkillNames,
  loadState,
  loadErrorMessage,
  isScanning,
  selectedName,
  onSelectName,
  onRefreshScan,
}: StudioSkillLocalComboboxProps): ReactElement {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [searchKeyword, setSearchKeyword] = useState("");

  const candidates = useMemo(
    () => buildLocalSkillCandidates(availableRecords, existingSkillNames),
    [availableRecords, existingSkillNames],
  );

  const selectedCandidate = useMemo(
    () => candidates.find((item) => item.name === selectedName) ?? null,
    [candidates, selectedName],
  );

  const filteredCandidates = useMemo(() => {
    const keyword = searchKeyword.trim().toLowerCase();
    if (!keyword) {
      return candidates;
    }
    return candidates.filter(
      (candidate) =>
        candidate.name.toLowerCase().includes(keyword) ||
        candidate.description.toLowerCase().includes(keyword),
    );
  }, [candidates, searchKeyword]);

  return (
    <div className="grid min-w-0 grid-cols-1 gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <Label
          htmlFor="studio-local-skill-trigger"
          className="text-xs text-muted-foreground"
        >
          {t("studio.skills.localPickerLabel")}
        </Label>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={isScanning}
          onClick={onRefreshScan}
        >
          <RefreshCw className="mr-1 size-3" aria-hidden="true" />
          {t("studio.skills.refreshScan")}
        </Button>
      </div>

      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              id="studio-local-skill-trigger"
              type="button"
              variant="outline"
              role="combobox"
              aria-expanded={open}
              className="w-full justify-between font-normal"
            />
          }
        >
          <span className="truncate">
            {selectedCandidate
              ? selectedCandidate.name
              : t("studio.skills.localPickerPlaceholder")}
          </span>
          <ChevronDown
            className="ml-2 size-4 shrink-0 opacity-60"
            aria-hidden="true"
          />
        </PopoverTrigger>

        <PopoverContent
          align="start"
          className="w-[var(--anchor-width)] min-w-[320px] gap-1.5 p-2"
        >
          <Input
            aria-label={t("studio.skills.localSearchPlaceholder")}
            placeholder={t("studio.skills.localSearchPlaceholder")}
            value={searchKeyword}
            onChange={(event) => setSearchKeyword(event.target.value)}
          />

          <div
            role="listbox"
            aria-label={t("studio.skills.localPickerLabel")}
            className="flex max-h-56 flex-col gap-0.5 overflow-y-auto"
          >
            {loadState === "loading" ? (
              <div className="px-2 py-2 text-xs text-muted-foreground">
                {t("studio.skills.localLoading")}
              </div>
            ) : loadState === "error" ? (
              <div className="px-2 py-2 text-xs text-destructive">
                {loadErrorMessage}
              </div>
            ) : filteredCandidates.length === 0 ? (
              <div className="px-2 py-2 text-xs text-muted-foreground">
                {t("studio.skills.localPickerEmpty")}
              </div>
            ) : (
              filteredCandidates.map((candidate) => {
                const isSelected = candidate.name === selectedName;
                return (
                  <button
                    key={candidate.name}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-xs hover:bg-accent aria-selected:bg-accent aria-selected:font-semibold"
                    onClick={() => {
                      onSelectName(candidate.name);
                      setSearchKeyword("");
                      setOpen(false);
                    }}
                  >
                    <span className="min-w-0 truncate">{candidate.name}</span>
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      {candidate.agentLabels.join(" / ")}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </PopoverContent>
      </Popover>

      {selectedCandidate ? (
        <div className="grid gap-1.5 rounded-[var(--radius-card)] border border-border bg-[var(--color-surface-panel)] p-2.5 text-xs">
          <div className="flex items-start justify-between gap-2">
            <span className="shrink-0 text-muted-foreground">
              {t("studio.skills.localPathLabel")}
            </span>
            <span className="min-w-0 break-all text-right font-mono text-muted-foreground">
              {selectedCandidate.preferredPaths[0].path}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="shrink-0 text-muted-foreground">
              {t("studio.skills.localAgentsLabel")}
            </span>
            <div className="flex flex-wrap justify-end gap-1">
              {selectedCandidate.agentLabels.map((label) => (
                <Badge key={label} variant="outline">
                  {label}
                </Badge>
              ))}
            </div>
          </div>
          {selectedCandidate.description ? (
            <p className="m-0 text-muted-foreground">
              {selectedCandidate.description}
            </p>
          ) : null}
        </div>
      ) : null}

      <p className="m-0 text-xs text-muted-foreground">
        {t("studio.skills.localHint")}
      </p>
    </div>
  );
}
