import { useState, type ReactNode } from "react";

import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmContent } from "@/components/ui/confirm-dialog";
import { Dialog } from "@/components/ui/dialog";
import { useI18n } from "../../../shared/i18n/i18n";
import type { AgentSessionListItem } from "../agent-session-commands";

function isManagedSessionWorktree(
  session: Pick<AgentSessionListItem, "workspaceMode" | "worktreeOwner"> | null,
): boolean {
  return (
    session !== null &&
    session.workspaceMode === "worktree" &&
    session.worktreeOwner === "redwhisk"
  );
}

export interface StandaloneSessionDeleteDialogProps {
  session: AgentSessionListItem | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: (deleteWorktree: boolean) => void;
}

export function StandaloneSessionDeleteDialog({
  session,
  onOpenChange,
  onConfirm,
}: StandaloneSessionDeleteDialogProps): ReactNode {
  const { messages, t } = useI18n();
  const hasManagedWorktree = isManagedSessionWorktree(session);
  const [deleteWorktree, setDeleteWorktree] = useState(true);
  const [seenSessionId, setSeenSessionId] = useState<number | null>(
    session?.sessionId ?? null,
  );
  const currentSessionId = session?.sessionId ?? null;
  if (currentSessionId !== seenSessionId) {
    setSeenSessionId(currentSessionId);
    if (currentSessionId !== null) {
      setDeleteWorktree(true);
    }
  }

  const checkboxLabel = t("agentsFeature.deleteSessionWorktreeCheckbox");

  return (
    <Dialog open={session !== null} onOpenChange={onOpenChange}>
      <ConfirmContent
        body={
          hasManagedWorktree ? (
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox
                checked={deleteWorktree}
                onCheckedChange={(value) => setDeleteWorktree(value === true)}
              />
              <span>{checkboxLabel}</span>
            </label>
          ) : null
        }
        confirmVariant="destructive"
        message={messages.agentsFeature.confirmDeleteSession}
        onCancel={() => onOpenChange(false)}
        onConfirm={() => {
          onOpenChange(false);
          onConfirm(hasManagedWorktree && deleteWorktree);
        }}
      />
    </Dialog>
  );
}
