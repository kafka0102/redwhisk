import { describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.fn();

vi.mock("./command-client", () => ({
  invokeCommand: (...args: unknown[]) => invokeCommandMock(...args),
}));

import {
  ATTENTION_SNAPSHOT_UPDATED_EVENT,
  getAttentionSnapshot,
  syncAttentionSnapshot,
  type AttentionSnapshot,
  type SyncAttentionSnapshotInput,
} from "./attention-commands";

const SAMPLE_INPUT: SyncAttentionSnapshotInput = {
  scopeKind: "project",
  scopeProjectId: 7,
  badgeCount: 1,
  items: [
    {
      sessionId: 101,
      projectId: 7,
      projectName: "RedWhisk",
      title: "Fix notification hub",
      kind: "permission_requested",
      urgency: "urgent",
      summary: "Waiting for approval",
      updatedAt: 1_700_000_000_000,
      isSyntheticWorkflow: false,
    },
  ],
  globalBadgeCount: 1,
  globalItems: [
    {
      sessionId: 101,
      projectId: 7,
      projectName: "RedWhisk",
      title: "Fix notification hub",
      kind: "permission_requested",
      urgency: "urgent",
      summary: "Waiting for approval",
      updatedAt: 1_700_000_000_000,
      isSyntheticWorkflow: false,
    },
  ],
};

const SAMPLE_SNAPSHOT: AttentionSnapshot = {
  revision: 3,
  ...SAMPLE_INPUT,
};

describe("attention-commands", () => {
  it("exports the attention snapshot updated event constant", () => {
    expect(ATTENTION_SNAPSHOT_UPDATED_EVENT).toBe("attention-snapshot-updated");
  });

  it("calls sync_attention_snapshot with input payload", async () => {
    invokeCommandMock.mockReset();
    invokeCommandMock.mockResolvedValueOnce(SAMPLE_SNAPSHOT);

    await expect(syncAttentionSnapshot(SAMPLE_INPUT)).resolves.toEqual(
      SAMPLE_SNAPSHOT,
    );
    expect(invokeCommandMock).toHaveBeenCalledWith("sync_attention_snapshot", {
      input: SAMPLE_INPUT,
    });
  });

  it("calls get_attention_snapshot without extra arguments", async () => {
    invokeCommandMock.mockReset();
    invokeCommandMock.mockResolvedValueOnce(SAMPLE_SNAPSHOT);

    await expect(getAttentionSnapshot()).resolves.toEqual(SAMPLE_SNAPSHOT);
    expect(invokeCommandMock).toHaveBeenCalledWith("get_attention_snapshot");
  });

  it("propagates command rejections", async () => {
    invokeCommandMock.mockReset();
    invokeCommandMock.mockRejectedValueOnce(new Error("attention failed"));

    await expect(syncAttentionSnapshot(SAMPLE_INPUT)).rejects.toThrow(
      "attention failed",
    );

    invokeCommandMock.mockRejectedValueOnce(new Error("snapshot unavailable"));
    await expect(getAttentionSnapshot()).rejects.toThrow(
      "snapshot unavailable",
    );
  });
});
