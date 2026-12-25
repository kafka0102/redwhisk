import { RefreshCw } from "lucide-react";
import { useEffect, useRef, useState, type ReactElement } from "react";

import { Badge, Button } from "@/components/ui";
import type { SavedAgentSkillRecord } from "../../../shared/agent-skills/managed-skill-commands";
import {
  groupSupportedAgents,
  preferredSkillPathEntries,
} from "../../../shared/agent-skills/saved-agent-skill-display";
import { formatAgentTypeLabel } from "../../../shared/agents/agent-visuals";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import { BackButton } from "../../../shared/layout/back-button";
import {
  StudioSkillMarkdownEditor,
  StudioSkillMarkdownPreview,
} from "./studio-skill-markdown";
import type {
  SkillDetailContentState,
  SkillDetailRefsState,
} from "./use-studio-skill-detail";

interface StudioSkillDetailProps {
  skill: SavedAgentSkillRecord;
  contentState: SkillDetailContentState;
  refsState: SkillDetailRefsState;
  onSaveContent: (skillId: number, content: string) => Promise<unknown>;
  onCheckUpdate: (skill: SavedAgentSkillRecord) => Promise<unknown>;
  onRequestDelete: (skill: SavedAgentSkillRecord) => void;
  onBack: () => void;
  onOpenTeamMember?: (teamId: number, memberId: number) => void;
}

