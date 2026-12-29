import { Lock, RotateCcw } from "lucide-react";
import type { ReactElement } from "react";

import { Badge, Button, Input, Label } from "@/components/ui";
import { cn } from "@/lib/utils";
import type { AgentProfileRecord } from "../../../../shared/commands/agent-profile-commands";
import type { WorkflowTemplateSuiteNode } from "../../../../shared/commands/workflow-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import { StudioMarkdownEditor } from "../../components/studio-markdown-editor";
import { getWizardNodeKindLabel } from "./workflow-wizard-node-kind";

export interface WorkflowWizardStepReviewProps {
  workflowName: string;
  teamName: string;
  enabledNodes: readonly WorkflowTemplateSuiteNode[];
  assignments: Readonly<Record<string, number | undefined>>;
  profiles: readonly AgentProfileRecord[];
  selectedReviewNodeId: string | null;
  instructionOverrides: Readonly<Record<string, string>>;
  commandOverrides: Readonly<Record<string, string>>;
  isSubmitting: boolean;
  onChangeWorkflowName: (workflowName: string) => void;
  onChangeTeamName: (teamName: string) => void;
  onSelectReviewNode: (nodeId: string) => void;
  onUpdateNodePrompt: (nodeId: string, value: string) => void;
  onResetNodePrompt: (nodeId: string) => void;
}

function getNodePromptValue(
  node: WorkflowTemplateSuiteNode,
  instructionOverrides: Readonly<Record<string, string>>,
  commandOverrides: Readonly<Record<string, string>>,
): string {
  if (node.nodeType === "script") {
    return commandOverrides[node.id] ?? node.command;
  }
  return instructionOverrides[node.id] ?? node.instruction;
}

function isNodePromptModified(
  node: WorkflowTemplateSuiteNode,
  instructionOverrides: Readonly<Record<string, string>>,
  commandOverrides: Readonly<Record<string, string>>,
): boolean {
  const current = getNodePromptValue(
    node,
    instructionOverrides,
    commandOverrides,
  );
  const baseline = node.nodeType === "script" ? node.command : node.instruction;
  return current !== baseline;
}

