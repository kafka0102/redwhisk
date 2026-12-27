import { beforeEach, describe, expect, it } from "vitest";

import { EMPTY_FORM } from "./issue-activity-types";
import {
  clearIssuePageStateCache,
  issuePageStateCache,
  markIssueCreateRequestApplied,
  markIssueOpenRequestApplied,
  noteIssueOpenRequest,
  resetIssuePageStateCacheForTests,
  setIssuePageStateCache,
  shouldApplyIssueCreateRequest,
  shouldApplyIssueOpenRequest,
  type CachedIssuePageState,
} from "./issues-activity-cache";

function makePageState(selectedIssueId: number): CachedIssuePageState {
  return {
    dialogMode: "edit",
    form: { ...EMPTY_FORM, title: `issue-${selectedIssueId}` },
    previousSelectedIssueId: null,
    selectedIssueId,
    isReadOnlyEditRequested: false,
    issueSnapshot: null,
  };
}

describe("issues-activity-cache", () => {
  beforeEach(() => {
    resetIssuePageStateCacheForTests();
  });

  it("caps issuePageStateCache at 24 via setIssuePageStateCache and refreshes write hits", () => {
    for (let projectId = 1; projectId <= 24; projectId += 1) {
      setIssuePageStateCache(projectId, makePageState(projectId));
    }

    setIssuePageStateCache(1, makePageState(101));
    setIssuePageStateCache(25, makePageState(25));

    expect(issuePageStateCache.size).toBe(24);
    expect(issuePageStateCache.get(1)?.selectedIssueId).toBe(101);
    expect(issuePageStateCache.has(2)).toBe(false);
    expect(issuePageStateCache.has(25)).toBe(true);

    clearIssuePageStateCache(1);
    expect(issuePageStateCache.has(1)).toBe(false);
  });

  it("caps seenIssueOpenRequestByProject at 64, refreshes read hits, and protects cached page states", () => {
    setIssuePageStateCache(1, makePageState(1));
    expect(noteIssueOpenRequest(1, 10)).toBe(1);
    expect(noteIssueOpenRequest(2, 20)).toBe(1);
    for (let projectId = 3; projectId <= 64; projectId += 1) {
      expect(noteIssueOpenRequest(projectId, projectId * 10)).toBe(1);
    }

    // Same request hit refreshes project 2 so project 3 becomes oldest unprotected
    expect(noteIssueOpenRequest(2, 20)).toBe(1);
    expect(noteIssueOpenRequest(65, 650)).toBe(1);

    // Project 1 is protected by issuePageStateCache; project 2 was refreshed
    expect(noteIssueOpenRequest(1, 10)).toBe(1);
    expect(noteIssueOpenRequest(2, 20)).toBe(1);
    // Project 3 was evicted so a new request starts at token 1 again
    expect(noteIssueOpenRequest(3, 30)).toBe(1);
    expect(noteIssueOpenRequest(1, 11)).toBe(2);
    expect(noteIssueOpenRequest(2, 21)).toBe(2);
    expect(noteIssueOpenRequest(3, 31)).toBe(2);
  });

  it("caps appliedIssueOpenRequestTokenByProject at 64, refreshes read hits, and protects cached page states", () => {
    setIssuePageStateCache(1, makePageState(1));
    for (let projectId = 1; projectId <= 64; projectId += 1) {
      markIssueOpenRequestApplied(projectId, 1);
    }

    expect(shouldApplyIssueOpenRequest(1, 1, false)).toBe(false);
    // Read hit refreshes project 2 so project 3 becomes oldest unprotected
    expect(shouldApplyIssueOpenRequest(2, 1, true)).toBe(false);
    markIssueOpenRequestApplied(65, 1);

    expect(shouldApplyIssueOpenRequest(1, 1, true)).toBe(false);
    expect(shouldApplyIssueOpenRequest(2, 1, true)).toBe(false);
    expect(shouldApplyIssueOpenRequest(3, 1, true)).toBe(true);
  });

  it("clears applied open request token when seen entry is evicted so reset tokens are not swallowed", () => {
    const projectId = 1;
    const firstToken = noteIssueOpenRequest(projectId, 10);
    markIssueOpenRequestApplied(projectId, firstToken);

    for (let otherProjectId = 2; otherProjectId <= 65; otherProjectId += 1) {
      noteIssueOpenRequest(otherProjectId, otherProjectId * 10);
    }

    const nextToken = noteIssueOpenRequest(projectId, 11);
    expect(nextToken).toBe(1);
    expect(shouldApplyIssueOpenRequest(projectId, nextToken, true)).toBe(true);
  });

  it("caps appliedIssueCreateTokenByProject at 64, refreshes read hits, and protects cached page states", () => {
    setIssuePageStateCache(1, makePageState(1));
    for (let projectId = 1; projectId <= 64; projectId += 1) {
      markIssueCreateRequestApplied(projectId, 1);
    }

    expect(shouldApplyIssueCreateRequest(1, null)).toBe(false);
    // Read hit refreshes project 2 so project 3 becomes oldest unprotected
    expect(shouldApplyIssueCreateRequest(2, 1)).toBe(false);
    markIssueCreateRequestApplied(65, 1);

    expect(shouldApplyIssueCreateRequest(1, 1)).toBe(false);
    expect(shouldApplyIssueCreateRequest(2, 1)).toBe(false);
    expect(shouldApplyIssueCreateRequest(3, 1)).toBe(true);
  });
});
