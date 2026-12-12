import type { ReactNode } from "react";

import { Empty, EmptyTitle } from "@/components/ui";
import { useI18n } from "../../shared/i18n/i18n";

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
