import { useI18n } from "../i18n/i18n";

export type ScopeFilterValue = "all" | "global" | "project";

export function ScopeFilterBar({
  hasProject,
  value,
  onChange,
}: {
  hasProject: boolean;
  value: ScopeFilterValue;
  onChange: (next: ScopeFilterValue) => void;
}) {
  const { t } = useI18n();
  const options: ReadonlyArray<{ value: ScopeFilterValue; label: string }> =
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
