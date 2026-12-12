import { Fragment, useState } from "react";

import { Badge, Card, CardContent, Separator, Switch } from "@/components/ui";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import { useI18n } from "../../shared/i18n/i18n";
import type {
  IssueBoardStageSettingsRecord,
  UpdateIssueBoardStageSettingsInput,
} from "../../shared/issues/issue-board-stage-commands";
import {
  getEnabledStages,
  ISSUE_STAGES,
} from "../../shared/issues/issue-stages";
import { useIssueBoardStageSettings } from "../../shared/issues/use-issue-board-stage-settings";
import {
  SettingsIssueBoardDisableDialog,
  type PendingBoardStageDisable,
} from "./settings-issue-board-disable-dialog";

type OptionalStageKey = "planning" | "blocked" | "cancelled";
type OptionalStageEnabledKey =
  | "enablePlanningStage"
  | "enableBlockedStage"
  | "enableCancelledStage";
type OptionalStageCountKey =
  | "planningCount"
  | "blockedCount"
  | "cancelledCount";

const OPTIONAL_STAGE_META: Record<
  OptionalStageKey,
  {
    enabledKey: OptionalStageEnabledKey;
    countKey: OptionalStageCountKey;
    titleKey: string;
    descriptionKey: string;
  }
> = {
  planning: {
    enabledKey: "enablePlanningStage",
    countKey: "planningCount",
    titleKey: "settings.issueBoard.enablePlanningTitle",
    descriptionKey: "settings.issueBoard.enablePlanningDescription",
  },
  blocked: {
    enabledKey: "enableBlockedStage",
    countKey: "blockedCount",
    titleKey: "settings.issueBoard.enableBlockedTitle",
    descriptionKey: "settings.issueBoard.enableBlockedDescription",
  },
  cancelled: {
    enabledKey: "enableCancelledStage",
    countKey: "cancelledCount",
    titleKey: "settings.issueBoard.enableCancelledTitle",
    descriptionKey: "settings.issueBoard.enableCancelledDescription",
  },
};

function isOptionalStageKey(key: string): key is OptionalStageKey {
  return key === "planning" || key === "blocked" || key === "cancelled";
}

function buildUpdateInput(
  settings: IssueBoardStageSettingsRecord,
  enabledKey: OptionalStageEnabledKey,
  nextEnabled: boolean,
  confirmMigrateToBacklog: boolean,
): UpdateIssueBoardStageSettingsInput {
  return {
    enablePlanningStage: settings.enablePlanningStage,
    enableBlockedStage: settings.enableBlockedStage,
    enableCancelledStage: settings.enableCancelledStage,
    [enabledKey]: nextEnabled,
    confirmMigrateToBacklog,
  };
}

export function SettingsIssueBoardPanel() {
  const { t } = useI18n();
  const { settings, isLoading, isSaving, error, saveSettings } =
    useIssueBoardStageSettings();
  const [pendingDisable, setPendingDisable] =
    useState<PendingBoardStageDisable | null>(null);

  const enabledStages = getEnabledStages(settings);
  const optionalStages = ISSUE_STAGES.filter((stage) =>
    isOptionalStageKey(stage.key),
  );

  async function handleToggleStage(
    stageKey: OptionalStageKey,
    nextEnabled: boolean,
  ): Promise<void> {
    const meta = OPTIONAL_STAGE_META[stageKey];
    const activeCount = settings[meta.countKey];
    if (!nextEnabled && stageKey !== "cancelled" && activeCount > 0) {
      setPendingDisable({
        stage: stageKey,
        count: activeCount,
      });
      return;
    }

    await saveSettings(
      buildUpdateInput(settings, meta.enabledKey, nextEnabled, false),
    );
  }

  async function handleConfirmDisable(
    target: PendingBoardStageDisable,
  ): Promise<void> {
    const meta = OPTIONAL_STAGE_META[target.stage];
    await saveSettings(
      buildUpdateInput(settings, meta.enabledKey, false, true),
    );
    setPendingDisable(null);
  }

  return (
    <>
      <Card className="settings-board-card">
        <CardContent className="grid gap-4 p-5">
          <div className="settings-board-card__head">
            <h4 className="settings-board-card__title">
              {t("settings.issueBoard.stageOrderTitle")}
            </h4>
            <Badge variant="secondary">
              {t("settings.issueBoard.enabledColumnsBadge", {
                count: enabledStages.length,
              })}
            </Badge>
          </div>

          <ul
            aria-label={t("settings.issueBoard.previewLabel")}
            className="settings-board-preview"
          >
            {enabledStages.map((stage, index) => (
              <li key={stage.key} className="settings-board-preview__item">
                {index > 0 ? (
                  <span
                    aria-hidden="true"
                    className="settings-board-preview__arrow"
                  >
                    →
                  </span>
                ) : null}
                <Badge variant="outline" className="settings-board-stage-pill">
                  <span
                    aria-hidden="true"
                    className={`settings-board-stage-dot settings-board-stage-dot--${stage.key}`}
                  />
                  <span>{t(stage.labelKey)}</span>
                </Badge>
              </li>
            ))}
          </ul>

          <Separator />

          <div className="settings-board-stages">
            {optionalStages.map((stage, index) => {
              const key = stage.key as OptionalStageKey;
              const meta = OPTIONAL_STAGE_META[key];
              const checked = settings[meta.enabledKey];
              const count = settings[meta.countKey];
              const title = t(meta.titleKey);
              return (
                <Fragment key={key}>
                  {index > 0 ? <Separator /> : null}
                  <div className="settings-board-stage-row">
                    <div className="settings-board-stage-row__info">
                      <span className="settings-board-stage-row__title">
                        {title}
                      </span>
                      <p className="settings-board-stage-row__description">
                        {t(meta.descriptionKey, { count })}
                      </p>
                    </div>
                    <Switch
                      aria-label={title}
                      checked={checked}
                      disabled={isLoading || isSaving}
                      onCheckedChange={(nextChecked) => {
                        void handleToggleStage(key, nextChecked);
                      }}
                    />
                  </div>
                </Fragment>
              );
            })}
          </div>
        </CardContent>
      </Card>

      {error ? (
        <p className="text-xs text-destructive" role="alert">
          {getCommandErrorMessage(error, t)}
        </p>
      ) : null}

      <SettingsIssueBoardDisableDialog
        isSubmitting={isSaving}
        target={pendingDisable}
        onCancel={() => {
          setPendingDisable(null);
        }}
        onConfirm={(target) => {
          void handleConfirmDisable(target);
        }}
      />
    </>
  );
}
