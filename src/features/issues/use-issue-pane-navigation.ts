import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";

import type { ConfirmDialogOptions } from "@/components/ui/confirm-dialog";

import type { useI18n } from "../../shared/i18n/i18n";
import type { DialogMode } from "./issue-activity-types";
import type { IssueBoardPane } from "./issue-board-header";
import type { ChangeRequestRef } from "./use-change-request-navigation";

type Translate = ReturnType<typeof useI18n>["t"];

interface UseIssuePaneNavigationOptions {
  isSaving: boolean;
  dialogMode: DialogMode | null;
  isEditablePageOpen: boolean;
  isFormDirty: () => boolean;
  activePane: IssueBoardPane;
  prDetailOpen: boolean;
  setPrDetailOpen: Dispatch<SetStateAction<boolean>>;
  setBoardPane: (pane: IssueBoardPane) => void;
  resetChangeRequestDetail: () => void;
  confirm: (options: ConfirmDialogOptions) => Promise<boolean>;
  t: Translate;
  resetDialogState: () => void;
  closeDialog: () => void;
  exitDialogToRoot: (onExit: () => void) => void;
  onCloseToParent?: () => void;
  externalPaneRequest?: { pane: IssueBoardPane; token: number } | null;
  onExternalPaneApplied?: (pane: IssueBoardPane) => void;
  requestedChangeRequest?: ChangeRequestRef | null;
}

/** 协调看板页签切换、外部页签请求与动态 PR 导航的弹窗生命周期。 */
export function useIssuePaneNavigation({
  isSaving,
  dialogMode,
  isEditablePageOpen,
  isFormDirty,
  activePane,
  prDetailOpen,
  setPrDetailOpen,
  setBoardPane,
  resetChangeRequestDetail,
  confirm,
  t,
  resetDialogState,
  closeDialog,
  exitDialogToRoot,
  onCloseToParent,
  externalPaneRequest = null,
  onExternalPaneApplied,
  requestedChangeRequest = null,
}: UseIssuePaneNavigationOptions) {
  async function confirmDiscardIfDirty(): Promise<boolean> {
    if (!isEditablePageOpen || !isFormDirty()) {
      return true;
    }
    return confirm({
      title: t("issues.discardUnsavedChangesTitle"),
      message: t("issues.discardUnsavedChangesMessage"),
      confirmLabel: t("issues.discardUnsavedChangesConfirm"),
      confirmVariant: "destructive",
    });
  }

  async function applyBoardPaneChange(
    nextPane: IssueBoardPane,
    isExternal: boolean,
  ): Promise<void> {
    if (isSaving) {
      return;
    }

    if (nextPane === "pullRequests") {
      if (!isExternal && activePane === "pullRequests") {
        if (prDetailOpen) {
          resetChangeRequestDetail();
        }
        return;
      }
      if (dialogMode != null) {
        if (!(await confirmDiscardIfDirty())) {
          return;
        }
        resetDialogState();
      }
      if (isExternal && onExternalPaneApplied) {
        onExternalPaneApplied("pullRequests");
        return;
      }
      setPrDetailOpen(false);
      setBoardPane("pullRequests");
      return;
    }

    if (dialogMode != null) {
      if (!(await confirmDiscardIfDirty())) {
        return;
      }
      if (onCloseToParent) {
        exitDialogToRoot(onCloseToParent);
      } else {
        closeDialog();
      }
      if (isExternal) {
        onExternalPaneApplied?.("issues");
      }
      return;
    }

    if (onCloseToParent && activePane === "issues") {
      exitDialogToRoot(onCloseToParent);
    } else if (activePane === "pullRequests") {
      setPrDetailOpen(false);
      setBoardPane("issues");
    }

    if (isExternal) {
      onExternalPaneApplied?.("issues");
    }
  }

  function handleBoardPaneChange(nextPane: IssueBoardPane): Promise<void> {
    return applyBoardPaneChange(nextPane, false);
  }

  const applyBoardPaneChangeRef = useRef(applyBoardPaneChange);
  const dialogSyncRef = useRef({ dialogMode, resetDialogState });
  useEffect(() => {
    applyBoardPaneChangeRef.current = applyBoardPaneChange;
    dialogSyncRef.current = { dialogMode, resetDialogState };
  });

  const previousExternalPaneTokenRef = useRef<number | null>(null);
  useEffect(() => {
    if (
      !externalPaneRequest ||
      externalPaneRequest.token === previousExternalPaneTokenRef.current
    ) {
      return;
    }
    previousExternalPaneTokenRef.current = externalPaneRequest.token;
    void applyBoardPaneChangeRef.current(externalPaneRequest.pane, true);
  }, [externalPaneRequest]);

  const previousRequestedCrRef = useRef<ChangeRequestRef | null>(
    requestedChangeRequest,
  );
  useEffect(() => {
    const prev = previousRequestedCrRef.current;
    if (
      requestedChangeRequest !== prev &&
      (requestedChangeRequest?.provider !== prev?.provider ||
        requestedChangeRequest?.number !== prev?.number)
    ) {
      previousRequestedCrRef.current = requestedChangeRequest;
      if (requestedChangeRequest && dialogSyncRef.current.dialogMode != null) {
        dialogSyncRef.current.resetDialogState();
      }
    }
  }, [requestedChangeRequest]);

  return {
    handleBoardPaneChange,
  };
}
