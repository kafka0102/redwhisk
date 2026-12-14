import { describe, expect, it } from "vitest";

import {
  WORKFLOW_NODE_UPDATED_EVENT,
  WORKFLOW_PROGRESS_EVENT,
  WORKFLOW_RUN_UPDATED_EVENT,
  isWorkflowRunEventForProject,
} from "./workflow-run-events";

describe("workflow-run-events", () => {
  it("re-exports workflow event constants and filters by projectId", () => {
    expect(WORKFLOW_RUN_UPDATED_EVENT).toBe("workflow-run-updated");
    expect(WORKFLOW_NODE_UPDATED_EVENT).toBe("workflow-node-updated");
    expect(WORKFLOW_PROGRESS_EVENT).toBe("workflow-progress-event");

    expect(isWorkflowRunEventForProject({ projectId: 3 }, null)).toBe(true);
    expect(isWorkflowRunEventForProject({ projectId: 3 }, 3)).toBe(true);
    expect(isWorkflowRunEventForProject({ projectId: 3 }, 4)).toBe(false);
  });
});
