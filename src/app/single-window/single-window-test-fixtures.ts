import type { AgentSessionListItem } from "../../features/agents/agent-session-commands";
import type { ProjectListItem } from "../../features/project/project-commands";
import type { ProjectIssueSourceSettings } from "../../features/settings/issue-source-commands";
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
    pathStatus: "available",
    hasOpenWindow: false,
  };
}

export function makeStandaloneSession(
  overrides: Partial<AgentSessionListItem>,
): AgentSessionListItem {
  return makeAgentSession({
    issueId: null,
    issueTitle: null,
    issueStatus: null,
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
