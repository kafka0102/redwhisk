import { AlertTriangle, CheckCircle2, GitBranch } from "lucide-react";
import { useState, type ReactElement } from "react";

import { Badge, Button } from "@/components/ui";
import type { SavedAgentSkillPath } from "../../../../shared/agent-skills/managed-skill-commands";
import type { AgentProfileRecord } from "../../../../shared/commands/agent-profile-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import { WorkflowWizardSkillCard } from "./workflow-wizard-skill-card";
import type {
  WizardLocalCandidate,
  WizardSkillEvaluation,
} from "./workflow-wizard-utils";

export interface WorkflowWizardStepSkillsProps {
  evaluation: WizardSkillEvaluation;
  profiles: readonly AgentProfileRecord[];
  assignments: Readonly<Record<string, number | undefined>>;
  skillErrors: Readonly<Record<string, string>>;
  busySkillKeys: Readonly<Record<string, boolean>>;
  isBatchImportingSkills: boolean;
  onImportSkillFromGit: (
    skillName: string,
    sourceUrl: string,
  ) => Promise<unknown>;
  onImportAllUnreadySkillsFromGit: () => Promise<unknown>;
  onImportSkillFromZip: (skillName: string) => Promise<unknown>;
  onScanLocalSkillsForPrompt: (
    skillName: string,
  ) => Promise<WizardLocalCandidate | null>;
  onImportLocalSkillRef: (
    skillName: string,
    skillPaths: SavedAgentSkillPath[],
  ) => Promise<unknown>;
  onAssignNodeAgent: (nodeId: string, profileId: number) => void;
  onTrimNodeAndJumpToStep1: (nodeId: string) => void;
}

export function WorkflowWizardStepSkills({
  evaluation,
  profiles,
  assignments,
  skillErrors,
  busySkillKeys,
  isBatchImportingSkills,
  onImportSkillFromGit,
  onImportAllUnreadySkillsFromGit,
  onImportSkillFromZip,
  onScanLocalSkillsForPrompt,
  onImportLocalSkillRef,
  onAssignNodeAgent,
  onTrimNodeAndJumpToStep1,
}: WorkflowWizardStepSkillsProps): ReactElement {
  const { t } = useI18n();
  const [candidatesByKey, setCandidatesByKey] = useState<
    Record<string, WizardLocalCandidate | null>
  >({});

  const hasBatchGitTargets = evaluation.items.some(
    (item) => item.status !== "ready" && item.gitUrl.trim().length > 0,
  );
  const enabledProfiles = profiles.filter((profile) => profile.enabled);

  async function handleScan(
    skillName: string,
    skillKey: string,
  ): Promise<void> {
    const candidate = await onScanLocalSkillsForPrompt(skillName);
    setCandidatesByKey((curr) => ({ ...curr, [skillKey]: candidate }));
  }

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Badge
          variant="outline"
          className="border-[var(--color-success)] text-[var(--color-success)]"
        >
          {t("studio.workflows.wizard.skillStatReady", {
            count: evaluation.readyCount,
          })}
        </Badge>
        <Badge
          variant="outline"
          className="border-[var(--color-danger)] text-[var(--color-danger)]"
        >
          {t("studio.workflows.wizard.skillStatMissing", {
            count: evaluation.missingCount,
          })}
        </Badge>
        <Badge
          variant="outline"
          className="border-[var(--color-warning)] text-[var(--color-warning)]"
        >
          {t("studio.workflows.wizard.skillStatIncompatible", {
            count: evaluation.incompatibleCount,
          })}
        </Badge>
      </div>

      {evaluation.allReady ? (
        <div className="flex items-center gap-2 rounded-[var(--radius-card)] border border-[var(--color-success)] bg-[var(--color-success-muted)] px-3 py-2 text-xs text-[var(--color-success)]">
          <CheckCircle2 className="size-4 shrink-0" />
          <span>
            {evaluation.items.length === 0
              ? t("studio.workflows.wizard.skillsNoneRequiredHint")
              : t("studio.workflows.wizard.skillsAllReadyHint")}
          </span>
        </div>
      ) : (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card)] border border-[var(--color-danger-border)] bg-[var(--color-danger-muted)] px-3 py-2.5 text-xs text-[var(--color-danger)]"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="size-4 shrink-0" />
            <span>{t("studio.workflows.wizard.skillsBlockedHint")}</span>
          </span>
          {hasBatchGitTargets ? (
            <Button
              type="button"
              size="sm"
              disabled={isBatchImportingSkills}
              onClick={() => void onImportAllUnreadySkillsFromGit()}
            >
              <GitBranch className="size-3.5" />
              {isBatchImportingSkills
                ? t("studio.workflows.wizard.batchImportingGit")
                : t("studio.workflows.wizard.batchImportGit")}
            </Button>
          ) : null}
        </div>
      )}

      <div className="grid gap-3">
        {evaluation.items.map((item) => {
          const skillKey = item.skillName.trim().toLowerCase();
          return (
            <WorkflowWizardSkillCard
              key={skillKey}
              item={item}
              skillKey={skillKey}
              enabledProfiles={enabledProfiles}
              assignments={assignments}
              errorMessage={skillErrors[skillKey]}
              isBusy={
                Boolean(busySkillKeys[skillKey]) || isBatchImportingSkills
              }
              hasScanResult={Object.prototype.hasOwnProperty.call(
                candidatesByKey,
                skillKey,
              )}
              candidate={candidatesByKey[skillKey]}
              onImportSkillFromGit={onImportSkillFromGit}
              onImportSkillFromZip={onImportSkillFromZip}
              onScan={handleScan}
              onImportLocalSkillRef={onImportLocalSkillRef}
              onAssignNodeAgent={onAssignNodeAgent}
              onTrimNodeAndJumpToStep1={onTrimNodeAndJumpToStep1}
            />
          );
        })}
      </div>
    </div>
  );
}
