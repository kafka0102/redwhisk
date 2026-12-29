import { useState, type ReactElement } from "react";

import { Button } from "@/components/ui";
import { useI18n } from "../../../shared/i18n/i18n";
import {
  StudioWorkflowDeleteDialog,
  StudioWorkflowNodeDeleteDialog,
  type DeleteWorkflowTarget,
  type RemoveWorkflowNodeTarget,
} from "./studio-workflow-delete-dialog";
import type { StudioWorkflowTarget } from "../studio-types";
import { StudioWorkflowDetail } from "./studio-workflow-detail";
import { StudioWorkflowsList } from "./studio-workflows-list";
import { useStudioWorkflows } from "./use-studio-workflows";
import { StudioWorkflowWizard } from "./wizard/studio-workflow-wizard";

export interface StudioWorkflowsPanelProps {
  pendingTarget?: StudioWorkflowTarget | null;
  activeProjectId?: number | null;
  onConsumePendingTarget?: () => void;
}

export function StudioWorkflowsPanel({
  pendingTarget = null,
  activeProjectId = null,
  onConsumePendingTarget,
}: StudioWorkflowsPanelProps): ReactElement {
  const { t } = useI18n();
  const state = useStudioWorkflows({ pendingTarget, onConsumePendingTarget });
  const [deleteTarget, setDeleteTarget] = useState<DeleteWorkflowTarget | null>(
    null,
  );
  const [removeNodeTarget, setRemoveNodeTarget] =
    useState<RemoveWorkflowNodeTarget | null>(null);

  const heading = t("studio.workflows.title");

  return (
    <section
      className="studio-section studio-section--workflows"
      aria-label={heading}
    >
      {state.loadState === "loading" ? (
        <>
          <div className="studio-section__header">
            <h3>{heading}</h3>
          </div>
          <div className="studio-section__body">
            <p className="grid min-h-24 place-items-center text-xs text-muted-foreground">
              {t("studio.workflows.loading")}
            </p>
          </div>
        </>
      ) : state.loadState === "error" ? (
        <>
          <div className="studio-section__header">
            <h3>{heading}</h3>
          </div>
          <div className="studio-section__body">
            <div className="flex flex-wrap items-center gap-3 rounded-[var(--radius-card)] border border-destructive/30 bg-card p-4">
              <p role="alert" className="text-xs text-destructive">
                {state.loadErrorMessage}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void state.reload()}
              >
                {t("studio.workflows.loadRetry")}
              </Button>
            </div>
          </div>
        </>
      ) : state.viewMode === "create" ? (
        <StudioWorkflowWizard
          teams={state.teams}
          profiles={state.visibleProfiles}
          templates={state.templates}
          onBack={state.closeCreateWizard}
          onCreated={state.completeWizardCreation}
          onGenericCreated={state.completeGenericCreation}
        />
      ) : state.viewMode === "detail" && state.draft ? (
        <StudioWorkflowDetail
          key={state.draft.id}
          draft={state.draft}
          selectedTeam={state.selectedTeam}
          selectedNode={state.selectedNode}
          selectedNodeIndex={state.selectedNodeIndex}
          teams={state.teams}
          workflows={state.workflows}
          visibleProfiles={state.visibleProfiles}
          modelsByProfileId={state.modelsByProfileId}
          isDirty={state.isDirty}
          isSaving={state.isSaving}
          isMutating={state.isMutating}
          actionErrorMessage={state.actionErrorMessage}
          activeProjectId={activeProjectId}
          onBack={state.backToList}
          onChangeName={(name) =>
            state.updateDraftField((curr) => ({ ...curr, name }))
          }
          onChangeDefaultTeam={state.changeDefaultTeam}
          onSetDefault={() => void state.setDefaultWorkflow(state.draft!.id)}
          onDuplicate={() => void state.duplicateWorkflow(state.draft!.id)}
          onRequestDelete={() =>
            setDeleteTarget({
              id: state.draft!.id,
              name: state.draft!.name,
            })
          }
          onSave={() => void state.saveCurrentWorkflow()}
          onSelectNode={state.setSelectedNodeId}
          onUpdateNode={state.updateNode}
          onAppendNode={state.appendNode}
          onReorderNodes={state.reorderNodes}
          onRequestRemoveNode={(node) => {
            const activeDraft = state.draft!;
            const rejectRefNodeNames = activeDraft.nodes
              .filter((item) => item.rejectToNodeId === node.id)
              .map((item) => item.name || t("studio.workflows.untitledNode"));
            setRemoveNodeTarget({
              workflowName: activeDraft.name || t("studio.workflows.untitled"),
              node,
              rejectRefNodeNames,
            });
          }}
          onRefreshModels={(profileId) =>
            void state.refreshProfileModels(profileId)
          }
        />
      ) : (
        <StudioWorkflowsList
          workflows={state.workflows}
          teams={state.teams}
          onOpenDetail={state.openWorkflowDetail}
          onRequestDelete={(workflow) =>
            setDeleteTarget({ id: workflow.id, name: workflow.name })
          }
          onOpenCreate={state.openCreateWizard}
        />
      )}

      <StudioWorkflowDeleteDialog
        workflow={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirmDelete={state.confirmDeleteWorkflow}
      />

      <StudioWorkflowNodeDeleteDialog
        target={removeNodeTarget}
        onClose={() => setRemoveNodeTarget(null)}
        onConfirmRemove={state.removeNodeFromDraft}
      />
    </section>
  );
}
