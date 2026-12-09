import { useState } from "react";

import type { IssueBoardPane } from "./issue-board-header";

export interface ChangeRequestRef {
  provider: string;
  number: number;
}

export function useChangeRequestNavigation(options?: {
  requestedChangeRequest?: ChangeRequestRef | null;
  onRequestedChangeRequestConsumed?: () => void;
}): {
  boardPane: IssueBoardPane;
  openDetail: ChangeRequestRef | null;
  resetDetailSignal: number;
  setBoardPane: (pane: IssueBoardPane) => void;
  openChangeRequest: (request: ChangeRequestRef) => void;
  consumeOpenDetail: () => void;
  resetChangeRequestDetail: () => void;
} {
  const requestedChangeRequest = options?.requestedChangeRequest ?? null;
  const onRequestedChangeRequestConsumed =
    options?.onRequestedChangeRequestConsumed;

  const [boardPane, setBoardPaneState] = useState<IssueBoardPane>(() =>
    requestedChangeRequest ? "pullRequests" : "issues",
  );
  const [openDetail, setOpenDetail] = useState<ChangeRequestRef | null>(
    () => requestedChangeRequest,
  );
  const [prevRequested, setPrevRequested] = useState<ChangeRequestRef | null>(
    () => requestedChangeRequest,
  );
  const [resetDetailSignal, setResetDetailSignal] = useState(0);

  if (
    requestedChangeRequest !== prevRequested &&
    (requestedChangeRequest?.provider !== prevRequested?.provider ||
      requestedChangeRequest?.number !== prevRequested?.number)
  ) {
    setPrevRequested(requestedChangeRequest);
    if (requestedChangeRequest) {
      setOpenDetail(requestedChangeRequest);
      setBoardPaneState("pullRequests");
    }
  }

  function setBoardPane(pane: IssueBoardPane): void {
    if (pane === "issues") {
      if (openDetail != null || requestedChangeRequest != null) {
        onRequestedChangeRequestConsumed?.();
      }
      setOpenDetail(null);
    }
    setBoardPaneState(pane);
  }

  function openChangeRequest(request: ChangeRequestRef): void {
    setOpenDetail(request);
    setBoardPaneState("pullRequests");
  }

  function consumeOpenDetail(): void {
    setOpenDetail(null);
    onRequestedChangeRequestConsumed?.();
  }

  function resetChangeRequestDetail(): void {
    setOpenDetail(null);
    setResetDetailSignal((value) => value + 1);
  }

  return {
    boardPane,
    openDetail,
    resetDetailSignal,
    setBoardPane,
    openChangeRequest,
    consumeOpenDetail,
    resetChangeRequestDetail,
  };
}
