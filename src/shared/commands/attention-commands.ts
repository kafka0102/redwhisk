import { invokeCommand } from "./command-client";

export type AttentionScopeKind = "all" | "project";

export type AttentionItemKind =
  | "permission_requested"
  | "workflow_waiting_approval"
  | "workflow_failed"
  | "turn_completed"
  | "attention_requested"
  | "review_idle"
  | "workflow_completed";

export type AttentionUrgency = "urgent" | "normal";

export interface AttentionItem {
  sessionId: number;
  projectId: number;
  projectName: string;
  title: string;
  kind: AttentionItemKind;
  urgency: AttentionUrgency;
  summary: string;
  updatedAt: number;
  isSyntheticWorkflow: boolean;
}

export interface SyncAttentionSnapshotInput {
  scopeKind: AttentionScopeKind;
  scopeProjectId: number | null;
  badgeCount: number;
  items: AttentionItem[];
  globalBadgeCount: number;
  globalItems: AttentionItem[];
}

export interface AttentionSnapshot extends SyncAttentionSnapshotInput {
  revision: number;
}

export const ATTENTION_SNAPSHOT_UPDATED_EVENT = "attention-snapshot-updated";

export function syncAttentionSnapshot(
  input: SyncAttentionSnapshotInput,
): Promise<AttentionSnapshot> {
  return invokeCommand<AttentionSnapshot>("sync_attention_snapshot", {
    input,
  });
}

export function getAttentionSnapshot(): Promise<AttentionSnapshot> {
  return invokeCommand<AttentionSnapshot>("get_attention_snapshot");
}
