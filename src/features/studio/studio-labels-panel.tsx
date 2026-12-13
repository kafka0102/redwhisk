import { useMemo, useState, type ReactElement } from "react";

import {
  Badge,
  Button,
  Empty,
  EmptyTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui";
import { cn } from "@/lib/utils";
import type { SavedAgentSkillRecord } from "../../shared/agent-skills/managed-skill-commands";
import type { ProjectLabelRecord } from "../../shared/commands/label-commands";
import type { WorkflowDefinitionRecord } from "../../shared/commands/workflow-commands";
import { useI18n } from "../../shared/i18n/i18n";
import { StudioLabelDeleteDialog } from "./studio-label-delete-dialog";
import { StudioLabelForm } from "./studio-label-form";
import { useStudioLabels } from "./use-studio-labels";

const PRIMARY_WORKFLOW_BADGE_CLASS =
  "border-[var(--color-lane-running-marker)]/35 bg-[var(--color-lane-running)] text-[var(--color-lane-running-marker)]";
const PRIMARY_SKILL_BADGE_CLASS =
  "border-[var(--color-lane-review-marker)]/35 bg-[var(--color-lane-review)] text-[var(--color-lane-review-marker)]";

export interface StudioLabelsPanelProps {
  addFormOpen: boolean;
  editingLabel: ProjectLabelRecord | null;
  errorMessage: string | null;
  labels: ProjectLabelRecord[];
  workflows: readonly WorkflowDefinitionRecord[];
  skills: readonly SavedAgentSkillRecord[];
  loadState: "loading" | "ready" | "error";
  onAddFormOpenChange: (open: boolean) => void;
  onRequestDeleteLabel: (label: ProjectLabelRecord) => void;
  onEditingLabelChange: (label: ProjectLabelRecord | null) => void;
  onLabelSaved: (label: ProjectLabelRecord) => void;
}

export function StudioLabelsSection(): ReactElement {
  const { messages, t } = useI18n();
  const labelsState = useStudioLabels();
  const [deleteTarget, setDeleteTarget] = useState<ProjectLabelRecord | null>(
    null,
  );

  const headingLabel = t("studio.menu.labels");

  return (
    <>
      <section
        className="studio-section studio-section--labels"
        aria-label={headingLabel}
      >
        <div className="studio-section__header">
          <h3>{headingLabel}</h3>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              type="button"
              aria-label={messages.settings.newLabel}
              onClick={() => {
                labelsState.setAddLabelOpen(true);
                labelsState.setEditingLabel(null);
              }}
            >
              <span>{messages.settings.newLabel}</span>
            </Button>
          </div>
        </div>
        <div className="studio-section__body">
          <StudioLabelsPanel
            addFormOpen={labelsState.addLabelOpen}
            editingLabel={labelsState.editingLabel}
            errorMessage={labelsState.labelsErrorMessage}
            labels={labelsState.labels}
            workflows={labelsState.workflows}
            skills={labelsState.skills}
            loadState={labelsState.labelsLoadState}
            onAddFormOpenChange={labelsState.setAddLabelOpen}
            onRequestDeleteLabel={setDeleteTarget}
            onEditingLabelChange={labelsState.setEditingLabel}
            onLabelSaved={labelsState.handleLabelSaved}
          />
        </div>
      </section>

      <StudioLabelDeleteDialog
        key={deleteTarget?.id ?? "none"}
        label={deleteTarget}
        open={deleteTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setDeleteTarget(null);
          }
        }}
        onDeleted={labelsState.handleLabelDeleted}
      />
    </>
  );
}

interface OrderedBadgeListProps {
  ids: readonly number[];
  nameById: ReadonlyMap<number, string>;
  primaryClassName: string;
  emptyText: string;
}

function OrderedBadgeList({
  ids,
  nameById,
  primaryClassName,
  emptyText,
}: OrderedBadgeListProps): ReactElement {
  const items = ids.flatMap((id) => {
    const name = nameById.get(id);
    return name ? [{ id, name }] : [];
  });

  if (items.length === 0) {
    return <span className="text-muted-foreground">{emptyText}</span>;
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {items.map((item, index) => (
        <Badge
          key={item.id}
          variant={index === 0 ? "outline" : "secondary"}
          className={index === 0 ? primaryClassName : undefined}
        >
          {items.length > 1 ? `${index + 1}. ${item.name}` : item.name}
        </Badge>
      ))}
    </div>
  );
}

