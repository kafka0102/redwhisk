import type { JSX } from "react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import { useI18n } from "../../../shared/i18n/i18n";

export function IssueInitialStageField({
  value,
  disabled,
  onChange,
}: {
  value: "planning" | "backlog";
  disabled: boolean;
  onChange: (value: "planning" | "backlog") => void;
}): JSX.Element {
  const { t } = useI18n();
  const items: Array<{ value: "planning" | "backlog"; label: string }> = [
    { value: "planning", label: t("issues.planning") },
    { value: "backlog", label: t("issues.backlog") },
  ];

  return (
    <Select
      items={items}
      value={value}
      onValueChange={(next) => {
        onChange(next === "planning" ? "planning" : "backlog");
      }}
    >
      <SelectTrigger
        aria-label={t("issues.initialStageLabel")}
        className="issue-info-select__trigger"
        disabled={disabled}
        size="sm"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem
            key={item.value}
            className="issue-info-select__item"
            value={item.value}
          >
            <span className="issue-initial-stage__option">
              <span
                aria-hidden="true"
                className={`issue-list-row__stage-dot issue-list-row__stage-dot--${item.value}`}
              />
              <span>{item.label}</span>
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
