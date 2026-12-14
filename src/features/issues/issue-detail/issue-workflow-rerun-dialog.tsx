import { useState, type FormEvent, type ReactElement } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import {
  decideWorkflowGate,
  type WorkflowRunDetail,
} from "../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../shared/i18n/i18n";

export interface IssueWorkflowRerunDialogProps {
  open: boolean;
  runDetail: WorkflowRunDetail | null;
  onOpenChange: (open: boolean) => void;
  onConfirmed?: (issueId: number) => void;
}

function Body({
  detail,
  onClose,
  onConfirmed,
}: {
  detail: WorkflowRunDetail;
  onClose: () => void;
  onConfirmed?: (issueId: number) => void;
}): ReactElement {
  const { t } = useI18n();
  const items = [...detail.nodes]
    .filter((n) => n.status !== "skipped")
    .sort((a, b) => a.nodeOrder - b.nodeOrder)
    .map((n) => ({ value: n.nodeId, label: `#${n.nodeOrder + 1} ${n.name}` }));
  const [target, setTarget] = useState<string | null>(items[0]?.value ?? null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!target) return;
    setErr(null);
    setBusy(true);
    try {
      const trimmed = reason.trim();
      await decideWorkflowGate({
        runId: detail.run.id,
        nodeId: detail.run.activeNodeId ?? target,
        action: "reject_to",
        targetNodeId: target,
        reason: trimmed.length > 0 ? trimmed : null,
      });
      onConfirmed?.(detail.run.issueId);
      onClose();
    } catch (error: unknown) {
      setErr(getCommandErrorMessage(error, t));
    } finally {
      setBusy(false);
    }
  }

  const targetLabel = t("issues.rerunReviewTargetLabel");
  const alertEl = (msg: string | null) =>
    msg && (
      <p className="text-xs text-destructive" role="alert">
        {msg}
      </p>
    );

  return (
    <form className="flex flex-col gap-3" onSubmit={(e) => void onSubmit(e)}>
      <DialogHeader>
        <DialogTitle>{t("issues.rerunReviewDialogTitle")}</DialogTitle>
        <DialogDescription>
          {t("issues.rerunReviewDialogDescription")}
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-1.5">
        <Label
          className="text-xs font-normal text-muted-foreground"
          htmlFor="issue-wf-rerun-target"
        >
          {targetLabel}
        </Label>
        <Select
          disabled={busy || items.length === 0}
          items={items}
          value={target}
          onValueChange={setTarget}
        >
          <SelectTrigger
            aria-label={targetLabel}
            className="w-full"
            id="issue-wf-rerun-target"
          >
            <SelectValue
              placeholder={t("issues.rerunReviewTargetPlaceholder")}
            />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                <span className="truncate">{item.label}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {items.length === 0 && alertEl(t("issues.rerunReviewNoCandidate"))}
      </div>
      <div className="flex flex-col gap-1.5">
        <Label
          className="text-xs font-normal text-muted-foreground"
          htmlFor="issue-wf-rerun-reason"
        >
          {t("issues.rerunReviewReasonLabel")}
        </Label>
        <Textarea
          disabled={busy}
          id="issue-wf-rerun-reason"
          placeholder={t("issues.rerunReviewReasonPlaceholder")}
          rows={3}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
      {alertEl(err)}
      <DialogFooter>
        <Button
          disabled={busy}
          type="button"
          variant="secondary"
          onClick={onClose}
        >
          {t("issues.rerunReviewCancel")}
        </Button>
        <Button disabled={busy || !target} type="submit">
          {t("issues.rerunReviewConfirm")}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Issue 详情右卡 `review` 态工作流「退回节点重跑…」弹窗（通过 Dialog Portal 挂载）。 */
export function IssueWorkflowRerunDialog({
  open,
  runDetail,
  onOpenChange,
  onConfirmed,
}: IssueWorkflowRerunDialogProps): ReactElement {
  return (
    <Dialog open={open && runDetail !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" showCloseButton={false}>
        {open && runDetail !== null && (
          <Body
            key={`${runDetail.run.id}:${runDetail.run.revision}`}
            detail={runDetail}
            onClose={() => onOpenChange(false)}
            onConfirmed={onConfirmed}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
