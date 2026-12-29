import { Check } from "lucide-react";
import { useState, type ReactElement } from "react";

import { Badge, Button } from "@/components/ui";
import { cn } from "@/lib/utils";
import type { AgentProfileRecord } from "../../../../shared/commands/agent-profile-commands";
import type { AgentTeamRecord } from "../../../../shared/commands/agent-team-commands";
import type {
  CreateWorkflowFromWizardResult,
  WorkflowDefinitionRecord,
  WorkflowTemplateDescriptor,
} from "../../../../shared/commands/workflow-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import { BackButton } from "../../../../shared/layout/back-button";
import { useWorkflowTemplateWizard } from "./use-workflow-template-wizard";
import { WorkflowWizardStepAgents } from "./workflow-wizard-step-agents";
import { WorkflowWizardStepReview } from "./workflow-wizard-step-review";
import { WorkflowWizardStepSkills } from "./workflow-wizard-step-skills";
import { WorkflowWizardStepTemplate } from "./workflow-wizard-step-template";
import type { WizardStepNumber } from "./workflow-wizard-utils";

export interface StudioWorkflowWizardProps {
  teams: readonly AgentTeamRecord[];
  profiles: readonly AgentProfileRecord[];
  templates: readonly WorkflowTemplateDescriptor[];
  onBack: () => void;
  onCreated: (result: CreateWorkflowFromWizardResult) => void;
  onGenericCreated: (workflow: WorkflowDefinitionRecord) => void;
}

function getStepButtonClass(isActive: boolean, isUnlocked: boolean): string {
  if (isActive) {
    return "border-[var(--color-accent)] bg-[var(--color-surface-panel)] font-semibold text-foreground";
  }
  if (isUnlocked) {
    return "text-foreground hover:bg-[var(--color-surface-muted)]";
  }
  return "cursor-not-allowed text-muted-foreground opacity-60";
}

function getStepCircleClass(isActive: boolean, isCompleted: boolean): string {
  if (isActive) {
    return "border-[var(--color-accent)] bg-[var(--color-accent)] text-primary-foreground";
  }
  if (isCompleted) {
    return "border-[var(--color-success)] text-[var(--color-success)]";
  }
  return "";
}

const STEP_NUMBERS: readonly WizardStepNumber[] = [1, 2, 3, 4];

