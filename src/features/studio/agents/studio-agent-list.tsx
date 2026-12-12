import { ArrowDown, ArrowUp, ChevronDown, ChevronRight } from "lucide-react";
import { useState, type ReactElement } from "react";

import { Button, Switch } from "@/components/ui";
import { getAgentAbbr } from "../../../shared/agents/agent-visuals";
import type { AgentProfileRecord } from "../../../shared/commands/agent-profile-commands";
import type {
  AgentProfileProbeStatus,
  DiscoveredLocalAgentCli,
} from "../../../shared/commands/studio-agent-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import {
  formatAgentVersionLabel,
  toCommandName,
} from "./studio-agent-constants";

interface StudioAgentListProps {
  profiles: readonly AgentProfileRecord[];
  selectedProfileId: number | null;
  probeStatusesById: ReadonlyMap<number, AgentProfileProbeStatus>;
  probeLoaded: boolean;
  unconfiguredClis: readonly DiscoveredLocalAgentCli[];
  onSelect: (profileId: number) => void;
  onMove: (profileId: number, direction: -1 | 1) => void;
  onToggleEnabled: (profile: AgentProfileRecord) => void;
  onAddDiscoveredCli: (cli: DiscoveredLocalAgentCli) => void;
}

export function StudioAgentList({
  profiles,
  selectedProfileId,
  probeStatusesById,
  probeLoaded,
  unconfiguredClis,
  onSelect,
  onMove,
  onToggleEnabled,
  onAddDiscoveredCli,
}: StudioAgentListProps): ReactElement {
  const { t } = useI18n();
  const [discoveredExpanded, setDiscoveredExpanded] = useState(true);

  return (
    <div className="studio-master-col">
      <div
        className="studio-master-list"
        role="list"
        aria-label={t("studio.agents.listLabel")}
      >
        {profiles.map((profile, idx) => {
          const probe = probeLoaded
            ? probeStatusesById.get(profile.id)
            : undefined;
          const isReady = !probeLoaded ? null : (probe?.available ?? false);
          const versionLabel = formatAgentVersionLabel(probe?.version);
          const subtitle = `${toCommandName(profile.command)}${versionLabel ? ` · ${versionLabel}` : ""}`;
          const statusClass =
            isReady === true
              ? "studio-status-dot--ok"
              : isReady === false
                ? "studio-status-dot--err"
                : "";

          return (
            <div
              key={profile.id}
              role="listitem"
              aria-current={profile.id === selectedProfileId ? "true" : "false"}
              className="studio-agent-row"
            >
              <button
                type="button"
                aria-label={profile.name}
                className="studio-agent-row__select"
                onClick={() => onSelect(profile.id)}
              >
                <span className="studio-agent-avatar">
                  {getAgentAbbr(profile.agentType, profile.name)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className={`studio-status-dot ${statusClass}`}
                    />
                    <strong className="truncate text-[12.5px] font-semibold">
                      {profile.name}
                    </strong>
                  </span>
                  <span className="block truncate font-mono text-[11px] text-muted-foreground">
                    {subtitle}
                  </span>
                </span>
              </button>

              <div
                className="flex shrink-0 items-center gap-1"
                onClick={(event) => event.stopPropagation()}
              >
                {idx > 0 ? (
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={t("studio.agents.moveUp", {
                      name: profile.name,
                    })}
                    title={t("studio.agents.moveUpTitle")}
                    onClick={() => onMove(profile.id, -1)}
                  >
                    <ArrowUp className="size-3.5" />
                  </Button>
                ) : null}
                {idx < profiles.length - 1 ? (
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={t("studio.agents.moveDown", {
                      name: profile.name,
                    })}
                    title={t("studio.agents.moveDownTitle")}
                    onClick={() => onMove(profile.id, 1)}
                  >
                    <ArrowDown className="size-3.5" />
                  </Button>
                ) : null}
                <Switch
                  checked={profile.enabled}
                  aria-label={t("studio.agents.enableToggle", {
                    name: profile.name,
                  })}
                  onCheckedChange={() => onToggleEnabled(profile)}
                />
              </div>
            </div>
          );
        })}
      </div>

      {unconfiguredClis.length > 0 ? (
        <div className="studio-card">
          <button
            type="button"
            className="studio-card__head-btn"
            aria-expanded={discoveredExpanded}
            onClick={() => setDiscoveredExpanded((current) => !current)}
          >
            <span>
              {t("studio.agents.discoveredTitle", {
                count: unconfiguredClis.length,
              })}
            </span>
            {discoveredExpanded ? (
              <ChevronDown className="size-3.5 text-muted-foreground" />
            ) : (
              <ChevronRight className="size-3.5 text-muted-foreground" />
            )}
          </button>
          {discoveredExpanded ? (
            <div className="studio-card__body border-t border-border">
              {unconfiguredClis.map((cli) => {
                const versionLabel = formatAgentVersionLabel(cli.version);
                const cliMeta = `${cli.command}${versionLabel ? ` · ${versionLabel}` : ""}`;
                return (
                  <div
                    key={cli.agentType}
                    className="flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-[12.5px] font-semibold">
                        {cli.displayName}
                      </div>
                      <div className="truncate font-mono text-[11px] text-muted-foreground">
                        {cliMeta}
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="xs"
                      aria-label={t("studio.agents.addDiscoveredAria", {
                        name: cli.displayName,
                      })}
                      onClick={() => onAddDiscoveredCli(cli)}
                    >
                      {t("studio.agents.addDiscovered")}
                    </Button>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
