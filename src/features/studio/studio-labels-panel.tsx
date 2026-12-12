import { useState, type ReactElement } from "react";

import {
  Button,
  Empty,
  EmptyTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui";
import { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import { cn } from "@/lib/utils";
import {
  isGlobalLabelOverridden,
  type ProjectLabelRecord,
} from "../../shared/commands/label-commands";
import { useI18n } from "../../shared/i18n/i18n";
import {
  ScopeFilterBar,
  type ScopeFilterValue,
} from "../../shared/layout/scope-filter-bar";
import { StudioLabelForm } from "./studio-label-form";
import { useStudioLabels } from "./use-studio-labels";

interface AddLabelFormState<TProjectId extends number | null = number | null> {
  projectId: TProjectId;
}

interface EditingLabelState<TProjectId extends number | null = number | null> {
  contextProjectId: TProjectId;
  label: ProjectLabelRecord;
}

export interface StudioLabelsPanelProps<
  TProjectId extends number | null = number | null,
> {
  addForm: AddLabelFormState<TProjectId> | null;
  allProjectLabels?: ProjectLabelRecord[];
  deletingLabelId: number | null;
  editingLabel: EditingLabelState<TProjectId> | null;
  errorMessage: string | null;
  labels: ProjectLabelRecord[];
  loadState: "loading" | "ready" | "error";
  projectId: TProjectId;
  onAddFormChange: (form: AddLabelFormState<TProjectId> | null) => void;
  onDeleteLabel: (label: ProjectLabelRecord) => void;
  onEditingLabelChange: (state: EditingLabelState<TProjectId> | null) => void;
  onLabelSaved: (label: ProjectLabelRecord) => void;
  onOpenSkillsMenu: () => void;
}

export function StudioLabelsSection({
  projectId,
  onOpenSkills,
}: {
  projectId: number | null;
  onOpenSkills: () => void;
}): ReactElement {
  const { messages, t } = useI18n();
  const { confirm, confirmationDialog } = useConfirmDialog();
  const [scopeFilter, setScopeFilter] = useState<ScopeFilterValue>("all");
  const effectiveScopeFilter: ScopeFilterValue =
    projectId === null ? "global" : scopeFilter;

  const labelsState = useStudioLabels({
    selectedProjectId: projectId,
    effectiveScopeFilter,
    confirm,
  });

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
            <ScopeFilterBar
              hasProject={projectId !== null}
              value={effectiveScopeFilter}
              onChange={setScopeFilter}
            />
            <Button
              variant="outline"
              type="button"
              aria-label={messages.settings.newLabel}
              onClick={() => {
                labelsState.setAddLabelForm({ projectId });
                labelsState.setEditingLabel(null);
              }}
            >
              <span>{messages.settings.newLabel}</span>
            </Button>
          </div>
        </div>
        <div className="studio-section__body">
          <StudioLabelsPanel
            addForm={labelsState.currentAddLabelForm}
            allProjectLabels={labelsState.currentProjectLabels}
            deletingLabelId={labelsState.deletingLabelId}
            editingLabel={labelsState.currentEditingLabel}
            errorMessage={labelsState.labelsErrorMessage}
            labels={labelsState.filteredLabels}
            loadState={labelsState.labelsLoadState}
            projectId={projectId}
            onAddFormChange={labelsState.setAddLabelForm}
            onDeleteLabel={(label) => {
              void labelsState.handleDeleteLabel(label);
            }}
            onEditingLabelChange={labelsState.setEditingLabel}
            onLabelSaved={labelsState.handleLabelSaved}
            onOpenSkillsMenu={onOpenSkills}
          />
        </div>
      </section>
      {confirmationDialog}
    </>
  );
}

export function StudioLabelsPanel<
  TProjectId extends number | null = number | null,
>({
  addForm,
  allProjectLabels,
  deletingLabelId,
  editingLabel,
  errorMessage,
  labels,
  loadState,
  projectId,
  onAddFormChange,
  onDeleteLabel,
  onEditingLabelChange,
  onLabelSaved,
  onOpenSkillsMenu,
}: StudioLabelsPanelProps<TProjectId>) {
  const { messages } = useI18n();
  const projectLabels =
    allProjectLabels ?? labels.filter((label) => label.scope === "project");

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
                <TableHead>{messages.settings.name}</TableHead>
                <TableHead className="w-24">
                  {messages.settings.scope}
                </TableHead>
                <TableHead>{messages.settings.color}</TableHead>
                <TableHead>{messages.settings.workflowSkill}</TableHead>
                <TableHead className="w-40">
                  {messages.settings.actions}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {labels.map((label) => {
                const handleEdit = () => {
                  onEditingLabelChange({ contextProjectId: projectId, label });
                  onAddFormChange(null);
                };
                const overridden = isGlobalLabelOverridden(
                  label,
                  projectLabels,
                );
                const nameButton = (
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label={label.name}
                    className="grid h-auto w-full max-w-full justify-start gap-1 px-0 text-left font-semibold hover:bg-transparent"
                    onClick={handleEdit}
                  >
                    <span className="min-w-0 truncate">{label.name}</span>
                  </Button>
                );

                return (
                  <TableRow
                    key={label.id}
                    className={overridden ? "bg-muted/50" : undefined}
                  >
                    <TableCell>
                      {overridden ? (
                        <Tooltip>
                          <TooltipTrigger render={nameButton} />
                          <TooltipContent>
                            {messages.settings.labelOverriddenByProject}
                          </TooltipContent>
                        </Tooltip>
                      ) : (
                        nameButton
                      )}
                    </TableCell>
                    <TableCell>
                      {label.scope === "global"
                        ? messages.settings.globalScope
                        : messages.settings.projectScope}
                    </TableCell>
                    <TableCell>
                      <span
                        className="inline-block font-mono font-semibold"
                        style={{ color: label.color }}
                      >
                        {label.color}
                      </span>
                    </TableCell>
                    <TableCell
                      data-slot="studio-labels-skill-cell"
                      className="overflow-hidden"
                    >
                      <span className="block truncate">
                        {label.workflowSkill ?? "—"}
                      </span>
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
                          disabled={deletingLabelId === label.id}
                          className={cn(
                            "h-auto p-0 font-semibold text-destructive hover:no-underline",
                          )}
                          onClick={() => {
                            onDeleteLabel(label);
                          }}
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

      {addForm ? (
        <StudioLabelForm
          key={`create-label-${addForm.projectId}`}
          mode="create"
          projectId={addForm.projectId}
          onCancel={() => onAddFormChange(null)}
          onOpenSkillsMenu={onOpenSkillsMenu}
          onSaved={onLabelSaved}
        />
      ) : null}

      {editingLabel ? (
        <StudioLabelForm
          key={`edit-label-${editingLabel.label.id}`}
          label={editingLabel.label}
          mode="edit"
          projectId={projectId}
          onCancel={() => onEditingLabelChange(null)}
          onOpenSkillsMenu={onOpenSkillsMenu}
          onSaved={onLabelSaved}
        />
      ) : null}
    </>
  );
}