export function StudioWorkflowWizard({
  teams,
  profiles,
  templates,
  onBack,
  onCreated,
  onGenericCreated,
}: StudioWorkflowWizardProps): ReactElement {
  const { t } = useI18n();
  const [genericErrorDismissed, setGenericErrorDismissed] = useState(false);

  const wizard = useWorkflowTemplateWizard({
    initialTeams: teams,
    initialProfiles: profiles,
    templates,
    onCreated,
    onGenericCreated,
  });

  const isGeneric = wizard.selectedSuiteKey === "generic";
  const isBusy = wizard.isSubmitting || wizard.isSubmittingGeneric;
  const canSubmitStep4 =
    wizard.enabledNodes.length > 0 &&
    wizard.workflowName.trim().length > 0 &&
    wizard.teamName.trim().length > 0 &&
    wizard.agentEvaluation.ok &&
    wizard.skillEvaluation.allReady;

  const stepLabels: Record<WizardStepNumber, string> = {
    1: t("studio.workflows.wizard.step1Label"),
    2: t("studio.workflows.wizard.step2Label"),
    3: t("studio.workflows.wizard.step3Label"),
    4: t("studio.workflows.wizard.step4Label"),
  };

  function resolveGateHint(): string | null {
    if (isGeneric) return null;
    switch (wizard.step) {
      case 1:
        return wizard.enabledNodes.length === 0
          ? t("studio.workflows.wizard.gateStep1Blocked")
          : null;
      case 2:
        return !wizard.agentEvaluation.ok
          ? t("studio.workflows.wizard.gateStep2Blocked")
          : null;
      case 3:
        return !wizard.skillEvaluation.allReady
          ? t("studio.workflows.wizard.gateStep3Blocked")
          : null;
      case 4:
        return !canSubmitStep4
          ? t("studio.workflows.wizard.gateStep4Blocked")
          : null;
    }
  }

  function renderPrimaryButton(): ReactElement {
    if (isGeneric) {
      const disabled =
        wizard.genericTeamId === null ||
        teams.length === 0 ||
        !wizard.genericTemplateKey ||
        wizard.isSubmittingGeneric;
      return (
        <Button
          type="button"
          disabled={disabled}
          onClick={() => {
            setGenericErrorDismissed(false);
            void wizard.submitGenericWorkflow();
          }}
        >
          {wizard.isSubmittingGeneric
            ? t("studio.workflows.creating")
            : t("studio.workflows.wizard.genericSubmit")}
        </Button>
      );
    }

    if (wizard.step === 1) {
      return (
        <Button
          type="button"
          disabled={wizard.enabledNodes.length === 0}
          onClick={() => wizard.goNext()}
        >
          {t("studio.workflows.wizard.nextToAgents")}
        </Button>
      );
    }

    if (wizard.step === 2) {
      return (
        <Button
          type="button"
          disabled={!wizard.agentEvaluation.ok}
          onClick={() => wizard.goNext()}
        >
          {t("studio.workflows.wizard.nextToSkills")}
        </Button>
      );
    }

    if (wizard.step === 3) {
      return (
        <Button
          type="button"
          disabled={!wizard.skillEvaluation.allReady}
          onClick={() => wizard.goNext()}
        >
          {t("studio.workflows.wizard.nextToReview")}
        </Button>
      );
    }

    return (
      <Button
        type="button"
        disabled={!canSubmitStep4 || wizard.isSubmitting}
        onClick={() => void wizard.submitWizard()}
      >
        {wizard.isSubmitting
          ? t("studio.workflows.wizard.submitting")
          : t("studio.workflows.wizard.submit")}
      </Button>
    );
  }

  const gateHint = resolveGateHint();

  return (
    <>
      <div className="studio-section__header">
        <div className="studio-section__header-left">
          <BackButton onClick={onBack} disabled={isBusy} />
          <h3>{t("studio.workflows.wizard.pageTitle")}</h3>
          {wizard.activeSuite ? (
            <>
              <Badge variant="outline">{wizard.activeSuite.name}</Badge>
              {wizard.activeWorkflow ? (
                <Badge variant="secondary">{wizard.activeWorkflow.name}</Badge>
              ) : null}
            </>
          ) : null}
        </div>
      </div>

      <div className="studio-section__body">
        {wizard.loadState === "loading" ? (
          <p className="grid min-h-32 place-items-center text-xs text-muted-foreground">
            {t("studio.workflows.wizard.loading")}
          </p>
        ) : wizard.loadState === "error" ? (
          <div className="flex flex-wrap items-center gap-3 rounded-[var(--radius-card)] border border-[var(--color-danger-border)] bg-[var(--color-surface)] p-4">
            <p role="alert" className="text-xs text-[var(--color-danger)]">
              {wizard.loadError}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void wizard.reload()}
            >
              {t("studio.workflows.loadRetry")}
            </Button>
          </div>
        ) : (
          <div className="grid min-w-0 gap-5">
            {isGeneric ? (
              <p className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface-panel)] px-3 py-2 text-xs text-muted-foreground">
                {t("studio.workflows.wizard.genericSingleStepHint")}
              </p>
            ) : (
              <nav
                aria-label={t("studio.workflows.wizard.stepsAria")}
                className="grid grid-cols-[repeat(4,minmax(0,1fr))] gap-2"
              >
                {STEP_NUMBERS.map((stepNum) => {
                  const isActive = wizard.step === stepNum;
                  const isUnlocked = stepNum <= wizard.unlockedStep;
                  const isCompleted =
                    stepNum < wizard.unlockedStep && !isActive;

                  return (
                    <button
                      key={stepNum}
                      type="button"
                      disabled={!isUnlocked || wizard.isSubmitting}
                      aria-current={isActive ? "step" : undefined}
                      onClick={() => wizard.goToStep(stepNum)}
                      className={cn(
                        "flex min-w-0 items-center gap-2 rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-left text-xs transition-colors",
                        getStepButtonClass(isActive, isUnlocked),
                      )}
                    >
                      <span
                        className={cn(
                          "grid size-5 shrink-0 place-items-center rounded-full border text-[11px]",
                          getStepCircleClass(isActive, isCompleted),
                        )}
                      >
                        {isCompleted ? <Check className="size-3" /> : stepNum}
                      </span>
                      <span className="truncate">
                        {`${stepNum}. ${stepLabels[stepNum]}`}
                      </span>
                    </button>
                  );
                })}
              </nav>
            )}

            {wizard.step === 1 ? (
              <WorkflowWizardStepTemplate
                suites={wizard.suites}
                selectedSuiteKey={wizard.selectedSuiteKey}
                selectedWorkflowTypeKey={wizard.selectedWorkflowTypeKey}
                activeSuite={wizard.activeSuite}
                activeWorkflow={wizard.activeWorkflow}
                enabledNodeIds={wizard.enabledNodeIds}
                enabledNodes={wizard.enabledNodes}
                templates={templates}
                teams={teams}
                genericTemplateKey={wizard.genericTemplateKey}
                genericWorkflowName={wizard.genericWorkflowName}
                genericTeamId={wizard.genericTeamId}
                genericError={
                  genericErrorDismissed ? null : wizard.genericError
                }
                isSubmittingGeneric={wizard.isSubmittingGeneric}
                onSelectSuite={(suiteKey) => {
                  setGenericErrorDismissed(true);
                  wizard.selectSuite(suiteKey);
                }}
                onSelectWorkflowType={wizard.selectWorkflowType}
                onToggleOptionalNode={wizard.toggleOptionalNode}
                onSelectGenericTemplate={(templateKey) => {
                  setGenericErrorDismissed(true);
                  wizard.selectGenericTemplate(templateKey);
                }}
                onChangeGenericWorkflowName={(name) => {
                  setGenericErrorDismissed(true);
                  wizard.setGenericWorkflowName(name);
                }}
                onChangeGenericTeamId={(teamId) => {
                  setGenericErrorDismissed(true);
                  wizard.setGenericTeamId(teamId);
                }}
              />
            ) : wizard.step === 2 ? (
              <WorkflowWizardStepAgents
                profiles={wizard.profiles}
                probeByProfileId={wizard.probeByProfileId}
                unconfiguredClis={wizard.unconfiguredClis}
                isRecheckingClis={wizard.isRecheckingClis}
                enabledNodes={wizard.enabledNodes}
                assignments={wizard.assignments}
                hasAnyProfile={wizard.agentEvaluation.hasAnyProfile}
                manualTestResult={wizard.manualTestResult}
                manualTestError={wizard.manualTestError}
                manualAgentError={wizard.manualAgentError}
                onRecheckLocalClis={wizard.recheckLocalClis}
                onAddDiscoveredCli={wizard.addDiscoveredCli}
                onTestManualAgentCommand={wizard.testManualAgentCommand}
                onCreateManualAgent={wizard.createManualAgent}
                onAssignNodeAgent={wizard.assignNodeAgent}
                onApplyAgentToAllNodes={wizard.applyAgentToAllNodes}
                onRestoreRecommendedAgents={wizard.restoreRecommendedAgents}
              />
            ) : wizard.step === 3 ? (
              <WorkflowWizardStepSkills
                evaluation={wizard.skillEvaluation}
                profiles={wizard.profiles}
                assignments={wizard.assignments}
                skillErrors={wizard.skillErrors}
                busySkillKeys={wizard.busySkillKeys}
                isBatchImportingSkills={wizard.isBatchImportingSkills}
                onImportSkillFromGit={wizard.importSkillFromGit}
                onImportAllUnreadySkillsFromGit={
                  wizard.importAllUnreadySkillsFromGit
                }
                onImportSkillFromZip={wizard.importSkillFromZip}
                onScanLocalSkillsForPrompt={wizard.scanLocalSkillsForPrompt}
                onImportLocalSkillRef={wizard.importLocalSkillRef}
                onAssignNodeAgent={wizard.assignNodeAgent}
                onTrimNodeAndJumpToStep1={wizard.trimNodeAndJumpToStep1}
              />
            ) : (
              <WorkflowWizardStepReview
                workflowName={wizard.workflowName}
                teamName={wizard.teamName}
                enabledNodes={wizard.enabledNodes}
                assignments={wizard.assignments}
                profiles={wizard.profiles}
                selectedReviewNodeId={wizard.selectedReviewNodeId}
                instructionOverrides={wizard.instructionOverrides}
                commandOverrides={wizard.commandOverrides}
                isSubmitting={wizard.isSubmitting}
                onChangeWorkflowName={wizard.setWorkflowName}
                onChangeTeamName={wizard.setTeamName}
                onSelectReviewNode={wizard.setSelectedReviewNodeId}
                onUpdateNodePrompt={wizard.updateNodePrompt}
                onResetNodePrompt={wizard.resetNodePrompt}
              />
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-border)] pt-3">
              <div className="min-w-0">
                {wizard.step === 4 && wizard.submitError ? (
                  <p
                    role="alert"
                    className="text-xs text-[var(--color-danger)]"
                  >
                    {wizard.submitError}
                  </p>
                ) : gateHint ? (
                  <p className="text-xs text-muted-foreground">{gateHint}</p>
                ) : null}
              </div>

              <div className="flex items-center gap-2">
                {wizard.step > 1 ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={wizard.isSubmitting}
                    onClick={() => wizard.goPrev()}
                  >
                    {t("studio.workflows.wizard.prevStep")}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="outline"
                  disabled={isBusy}
                  onClick={onBack}
                >
                  {t("studio.workflows.createCancel")}
                </Button>
                {renderPrimaryButton()}
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
