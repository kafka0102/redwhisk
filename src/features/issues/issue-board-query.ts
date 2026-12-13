import type { ListIssuesInput } from "./issue-commands";

export type IssueSourceFilter = "all" | "local" | "remote";

export function issueBoardListInput(
  projectId: number,
  sourceFilter: IssueSourceFilter,
  page: Omit<ListIssuesInput, "projectId" | "sourceFilter">,
): ListIssuesInput {
  if (sourceFilter === "all") {
    return { projectId, ...page };
  }
  return { projectId, sourceFilter, ...page };
}
