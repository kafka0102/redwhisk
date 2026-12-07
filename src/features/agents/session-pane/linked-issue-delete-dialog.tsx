import { useState, type ReactNode } from "react";

import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmContent } from "@/components/ui/confirm-dialog";
import { Dialog } from "@/components/ui/dialog";
import { useI18n } from "../../../shared/i18n/i18n";
import type { AgentSessionListItem } from "../agent-session-commands";

function getSyncDeleteHostProvider(
  session: AgentSessionListItem | null,
): "github" | "gitlab" | null {
  if (session == null || session.issueSource !== "remote") {
    return null;
  }
  if (
    session.issueExternalProvider === "github" ||
    session.issueExternalProvider === "gitlab"
  ) {
    return session.issueExternalProvider;
  }
  return null;
}

function hasManagedWorktree(session: AgentSessionListItem | null): boolean {
  return (
    session !== null &&
    session.workspaceMode === "worktree" &&
    session.worktreeOwner === "redwhisk"
  );
}

export interface LinkedIssueDeleteDialogProps {
  session: AgentSessionListItem | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: (syncDeleteHost: boolean) => void;
}

export function LinkedIssueDeleteDialog({
  session,
  onOpenChange,
  onConfirm,
}: LinkedIssueDeleteDialogProps): ReactNode {
  const { t } = useI18n();
  const provider = getSyncDeleteHostProvider(session);
  const withWorktree = hasManagedWorktree(session);
  const [syncDeleteHost, setSyncDeleteHost] = useState(true);
  const currentKey = session
    ? `${session.sessionId}:${session.issueId ?? ""}`
    : null;
  const [seenKey, setSeenKey] = useState<string | null>(currentKey);

  if (currentKey !== seenKey) {
    setSeenKey(currentKey);
    if (currentKey !== null) {
      setSyncDeleteHost(true);
    }
  }

  const checkboxLabel =
    provider === "gitlab"
      ? t("agentsFeature.syncDeleteGitlabIssue")
      : t("agentsFeature.syncDeleteGithubIssue");

  const message = withWorktree
    ? t("agentsFeature.confirmDeleteLinkedIssueWithWorktree")
    : t("agentsFeature.confirmDeleteLinkedIssue");

  return (
    <Dialog open={session !== null} onOpenChange={onOpenChange}>
      <ConfirmContent
        body={
          provider == null ? null : (
            <div className="flex items-center gap-2 text-sm">
              <Checkbox
                aria-label={checkboxLabel}
                checked={syncDeleteHost}
                onCheckedChange={(value) => setSyncDeleteHost(value === true)}
              />
              <span>{checkboxLabel}</span>
            </div>
          )
        }
        cancelLabel={t("agentsFeature.deleteLinkedIssueCancel")}
        confirmLabel={t("agentsFeature.deleteLinkedIssueConfirm")}
        confirmVariant="destructive"
        message={message}
        title={t("agentsFeature.deleteLinkedIssueTitle")}
        onCancel={() => onOpenChange(false)}
        onConfirm={() => {
          onOpenChange(false);
          onConfirm(provider != null && syncDeleteHost);
        }}
      />
    </Dialog>
  );
}
