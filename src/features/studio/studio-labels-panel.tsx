import { Plus, Search } from "lucide-react";
import { useMemo, useState, type ReactElement } from "react";

import { Badge, Button, Empty, EmptyTitle, Input } from "@/components/ui";
import type { SavedAgentSkillRecord } from "../../shared/agent-skills/managed-skill-commands";
import type { ProjectLabelRecord } from "../../shared/commands/label-commands";
import type { WorkflowDefinitionRecord } from "../../shared/commands/workflow-commands";
import { useI18n } from "../../shared/i18n/i18n";
import { StudioLabelCard, type ResolvedLabelLink } from "./studio-label-card";
import { StudioLabelDeleteDialog } from "./studio-label-delete-dialog";
import { StudioLabelForm } from "./studio-label-form";
import { useStudioLabels } from "./use-studio-labels";

function resolveOrderedLinks(
  ids: readonly number[],
  nameById: ReadonlyMap<number, string>,
): ResolvedLabelLink[] {
  return ids.flatMap((id) => {
    const name = nameById.get(id);
    return name ? [{ id, name }] : [];
  });
}

type LabelFilter = "all" | "with_workflow" | "with_skill" | "unbound";

const FILTER_OPTIONS: readonly {
  key: LabelFilter;
  labelKey: string;
}[] = [
  { key: "all", labelKey: "studio.labels.filterAll" },
  { key: "with_workflow", labelKey: "studio.labels.filterWithWorkflow" },
  { key: "with_skill", labelKey: "studio.labels.filterWithSkill" },
  { key: "unbound", labelKey: "studio.labels.filterUnbound" },
];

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
  const { t } = useI18n();
  const labelsState = useStudioLabels();
  const [deleteTarget, setDeleteTarget] = useState<ProjectLabelRecord | null>(
    null,
  );

  return (
    <>
      <section
        className="studio-section studio-section--labels"
        aria-label={t("studio.menu.labels")}
      >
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
  const [searchQuery, setSearchQuery] = useState("");
  const [filter, setFilter] = useState<LabelFilter>("all");

  const workflowNameById = useMemo(
    () => new Map(workflows.map((wf) => [wf.id, wf.name])),
    [workflows],
  );

  const skillNameById = useMemo(
    () => new Map(skills.map((skill) => [skill.id, skill.name])),
    [skills],
  );

  const resolvedEntries = useMemo(
    () =>
      labels.map((label) => ({
        label,
        resolvedWorkflows: resolveOrderedLinks(
          label.workflowIds,
          workflowNameById,
        ),
        resolvedSkills: resolveOrderedLinks(label.skillIds, skillNameById),
      })),
    [labels, workflowNameById, skillNameById],
  );

  const filterCounts = useMemo(() => {
    let withWorkflow = 0;
    let withSkill = 0;
    let unbound = 0;
    for (const entry of resolvedEntries) {
      const hasWorkflow = entry.resolvedWorkflows.length > 0;
      const hasSkill = entry.resolvedSkills.length > 0;
      if (hasWorkflow) withWorkflow += 1;
      if (hasSkill) withSkill += 1;
      if (!hasWorkflow && !hasSkill) unbound += 1;
    }
    return {
      all: resolvedEntries.length,
      with_workflow: withWorkflow,
      with_skill: withSkill,
      unbound,
    };
  }, [resolvedEntries]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredEntries = useMemo(() => {
    return resolvedEntries.filter((entry) => {
      if (filter === "with_workflow" && entry.resolvedWorkflows.length === 0) {
        return false;
      }
      if (filter === "with_skill" && entry.resolvedSkills.length === 0) {
        return false;
      }
      if (
        filter === "unbound" &&
        (entry.resolvedWorkflows.length > 0 || entry.resolvedSkills.length > 0)
      ) {
        return false;
      }
      if (!normalizedQuery) {
        return true;
      }
      if (entry.label.name.toLowerCase().includes(normalizedQuery)) {
        return true;
      }
      if (
        entry.resolvedWorkflows.some((item) =>
          item.name.toLowerCase().includes(normalizedQuery),
        )
      ) {
        return true;
      }
      return entry.resolvedSkills.some((item) =>
        item.name.toLowerCase().includes(normalizedQuery),
      );
    });
  }, [resolvedEntries, filter, normalizedQuery]);

  function handleResetFilters() {
    setSearchQuery("");
    setFilter("all");
  }

  function handleEditLabel(label: ProjectLabelRecord) {
    onEditingLabelChange(label);
    onAddFormOpenChange(false);
  }

  const showToolbar = loadState !== "loading" && labels.length > 0;

  return (
    <>
      <div className="studio-section__header">
        <div className="studio-section__header-left">
          <h3>{t("studio.menu.labels")}</h3>
          <Badge variant="outline" className="font-mono text-[11px]">
            {labels.length}
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="studio-search-mini">
            <Search className="size-3.5 shrink-0" aria-hidden="true" />
            <Input
              type="search"
              className="studio-search-mini__input h-auto border-0 bg-transparent px-0 py-0 text-xs shadow-none focus-visible:ring-0"
              aria-label={t("studio.labels.searchPlaceholder")}
              placeholder={t("studio.labels.searchPlaceholder")}
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
          </div>
          <Button
            type="button"
            aria-label={messages.settings.newLabel}
            onClick={() => {
              onAddFormOpenChange(true);
              onEditingLabelChange(null);
            }}
          >
            <Plus className="mr-1.5 size-3.5" aria-hidden="true" />
            <span>{messages.settings.newLabel}</span>
          </Button>
        </div>
      </div>

      <div className="studio-section__body">
        {errorMessage ? (
          <p
            className="text-xs text-destructive"
            role="status"
            aria-label={messages.settings.status}
          >
            {errorMessage}
          </p>
        ) : null}

        {showToolbar ? (
          <div className="studio-toolbar">
            <div
              className="studio-seg-ctrl"
              role="group"
              aria-label={t("studio.labels.filterAria")}
            >
              {FILTER_OPTIONS.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  className="studio-seg-ctrl__btn"
                  aria-pressed={filter === option.key}
                  onClick={() => setFilter(option.key)}
                >
                  {t(option.labelKey, { count: filterCounts[option.key] })}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <div className="studio-card-grid-container">
          {loadState === "loading" ? (
            <p className="grid min-h-24 place-items-center px-6 pt-2 text-xs text-muted-foreground">
              {messages.settings.loadingLabels}
            </p>
          ) : labels.length === 0 ? (
            <Empty className="min-h-32 border border-border">
              <EmptyTitle>{messages.settings.noLabels}</EmptyTitle>
            </Empty>
          ) : filteredEntries.length === 0 ? (
            <Empty className="min-h-32 border border-border">
              <EmptyTitle>{t("studio.labels.emptyFilteredTitle")}</EmptyTitle>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleResetFilters}
              >
                {t("studio.labels.resetFilters")}
              </Button>
            </Empty>
          ) : (
            <div
              className="studio-card-grid"
              role="region"
              aria-label={messages.settings.labels}
            >
              {filteredEntries.map((entry) => (
                <StudioLabelCard
                  key={entry.label.id}
                  label={entry.label}
                  resolvedWorkflows={entry.resolvedWorkflows}
                  resolvedSkills={entry.resolvedSkills}
                  onEdit={handleEditLabel}
                />
              ))}
            </div>
          )}
        </div>
      </div>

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
          onRequestDelete={onRequestDeleteLabel}
        />
      ) : null}
    </>
  );
}
