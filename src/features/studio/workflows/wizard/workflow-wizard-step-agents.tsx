import { Plus, RefreshCw, RotateCcw } from "lucide-react";
import { useState, type ReactElement } from "react";

import {
  Badge,
  Button,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui";
import { cn } from "@/lib/utils";
import type { AgentDisplayMode } from "../../../../shared/agents/agent-display-mode";
import type { AgentType } from "../../../../shared/agents/agent-type";
import { formatAgentTypeLabel } from "../../../../shared/agents/agent-visuals";
import type {
  AgentCommandCheckResult,
  AgentProfileRecord,
} from "../../../../shared/commands/agent-profile-commands";
import type {
  AgentProfileProbeStatus,
  DiscoveredLocalAgentCli,
} from "../../../../shared/commands/studio-agent-commands";
import type { WorkflowTemplateSuiteNode } from "../../../../shared/commands/workflow-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import { WorkflowWizardAgentAddPanel } from "./workflow-wizard-agent-add-panel";
import { getWizardNodeKindLabel } from "./workflow-wizard-node-kind";

export interface WorkflowWizardStepAgentsProps {
  profiles: readonly AgentProfileRecord[];
  probeByProfileId: ReadonlyMap<number, AgentProfileProbeStatus>;
  unconfiguredClis: readonly DiscoveredLocalAgentCli[];
  isRecheckingClis: boolean;
  enabledNodes: readonly WorkflowTemplateSuiteNode[];
  assignments: Readonly<Record<string, number | undefined>>;
  hasAnyProfile: boolean;
  manualTestResult: AgentCommandCheckResult | null;
  manualTestError: string | null;
  manualAgentError: string | null;
  onRecheckLocalClis: () => Promise<unknown>;
  onAddDiscoveredCli: (cli: DiscoveredLocalAgentCli) => Promise<unknown>;
  onTestManualAgentCommand: (input: {
    agentType: AgentType;
    command: string;
  }) => Promise<unknown>;
  onCreateManualAgent: (input: {
    agentType: AgentType;
    name: string;
    command: string;
    displayMode: AgentDisplayMode;
  }) => Promise<AgentProfileRecord | null>;
  onAssignNodeAgent: (nodeId: string, profileId: number) => void;
  onApplyAgentToAllNodes: (profileId: number) => void;
  onRestoreRecommendedAgents: () => void;
}

export function WorkflowWizardStepAgents({
  profiles,
  probeByProfileId,
  unconfiguredClis,
  isRecheckingClis,
  enabledNodes,
  assignments,
  hasAnyProfile,
  manualTestResult,
  manualTestError,
  manualAgentError,
  onRecheckLocalClis,
  onAddDiscoveredCli,
  onTestManualAgentCommand,
  onCreateManualAgent,
  onAssignNodeAgent,
  onApplyAgentToAllNodes,
  onRestoreRecommendedAgents,
}: WorkflowWizardStepAgentsProps): ReactElement {
  const { t } = useI18n();
  const [addPanelOpen, setAddPanelOpen] = useState(false);

  const showAddPanel = !hasAnyProfile || addPanelOpen;
  const enabledProfiles = profiles.filter((profile) => profile.enabled);
  const aiNodes = enabledNodes.filter((node) => node.nodeType !== "script");

  return (
    <div className="grid min-w-0 gap-5">
      <section className="grid min-w-0 gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label>{t("studio.workflows.wizard.agentsSectionTitle")}</Label>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isRecheckingClis}
              onClick={() => void onRecheckLocalClis()}
            >
              <RefreshCw
                className={cn("size-3.5", isRecheckingClis && "animate-spin")}
              />
              {isRecheckingClis
                ? t("studio.workflows.wizard.recheckingClis")
                : t("studio.workflows.wizard.recheckClis")}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setAddPanelOpen((curr) => !curr)}
            >
              <Plus className="size-3.5" />
              {t("studio.workflows.wizard.toggleAddAgent")}
            </Button>
          </div>
        </div>

        {profiles.length === 0 ? (
          <p className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-xs text-muted-foreground">
            {t("studio.workflows.wizard.agentsEmpty")}
          </p>
        ) : (
          <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-2.5">
            {profiles.map((profile) => {
              const probe = probeByProfileId.get(profile.id);
              const isDisabled = !profile.enabled;
              const isUnavailable = !isDisabled && probe?.available === false;
              const dotClass = isDisabled
                ? "bg-muted-foreground"
                : isUnavailable
                  ? "bg-[var(--color-danger)]"
                  : "bg-[var(--color-success)]";
              const statusLabel = isDisabled
                ? t("studio.workflows.wizard.agentStatusDisabled")
                : isUnavailable
                  ? t("studio.workflows.wizard.agentStatusUnavailable")
                  : t("studio.workflows.wizard.agentStatusAvailable");

              return (
                <div
                  key={profile.id}
                  className={cn(
                    "grid min-w-0 gap-1.5 rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3",
                    isDisabled && "opacity-65",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className={cn("size-2 shrink-0 rounded-full", dotClass)}
                      />
                      <span className="truncate text-[13px] font-semibold">
                        {profile.name}
                      </span>
                    </span>
                    <Badge variant="outline">
                      {formatAgentTypeLabel(profile.agentType)}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="truncate font-mono">
                      {profile.command}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span
                        className={cn(
                          isUnavailable && "text-[var(--color-danger)]",
                        )}
                      >
                        {statusLabel}
                      </span>
                      {probe?.version ? <span>{probe.version}</span> : null}
                    </span>
                  </div>
                  {isUnavailable && probe?.errorMessage ? (
                    <p className="text-[11.5px] text-[var(--color-danger)]">
                      {probe.errorMessage}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {showAddPanel ? (
        <WorkflowWizardAgentAddPanel
          unconfiguredClis={unconfiguredClis}
          manualTestResult={manualTestResult}
          manualTestError={manualTestError}
          manualAgentError={manualAgentError}
          onAddDiscoveredCli={onAddDiscoveredCli}
          onTestManualAgentCommand={onTestManualAgentCommand}
          onCreateManualAgent={onCreateManualAgent}
        />
      ) : null}

      <section className="grid gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label>{t("studio.workflows.wizard.nodeAssignmentTitle")}</Label>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onRestoreRecommendedAgents}
            >
              <RotateCcw className="size-3.5" />
              {t("studio.workflows.wizard.restoreRecommended")}
            </Button>
            <Select
              value=""
              disabled={enabledProfiles.length === 0}
              onValueChange={(nextValue) =>
                onApplyAgentToAllNodes(Number(nextValue))
              }
            >
              <SelectTrigger
                aria-label={t("studio.workflows.wizard.applyToAllLabel")}
                className="w-48"
              >
                <SelectValue>
                  {t("studio.workflows.wizard.applyToAllPlaceholder")}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {enabledProfiles.map((profile) => (
                  <SelectItem key={profile.id} value={String(profile.id)}>
                    {profile.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {aiNodes.length === 0 ? (
          <p className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-xs text-muted-foreground">
            {t("studio.workflows.wizard.noAiNodesHint")}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)]">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="border-b border-[var(--color-border)] bg-[var(--color-surface-panel)] text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">
                    {t("studio.workflows.wizard.colNode")}
                  </th>
                  <th className="px-3 py-2 font-medium">
                    {t("studio.workflows.wizard.colType")}
                  </th>
                  <th className="px-3 py-2 font-medium">
                    {t("studio.workflows.wizard.colSkill")}
                  </th>
                  <th className="px-3 py-2 font-medium">
                    {t("studio.workflows.wizard.colRecommended")}
                  </th>
                  <th className="px-3 py-2 font-medium">
                    {t("studio.workflows.wizard.colAssigned")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {aiNodes.map((node) => {
                  const selectedProfile = enabledProfiles.find(
                    (profile) => profile.id === assignments[node.id],
                  );
                  return (
                    <tr
                      key={node.id}
                      className="border-b border-[var(--color-border)] last:border-b-0"
                    >
                      <td className="px-3 py-2 font-medium">{node.name}</td>
                      <td className="px-3 py-2">
                        <Badge variant="outline">
                          {getWizardNodeKindLabel(node.nodeType, t)}
                        </Badge>
                      </td>
                      <td className="px-3 py-2 font-mono text-muted-foreground">
                        {node.requiredSkillName ?? "-"}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {node.recommendedAgentType
                          ? formatAgentTypeLabel(node.recommendedAgentType)
                          : "-"}
                      </td>
                      <td className="px-3 py-2">
                        <Select
                          value={
                            selectedProfile ? String(selectedProfile.id) : ""
                          }
                          disabled={enabledProfiles.length === 0}
                          onValueChange={(nextValue) =>
                            onAssignNodeAgent(node.id, Number(nextValue))
                          }
                        >
                          <SelectTrigger
                            aria-label={node.name}
                            className="w-48"
                          >
                            <SelectValue>
                              {selectedProfile
                                ? selectedProfile.name
                                : t(
                                    "studio.workflows.wizard.unassignedPlaceholder",
                                  )}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            {enabledProfiles.map((profile) => (
                              <SelectItem
                                key={profile.id}
                                value={String(profile.id)}
                              >
                                {profile.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
