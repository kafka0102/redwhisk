import {
  AlertTriangle,
  CheckCircle2,
  FolderSearch,
  GitBranch,
  Scissors,
  Upload,
  XCircle,
} from "lucide-react";
import type { ReactElement } from "react";

import {
  Badge,
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui";
import { cn } from "@/lib/utils";
import type { SavedAgentSkillPath } from "../../../../shared/agent-skills/managed-skill-commands";
import { formatAgentTypeLabel } from "../../../../shared/agents/agent-visuals";
import type { AgentProfileRecord } from "../../../../shared/commands/agent-profile-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import {
  skillCoversAgentType,
  type WizardLocalCandidate,
  type WizardSkillRequirementItem,
} from "./workflow-wizard-utils";

export interface WorkflowWizardSkillCardProps {
  item: WizardSkillRequirementItem;
  skillKey: string;
  enabledProfiles: readonly AgentProfileRecord[];
  assignments: Readonly<Record<string, number | undefined>>;
  errorMessage: string | undefined;
  isBusy: boolean;
  hasScanResult: boolean;
  candidate: WizardLocalCandidate | null | undefined;
  onImportSkillFromGit: (
    skillName: string,
    sourceUrl: string,
  ) => Promise<unknown>;
  onImportSkillFromZip: (skillName: string) => Promise<unknown>;
  onScan: (skillName: string, skillKey: string) => Promise<void>;
  onImportLocalSkillRef: (
    skillName: string,
    skillPaths: SavedAgentSkillPath[],
  ) => Promise<unknown>;
  onAssignNodeAgent: (nodeId: string, profileId: number) => void;
  onTrimNodeAndJumpToStep1: (nodeId: string) => void;
}

