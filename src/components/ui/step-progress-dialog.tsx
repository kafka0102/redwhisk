import { useRef } from "react";
import { XIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";

import "./step-progress-dialog.css";

export type StepProgressStatus = "done" | "active" | "pending";

export interface StepProgressItem {
  key: string;
  label: string;
  detail?: string;
  fullDetail?: string;
  status: StepProgressStatus;
}

export interface StepProgressDialogProps {
  open: boolean;
  title: string;
  steps: readonly StepProgressItem[];
  activeStepIndex?: number;
  counterText?: string;
  /** 是否允许用户手动关闭。默认阻塞不可关闭，仅特定可退避阶段设为 `true`。 */
  dismissible?: boolean;
  /** 关闭按钮的可访问名称，仅在 `dismissible` 为 `true` 时使用。 */
  closeLabel?: string;
  onOpenChange?: (open: boolean) => void;
}

function resolveCounterText(
  steps: readonly StepProgressItem[],
  resolvedActiveIndex: number,
  counterText?: string,
): string | null {
  if (steps.length === 0) {
    return null;
  }
  if (counterText !== undefined) {
    return counterText;
  }
  const displayStep =
    resolvedActiveIndex >= 0
      ? Math.min(steps.length, resolvedActiveIndex + 1)
      : steps.every((step) => step.status === "done")
        ? steps.length
        : 1;
  return `${displayStep} / ${steps.length}`;
}

export function StepProgressDialog({
  open,
  title,
  steps,
  activeStepIndex,
  counterText,
  dismissible = false,
  closeLabel,
  onOpenChange,
}: StepProgressDialogProps) {
  const popupRef = useRef<HTMLDivElement>(null);
  const resolvedActiveIndex =
    activeStepIndex ?? steps.findIndex((step) => step.status === "active");
  const resolvedCounterText = resolveCounterText(
    steps,
    resolvedActiveIndex,
    counterText,
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!dismissible) {
          return;
        }
        onOpenChange?.(nextOpen);
      }}
    >
      <DialogContent
        className="grid-cols-1 min-w-0 overflow-hidden max-w-[min(calc(100%-2rem),28.75rem)] sm:max-w-[min(calc(100%-2rem),28.75rem)] gap-0 rounded-[var(--radius-dialog)] border border-[var(--color-border)] bg-[var(--color-surface)] p-[18px_20px] ring-0"
        initialFocus={popupRef}
        ref={popupRef}
        showCloseButton={false}
      >
        <div className="flex min-w-0 items-center justify-between gap-3">
          <DialogTitle className="min-w-0 truncate text-[13px] leading-[1.35] font-semibold text-[var(--color-text)]">
            {title}
          </DialogTitle>
          <div className="flex shrink-0 items-center gap-2">
            {resolvedCounterText ? (
              <span className="shrink-0 font-mono text-xs text-[var(--color-text-muted)] tabular-nums">
                {resolvedCounterText}
              </span>
            ) : null}
            {dismissible ? (
              <DialogClose
                render={
                  <Button
                    aria-label={closeLabel}
                    size="icon-sm"
                    variant="ghost"
                  />
                }
              >
                <XIcon aria-hidden="true" />
              </DialogClose>
            ) : null}
          </div>
        </div>
        <ol className="m-0 mt-3.5 flex min-w-0 list-none flex-col gap-2.5 p-0">
          {steps.map((step, index) => {
            const detailText = step.detail?.trim();
            const detailTitle = step.fullDetail?.trim()
              ? step.fullDetail
              : detailText;
            return (
              <li
                key={step.key}
                aria-current={
                  index === resolvedActiveIndex ? "step" : undefined
                }
                className="step-progress-row flex min-w-0 items-center gap-2.5"
                data-step-key={step.key}
                data-step-status={step.status}
              >
                <span aria-hidden="true" className="step-progress-dot-wrap">
                  <span className="step-progress-dot" />
                </span>
                <span className="step-progress-label shrink-0 text-[13px]">
                  {step.label}
                </span>
                {detailText ? (
                  <span
                    className="step-progress-detail min-w-0 flex-1 truncate font-mono text-xs"
                    title={detailTitle}
                  >
                    {detailText}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ol>
      </DialogContent>
    </Dialog>
  );
}
