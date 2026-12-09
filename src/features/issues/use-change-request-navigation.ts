import { useState } from "react";

import type { IssueBoardPane } from "./issue-board-header";

export interface ChangeRequestRef {
  provider: string;
  number: number;
}

export function useChangeRequestNavigation(): {
  boardPane: IssueBoardPane;
  openDetail: ChangeRequestRef | null;
  resetDetailSignal: number;
  setBoardPane: (pane: IssueBoardPane) => void;
  openChangeRequest: (request: ChangeRequestRef) => void;
  consumeOpenDetail: () => void;
  resetChangeRequestDetail: () => void;
} {
  const [boardPane, setBoardPaneState] = useState<IssueBoardPane>("issues");
  const [openDetail, setOpenDetail] = useState<ChangeRequestRef | null>(null);
  const [resetDetailSignal, setResetDetailSignal] = useState(0);

  function setBoardPane(pane: IssueBoardPane): void {
    if (pane === "issues") {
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
