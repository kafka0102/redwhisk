import type { Dispatch, MutableRefObject, SetStateAction } from "react";

import {
  type LaneTotalsMap,
  deriveLaneTotals,
  mergeIssues,
} from "./issue-lane-helpers";
import { ISSUE_PAGE_SIZE } from "./issue-activity-types";
import { issueBoardListInput } from "./issue-board-query";
import { listIssues } from "./issue-commands";
import type { IssueBoardRecord } from "./issue-mirror-commands";
import { toBoardIssues } from "./issue-mirror-fields";
import { issuePageStateCache } from "./issues-activity-cache";
import type { IssueSourceFilter } from "./issue-source-filter";

export function reloadIssueBoard(
  projectId: number,
  sourceFilter: IssueSourceFilter,
  setIssues: Dispatch<SetStateAction<IssueBoardRecord[]>>,
  setLaneTotals: Dispatch<SetStateAction<LaneTotalsMap>>,
  activeProjectIdRef?: MutableRefObject<number>,
): void {
  void listIssues(
    issueBoardListInput(projectId, sourceFilter, {
      perStatusLimit: ISSUE_PAGE_SIZE,
    }),
  )
    .then((response) => {
      if (activeProjectIdRef && activeProjectIdRef.current !== projectId) {
        return;
      }
      const nextIssues = toBoardIssues(response.issues);
      setIssues((currentIssues) => {
        const cached = issuePageStateCache.get(projectId) ?? null;
        if (cached?.dialogMode !== "edit" || cached.selectedIssueId == null) {
          return nextIssues;
        }
        const selectedId = cached.selectedIssueId;
        if (nextIssues.some((issue) => issue.id === selectedId)) {
          return nextIssues;
        }
        const preserved =
          currentIssues.find((issue) => issue.id === selectedId) ??
          (cached.issueSnapshot?.id === selectedId
            ? cached.issueSnapshot
            : null);
        return preserved ? mergeIssues(nextIssues, [preserved]) : nextIssues;
      });
      setLaneTotals(deriveLaneTotals(response.statusTotals, response.issues));
    })
    .catch(() => undefined);
}
