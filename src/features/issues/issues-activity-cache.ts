import type { IssueOpenRequest } from "./issue-open-request";
import type { IssueBoardRecord } from "./issue-mirror-commands";
import type { DialogMode, IssueFormState } from "./issue-activity-types";
import { evictLruEntries, touchLruEntry } from "../../shared/workspace/lru-map";

export interface CachedIssuePageState {
  dialogMode: DialogMode;
  form: IssueFormState;
  previousSelectedIssueId: number | null;
  selectedIssueId: number | null;
  isReadOnlyEditRequested: boolean;
  /** 首屏分页可能不包含正在编辑的 issue，用快照保住表单。 */
  issueSnapshot: IssueBoardRecord | null;
}

type IssueOpenRequestIdentity = IssueOpenRequest | number | null;

interface SeenIssueOpenRequest {
  request: IssueOpenRequestIdentity;
  token: number;
}

const MAX_ISSUE_PAGE_STATE_CACHE_ENTRIES = 24;
const MAX_ISSUE_REQUEST_TOKEN_ENTRIES = 64;

export const issuePageStateCache = new Map<number, CachedIssuePageState>();

const seenIssueOpenRequestByProject = new Map<number, SeenIssueOpenRequest>();
const appliedIssueOpenRequestTokenByProject = new Map<number, number>();
const appliedIssueCreateTokenByProject = new Map<number, number>();

function hasCachedIssuePageState(projectId: number): boolean {
  return issuePageStateCache.has(projectId);
}

export function setIssuePageStateCache(
  projectId: number,
  state: CachedIssuePageState,
): void {
  touchLruEntry(issuePageStateCache, projectId, state);
  evictLruEntries(
    issuePageStateCache,
    MAX_ISSUE_PAGE_STATE_CACHE_ENTRIES,
    () => false,
  );
}

export function noteIssueOpenRequest(
  projectId: number,
  request: IssueOpenRequestIdentity,
): number {
  const seen = seenIssueOpenRequestByProject.get(projectId);
  if (seen && seen.request === request) {
    touchLruEntry(seenIssueOpenRequestByProject, projectId, seen);
    return seen.token;
  }

  const token = (seen?.token ?? 0) + 1;
  touchLruEntry(seenIssueOpenRequestByProject, projectId, { request, token });
  evictLruEntries(
    seenIssueOpenRequestByProject,
    MAX_ISSUE_REQUEST_TOKEN_ENTRIES,
    hasCachedIssuePageState,
    (evictedProjectId) => {
      appliedIssueOpenRequestTokenByProject.delete(evictedProjectId);
    },
  );
  return token;
}

export function shouldApplyIssueOpenRequest(
  projectId: number,
  token: number,
  hasRequestedIssue: boolean,
): boolean {
  if (!hasRequestedIssue) {
    return false;
  }

  const applied = appliedIssueOpenRequestTokenByProject.get(projectId);
  if (applied !== undefined) {
    touchLruEntry(appliedIssueOpenRequestTokenByProject, projectId, applied);
  }
  return applied !== token;
}

export function markIssueOpenRequestApplied(
  projectId: number,
  token: number,
): void {
  touchLruEntry(appliedIssueOpenRequestTokenByProject, projectId, token);
  evictLruEntries(
    appliedIssueOpenRequestTokenByProject,
    MAX_ISSUE_REQUEST_TOKEN_ENTRIES,
    hasCachedIssuePageState,
  );
}

export function shouldApplyIssueCreateRequest(
  projectId: number,
  token: number | null,
): boolean {
  if (token == null) {
    return false;
  }

  const applied = appliedIssueCreateTokenByProject.get(projectId);
  if (applied !== undefined) {
    touchLruEntry(appliedIssueCreateTokenByProject, projectId, applied);
  }
  return applied !== token;
}

export function markIssueCreateRequestApplied(
  projectId: number,
  token: number,
): void {
  touchLruEntry(appliedIssueCreateTokenByProject, projectId, token);
  evictLruEntries(
    appliedIssueCreateTokenByProject,
    MAX_ISSUE_REQUEST_TOKEN_ENTRIES,
    hasCachedIssuePageState,
  );
}

export function clearIssuePageStateCache(projectId: number): void {
  issuePageStateCache.delete(projectId);
}

export function resetIssuePageStateCacheForTests() {
  issuePageStateCache.clear();
  seenIssueOpenRequestByProject.clear();
  appliedIssueOpenRequestTokenByProject.clear();
  appliedIssueCreateTokenByProject.clear();
}
