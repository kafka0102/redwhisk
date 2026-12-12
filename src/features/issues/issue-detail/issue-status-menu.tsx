import { Check, ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";

import { useI18n } from "../../../shared/i18n/i18n";
import type { IssueBoardStageSettingsRecord } from "../../../shared/issues/issue-board-stage-commands";
import {
  DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
  getEnabledStages,
  getIssueStageLabel,
  ISSUE_STAGE_RANK,
} from "../../../shared/issues/issue-stages";
import type { IssueRecord, IssueStatus } from "../issue-commands";
import { canReopenCompletedIssue } from "./can-reopen-completed-issue";
import { isIssueStatusOptionDisabled } from "./issue-status-transition-helpers";

export function IssueStatusMenu({
  selectedIssue,
  isSaving,
  stageSettings = DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
  onAdvanceStatus,
}: {
  selectedIssue: IssueRecord | null;
  isSaving: boolean;
  stageSettings?: Pick<
    IssueBoardStageSettingsRecord,
    "enablePlanningStage" | "enableBlockedStage" | "enableCancelledStage"
  >;
  onAdvanceStatus: (targetStatus: IssueStatus) => void;
}) {
  const { messages, t } = useI18n();
  const [isStatusMenuOpen, setIsStatusMenuOpen] = useState(false);
  const statusMenuRef = useRef<HTMLDivElement | null>(null);
  const currentStatus = selectedIssue?.status ?? "backlog";
  const canReopenRunning = selectedIssue
    ? canReopenCompletedIssue(selectedIssue)
    : false;
  const enabledStatuses = getEnabledStages(stageSettings).map(
    (stage) => stage.key,
  );
  const availableStatuses = enabledStatuses.includes(currentStatus)
    ? enabledStatuses
    : [...enabledStatuses, currentStatus].sort(
        (left, right) => ISSUE_STAGE_RANK[left] - ISSUE_STAGE_RANK[right],
      );

  useEffect(() => {
    if (!isStatusMenuOpen) {
      return;
    }

    function handlePointerDown(event: MouseEvent) {
      if (!statusMenuRef.current?.contains(event.target as Node)) {
        setIsStatusMenuOpen(false);
      }
    }

    window.addEventListener("mousedown", handlePointerDown);
    return () => window.removeEventListener("mousedown", handlePointerDown);
  }, [isStatusMenuOpen]);

  return (
    <div ref={statusMenuRef} className="issue-dialog__status-menu">
      <Button
        aria-expanded={isStatusMenuOpen}
        aria-haspopup="menu"
        aria-label={messages.issues.openStatusOptions}
        className="issue-dialog__status-trigger"
        disabled={isSaving}
        size="sm"
        type="button"
        variant="outline"
        onClick={() => setIsStatusMenuOpen((currentValue) => !currentValue)}
      >
        <span>{getIssueStageLabel(currentStatus, t)}</span>
        <ChevronDown aria-hidden="true" size={14} strokeWidth={1.9} />
      </Button>
      {isStatusMenuOpen ? (
        <div className="issue-dialog__status-popup" role="menu">
          {availableStatuses.map((status) => {
            const isCurrent = status === currentStatus;
            const isOptionDisabled = isIssueStatusOptionDisabled({
              currentStatus,
              targetStatus: status,
              canReopenRunning,
            });

            const resumeUnavailableHint =
              status === "running" &&
              currentStatus === "completed" &&
              !canReopenRunning
                ? messages.issues.reopenResumeUnavailable
                : null;

            return (
              <button
                key={status}
                className="issue-dialog__status-option"
                disabled={isSaving || isOptionDisabled}
                role="menuitem"
                title={resumeUnavailableHint ?? undefined}
                type="button"
                onClick={() => {
                  setIsStatusMenuOpen(false);
                  if (!isOptionDisabled) {
                    onAdvanceStatus(status);
                  }
                }}
              >
                <span>{getIssueStageLabel(status, t)}</span>
                {isCurrent ? (
                  <Check aria-hidden="true" size={14} strokeWidth={2} />
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
