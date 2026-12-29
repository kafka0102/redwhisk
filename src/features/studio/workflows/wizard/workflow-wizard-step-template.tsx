import { Lock } from "lucide-react";
import type { ReactElement } from "react";

import { Badge, Checkbox, Label } from "@/components/ui";
import { cn } from "@/lib/utils";
import { formatAgentTypeLabel } from "../../../../shared/agents/agent-visuals";
import type { AgentTeamRecord } from "../../../../shared/commands/agent-team-commands";
import type {
  WorkflowTemplateDescriptor,
  WorkflowTemplateSuiteDescriptor,
  WorkflowTemplateSuiteNode,
  WorkflowTemplateSuiteWorkflow,
} from "../../../../shared/commands/workflow-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import { getWizardNodeKindLabel } from "./workflow-wizard-node-kind";
import { WorkflowWizardStepGenericForm } from "./workflow-wizard-step-generic-form";
import {
  resolveEffectiveRejectTarget,
  type WizardSuiteKey,
} from "./workflow-wizard-utils";

export interface WorkflowWizardStepTemplateProps {
  suites: readonly WorkflowTemplateSuiteDescriptor[];
  selectedSuiteKey: WizardSuiteKey;
  selectedWorkflowTypeKey: string;
  activeSuite: WorkflowTemplateSuiteDescriptor | null;
  activeWorkflow: WorkflowTemplateSuiteWorkflow | null;
  enabledNodeIds: Readonly<Record<string, boolean>>;
  enabledNodes: readonly WorkflowTemplateSuiteNode[];
  templates: readonly WorkflowTemplateDescriptor[];
  teams: readonly AgentTeamRecord[];
  genericTemplateKey: string;
  genericWorkflowName: string;
  genericTeamId: number | null;
  genericError: string | null;
  isSubmittingGeneric: boolean;
  onSelectSuite: (suiteKey: WizardSuiteKey) => void;
  onSelectWorkflowType: (workflowTypeKey: string) => void;
  onToggleOptionalNode: (nodeId: string, enabled: boolean) => void;
  onSelectGenericTemplate: (templateKey: string) => void;
  onChangeGenericWorkflowName: (workflowName: string) => void;
  onChangeGenericTeamId: (teamId: number | null) => void;
}

const SUITE_ORDER: readonly WizardSuiteKey[] = ["matt", "gstack", "generic"];