export function WorkflowWizardStepReview({
  workflowName,
  teamName,
  enabledNodes,
  assignments,
  profiles,
  selectedReviewNodeId,
  instructionOverrides,
  commandOverrides,
  isSubmitting,
  onChangeWorkflowName,
  onChangeTeamName,
  onSelectReviewNode,
  onUpdateNodePrompt,
  onResetNodePrompt,
}: WorkflowWizardStepReviewProps): ReactElement {
  const { t } = useI18n();
  const profileById = new Map(profiles.map((profile) => [profile.id, profile]));
  const activeNode =
    enabledNodes.find((node) => node.id === selectedReviewNodeId) ??
    enabledNodes[0] ??
    null;

  function resolveAgentLabel(node: WorkflowTemplateSuiteNode): string | null {
    if (node.nodeType === "script") {
      return null;
    }
    const assignedId = assignments[node.id];
    const profile =
      assignedId === undefined ? undefined : profileById.get(assignedId);
    return profile?.name ?? t("studio.workflows.wizard.reviewUnassignedAgent");
  }

  return (
    <div className="grid min-w-0 gap-4">
      <div className="grid min-w-0 grid-cols-[repeat(2,minmax(0,1fr))] gap-3">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="wizard-review-workflow-name">
            {t("studio.workflows.wizard.reviewWorkflowNameLabel")}
          </Label>
          <Input
            id="wizard-review-workflow-name"
            value={workflowName}
            disabled={isSubmitting}
            placeholder={t(
              "studio.workflows.wizard.reviewWorkflowNamePlaceholder",
            )}
            onChange={(event) => onChangeWorkflowName(event.target.value)}
          />
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="wizard-review-team-name">
            {t("studio.workflows.wizard.reviewTeamNameLabel")}
          </Label>
          <Input
            id="wizard-review-team-name"
            value={teamName}
            disabled={isSubmitting}
            placeholder={t("studio.workflows.wizard.reviewTeamNamePlaceholder")}
            onChange={(event) => onChangeTeamName(event.target.value)}
          />
        </div>
      </div>

      <div className="grid min-w-0 grid-cols-[260px_minmax(0,1fr)] gap-4">
        <nav
          aria-label={t("studio.workflows.wizard.reviewNodesAria")}
          className="grid min-w-0 content-start gap-2"
        >
          {enabledNodes.map((node, index) => {
            const isSelected = activeNode?.id === node.id;
            const isModified = isNodePromptModified(
              node,
              instructionOverrides,
              commandOverrides,
            );
            const agentLabel = resolveAgentLabel(node);

            return (
              <button
                key={node.id}
                type="button"
                aria-pressed={isSelected}
                onClick={() => onSelectReviewNode(node.id)}
                className={cn(
                  "grid min-w-0 gap-1.5 rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-left transition-colors hover:bg-[var(--color-surface-muted)]",
                  isSelected
                    ? "border-[var(--color-accent)] bg-[var(--color-surface-panel)] ring-1 ring-[var(--color-accent)]"
                    : "",
                )}
              >
                <div className="flex min-w-0 items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {index + 1}.
                    </span>
                    <span className="truncate text-[13px] font-medium">
                      {node.name}
                    </span>
                  </span>
                  <Badge variant="outline" className="shrink-0">
                    {getWizardNodeKindLabel(node.nodeType, t)}
                  </Badge>
                </div>

                <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                  {agentLabel ? (
                    <span className="truncate">{agentLabel}</span>
                  ) : null}
                  {node.requiredSkillName ? (
                    <Badge variant="outline" className="max-w-full truncate">
                      {t("studio.workflows.wizard.nodeSkillBadge", {
                        name: node.requiredSkillName,
                      })}
                    </Badge>
                  ) : null}
                  {isModified ? (
                    <Badge variant="secondary">
                      {t("studio.workflows.wizard.reviewModifiedBadge")}
                    </Badge>
                  ) : null}
                </div>
              </button>
            );
          })}
        </nav>

        <div className="grid min-w-0 content-start gap-3 rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
          {activeNode === null ? (
            <p className="py-8 text-center text-xs text-muted-foreground">
              {t("studio.workflows.wizard.reviewNoNodesHint")}
            </p>
          ) : (
            (() => {
              const isScript = activeNode.nodeType === "script";
              const isModified = isNodePromptModified(
                activeNode,
                instructionOverrides,
                commandOverrides,
              );
              const promptValue = getNodePromptValue(
                activeNode,
                instructionOverrides,
                commandOverrides,
              );
              const activeAgentLabel = resolveAgentLabel(activeNode);

              return (
                <>
                  <div className="flex min-w-0 flex-wrap items-start justify-between gap-2 border-b border-[var(--color-border)] pb-3">
                    <div className="grid min-w-0 gap-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="truncate text-sm font-semibold">
                          {activeNode.name}
                        </h4>
                        <Badge variant="outline">
                          {getWizardNodeKindLabel(activeNode.nodeType, t)}
                        </Badge>
                        {activeNode.optional ? (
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
                        {activeAgentLabel ? (
                          <span>{activeAgentLabel}</span>
                        ) : null}
                        {activeNode.requiredSkillName ? (
                          <span>
                            {t("studio.workflows.wizard.nodeSkillBadge", {
                              name: activeNode.requiredSkillName,
                            })}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!isModified || isSubmitting}
                      onClick={() => onResetNodePrompt(activeNode.id)}
                    >
                      <RotateCcw className="size-3.5" />
                      {t("studio.workflows.wizard.reviewResetPrompt")}
                    </Button>
                  </div>

                  {isScript ? (
                    <div className="grid min-w-0 gap-1.5">
                      <Label htmlFor="wizard-review-script-command">
                        {t("studio.workflows.wizard.reviewCommandLabel")}
                      </Label>
                      <Input
                        id="wizard-review-script-command"
                        className="font-mono text-xs"
                        value={promptValue}
                        disabled={isSubmitting}
                        placeholder={t(
                          "studio.workflows.wizard.reviewCommandPlaceholder",
                        )}
                        onChange={(event) =>
                          onUpdateNodePrompt(activeNode.id, event.target.value)
                        }
                      />
                    </div>
                  ) : (
                    <div className="grid min-w-0 gap-1.5">
                      <Label>
                        {t("studio.workflows.wizard.reviewInstructionLabel")}
                      </Label>
                      <StudioMarkdownEditor
                        value={promptValue}
                        ariaLabel={t(
                          "studio.workflows.wizard.reviewInstructionAria",
                          { name: activeNode.name },
                        )}
                        placeholder={t(
                          "studio.workflows.wizard.reviewInstructionPlaceholder",
                        )}
                        disabled={isSubmitting}
                        rows={10}
                        onChange={(nextValue) =>
                          onUpdateNodePrompt(activeNode.id, nextValue)
                        }
                      />
                    </div>
                  )}
                </>
              );
            })()
          )}
        </div>
      </div>
    </div>
  );
}
