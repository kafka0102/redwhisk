import { describe, expect, it } from "vitest";

import {
  DELETE_PROGRESS_EVENT,
  isDeleteProgressEvent,
  type DeleteProgressEvent,
} from "./delete-progress-events";

describe("delete-progress-events", () => {
  it("exports the kebab-case event name", () => {
    expect(DELETE_PROGRESS_EVENT).toBe("delete-progress");
  });

  it("accepts a full standalone_session event payload", () => {
    const event: DeleteProgressEvent = {
      scope: "standalone_session",
      projectId: 1,
      sessionId: 42,
      phase: "cleaning_worktree",
      steps: [
        "stopping_runtime",
        "cleaning_worktree",
        "deleting_record",
        "cleaning_storage",
      ],
      detail: "rw/standalone-42",
    };
    expect(isDeleteProgressEvent(event)).toBe(true);
  });

  it("accepts a full issue event payload", () => {
    const event: DeleteProgressEvent = {
      scope: "issue",
      projectId: 2,
      issueId: 99,
      phase: "deleting_remote_host",
      steps: [
        "deleting_remote_host",
        "deleting_record",
        "stopping_runtime",
        "cleaning_worktree",
        "cleaning_storage",
      ],
      detail: "#99",
    };
    expect(isDeleteProgressEvent(event)).toBe(true);
  });

  it("accepts payloads with optional fields omitted", () => {
    expect(
      isDeleteProgressEvent({
        scope: "standalone_session",
        projectId: 1,
        phase: "deleting_record",
        steps: ["deleting_record", "cleaning_storage"],
      }),
    ).toBe(true);
  });

  it.each([
    null,
    undefined,
    "delete-progress",
    123,
    {},
    {
      projectId: 1,
      phase: "deleting_record",
      steps: ["deleting_record"],
    },
    {
      scope: "standalone_session",
      phase: "deleting_record",
      steps: ["deleting_record"],
    },
    {
      scope: "standalone_session",
      projectId: 1,
      steps: ["deleting_record"],
    },
    {
      scope: "standalone_session",
      projectId: 1,
      phase: "deleting_record",
    },
    {
      scope: "unknown_scope",
      projectId: 1,
      phase: "deleting_record",
      steps: ["deleting_record"],
    },
    {
      scope: "issue",
      projectId: 1,
      phase: "unknown_phase",
      steps: ["deleting_record"],
    },
    {
      scope: "issue",
      projectId: 1,
      phase: "deleting_record",
      steps: ["deleting_record", "unknown_phase"],
    },
    {
      scope: "issue",
      projectId: 1,
      phase: "deleting_record",
      steps: [],
    },
    {
      scope: "issue",
      projectId: Number.NaN,
      phase: "deleting_record",
      steps: ["deleting_record"],
    },
    {
      scope: "issue",
      projectId: Number.POSITIVE_INFINITY,
      phase: "deleting_record",
      steps: ["deleting_record"],
    },
    {
      scope: "issue",
      projectId: Number.NEGATIVE_INFINITY,
      phase: "deleting_record",
      steps: ["deleting_record"],
    },
    {
      scope: "issue",
      projectId: "1",
      phase: "deleting_record",
      steps: ["deleting_record"],
    },
    {
      scope: "issue",
      projectId: 1,
      issueId: "99",
      phase: "deleting_record",
      steps: ["deleting_record"],
    },
    {
      scope: "issue",
      projectId: 1,
      issueId: null,
      phase: "deleting_record",
      steps: ["deleting_record"],
    },
    {
      scope: "issue",
      projectId: 1,
      issueId: Number.NaN,
      phase: "deleting_record",
      steps: ["deleting_record"],
    },
    {
      scope: "standalone_session",
      projectId: 1,
      sessionId: "42",
      phase: "deleting_record",
      steps: ["deleting_record"],
    },
    {
      scope: "standalone_session",
      projectId: 1,
      sessionId: null,
      phase: "deleting_record",
      steps: ["deleting_record"],
    },
    {
      scope: "standalone_session",
      projectId: 1,
      sessionId: Number.POSITIVE_INFINITY,
      phase: "deleting_record",
      steps: ["deleting_record"],
    },
    {
      scope: "standalone_session",
      projectId: 1,
      detail: 123,
      phase: "deleting_record",
      steps: ["deleting_record"],
    },
    {
      scope: "standalone_session",
      projectId: 1,
      detail: null,
      phase: "deleting_record",
      steps: ["deleting_record"],
    },
  ])("rejects invalid payload: %j", (invalid) => {
    expect(isDeleteProgressEvent(invalid)).toBe(false);
  });
});
