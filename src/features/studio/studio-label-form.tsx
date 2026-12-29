import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
} from "react";
import { createPortal } from "react-dom";

import { Button } from "@/components/ui";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import type { SavedAgentSkillRecord } from "../../shared/agent-skills/managed-skill-commands";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import {
  saveProjectLabel,
  type ProjectLabelRecord,
} from "../../shared/commands/label-commands";
import type { WorkflowDefinitionRecord } from "../../shared/commands/workflow-commands";
import { useI18n } from "../../shared/i18n/i18n";
import { OrderedMultiSelectChips } from "./components/ordered-multi-select-chips";

const PRESET_COLORS = [
  "#E11D48",
  "#F97316",
  "#F59E0B",
  "#84CC16",
  "#10B981",
  "#06B6D4",
  "#3B82F6",
  "#6366F1",
  "#8B5CF6",
  "#EC4899",
];

interface StudioLabelFormProps {
  label?: ProjectLabelRecord;
  mode: "create" | "edit";
  workflows?: readonly WorkflowDefinitionRecord[];
  skills?: readonly SavedAgentSkillRecord[];
  onCancel: () => void;
  onSaved: (label: ProjectLabelRecord) => void;
  onRequestDelete?: (label: ProjectLabelRecord) => void;
}

export function StudioLabelForm({
  label,
  mode,
  workflows = [],
  skills = [],
  onCancel,
  onSaved,
  onRequestDelete,
}: StudioLabelFormProps): ReactElement {
  const { messages, t } = useI18n();
  const [name, setName] = useState(label?.name ?? "");
  const [color, setColor] = useState(label?.color ?? PRESET_COLORS[0]);
  const [workflowIds, setWorkflowIds] = useState<number[]>(
    label?.workflowIds ?? [],
  );
  const [skillIds, setSkillIds] = useState<number[]>(label?.skillIds ?? []);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const workflowItems = useMemo(
    () => workflows.map((wf) => ({ id: wf.id, label: wf.name })),
    [workflows],
  );

  const skillItems = useMemo(
    () =>
      skills.map((skill) => ({
        id: skill.id,
        label: skill.name,
        subLabel: skill.summary || undefined,
      })),
    [skills],
  );

  function validateName(nextName: string) {
    const trimmed = nextName.trim();
    if (trimmed.length === 0) {
      return messages.settings.labelNameRequired;
    }
    if (trimmed.length > 15) {
      return messages.settings.labelNameTooLong;
    }
    return null;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextNameError = validateName(name);
    setNameError(nextNameError);
    if (nextNameError) {
      return;
    }

    setIsSaving(true);
    setStatusMessage(null);

    try {
      const saved = await saveProjectLabel({
        id: label?.id,
        name: name.trim(),
        scope: "global",
        projectId: null,
        color,
        workflowIds,
        skillIds,
      });
      if (!isMountedRef.current) return;
      onSaved(saved);
    } catch (error: unknown) {
      if (!isMountedRef.current) return;
      setStatusMessage(getCommandErrorMessage(error, t));
    } finally {
      if (isMountedRef.current) {
        setIsSaving(false);
      }
    }
  }

  const dialogTitle =
    mode === "create"
      ? messages.settings.newLabel
      : messages.settings.editLabel;

  return createPortal(
    <div
      className="issue-dialog-overlay"
      onMouseDown={(event) => {
        if (!isSaving && event.target === event.currentTarget) {
          onCancel();
        }
      }}
    >
      <form
        className="issue-dialog"
        aria-label={dialogTitle}
        aria-modal="true"
        role="dialog"
        onSubmit={handleSubmit}
      >
        <div className="issue-dialog__header shrink-0">
          <h3>{dialogTitle}</h3>
          <button
            aria-label={messages.settings.close}
            className="issue-dialog__close"
            disabled={isSaving}
            type="button"
            onClick={onCancel}
          >
            &times;
          </button>
        </div>

        <div className="agent-dialog__body min-h-0 flex-1 overflow-y-auto">
          <div className="grid gap-1.5">
            <Label
              htmlFor="label-name"
              className="text-xs text-muted-foreground"
            >
              {messages.settings.name}
            </Label>
            <Input
              id="label-name"
              aria-label={messages.settings.name}
              autoCapitalize="none"
              placeholder={t("studio.labels.namePlaceholder")}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                if (nameError !== null) {
                  setNameError(validateName(event.target.value));
                }
              }}
            />
            {nameError ? (
              <span role="alert" className="text-xs text-destructive">
                {nameError}
              </span>
            ) : null}
          </div>

          <div className="grid gap-1.5">
            <Label
              htmlFor="label-color"
              className="text-xs text-muted-foreground"
            >
              {messages.settings.color}
            </Label>
            <input
              id="label-color"
              aria-label={messages.settings.color}
              className="settings-input settings-label-form__color-input"
              type="color"
              value={color}
              onChange={(event) => setColor(event.target.value.toUpperCase())}
            />
            <div
              className="settings-label-form__presets"
              aria-label={messages.settings.colorPresets}
            >
              {PRESET_COLORS.map((presetColor) => (
                <button
                  key={presetColor}
                  type="button"
                  className="settings-label-form__preset"
                  aria-label={presetColor}
                  aria-pressed={color.toUpperCase() === presetColor}
                  style={{ backgroundColor: presetColor }}
                  onClick={() => setColor(presetColor)}
                />
              ))}
            </div>
          </div>

          <div className="grid gap-1.5">
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>{t("studio.labels.workflowsLabel")}</span>
              <span>
                {t("studio.labels.selectedCount", {
                  count: workflowIds.length,
                })}
              </span>
            </div>
            <div className="rounded-[var(--radius-card)] border border-border bg-card p-2.5">
              <OrderedMultiSelectChips
                items={workflowItems}
                selectedIds={workflowIds}
                onChange={setWorkflowIds}
                addButtonLabel={t("studio.labels.addWorkflow")}
                searchPlaceholder={t(
                  "studio.labels.searchWorkflowsPlaceholder",
                )}
                emptyText={t("studio.labels.noWorkflowsAvailable")}
                primaryBadgeVariant="running"
              />
            </div>
          </div>

          <div className="grid gap-1.5">
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>{t("studio.labels.skillsLabel")}</span>
              <span>
                {t("studio.labels.selectedCount", { count: skillIds.length })}
              </span>
            </div>
            <div className="rounded-[var(--radius-card)] border border-border bg-card p-2.5">
              <OrderedMultiSelectChips
                items={skillItems}
                selectedIds={skillIds}
                onChange={setSkillIds}
                addButtonLabel={t("studio.labels.addSkill")}
                searchPlaceholder={t("studio.labels.searchSkillsPlaceholder")}
                emptyText={t("studio.labels.noSkillsAvailable")}
                primaryBadgeVariant="review"
              />
            </div>
          </div>
        </div>

        {statusMessage ? (
          <p
            className="issue-dialog__status shrink-0"
            role="status"
            aria-label={messages.settings.labelStatus}
          >
            {statusMessage}
          </p>
        ) : null}

        <div
          data-slot="dialog-footer"
          className="issue-dialog__footer shrink-0"
        >
          {mode === "edit" && label && onRequestDelete ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
              disabled={isSaving}
              onClick={() => onRequestDelete(label)}
            >
              {t("studio.labels.deleteLabel")}
            </Button>
          ) : null}
          <div className="ml-auto flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isSaving}
              onClick={onCancel}
            >
              {messages.settings.cancel}
            </Button>
            <button
              className="issues-button issues-button--primary"
              type="submit"
              disabled={isSaving}
            >
              {isSaving ? messages.settings.saving : messages.settings.save}
            </button>
          </div>
        </div>
      </form>
    </div>,
    document.body,
  );
}
