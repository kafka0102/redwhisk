import { useCallback, useRef, useState, type ReactNode } from "react";

import { LoadingDialog } from "@/components/ui/loading-dialog";
import { useAlertDialog } from "@/components/ui/use-alert-dialog";
import { useConfirmDialog } from "@/components/ui/use-confirm-dialog";
import { launchStandaloneSessionWithLastUsedAgent } from "../../shared/agents/auto-launch-standalone-session";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import { useI18n } from "../../shared/i18n/i18n";
import {
  buildChangesConflictPrompt,
  getChangesConflictDialogCopy,
  type ChangesConflictContext,
} from "./changes-conflict-resolution";

export interface UseChangesConflictResolutionOptions {
  projectId: number;
  onOpenAgentSession?: (sessionId: number, projectId: number) => void;
}

/**
 * 变更 Tab 冲突一键新建智能体会话解决 Hook：
 * 弹出双键确认框 → 显示不可关闭 LoadingDialog 自动启动独立会话并发送提示词 →
 * 成功后跳转目标会话；无可用配置或命令失败时弹 AlertDialog。
 */
export function useChangesConflictResolution({
  projectId,
  onOpenAgentSession,
}: UseChangesConflictResolutionOptions): {
  requestConflictResolution: (context: ChangesConflictContext) => Promise<void>;
  conflictDialogs: ReactNode;
} {
  const { t } = useI18n();
  const { confirm, confirmationDialog } = useConfirmDialog();
  const { alertDialog, showAlert } = useAlertDialog();
  const [isLaunching, setIsLaunching] = useState(false);
  const isLaunchingRef = useRef(false);

  const requestConflictResolution = useCallback(
    async (context: ChangesConflictContext): Promise<void> => {
      if (isLaunchingRef.current) {
        return;
      }
      isLaunchingRef.current = true;

      try {
        const copy = getChangesConflictDialogCopy(context, t);
        const confirmed = await confirm({
          title: copy.title,
          message: copy.message,
          confirmLabel: copy.confirmLabel,
          cancelLabel: copy.cancelLabel,
        });
        if (!confirmed) {
          return;
        }

        setIsLaunching(true);
        const result = await launchStandaloneSessionWithLastUsedAgent({
          projectId,
          initialPrompt: buildChangesConflictPrompt(context, t),
        });
        if (result.status === "no_enabled_agent") {
          showAlert({
            type: "error",
            message: t("changesConflictResolution.noEnabledAgent"),
          });
          return;
        }
        onOpenAgentSession?.(result.sessionId, projectId);
      } catch (error) {
        showAlert({
          type: "error",
          message: getCommandErrorMessage(error, t),
        });
      } finally {
        isLaunchingRef.current = false;
        setIsLaunching(false);
      }
    },
    [confirm, onOpenAgentSession, projectId, showAlert, t],
  );

  const conflictDialogs = (
    <>
      {confirmationDialog}
      <LoadingDialog
        dismissible={false}
        message={t("changesConflictResolution.launching")}
        open={isLaunching}
      />
      {alertDialog}
    </>
  );

  return { requestConflictResolution, conflictDialogs };
}
