import type { AgentSessionListItem } from "../../features/agents/agent-session-commands";
import type { ChangeRequestListResponse } from "../../features/issues/change-request-commands";
import type { ProjectListItem } from "../../features/project/project-commands";
import type { ProjectIssueSourceSettings } from "../../features/settings/issue-source-commands";
import type {
  AgentProfileListResponse,
  AgentProfileRecord,
  ProjectLabelListResponse,
  ProjectLabelRecord,
  SavedAgentSkillListResponse,
  SavedAgentSkillRecord,
} from "../../features/settings/settings-commands";
import type { EnsureProjectTerminalsResult } from "../../features/terminals/project-terminal-commands";
import { makeAgentSession } from "../../test/agent-session-fixture";

export function makeSingleWindowProjectItem(
  id: number,
  name: string,
): ProjectListItem {
  return {
    id,
    name,
    repoPath: `/tmp/${name}`,
    worktreeLocation: "repo_sibling",
    worktreeSetupCommand: "",
    completionAction: "merge_to_base",
    prTarget: "issue_base",
    prDraft: false,
    confirmCompletionAction: true,
    createdAt: 1_700_000_000_000,
    lastOpenedAt: 1_700_000_000_000,
    hiddenInAll: false,
    pinnedAt: null,
    lastIssueActivityAt: null,
    defaultWorkflowId: null,
    pathStatus: "available",
  };
}

export function makeStandaloneSession(
  overrides: Partial<AgentSessionListItem>,
): AgentSessionListItem {
  return makeAgentSession({
    issueId: null,
    issueNumber: null,
    issueTitle: null,
    issueStatus: null,
    issueSource: null,
    issueExternalProvider: null,
    status: "running",
    ...overrides,
  });
}

export const DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS: ProjectIssueSourceSettings =
  {
    projectId: 1,
    issueSourceMode: "remote",
    issueDisplayMode: "board",
    issueSyncScope: "all_open",
    issueSyncLabel: null,
    issueSyncEnabled: false,
    issueSyncIntervalSeconds: 90,
    issueWritebackCloseOnComplete: false,
    issueWritebackCloseOnPrMerge: false,
    issueWritebackComment: false,
    issueCreateSource: "local",
    issueProgressMode: "card_plus_milestones",
    localIssueCount: 0,
    remoteIssueCount: 0,
    connection: {
      provider: "github",
      hostUrl: null,
      repoPath: null,
      login: null,
      cliInstalled: true,
      cliAuthenticated: true,
      authStatus: "ready",
      checkedAt: 1,
    },
  };

export function makeSingleWindowAgentProfile(
  overrides: Partial<AgentProfileRecord> = {},
): AgentProfileRecord {
  return {
    id: 1,
    name: "Codex",
    agentType: "codex",
    command: "codex",
    scope: "global",
    projectId: null,
    mode: "default",
    dangerous: false,
    defaultSkill: "",
    promptTemplate: "",
    del: 0,
    displayMode: "json",
    enabled: true,
    displayOrder: 0,
    ...overrides,
  };
}

export function makeEmptyAgentProfileListResponse(
  profiles: AgentProfileRecord[] = [],
): AgentProfileListResponse {
  return { profiles };
}

export function makeEmptyProjectLabelListResponse(
  labels: ProjectLabelRecord[] = [],
): ProjectLabelListResponse {
  return { labels };
}

export function makeEmptySavedAgentSkillListResponse(
  skills: SavedAgentSkillRecord[] = [],
): SavedAgentSkillListResponse {
  return { skills };
}

export function makeEmptyEnsureProjectTerminalsResult(
  overrides: Partial<EnsureProjectTerminalsResult> = {},
): EnsureProjectTerminalsResult {
  return {
    terminals: [],
    shellFailures: [],
    ...overrides,
  };
}

export function makeEmptyChangeRequestListResponse(
  overrides: Partial<ChangeRequestListResponse> = {},
): ChangeRequestListResponse {
  return {
    rows: [],
    tabCount: 0,
    counts: { open: 0, closed: 0 },
    pullRequestRefs: [],
    lastSyncedAt: null,
    syncError: null,
    ...overrides,
  };
}
