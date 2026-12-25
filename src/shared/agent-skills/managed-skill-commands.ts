import type { AgentType } from "../agents/agent-type";
import { invokeCommand } from "../commands/command-client";
import type { AgentSkillScope } from "./agent-skill-commands";

export interface SavedAgentSkillPath {
  agentType: AgentType;
  path: string;
}

export type SkillSourceKind = "managed" | "local";

export interface SavedAgentSkillRecord {
  id: number;
  name: string;
  scope: AgentSkillScope;
  projectId: number | null;
  skillPaths: SavedAgentSkillPath[];
  sourceKind: SkillSourceKind;
  sourceOrigin: string;
  sourceUrl: string | null;
  managedPath: string | null;
  contentSha256: string | null;
  summary: string;
  refCount?: number | null;
}

export type SkillInstallConflictPolicy = "overwrite" | "rename" | "skip";

export type InstallSkillOutcome =
  | "installed"
  | "overwritten"
  | "renamed"
  | "skipped";

export interface InstallSkillFromGitInput {
  sourceUrl: string;
  conflictPolicy?: SkillInstallConflictPolicy | null;
}

export interface InstallSkillFromZipInput {
  zipPath: string;
  conflictPolicy?: SkillInstallConflictPolicy | null;
}

export interface InstallSkillResult {
  outcome: InstallSkillOutcome;
  skill: SavedAgentSkillRecord | null;
  message: string | null;
}

export interface UpdateManagedSkillInput {
  id: number;
}

export interface UpdateManagedSkillResult {
  updated: boolean;
  previousSha256: string | null;
  currentSha256: string | null;
  skill: SavedAgentSkillRecord;
}

export interface ReadSavedAgentSkillContentInput {
  id: number;
}

export interface SavedAgentSkillContentResponse {
  skillId: number;
  content: string;
  editable: boolean;
  resolvedPath: string | null;
  contentSha256: string | null;
}

export interface UpdateManagedSkillContentInput {
  id: number;
  content: string;
}

export interface UpdateManagedSkillContentResult {
  skill: SavedAgentSkillRecord;
  content: string;
}

export interface GetSavedAgentSkillDeleteImpactInput {
  id: number;
}

export interface SavedAgentSkillTeamMemberRef {
  teamId: number;
  teamName: string;
  memberId: number;
  memberName: string;
}

export interface SavedAgentSkillDeleteImpact {
  skillId: number;
  sourceKind: SkillSourceKind;
  location: string | null;
  labelRefs: string[];
  teamMemberRefs: SavedAgentSkillTeamMemberRef[];
}

export interface SaveSavedAgentSkillInput {
  id?: number;
  name: string;
  scope: AgentSkillScope;
  projectId?: number | null;
  skillPaths: SavedAgentSkillPath[];
}

export interface DeleteSavedAgentSkillInput {
  id: number;
}

export function saveSavedAgentSkill(
  input: SaveSavedAgentSkillInput,
): Promise<SavedAgentSkillRecord> {
  return invokeCommand<SavedAgentSkillRecord>("save_saved_agent_skill", {
    input,
  });
}

export function deleteSavedAgentSkill(
  input: DeleteSavedAgentSkillInput,
): Promise<void> {
  return invokeCommand<void>("delete_saved_agent_skill", {
    input,
  });
}

export function installSkillFromGit(
  input: InstallSkillFromGitInput,
): Promise<InstallSkillResult> {
  return invokeCommand<InstallSkillResult>("install_skill_from_git", {
    input,
  });
}

export function installSkillFromZip(
  input: InstallSkillFromZipInput,
): Promise<InstallSkillResult> {
  return invokeCommand<InstallSkillResult>("install_skill_from_zip", {
    input,
  });
}

export function updateManagedSkill(
  input: UpdateManagedSkillInput,
): Promise<UpdateManagedSkillResult> {
  return invokeCommand<UpdateManagedSkillResult>("update_managed_skill", {
    input,
  });
}

export function readSavedAgentSkillContent(
  input: ReadSavedAgentSkillContentInput,
): Promise<SavedAgentSkillContentResponse> {
  return invokeCommand<SavedAgentSkillContentResponse>(
    "read_saved_agent_skill_content",
    { input },
  );
}

export function updateManagedSkillContent(
  input: UpdateManagedSkillContentInput,
): Promise<UpdateManagedSkillContentResult> {
  return invokeCommand<UpdateManagedSkillContentResult>(
    "update_managed_skill_content",
    { input },
  );
}

export function getSavedAgentSkillDeleteImpact(
  input: GetSavedAgentSkillDeleteImpactInput,
): Promise<SavedAgentSkillDeleteImpact> {
  return invokeCommand<SavedAgentSkillDeleteImpact>(
    "get_saved_agent_skill_delete_impact",
    { input },
  );
}

export interface ListSavedAgentSkillsInput {
  scope?: AgentSkillScope;
  projectId?: number | null;
}

export interface SavedAgentSkillListResponse {
  skills: SavedAgentSkillRecord[];
}

export function listSavedAgentSkills(
  input: ListSavedAgentSkillsInput,
): Promise<SavedAgentSkillListResponse> {
  return invokeCommand<SavedAgentSkillListResponse>("list_saved_agent_skills", {
    input,
  });
}

export type SkillDeliveryMode =
  | "pointer_cli"
  | "codex_home"
  | "worktree_native_fallback";

export interface ListSessionSkillReceiptsInput {
  sessionId: number;
}

export interface SkillDeliveryReceiptRecord {
  id: number;
  sessionId: number;
  skillId: number | null;
  sourceKind: SkillSourceKind;
  skillName: string;
  deliveryMode: SkillDeliveryMode;
  materializedPath: string | null;
  byteSize: number;
  contentSha256: string;
  verified: boolean;
  createdAt: number;
}

export interface SessionSkillReceiptsResponse {
  receipts: SkillDeliveryReceiptRecord[];
}

export function listSessionSkillReceipts(
  input: ListSessionSkillReceiptsInput,
): Promise<SessionSkillReceiptsResponse> {
  return invokeCommand<SessionSkillReceiptsResponse>(
    "list_session_skill_receipts",
    { input },
  );
}
