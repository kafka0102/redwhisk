import type { ReactNode } from "react";

import { Empty, EmptyTitle } from "@/components/ui";
import { useI18n } from "../../shared/i18n/i18n";
import type { SettingsScopeFilter } from "./unified-settings-types";

export function SettingsContentFrame({
  children,
  headerAction,
  label,
  sectionClassKey,
}: {
  children: ReactNode;
  headerAction?: ReactNode;
  label: string;
  sectionClassKey: string;
}) {
  return (
    <section
      className={`settings-section settings-section--${sectionClassKey}`}
      aria-label={label}
    >
      <div className="settings-section__header">
        <h3>{label}</h3>
        {headerAction}
      </div>
      <div className="settings-section__body">{children}</div>
    </section>
  );
}

export function ScopeFilterBar({
  hasProject,
  value,
  onChange,
}: {
  hasProject: boolean;
  value: SettingsScopeFilter;
  onChange: (next: SettingsScopeFilter) => void;
}) {
  const { t } = useI18n();
  const options: ReadonlyArray<{ value: SettingsScopeFilter; label: string }> =
    hasProject
      ? [
          { value: "all", label: t("settings.unified.scopeAll") },
          { value: "global", label: t("settings.unified.scopeGlobal") },
          {
            value: "project",
            label: t("settings.unified.scopeCurrentProject"),
          },
        ]
      : [{ value: "global", label: t("settings.unified.scopeGlobal") }];

  return (
    <div
      className="settings-scope-filter"
      role="group"
      aria-label={t("settings.unified.scopeFilterLabel")}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className="settings-scope-filter__button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function NoProjectEmptyState() {
  const { t } = useI18n();
  return (
    <Empty className="min-h-40 border border-border">
      <EmptyTitle>{t("settings.unified.noProjectTitle")}</EmptyTitle>
      <p className="m-0 max-w-md text-xs text-muted-foreground">
        {t("settings.unified.noProjectDescription")}
      </p>
    </Empty>
  );
}
