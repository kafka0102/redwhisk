import { useRef, type ReactElement, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { WorkflowRunDetail } from "../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import type { AgentSessionListItem } from "../agent-session-commands";
import { formatSessionTitle } from "../agent-session-formatters";
import {
  usePromoteToWorkflowState,
  type PromoteTargetIssueOption,
} from "./use-promote-to-workflow-state";

export type { PromoteTargetIssueOption };

export interface PromoteToWorkflowDialogProps {
  open: boolean;
  session: AgentSessionListItem | null;
  loadLocalIssues?: (projectId: number) => Promise<PromoteTargetIssueOption[]>;
  onOpenChange: (open: boolean) => void;
  onPromoted?: (detail: WorkflowRunDetail) => void;
}

function Field({
  id,
  label,
  children,
}: {
  id: string;
  label: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="flex flex-col gap-1.5">
      <Label className="text-xs font-normal text-muted-foreground" htmlFor={id}>
        {label}
      </Label>
      {children}
    </div>
  );
}

function SelectField({
  id,
  label,
  placeholder,
  items,
  value,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  placeholder: string;
  items: readonly { value: string; label: string }[];
  value: string | null;
  disabled: boolean;
  onChange: (value: string) => void;
}): ReactElement {
  return (
    <Field id={id} label={label}>
      <Select
        disabled={disabled || items.length === 0}
        items={items}
        value={value}
        onValueChange={(next) => {
          if (next !== null) onChange(next);
        }}
      >
        <SelectTrigger aria-label={label} className="w-full" id={id}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              <span className="truncate">{item.label}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

/** 双向桥「转为小队工作流」弹窗，通过 Dialog Portal 挂载至 document.body。 */
export function PromoteToWorkflowDialog({
  open,
  session,
  loadLocalIssues,
  onOpenChange,
  onPromoted,
}: PromoteToWorkflowDialogProps): ReactElement {
  const { t } = useI18n();
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const s = usePromoteToWorkflowState({
    open,
    session,
    loadLocalIssues,
    titleInputRef,
    onOpenChange,
    onPromoted,
  });

  const wsPath = session?.workspacePath?.trim() || session?.workingDir.trim();
  const wsBase =
    session?.workspaceMode === "worktree" && wsPath
      ? wsPath
      : t("agentsFeature.workflowRun.promoteWorkspaceCurrentBranch");
  const wsText = session?.targetBranch
    ? `${wsBase} · ${session.targetBranch}`
    : wsBase;
  const errEl = (msg: string | null) =>
    msg ? (
      <p className="text-xs text-destructive" role="alert">
        {msg}
      </p>
    ) : null;

  return (
    <Dialog open={s.isDialogOpen} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" showCloseButton={false}>
        {session ? (
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => void s.handleSubmit(event, session)}
          >
            <DialogHeader>
              <DialogTitle>
                {t("agentsFeature.workflowRun.promoteDialogTitle")}
              </DialogTitle>
              <DialogDescription>
                {t("agentsFeature.workflowRun.promoteDialogDescription")}
              </DialogDescription>
            </DialogHeader>
            {s.lockedIssueId !== null ? (
              <div className="flex flex-col gap-1">
                <span className="text-xs text-muted-foreground">
                  {t("agentsFeature.workflowRun.promoteLockedIssueLabel")}
                </span>
                <p className="rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-sm font-medium">
                  {`#${session.issueNumber ?? s.lockedIssueId} ${formatSessionTitle(session)}`}
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                <span className="text-xs text-muted-foreground">
                  {t("agentsFeature.workflowRun.promoteIssueModeLabel")}
                </span>
                <div className="flex gap-2" role="radiogroup">
                  {(["create", "link"] as const).map((mode) => (
                    <Button
                      key={mode}
                      aria-checked={s.form.mode === mode}
                      className="flex-1"
                      disabled={s.submitting}
                      role="radio"
                      size="sm"
                      type="button"
                      variant={s.form.mode === mode ? "default" : "outline"}
                      onClick={() => {
                        s.setForm((f) => ({ ...f, mode }));
                        s.setTitleErr(null);
                      }}
                    >
                      {mode === "create"
                        ? t("agentsFeature.workflowRun.promoteModeCreate")
                        : t("agentsFeature.workflowRun.promoteModeLink")}
                    </Button>
                  ))}
                </div>
                {s.form.mode === "create" ? (
                  <Field
                    id="promote-new-issue-title"
                    label={t(
                      "agentsFeature.workflowRun.promoteIssueTitleLabel",
                    )}
                  >
                    <Input
                      ref={titleInputRef}
                      aria-invalid={Boolean(s.titleErr)}
                      disabled={s.submitting}
                      id="promote-new-issue-title"
                      placeholder={t(
                        "agentsFeature.workflowRun.promoteIssueTitlePlaceholder",
                      )}
                      value={s.form.title}
                      onChange={(e) => {
                        s.setForm((f) => ({ ...f, title: e.target.value }));
                        s.setTitleErr(null);
                      }}
                    />
                    {errEl(s.titleErr)}
                  </Field>
                ) : (
                  <div className="flex flex-col gap-1">
                    <SelectField
                      disabled={s.submitting}
                      id="promote-target-issue"
                      items={s.issueItems}
                      label={t(
                        "agentsFeature.workflowRun.promoteTargetIssueLabel",
                      )}
                      placeholder={t(
                        "agentsFeature.workflowRun.promoteTargetIssuePlaceholder",
                      )}
                      value={
                        s.form.targetIssueId !== null
                          ? String(s.form.targetIssueId)
                          : null
                      }
                      onChange={s.selectTargetIssue}
                    />
                    {!s.data.loading && s.issueItems.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        {t("agentsFeature.workflowRun.promoteTargetIssueEmpty")}
                      </p>
                    ) : null}
                  </div>
                )}
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <SelectField
                disabled={s.submitting}
                id="promote-workflow-select"
                items={s.wfItems}
                label={t("agentsFeature.workflowRun.promoteWorkflowLabel")}
                placeholder={t(
                  "agentsFeature.workflowRun.promoteWorkflowPlaceholder",
                )}
                value={
                  s.form.workflowId !== null ? String(s.form.workflowId) : null
                }
                onChange={s.selectWorkflow}
              />
              <SelectField
                disabled={s.submitting}
                id="promote-team-select"
                items={s.tmItems}
                label={t("agentsFeature.workflowRun.promoteTeamLabel")}
                placeholder={t(
                  "agentsFeature.workflowRun.promoteTeamPlaceholder",
                )}
                value={s.form.teamId !== null ? String(s.form.teamId) : null}
                onChange={s.selectTeam}
              />
            </div>
            <Field
              id="promote-context-summary"
              label={t("agentsFeature.workflowRun.promoteSummaryLabel")}
            >
              <Textarea
                disabled={s.submitting}
                id="promote-context-summary"
                placeholder={t(
                  "agentsFeature.workflowRun.promoteSummaryPlaceholder",
                )}
                rows={3}
                value={s.form.summary}
                onChange={(e) =>
                  s.setForm((f) => ({ ...f, summary: e.target.value }))
                }
              />
            </Field>
            <div className="flex items-center justify-between gap-2 rounded-md bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground">
              <span>
                {t("agentsFeature.workflowRun.promoteWorkspaceLabel")}
              </span>
              <span className="truncate font-mono">{wsText}</span>
            </div>
            {!s.data.loading && !s.errorMsg && s.data.workflows.length === 0
              ? errEl(t("agentsFeature.workflowRun.promoteNoWorkflowError"))
              : null}
            {errEl(s.errorMsg)}
            <DialogFooter>
              <Button
                disabled={s.submitting}
                type="button"
                variant="secondary"
                onClick={() => onOpenChange(false)}
              >
                {t("agentsFeature.workflowRun.dialogCancel")}
              </Button>
              <Button disabled={s.submitDisabled} type="submit">
                {t("agentsFeature.workflowRun.promoteSubmit")}
              </Button>
            </DialogFooter>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