export function StudioSkillDetail({
  skill,
  contentState,
  refsState,
  onSaveContent,
  onCheckUpdate,
  onRequestDelete,
  onBack,
  onOpenTeamMember,
}: StudioSkillDetailProps): ReactElement {
  const { t } = useI18n();
  const [draftState, setDraftState] = useState<{
    revision: number;
    value: string;
  }>(() => ({
    revision: contentState.revision,
    value: contentState.data?.content ?? "",
  }));
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isUpdating, setIsUpdating] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const isManaged = skill.sourceKind === "managed";
  const isGitManaged = isManaged && skill.sourceOrigin === "git";
  const loadedRevision = contentState.revision;
  const loadedContent = contentState.data?.content ?? "";
  const effectiveDraft =
    draftState.revision === loadedRevision ? draftState.value : loadedContent;
  const isContentReady =
    contentState.status === "ready" && contentState.skillId === skill.id;
  const isDirty = isContentReady && effectiveDraft !== loadedContent;

  const originDetailLabel = formatSourceOriginLabel(skill, t);
  const displayLocation = resolveDisplayLocation(skill, contentState);
  const localGroups = isManaged ? [] : groupSupportedAgents(skill.skillPaths);

  const labelRefs = refsState.impact?.labelRefs ?? [];
  const teamMemberRefs = refsState.impact?.teamMemberRefs ?? [];
  const totalRefs = labelRefs.length + teamMemberRefs.length;

  async function handleSave() {
    setIsSaving(true);
    setSaveError(null);
    try {
      await onSaveContent(skill.id, effectiveDraft);
    } catch (error: unknown) {
      if (!isMountedRef.current) return;
      setSaveError(getCommandErrorMessage(error, t));
    } finally {
      if (isMountedRef.current) {
        setIsSaving(false);
      }
    }
  }

  async function handleCheckUpdate() {
    setIsUpdating(true);
    setUpdateError(null);
    try {
      await onCheckUpdate(skill);
    } catch (error: unknown) {
      if (!isMountedRef.current) return;
      setUpdateError(getCommandErrorMessage(error, t));
    } finally {
      if (isMountedRef.current) {
        setIsUpdating(false);
      }
    }
  }

  return (
    <>
      <div className="studio-section__header">
        <div className="studio-section__header-left">
          <BackButton onClick={onBack} />
          <h3>{skill.name}</h3>
          <Badge
            variant="outline"
            className={
              isManaged
                ? "shrink-0 border-[var(--color-border-strong)] bg-[var(--color-accent-muted)] text-[var(--color-text)]"
                : "shrink-0 text-muted-foreground"
            }
          >
            {isManaged
              ? t("studio.skills.originManaged")
              : t("studio.skills.originLocal")}
          </Badge>
        </div>
      </div>

      <div className="studio-section__body">
        {/* 卡片 1：元信息与操作 */}
        <div className="studio-card">
          <div className="studio-card__head">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="truncate font-semibold">{skill.name}</span>
              <Badge
                variant="outline"
                className={
                  isManaged
                    ? "border-[var(--color-border-strong)] bg-[var(--color-accent-muted)] text-[var(--color-text)]"
                    : "text-muted-foreground"
                }
              >
                {originDetailLabel}
              </Badge>
              {isManaged ? (
                <Badge
                  variant="outline"
                  className="border-[var(--color-border-strong)] bg-[var(--color-accent-muted)] text-[var(--color-text)]"
                >
                  {t("studio.skills.allAgentTypes")}
                </Badge>
              ) : (
                localGroups.map((group) => (
                  <Badge key={group.agentType} variant="outline">
                    {formatAgentTypeLabel(group.agentType)}
                  </Badge>
                ))
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {isGitManaged ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={isUpdating}
                  onClick={() => void handleCheckUpdate()}
                >
                  <RefreshCw className="mr-1 size-3" aria-hidden="true" />
                  {isUpdating
                    ? t("studio.skills.checkingUpdate")
                    : t("studio.skills.checkUpdate")}
                </Button>
              ) : null}
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => onRequestDelete(skill)}
              >
                {t("studio.skills.delete")}
              </Button>
            </div>
          </div>

          <div className="studio-card__body">
            <p className="m-0 text-xs leading-relaxed text-muted-foreground">
              {skill.summary.trim() || t("studio.skills.noSummary")}
            </p>

            {updateError ? (
              <p role="alert" className="m-0 text-xs text-destructive">
                {updateError}
              </p>
            ) : null}

            <div className="grid grid-cols-1 gap-2 border-t border-border pt-2.5 text-xs sm:grid-cols-[minmax(0,1fr)_auto]">
              <div className="min-w-0 break-all">
                <span className="text-muted-foreground">
                  {t("studio.skills.pathLabel")}
                </span>
                <span className="font-mono text-muted-foreground">
                  {displayLocation}
                </span>
              </div>
              {isManaged ? (
                <div className="min-w-0 break-all">
                  <span className="text-muted-foreground">
                    {t("studio.skills.sha256Label")}
                  </span>
                  <span className="font-mono text-muted-foreground">
                    {skill.contentSha256 ?? "-"}
                  </span>
                </div>
              ) : null}
            </div>
          </div>
        </div>

        {/* 卡片 2：引用统计 */}
        <div className="studio-card">
          <div className="studio-card__head">
            <span>{t("studio.skills.refsTitle", { count: totalRefs })}</span>
          </div>
          <div className="studio-card__body">
            {totalRefs === 0 ? (
              <span className="text-xs text-muted-foreground">
                {t("studio.skills.refsEmpty")}
              </span>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {labelRefs.map((labelName) => (
                  <Badge key={`label-${labelName}`} variant="outline">
                    {t("studio.skills.labelRefBadge", { name: labelName })}
                  </Badge>
                ))}
                {teamMemberRefs.map((ref) => {
                  const refLabel = t("studio.skills.teamMemberRefBadge", {
                    teamName: ref.teamName,
                    memberName: ref.memberName,
                  });
                  return onOpenTeamMember ? (
                    <Badge
                      key={`member-${ref.teamId}-${ref.memberId}`}
                      variant="outline"
                      className="cursor-pointer hover:bg-muted hover:text-foreground"
                      render={
                        <button
                          type="button"
                          onClick={() =>
                            onOpenTeamMember(ref.teamId, ref.memberId)
                          }
                        />
                      }
                    >
                      {refLabel}
                    </Badge>
                  ) : (
                    <Badge
                      key={`member-${ref.teamId}-${ref.memberId}`}
                      variant="outline"
                    >
                      {refLabel}
                    </Badge>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* 卡片 3：SKILL.md 指令内容 */}
        <div className="studio-card">
          <div className="studio-card__head">
            <span>{t("studio.skills.skillMdTitle")}</span>
            <div className="flex items-center gap-2">
              <span className="text-[11.5px] font-normal text-muted-foreground">
                {isManaged
                  ? t("studio.skills.managedEditableHint")
                  : t("studio.skills.localReadonlyHint")}
              </span>
              {isManaged ? (
                <Button
                  type="button"
                  size="xs"
                  disabled={!isDirty || isSaving}
                  onClick={() => void handleSave()}
                >
                  {isSaving
                    ? t("studio.skills.saving")
                    : t("studio.skills.save")}
                </Button>
              ) : null}
            </div>
          </div>

          <div className="studio-card__body">
            {saveError ? (
              <p role="alert" className="m-0 text-xs text-destructive">
                {saveError}
              </p>
            ) : null}

            {contentState.status === "loading" ? (
              <p className="m-0 text-xs text-muted-foreground">
                {t("studio.skills.contentLoading")}
              </p>
            ) : contentState.status === "error" ? (
              <p role="alert" className="m-0 text-xs text-destructive">
                {contentState.errorMessage}
              </p>
            ) : isManaged ? (
              <StudioSkillMarkdownEditor
                ariaLabel={t("studio.skills.skillMdTitle")}
                placeholder={t("studio.skills.editorPlaceholder")}
                value={effectiveDraft}
                disabled={isSaving}
                onChange={(nextValue) => {
                  setSaveError(null);
                  setDraftState({ revision: loadedRevision, value: nextValue });
                }}
              />
            ) : (
              <StudioSkillMarkdownPreview content={loadedContent} />
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function formatSourceOriginLabel(
  skill: SavedAgentSkillRecord,
  t: (key: string) => string,
): string {
  const kindLabel =
    skill.sourceKind === "managed"
      ? t("studio.skills.originManaged")
      : t("studio.skills.originLocal");
  const originMap: Record<string, string> = {
    git: t("studio.skills.originGit"),
    zip: t("studio.skills.originZip"),
    local_scan: t("studio.skills.originLocalScan"),
    local_manual: t("studio.skills.originLocalManual"),
  };
  const originText = originMap[skill.sourceOrigin] ?? skill.sourceOrigin;
  return `${kindLabel} · ${originText}`;
}

function resolveDisplayLocation(
  skill: SavedAgentSkillRecord,
  contentState: SkillDetailContentState,
): string {
  if (skill.sourceKind === "managed") {
    return skill.managedPath ?? contentState.data?.resolvedPath ?? "-";
  }
  const preferred = preferredSkillPathEntries(skill.skillPaths);
  return (
    preferred[0]?.path ??
    skill.skillPaths[0]?.path ??
    contentState.data?.resolvedPath ??
    "-"
  );
}