export function WorkflowWizardStepTemplate({
  suites,
  selectedSuiteKey,
  selectedWorkflowTypeKey,
  activeSuite,
  activeWorkflow,
  enabledNodeIds,
  enabledNodes,
  templates,
  teams,
  genericTemplateKey,
  genericWorkflowName,
  genericTeamId,
  genericError,
  isSubmittingGeneric,
  onSelectSuite,
  onSelectWorkflowType,
  onToggleOptionalNode,
  onSelectGenericTemplate,
  onChangeGenericWorkflowName,
  onChangeGenericTeamId,
}: WorkflowWizardStepTemplateProps): ReactElement {
  const { t } = useI18n();

  const suiteCards = SUITE_ORDER.map((key) => {
    if (key === "generic") {
      return {
        key,
        name: t("studio.workflows.wizard.suiteGenericName"),
        tag: null,
        description: t("studio.workflows.wizard.suiteGenericDesc"),
      };
    }
    const found = suites.find((suite) => suite.key === key);
    if (key === "matt") {
      return {
        key,
        name: found?.name ?? t("studio.workflows.wizard.suiteMattName"),
        tag: found?.tag ?? null,
        description:
          found?.description ?? t("studio.workflows.wizard.suiteMattDesc"),
      };
    }
    return {
      key,
      name: found?.name ?? t("studio.workflows.wizard.suiteGstackName"),
      tag: found?.tag ?? null,
      description:
        found?.description ?? t("studio.workflows.wizard.suiteGstackDesc"),
    };
  });

  const uniqueSkillCount = new Set(
    enabledNodes
      .map((node) => node.requiredSkillName?.trim().toLowerCase())
      .filter((name): name is string => Boolean(name)),
  ).size;

  const nodeNameById = new Map(
    (activeWorkflow?.nodes ?? []).map((node) => [node.id, node.name]),
  );

  return (
    <div className="grid min-w-0 gap-5">
      <section className="grid gap-2">
        <Label>{t("studio.workflows.wizard.suiteSectionLabel")}</Label>
        <div className="grid grid-cols-[repeat(3,minmax(0,1fr))] gap-2.5">
          {suiteCards.map((card) => {
            const isSelected = selectedSuiteKey === card.key;
            return (
              <button
                key={card.key}
                type="button"
                aria-pressed={isSelected}
                onClick={() => onSelectSuite(card.key)}
                className={cn(
                  "studio-wf-tpl-card",
                  isSelected && "studio-wf-tpl-card--selected",
                )}
              >
                <span className="flex w-full items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold">{card.name}</span>
                  {card.tag ? (
                    <Badge variant="outline">{card.tag}</Badge>
                  ) : null}
                </span>
                <span className="line-clamp-2 text-[11.5px] text-muted-foreground">
                  {card.description}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {selectedSuiteKey === "generic" ? (
        <WorkflowWizardStepGenericForm
          templates={templates}
          teams={teams}
          genericTemplateKey={genericTemplateKey}
          genericWorkflowName={genericWorkflowName}
          genericTeamId={genericTeamId}
          genericError={genericError}
          isSubmittingGeneric={isSubmittingGeneric}
          onSelectGenericTemplate={onSelectGenericTemplate}
          onChangeGenericWorkflowName={onChangeGenericWorkflowName}
          onChangeGenericTeamId={onChangeGenericTeamId}
        />
      ) : (
        <div className="grid min-w-0 gap-5">
          {activeSuite ? (
            <section className="grid gap-2">
              <Label>{t("studio.workflows.wizard.workflowTypeLabel")}</Label>
              <div className="grid grid-cols-[repeat(3,minmax(0,1fr))] gap-2.5">
                {activeSuite.workflows.map((wf) => {
                  const isSelected = wf.key === selectedWorkflowTypeKey;
                  return (
                    <button
                      key={wf.key}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => onSelectWorkflowType(wf.key)}
                      className={cn(
                        "studio-wf-tpl-card",
                        isSelected && "studio-wf-tpl-card--selected",
                      )}
                    >
                      <span className="flex w-full items-center justify-between gap-2">
                        <span className="text-[13px] font-semibold">
                          {wf.name}
                        </span>
                        <span className="text-[11px] text-muted-foreground">
                          {t("studio.workflows.wizard.workflowNodesCount", {
                            count: wf.nodes.length,
                          })}
                        </span>
                      </span>
                      <span className="line-clamp-2 text-[11.5px] text-muted-foreground">
                        {wf.description}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          ) : null}

          {activeWorkflow ? (
            <section className="grid min-w-0 gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label>{t("studio.workflows.wizard.nodePreviewLabel")}</Label>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Badge variant="outline">
                    {t("studio.workflows.wizard.keptNodesStat", {
                      count: enabledNodes.length,
                    })}
                  </Badge>
                  <Badge variant="outline">
                    {t("studio.workflows.wizard.requiredSkillsStat", {
                      count: uniqueSkillCount,
                    })}
                  </Badge>
                </div>
              </div>

              <div className="grid min-w-0 gap-2">
                {activeWorkflow.nodes.map((node) => {
                  const isChecked =
                    !node.optional || enabledNodeIds[node.id] !== false;
                  const showRejectHint =
                    isChecked && node.rejectToNodeId !== null;
                  const effectiveTarget = showRejectHint
                    ? resolveEffectiveRejectTarget(
                        activeWorkflow,
                        node,
                        enabledNodes,
                      )
                    : null;

                  return (
                    <div
                      key={node.id}
                      className={cn(
                        "flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2.5",
                        !isChecked && "opacity-60",
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Checkbox
                          aria-label={node.name}
                          checked={isChecked}
                          disabled={!node.optional}
                          onCheckedChange={(checked) =>
                            onToggleOptionalNode(node.id, checked)
                          }
                        />
                        <span className="truncate text-[13px] font-medium">
                          {node.name}
                        </span>
                        <Badge variant="outline">
                          {getWizardNodeKindLabel(node.nodeType, t)}
                        </Badge>
                        {node.optional ? (
                          <Badge variant="secondary">
                            {t("studio.workflows.wizard.nodeOptionalBadge")}
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="gap-1">
                            <Lock className="size-3" />
                            {t("studio.workflows.wizard.nodeRequiredBadge")}
                          </Badge>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        {node.recommendedAgentType ? (
                          <span>
                            {t("studio.workflows.wizard.nodeRecommendedAgent", {
                              agent: formatAgentTypeLabel(
                                node.recommendedAgentType,
                              ),
                            })}
                          </span>
                        ) : null}
                        {node.requiredSkillName ? (
                          <Badge variant="outline">
                            {t("studio.workflows.wizard.nodeSkillBadge", {
                              name: node.requiredSkillName,
                            })}
                          </Badge>
                        ) : null}
                        {showRejectHint ? (
                          <span
                            className={cn(
                              effectiveTarget !== node.rejectToNodeId &&
                                "text-[var(--color-warning)]",
                            )}
                          >
                            {effectiveTarget === null
                              ? t("studio.workflows.wizard.rejectTargetCleared")
                              : (() => {
                                  const targetName =
                                    nodeNameById.get(effectiveTarget) ??
                                    effectiveTarget;
                                  return effectiveTarget === node.rejectToNodeId
                                    ? t(
                                        "studio.workflows.wizard.rejectTargetLabel",
                                        { name: targetName },
                                      )
                                    : t(
                                        "studio.workflows.wizard.rejectTargetRerouted",
                                        { name: targetName },
                                      );
                                })()}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}
        </div>
      )}
    </div>
  );
}