export function WorkflowWizardSkillCard({
  item,
  skillKey,
  enabledProfiles,
  assignments,
  errorMessage,
  isBusy,
  hasScanResult,
  candidate,
  onImportSkillFromGit,
  onImportSkillFromZip,
  onScan,
  onImportLocalSkillRef,
  onAssignNodeAgent,
  onTrimNodeAndJumpToStep1,
}: WorkflowWizardSkillCardProps): ReactElement {
  const { t, locale } = useI18n();
  const listSeparator = locale === "zh" ? "、" : ", ";
  const optionalNodes = item.affectedNodes.filter((node) => node.optional);
  const affectedNodesText = item.affectedNodes
    .map((node) => node.nodeName)
    .join(listSeparator);
  const savedSkill = item.savedSkill;
  const incompatibleNodes =
    item.status === "incompatible" && savedSkill !== null
      ? item.affectedNodes.filter(
          (node) =>
            node.agentType !== null &&
            !skillCoversAgentType(savedSkill, node.agentType),
        )
      : [];
  const compatibleProfiles =
    savedSkill === null
      ? []
      : enabledProfiles.filter((profile) =>
          skillCoversAgentType(savedSkill, profile.agentType),
        );

  return (
    <article
      data-testid={`wizard-skill-card-${skillKey}`}
      className="grid gap-2.5 rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3.5"
    >
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-[13px] font-semibold">
            {item.skillName}
          </span>
          <Badge
            variant="outline"
            className={cn(
              "gap-1",
              item.status === "ready" &&
                "border-[var(--color-success)] bg-[var(--color-success-muted)] text-[var(--color-success)]",
              item.status === "missing" &&
                "border-[var(--color-danger-border)] bg-[var(--color-danger-muted)] text-[var(--color-danger)]",
              item.status === "incompatible" &&
                "border-[var(--color-warning)] bg-[var(--color-warning-muted)] text-[var(--color-warning)]",
            )}
          >
            {item.status === "ready" ? (
              <CheckCircle2 className="size-3" />
            ) : item.status === "missing" ? (
              <XCircle className="size-3" />
            ) : (
              <AlertTriangle className="size-3" />
            )}
            {item.status === "ready"
              ? t("studio.workflows.wizard.skillStatusReady")
              : item.status === "missing"
                ? t("studio.workflows.wizard.skillStatusMissing")
                : t("studio.workflows.wizard.skillStatusIncompatible")}
          </Badge>
          {item.sourceKind ? (
            <Badge variant="secondary">
              {item.sourceKind === "managed"
                ? t("studio.workflows.wizard.skillSourceManaged")
                : t("studio.workflows.wizard.skillSourceLocal")}
            </Badge>
          ) : null}
        </div>
        {item.summary ? (
          <p className="text-xs text-muted-foreground">{item.summary}</p>
        ) : null}
        <p className="text-[11.5px] text-muted-foreground">
          {t("studio.workflows.wizard.skillAffectedNodes", {
            nodes: affectedNodesText,
          })}
        </p>
      </div>

      {item.status === "incompatible" ? (
        <div className="grid gap-2 border-t border-[var(--color-border)] pt-2.5">
          <p className="text-xs text-[var(--color-warning)]">
            {t("studio.workflows.wizard.skillMissingAgents", {
              agents: item.missingAgentTypes
                .map((agent) => formatAgentTypeLabel(agent))
                .join(listSeparator),
            })}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {item.gitUrl.trim() ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isBusy}
                onClick={() =>
                  void onImportSkillFromGit(item.skillName, item.gitUrl)
                }
              >
                <GitBranch className="size-3.5" />
                {t("studio.workflows.wizard.skillConvertManaged")}
              </Button>
            ) : null}
            {optionalNodes.map((node) => (
              <Button
                key={node.nodeId}
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onTrimNodeAndJumpToStep1(node.nodeId)}
              >
                <Scissors className="size-3.5" />
                {t("studio.workflows.wizard.skillTrimOptionalNode", {
                  node: node.nodeName,
                })}
              </Button>
            ))}
          </div>
          {incompatibleNodes.map((node) => {
            const selectedProfile = compatibleProfiles.find(
              (profile) => profile.id === assignments[node.nodeId],
            );
            return (
              <div
                key={node.nodeId}
                className="flex flex-wrap items-center gap-2 text-xs"
              >
                <span>
                  {t("studio.workflows.wizard.skillSwitchAgentLabel", {
                    node: node.nodeName,
                  })}
                </span>
                {compatibleProfiles.length === 0 ? (
                  <span className="text-muted-foreground">
                    {t("studio.workflows.wizard.skillNoCompatibleAgent")}
                  </span>
                ) : (
                  <Select
                    value={selectedProfile ? String(selectedProfile.id) : ""}
                    onValueChange={(nextValue) =>
                      onAssignNodeAgent(node.nodeId, Number(nextValue))
                    }
                  >
                    <SelectTrigger
                      aria-label={t(
                        "studio.workflows.wizard.skillSwitchAgentLabel",
                        { node: node.nodeName },
                      )}
                      className="w-48"
                    >
                      <SelectValue>
                        {selectedProfile
                          ? selectedProfile.name
                          : t(
                              "studio.workflows.wizard.skillSwitchAgentPlaceholder",
                            )}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {compatibleProfiles.map((profile) => (
                        <SelectItem key={profile.id} value={String(profile.id)}>
                          {profile.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
            );
          })}
        </div>
      ) : null}

      {item.status === "missing" ? (
        <div className="grid gap-2 border-t border-[var(--color-border)] pt-2.5">
          <div className="flex flex-wrap items-center gap-2">
            {item.gitUrl.trim() ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isBusy}
                onClick={() =>
                  void onImportSkillFromGit(item.skillName, item.gitUrl)
                }
              >
                <GitBranch className="size-3.5" />
                {t("studio.workflows.wizard.skillImportGit")}
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isBusy}
              onClick={() => void onImportSkillFromZip(item.skillName)}
            >
              <Upload className="size-3.5" />
              {t("studio.workflows.wizard.skillImportZip")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isBusy}
              onClick={() => void onScan(item.skillName, skillKey)}
            >
              <FolderSearch className="size-3.5" />
              {t("studio.workflows.wizard.skillScanLocal")}
            </Button>
            {optionalNodes.map((node) => (
              <Button
                key={node.nodeId}
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onTrimNodeAndJumpToStep1(node.nodeId)}
              >
                <Scissors className="size-3.5" />
                {t("studio.workflows.wizard.skillTrimOptionalNode", {
                  node: node.nodeName,
                })}
              </Button>
            ))}
          </div>
          {hasScanResult ? (
            candidate ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-panel)] px-3 py-2 text-xs">
                <div className="grid gap-0.5">
                  <span className="text-muted-foreground">
                    {t("studio.workflows.wizard.skillLocalCandidateAgents", {
                      agents: candidate.supportedAgents
                        .map((agent) => formatAgentTypeLabel(agent))
                        .join(listSeparator),
                    })}
                  </span>
                  {candidate.preferredPaths.map((entry) => (
                    <span
                      key={`${entry.agentType}-${entry.path}`}
                      className="font-mono text-[11px]"
                    >
                      {entry.path}
                    </span>
                  ))}
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={isBusy}
                  onClick={() =>
                    void onImportLocalSkillRef(item.skillName, candidate.paths)
                  }
                >
                  {t("studio.workflows.wizard.skillAddLocalRef")}
                </Button>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t("studio.workflows.wizard.skillLocalNotFound")}
              </p>
            )
          ) : null}
        </div>
      ) : null}

      {errorMessage ? (
        <p role="alert" className="text-xs text-[var(--color-danger)]">
          {errorMessage}
        </p>
      ) : null}
    </article>
  );
}
