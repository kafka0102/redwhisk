import { Info } from "lucide-react";
import type { ReactElement } from "react";

import {
  Badge,
  Button,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui";
import type {
  TuiHookAgentKind,
  TuiHookRegistrationStatus,
} from "../../../shared/commands/tui-hook-commands";
import { useI18n } from "../../../shared/i18n/i18n";

interface StudioAgentTuiHookCardProps {
  agent: TuiHookAgentKind;
  status: TuiHookRegistrationStatus | null;
  onInstall: (agent: TuiHookAgentKind) => void;
  onUninstall: (agent: TuiHookAgentKind) => void;
  onEnableCodexHooks: () => void;
  onRecheck: () => void;
}

export function StudioAgentTuiHookCard({
  agent,
  status,
  onInstall,
  onUninstall,
  onEnableCodexHooks,
  onRecheck,
}: StudioAgentTuiHookCardProps): ReactElement {
  const { t } = useI18n();
  const registered = getRegisteredFlag(agent, status);
  const outdated = getOutdatedFlag(agent, status);
  const featureDisabled =
    agent === "codex" && status !== null && !status.codexHooksFeatureEnabled;
  const installDisabled = status?.channelAvailable === false;

  const statusBadgeText = outdated
    ? t("settings.tuiHookStatusOutdated")
    : registered
      ? t("settings.tuiHookStatusRegistered")
      : t("settings.tuiHookStatusUnregistered");

  const statusDetail = outdated
    ? t("settings.tuiHookOutdatedNotice")
    : registered
      ? t("settings.tuiHookStatusTrustMayBeRequired")
      : null;

  const primaryActionLabel = outdated
    ? t("settings.tuiHookUpdate")
    : registered
      ? t("studio.agents.tuiHookReregister")
      : t("studio.agents.tuiHookRegisterNow");

  const helpText = [
    t("settings.tuiHookScopeNotice"),
    t("settings.tuiHookTrustNotice"),
    t("settings.tuiHookKeepOthersNotice"),
    ...(status && !status.channelAvailable
      ? [t("settings.tuiHookChannelUnavailable")]
      : []),
  ].join(" ");

  return (
    <TooltipProvider>
      <div className="studio-card">
        <div className="studio-card__head">
          <div className="flex items-center gap-1.5">
            <span>{t("studio.agents.tuiHookCardTitle")}</span>
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={t("settings.tuiHookHelpLabel")}
                    className="grid size-4 place-items-center rounded-full border border-border text-muted-foreground"
                  >
                    <Info aria-hidden="true" className="size-3" />
                  </button>
                }
              />
              <TooltipContent className="block max-w-xs">
                {helpText}
              </TooltipContent>
            </Tooltip>
          </div>
          <div className="flex items-center gap-1.5">
            {featureDisabled ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={onEnableCodexHooks}
                    >
                      {t("settings.tuiHookEnableFeatureShort")}
                    </Button>
                  }
                />
                <TooltipContent>
                  {t("settings.tuiHookEnableFeature")}
                </TooltipContent>
              </Tooltip>
            ) : null}
            {registered ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => onUninstall(agent)}
              >
                {t("settings.tuiHookUninstall")}
              </Button>
            ) : null}
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={installDisabled}
              onClick={() => onInstall(agent)}
            >
              {primaryActionLabel}
            </Button>
            <Button type="button" size="xs" variant="ghost" onClick={onRecheck}>
              {t("settings.tuiHookRecheck")}
            </Button>
          </div>
        </div>
        <div className="studio-card__body">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] text-muted-foreground">
              {t("studio.agents.tuiHookDescription")}
            </span>
            <div className="flex items-center gap-1.5">
              {featureDisabled ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Badge
                        variant="outline"
                        className="border-[var(--color-danger-border)] text-[var(--color-danger)]"
                      >
                        {t("settings.tuiHookFeatureShort")}
                      </Badge>
                    }
                  />
                  <TooltipContent>
                    {t("settings.tuiHookFeatureDisabled")}
                  </TooltipContent>
                </Tooltip>
              ) : null}
              {statusDetail ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Badge
                        variant={
                          registered && !outdated ? "secondary" : "outline"
                        }
                        className={
                          registered && !outdated
                            ? "cursor-help border-[var(--color-lane-review-marker)]/35 text-[var(--color-success)]"
                            : "cursor-help border-[var(--color-danger-border)] text-[var(--color-danger)]"
                        }
                      >
                        {statusBadgeText}
                      </Badge>
                    }
                  />
                  <TooltipContent>{statusDetail}</TooltipContent>
                </Tooltip>
              ) : (
                <Badge
                  variant="outline"
                  className="border-[var(--color-danger-border)] text-[var(--color-danger)]"
                >
                  {statusBadgeText}
                </Badge>
              )}
            </div>
          </div>
          {status && !status.channelAvailable ? (
            <p className="text-xs text-muted-foreground" role="status">
              {t("settings.tuiHookChannelShort")}
            </p>
          ) : null}
        </div>
      </div>
    </TooltipProvider>
  );
}

function getRegisteredFlag(
  agent: TuiHookAgentKind,
  status: TuiHookRegistrationStatus | null,
): boolean {
  if (!status) return false;
  if (agent === "codex") return status.codexRegistered;
  if (agent === "grok") return status.grokRegistered;
  return status.antigravityRegistered;
}

function getOutdatedFlag(
  agent: TuiHookAgentKind,
  status: TuiHookRegistrationStatus | null,
): boolean {
  if (!status) return false;
  if (agent === "codex") return status.codexHooksOutdated;
  if (agent === "grok") return status.grokHooksOutdated;
  return status.antigravityHooksOutdated;
}
