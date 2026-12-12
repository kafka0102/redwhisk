import { describe, expect, it } from "vitest";

import {
  getTuiResumeErrorReason,
  isTuiResumeRetryableReason,
  shouldAutoResumeTuiSession,
  TUI_RESUME_RETRYABLE_REASONS,
} from "./agent-tui-session-resume";

describe("shouldAutoResumeTuiSession", () => {
  const base = {
    isActive: true,
    sessionStatus: "stopped" as const,
    issueStatus: "running" as const,
    supportsTuiResume: true,
    isPtyActive: false,
  };

  it("returns true when inactive PTY, supports resume, issue running", () => {
    expect(shouldAutoResumeTuiSession(base)).toBe(true);
  });

  it("returns true when issue is review", () => {
    expect(shouldAutoResumeTuiSession({ ...base, issueStatus: "review" })).toBe(
      true,
    );
  });

  it("returns false when pane is not the current session", () => {
    expect(shouldAutoResumeTuiSession({ ...base, isActive: false })).toBe(
      false,
    );
  });

  it("returns true when session is closed but issue is still running", () => {
    expect(
      shouldAutoResumeTuiSession({ ...base, sessionStatus: "closed" }),
    ).toBe(true);
  });

  it("returns false when session is closed and issue is completed or backlog", () => {
    expect(
      shouldAutoResumeTuiSession({
        ...base,
        sessionStatus: "closed",
        issueStatus: "completed",
      }),
    ).toBe(false);
    expect(
      shouldAutoResumeTuiSession({
        ...base,
        sessionStatus: "closed",
        issueStatus: "backlog",
      }),
    ).toBe(false);
  });

  it("returns false when issue is backlog or completed, and true when issue is null (standalone)", () => {
    expect(
      shouldAutoResumeTuiSession({ ...base, issueStatus: "backlog" }),
    ).toBe(false);
    expect(
      shouldAutoResumeTuiSession({ ...base, issueStatus: "completed" }),
    ).toBe(false);
    expect(shouldAutoResumeTuiSession({ ...base, issueStatus: null })).toBe(
      true,
    );
    expect(
      shouldAutoResumeTuiSession({
        ...base,
        issueStatus: null,
        sessionStatus: "closed",
      }),
    ).toBe(true);
    expect(
      shouldAutoResumeTuiSession({
        ...base,
        issueStatus: null,
        isPtyActive: true,
      }),
    ).toBe(false);
  });

  it("returns false when provider does not support TUI resume", () => {
    expect(
      shouldAutoResumeTuiSession({ ...base, supportsTuiResume: false }),
    ).toBe(false);
  });

  it("returns false when PTY is already active", () => {
    expect(shouldAutoResumeTuiSession({ ...base, isPtyActive: true })).toBe(
      false,
    );
  });

  it("仅在独立归档关闭态（issueStatus == null && sessionStatus === closed && isArchived === true）返回 false，不误伤 stopped/crashed/未归档 closed/关联 Issue", () => {
    expect(
      shouldAutoResumeTuiSession({
        ...base,
        issueStatus: null,
        sessionStatus: "closed",
        isArchived: true,
      }),
    ).toBe(false);

    expect(
      shouldAutoResumeTuiSession({
        ...base,
        issueStatus: null,
        sessionStatus: "stopped",
        isArchived: true,
      }),
    ).toBe(true);

    expect(
      shouldAutoResumeTuiSession({
        ...base,
        issueStatus: null,
        sessionStatus: "crashed",
        isArchived: true,
      }),
    ).toBe(true);

    expect(
      shouldAutoResumeTuiSession({
        ...base,
        issueStatus: null,
        sessionStatus: "closed",
        isArchived: false,
      }),
    ).toBe(true);

    expect(
      shouldAutoResumeTuiSession({
        ...base,
        issueStatus: "running",
        sessionStatus: "closed",
        isArchived: true,
      }),
    ).toBe(true);
  });

  it("allows blocked issues while blocking planning and cancelled issues", () => {
    expect(
      shouldAutoResumeTuiSession({
        ...base,
        issueStatus: "blocked",
        sessionStatus: "stopped",
      }),
    ).toBe(true);
    expect(
      shouldAutoResumeTuiSession({
        ...base,
        issueStatus: "planning",
        sessionStatus: "stopped",
      }),
    ).toBe(false);
    expect(
      shouldAutoResumeTuiSession({
        ...base,
        issueStatus: "cancelled",
        sessionStatus: "closed",
      }),
    ).toBe(false);
  });
});

describe("isTuiResumeRetryableReason", () => {
  it("allows only the retry whitelist", () => {
    for (const reason of TUI_RESUME_RETRYABLE_REASONS) {
      expect(isTuiResumeRetryableReason(reason)).toBe(true);
    }
    expect(isTuiResumeRetryableReason("closedSessionCannotResume")).toBe(false);
    expect(isTuiResumeRetryableReason("tuiResumeNotSupported")).toBe(false);
    expect(isTuiResumeRetryableReason("completedIssueSessionCannotRun")).toBe(
      false,
    );
    expect(isTuiResumeRetryableReason("missingLinkedIssue")).toBe(false);
    expect(isTuiResumeRetryableReason(undefined)).toBe(false);
  });
});

describe("getTuiResumeErrorReason", () => {
  it("reads reason from command-shaped errors", () => {
    expect(
      getTuiResumeErrorReason({
        code: "AGENT_SESSION_VALIDATION_FAILED",
        message: "missing id",
        reason: "missingResumeSessionId",
      }),
    ).toBe("missingResumeSessionId");
  });
});
