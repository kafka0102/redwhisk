import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
} from "react";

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
import type { WorkflowRunNodeRecord } from "../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import {
  buildRejectSelectItems,
  resolveRerunAncestor,
} from "./workflow-run-node-labels";

export type WorkflowGateDialogKind = "rerun" | "reject_to";

export interface WorkflowGateDialogsProps {
  open: boolean;
  kind: WorkflowGateDialogKind | null;
  nodes: readonly WorkflowRunNodeRecord[];
  targetNode: WorkflowRunNodeRecord | null;
  reviewMode?: boolean;
  isSubmitting?: boolean;
  errorMessage?: string | null;
  onOpenChange: (open: boolean) => void;
  onConfirmRerun: (
    node: WorkflowRunNodeRecord,
    reason: string,
  ) => Promise<void> | void;
  onConfirmRejectTo: (
    node: WorkflowRunNodeRecord,
    targetNodeId: string,
    reason: string | null,
  ) => Promise<void> | void;
}

type BodyProps = Omit<
  WorkflowGateDialogsProps,
  "open" | "kind" | "targetNode" | "onOpenChange"
> & {
  kind: WorkflowGateDialogKind;
  targetNode: WorkflowRunNodeRecord;
  onClose: () => void;
};

function GateDialogForm(p: BodyProps): ReactElement {
  const {
    kind,
    nodes,
    targetNode,
    reviewMode = false,
    isSubmitting = false,
    errorMessage = null,
    onClose,
    onConfirmRerun,
    onConfirmRejectTo,
  } = p;
  const { t } = useI18n();
  const isRerun = kind === "rerun";
  const rerunAncestor = isRerun
    ? resolveRerunAncestor(nodes, targetNode)
    : null;
  const selectItems = isRerun
    ? []
    : buildRejectSelectItems(nodes, targetNode, reviewMode, t);

  const defaultTargetId =
    targetNode.rejectToNodeId &&
    selectItems.some((item) => item.value === targetNode.rejectToNodeId)
      ? targetNode.rejectToNodeId
      : (selectItems[0]?.value ?? null);

  const [reasonDraft, setReasonDraft] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [selectedTargetId, setSelectedTargetId] = useState<string | null>(
    defaultTargetId,
  );
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const id = window.setTimeout(() => textareaRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, []);

  const isConfirmDisabled =
    isSubmitting || (isRerun ? rerunAncestor === null : !selectedTargetId);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) return;
    const trimmed = reasonDraft.trim();
    if (isRerun) {
      if (rerunAncestor === null) return;
      if (trimmed.length === 0) {
        setValidationError(t("agentsFeature.workflowRun.reasonRequiredError"));
        textareaRef.current?.focus();
        return;
      }
    }
    const targetId = isRerun ? "" : selectedTargetId;
    if (targetId === null) return;
    try {
      await (isRerun
        ? onConfirmRerun(targetNode, trimmed)
        : onConfirmRejectTo(
            targetNode,
            targetId,
            trimmed.length > 0 ? trimmed : null,
          ));
      onClose();
    } catch {
      // 错误信息由调用方通过 errorMessage 透传，保留弹窗以便修改或重试。
    }
  }

  const rejectTitle = reviewMode
    ? "agentsFeature.workflowRun.rejectReviewDialogTitle"
    : "agentsFeature.workflowRun.rejectDialogTitle";
  const modeText = (rerunKey: string, rejectKey: string) =>
    t(isRerun ? rerunKey : rejectKey);

  const description = !isRerun
    ? t("agentsFeature.workflowRun.rejectDialogDescription")
    : targetNode.nodeType === "approval" && rerunAncestor !== null
      ? t("agentsFeature.workflowRun.rerunApprovalDescription", {
          name: targetNode.name,
          upstream: rerunAncestor.name,
        })
      : t("agentsFeature.workflowRun.rerunDialogDescription", {
          name: targetNode.name,
        });

  const rejectLabel = t("agentsFeature.workflowRun.rejectTargetLabel");
  const alert = (msg: string | null) =>
    msg && (
      <p className="text-xs text-destructive" role="alert">
        {msg}
      </p>
    );

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        void handleSubmit(e);
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {modeText("agentsFeature.workflowRun.rerunDialogTitle", rejectTitle)}
        </DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      {isRerun &&
        rerunAncestor === null &&
        alert(t("agentsFeature.workflowRun.rerunNoAncestorError"))}
      {!isRerun && (
        <div className="flex flex-col gap-1.5">
          <Label
            className="text-xs font-normal text-muted-foreground"
            htmlFor="workflow-gate-reject-target"
          >
            {rejectLabel}
          </Label>
          <Select
            disabled={isSubmitting || selectItems.length === 0}
            items={selectItems}
            value={selectedTargetId}
            onValueChange={setSelectedTargetId}
          >
            <SelectTrigger
              aria-label={rejectLabel}
              className="w-full"
              id="workflow-gate-reject-target"
            >
              <SelectValue
                placeholder={t(
                  "agentsFeature.workflowRun.rejectTargetPlaceholder",
                )}
              />
            </SelectTrigger>
            <SelectContent>
              {selectItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  <span className="truncate">{item.label}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {selectItems.length === 0 &&
            alert(t("agentsFeature.workflowRun.rejectNoCandidateError"))}
        </div>
      )}
      <div className="flex flex-col gap-1.5">
        <Label
          className="text-xs font-normal text-muted-foreground"
          htmlFor="workflow-gate-reason-input"
        >
          {modeText(
            "agentsFeature.workflowRun.rerunReasonLabel",
            "agentsFeature.workflowRun.rejectReasonLabel",
          )}
        </Label>
        <Textarea
          ref={textareaRef}
          aria-invalid={Boolean(validationError)}
          disabled={isSubmitting}
          id="workflow-gate-reason-input"
          placeholder={modeText(
            "agentsFeature.workflowRun.rerunReasonPlaceholder",
            "agentsFeature.workflowRun.rejectReasonPlaceholder",
          )}
          rows={3}
          value={reasonDraft}
          onChange={(event) => {
            setReasonDraft(event.target.value);
            if (validationError) setValidationError(null);
          }}
        />
        {alert(validationError)}
      </div>
      {alert(errorMessage)}
      <DialogFooter>
        <Button
          disabled={isSubmitting}
          type="button"
          variant="secondary"
          onClick={onClose}
        >
          {t("agentsFeature.workflowRun.dialogCancel")}
        </Button>
        <Button disabled={isConfirmDisabled} type="submit">
          {modeText(
            "agentsFeature.workflowRun.rerunConfirm",
            "agentsFeature.workflowRun.rejectConfirm",
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * 门禁决策双弹窗：「补充原因重跑本节点」与「退回上游节点」。
 * 通过 DialogPortal 挂载到 document.body，确保 .activity-keep-alive-host[hidden] 下仍正常交互与回退焦点。
 */
export function WorkflowGateDialogs(
  props: WorkflowGateDialogsProps,
): ReactElement {
  const { open, kind, targetNode, onOpenChange, ...rest } = props;
  const isDialogOpen = open && kind !== null && targetNode !== null;
  return (
    <Dialog open={isDialogOpen} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" showCloseButton={false}>
        {isDialogOpen && (
          <GateDialogForm
            key={`${kind}:${targetNode.nodeId}:${String(rest.reviewMode ?? false)}`}
            kind={kind}
            targetNode={targetNode}
            onClose={() => onOpenChange(false)}
            {...rest}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
