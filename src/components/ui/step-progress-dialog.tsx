import { useRef } from "react";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { SessionStartStepItem } from "@/shared/agents/session-start-progress";

import "./step-progress-dialog.css";

export interface StepProgressDialogProps {
  open: boolean;
  title: string;
  steps: readonly SessionStartStepItem[];
  activeStepIndex?: number;
  counterText?: string;
  onOpenChange?: (open: boolean) => void;
}

function resolveCounterText(
  steps: readonly SessionStartStepItem[],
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
  onOpenChange: _onOpenChange,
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
      onOpenChange={() => {
        // 阻塞式加载弹窗：拦截 Esc 与遮罩触发的关闭请求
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
          {resolvedCounterText ? (
            <span className="shrink-0 font-mono text-xs text-[var(--color-text-muted)] tabular-nums">
              {resolvedCounterText}
            </span>
          ) : null}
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
