import { describe, expect, it } from "vitest";

import {
  ISSUE_SESSION_START_PROGRESS_EVENT,
  isIssueSessionStartProgressEvent,
} from "./issue-session-events";

describe("isIssueSessionStartProgressEvent", () => {
  it("exposes expected event name", () => {
    expect(ISSUE_SESSION_START_PROGRESS_EVENT).toBe(
      "issue-session-start-progress",
    );
  });

  it("accepts valid payloads with omitted or string command", () => {
    expect(
      isIssueSessionStartProgressEvent({
        projectId: 1,
        issueId: 10,
        phase: "creating_worktree",
      }),
    ).toBe(true);
    expect(
      isIssueSessionStartProgressEvent({
        projectId: 1,
        issueId: 10,
        phase: "creating_worktree",
        command: "git worktree add -B issue-10 /tmp/wt/issue-10 main",
      }),
    ).toBe(true);
    expect(
      isIssueSessionStartProgressEvent({
        projectId: 1,
        issueId: 10,
        phase: "copying_worktree_includes",
        command: ".worktreeinclude",
      }),
    ).toBe(true);
    expect(
      isIssueSessionStartProgressEvent({
        projectId: 1,
        issueId: 10,
        phase: "copying_worktree_includes",
      }),
    ).toBe(true);
    expect(
      isIssueSessionStartProgressEvent({
        projectId: 1,
        issueId: 10,
        phase: "running_setup_command",
        command: "pnpm install",
      }),
    ).toBe(true);
    expect(
      isIssueSessionStartProgressEvent({
        projectId: 1,
        issueId: 10,
        phase: "starting_session",
        command: "",
      }),
    ).toBe(true);
  });

  it("rejects malformed payloads and non-string command values", () => {
    expect(isIssueSessionStartProgressEvent(null)).toBe(false);
    expect(isIssueSessionStartProgressEvent("invalid")).toBe(false);
    expect(
      isIssueSessionStartProgressEvent({
        projectId: "1",
        issueId: 10,
        phase: "creating_worktree",
      }),
    ).toBe(false);
    expect(
      isIssueSessionStartProgressEvent({
        projectId: 1,
        issueId: "10",
        phase: "creating_worktree",
      }),
    ).toBe(false);
    expect(
      isIssueSessionStartProgressEvent({
        projectId: 1,
        issueId: 10,
        phase: "unknown_phase",
      }),
    ).toBe(false);
    expect(
      isIssueSessionStartProgressEvent({
        projectId: 1,
        issueId: 10,
        phase: "creating_worktree",
        command: 123,
      }),
    ).toBe(false);
    expect(
      isIssueSessionStartProgressEvent({
        projectId: 1,
        issueId: 10,
        phase: "creating_worktree",
        command: null,
      }),
    ).toBe(false);
    expect(
      isIssueSessionStartProgressEvent({
        projectId: 1,
        issueId: 10,
        phase: "creating_worktree",
        command: {},
      }),
    ).toBe(false);
    expect(
      isIssueSessionStartProgressEvent({
        projectId: 1,
        issueId: 10,
        phase: "creating_worktree",
        command: true,
      }),
    ).toBe(false);
  });
});
