import { CornerDownRight, Info, MessageSquare, Terminal } from "lucide-react";
import type { ReactElement } from "react";

import type { Locale } from "../../../../shared/i18n/i18n-constants";
import type {
  TeamCollabStepItem,
  TeamCollabStepKind,
} from "./team-collab-types";

export interface TeamCollabStepsListProps {
  steps: readonly TeamCollabStepItem[];
  locale: Locale;
}

function renderStepIcon(kind: TeamCollabStepKind): ReactElement {
  switch (kind) {
    case "thinking":
      return <Info aria-hidden="true" size={12} strokeWidth={2} />;
    case "steer":
      return <CornerDownRight aria-hidden="true" size={12} strokeWidth={2} />;
    case "output":
      return <MessageSquare aria-hidden="true" size={12} strokeWidth={2} />;
    case "tool":
      return <Terminal aria-hidden="true" size={12} strokeWidth={2} />;
  }
}

function formatStepTime(
  timestamp: number | null | undefined,
  locale: Locale,
): string | null {
  if (timestamp == null || !Number.isFinite(timestamp) || timestamp <= 0) {
    return null;
  }
  return new Date(timestamp).toLocaleTimeString(
    locale === "zh" ? "zh-CN" : "en-US",
    { hour12: false },
  );
}

/**
 * 渲染小队协作步骤列表（thinking / tool / steer / output），复用于实时展开与折叠回读。
 */
export function TeamCollabStepsList({
  steps,
  locale,
}: TeamCollabStepsListProps): ReactElement | null {
  if (steps.length === 0) return null;

  return (
    <div className="tf-steps">
      {steps.map((step) => {
        const timeText = formatStepTime(step.timestamp, locale);
        return (
          <div key={step.id} className={`tf-step tf-step--${step.kind}`}>
            <span className="tf-step__ico">{renderStepIcon(step.kind)}</span>
            <div className="tf-step__content">
              <span className="tf-step__label">{step.label}</span>
              {step.detail ? (
                <div className="tf-step__detail">{step.detail}</div>
              ) : null}
            </div>
            {timeText ? (
              <span className="tf-step__time">{timeText}</span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