export function StudioLabelsPanel({
  addFormOpen,
  editingLabel,
  errorMessage,
  labels,
  workflows,
  skills,
  loadState,
  onAddFormOpenChange,
  onRequestDeleteLabel,
  onEditingLabelChange,
  onLabelSaved,
}: StudioLabelsPanelProps): ReactElement {
  const { messages, t } = useI18n();

  const workflowNameById = useMemo(
    () => new Map(workflows.map((wf) => [wf.id, wf.name])),
    [workflows],
  );

  const skillNameById = useMemo(
    () => new Map(skills.map((skill) => [skill.id, skill.name])),
    [skills],
  );

  const emptyDash = t("studio.labels.emptyDash");

  return (
    <>
      {errorMessage ? (
        <p
          className="text-xs text-destructive"
          role="status"
          aria-label={messages.settings.status}
        >
          {errorMessage}
        </p>
      ) : null}

      {loadState === "loading" ? (
        <p className="grid min-h-24 place-items-center px-6 pt-2 text-xs text-muted-foreground">
          {messages.settings.loadingLabels}
        </p>
      ) : labels.length === 0 ? (
        <Empty className="min-h-32 border border-border">
          <EmptyTitle>{messages.settings.noLabels}</EmptyTitle>
        </Empty>
      ) : (
        <div className="min-w-0 overflow-x-auto rounded-[var(--radius-card)] border border-border bg-card">
          <Table
            aria-label={messages.settings.labels}
            className="min-w-[720px]"
          >
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>{t("studio.labels.colLabel")}</TableHead>
                <TableHead>{t("studio.labels.colWorkflows")}</TableHead>
                <TableHead>{t("studio.labels.colSkills")}</TableHead>
                <TableHead className="w-36">
                  {t("studio.labels.colActions")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {labels.map((label) => {
                const handleEdit = () => {
                  onEditingLabelChange(label);
                  onAddFormOpenChange(false);
                };

                return (
                  <TableRow key={label.id}>
                    <TableCell>
                      <Button
                        type="button"
                        variant="ghost"
                        aria-label={label.name}
                        className="inline-flex h-auto max-w-full items-center justify-start gap-2 px-0 text-left font-semibold hover:bg-transparent"
                        onClick={handleEdit}
                      >
                        <span
                          className="inline-block size-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: label.color }}
                          aria-hidden="true"
                        />
                        <span className="min-w-0 truncate">{label.name}</span>
                      </Button>
                    </TableCell>
                    <TableCell>
                      <OrderedBadgeList
                        ids={label.workflowIds}
                        nameById={workflowNameById}
                        primaryClassName={PRIMARY_WORKFLOW_BADGE_CLASS}
                        emptyText={emptyDash}
                      />
                    </TableCell>
                    <TableCell>
                      <OrderedBadgeList
                        ids={label.skillIds}
                        nameById={skillNameById}
                        primaryClassName={PRIMARY_SKILL_BADGE_CLASS}
                        emptyText={emptyDash}
                      />
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-3">
                        <Button
                          type="button"
                          variant="link"
                          aria-label={`${messages.settings.edit} ${label.name}`}
                          className="h-auto p-0 font-semibold hover:no-underline"
                          onClick={handleEdit}
                        >
                          {messages.settings.edit}
                        </Button>
                        <Button
                          type="button"
                          variant="link"
                          aria-label={`${messages.settings.delete} ${label.name}`}
                          className={cn(
                            "h-auto p-0 font-semibold text-destructive hover:no-underline",
                          )}
                          onClick={() => onRequestDeleteLabel(label)}
                        >
                          {messages.settings.delete}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {addFormOpen ? (
        <StudioLabelForm
          key="new"
          mode="create"
          workflows={workflows}
          skills={skills}
          onCancel={() => onAddFormOpenChange(false)}
          onSaved={onLabelSaved}
        />
      ) : null}

      {editingLabel ? (
        <StudioLabelForm
          key={editingLabel.id}
          label={editingLabel}
          mode="edit"
          workflows={workflows}
          skills={skills}
          onCancel={() => onEditingLabelChange(null)}
          onSaved={onLabelSaved}
        />
      ) : null}
    </>
  );
}
