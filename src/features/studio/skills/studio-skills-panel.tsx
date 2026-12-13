import { Plus, Search } from "lucide-react";
import { useState, type ReactElement } from "react";

import { Button, Input } from "@/components/ui";
import type { SavedAgentSkillRecord } from "../../../shared/agent-skills/managed-skill-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { StudioSkillAddDialog } from "./studio-skill-add-dialog";
import { StudioSkillDeleteDialog } from "./studio-skill-delete-dialog";
import { StudioSkillDetail } from "./studio-skill-detail";
import { StudioSkillList } from "./studio-skill-list";
import { useStudioSkills } from "./use-studio-skills";

interface StudioSkillsPanelProps {
  onOpenTeamMember?: (teamId: number, memberId: number) => void;
}

export function StudioSkillsPanel({
  onOpenTeamMember,
}: StudioSkillsPanelProps): ReactElement {
  const { t } = useI18n();
  const state = useStudioSkills();
  const [addOpen, setAddOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] =
    useState<SavedAgentSkillRecord | null>(null);

  const heading = t("studio.skills.title");

  return (
    <section
      className="studio-section studio-section--skills"
      aria-label={heading}
    >
      <div className="studio-section__header">
        <h3>{heading}</h3>
        <div className="flex flex-wrap items-center gap-2">
          <div className="studio-search-mini">
            <Search className="size-3.5 shrink-0" aria-hidden="true" />
            <Input
              type="search"
              className="studio-search-mini__input h-auto border-0 bg-transparent px-0 py-0 text-xs shadow-none focus-visible:ring-0"
              aria-label={t("studio.skills.searchPlaceholder")}
              placeholder={t("studio.skills.searchPlaceholder")}
              value={state.searchQuery}
              onChange={(event) => state.setSearchQuery(event.target.value)}
            />
          </div>
          <Button type="button" onClick={() => setAddOpen(true)}>
            <Plus className="mr-1.5 size-3.5" aria-hidden="true" />
            {t("studio.skills.addSkill")}
          </Button>
        </div>
      </div>

      <div className="studio-section__body">
        {state.loadErrorMessage ? (
          <p role="alert" className="text-xs text-destructive">
            {state.loadErrorMessage}
          </p>
        ) : null}

        {state.loadState === "loading" ? (
          <p className="grid min-h-24 place-items-center text-xs text-muted-foreground">
            {t("studio.skills.loading")}
          </p>
        ) : (
          <div className="studio-master-detail">
            <StudioSkillList
              skills={state.visibleSkills}
              selectedSkillId={state.selectedSkillId}
              originFilter={state.originFilter}
              onOriginFilterChange={state.setOriginFilter}
              onSelect={state.setSelectedSkillId}
            />

            {state.selectedSkill && state.detailContent && state.detailRefs ? (
              <StudioSkillDetail
                key={state.selectedSkill.id}
                skill={state.selectedSkill}
                contentState={state.detailContent}
                refsState={state.detailRefs}
                onSaveContent={state.saveSkillContent}
                onCheckUpdate={state.checkManagedSkillUpdate}
                onRequestDelete={setDeleteTarget}
                onOpenTeamMember={onOpenTeamMember}
              />
            ) : (
              <div className="studio-card">
                <div className="studio-card__body text-xs text-muted-foreground">
                  {t("studio.skills.emptyHint")}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <StudioSkillAddDialog
        open={addOpen}
        existingSkillNames={state.skills.map((item) => item.name)}
        onOpenChange={setAddOpen}
        onInstallFromGit={state.installFromGit}
        onInstallFromZip={state.installFromZip}
        onAddLocalSkill={state.addLocalSkillReference}
        onRefreshLocalScan={state.refreshLocalScan}
      />

      <StudioSkillDeleteDialog
        skill={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirmDelete={state.deleteSkill}
      />
    </section>
  );
}
