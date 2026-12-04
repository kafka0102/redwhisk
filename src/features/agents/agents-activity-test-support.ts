import { act, screen, within } from "@testing-library/react";

import { makeAgentSession } from "../../test/agent-session-fixture";
import type { AgentSessionListItem } from "./agent-session-commands";
import type { WorkspaceFileTreeNode } from "./session-workspace/session-workspace-commands";

export function agentsActivityRunningSession(
  sessionId: number,
  issueTitle = "Existing issue",
): AgentSessionListItem {
  return makeAgentSession({
    sessionId,
    number: sessionId - 280,
    issueId: sessionId - 281,
    issueNumber: sessionId - 281,
    issueTitle,
    issueStatus: null,
    agentProfileId: 1,
    agentProfileName: "Test Profile",
    isTurnRunning: true,
    originBranch: null,
    workspaceBranch: null,
    lastActiveAt: 1_780_637_000_000 + sessionId,
    startedAt: 1_780_637_000_000,
    startupModel: null,
  });
}

export function agentsActivityReviewSession(
  overrides: Partial<AgentSessionListItem> = {},
): AgentSessionListItem {
  return makeAgentSession({
    sessionId: 502,
    number: 502,
    issueId: 22,
    issueNumber: 22,
    issueTitle: "Review issue",
    issueStatus: "review",
    agentProfileId: 1,
    agentProfileName: "Test Profile",
    originBranch: null,
    workspaceBranch: null,
    lastActiveAt: 1_780_637_000_000,
    startedAt: 1_780_637_000_000,
    startupModel: null,
    ...overrides,
  });
}

export function agentsActivityCompletedSession(
  overrides: Partial<AgentSessionListItem> = {},
): AgentSessionListItem {
  return {
    ...agentsActivityRunningSession(301, "Existing issue"),
    issueStatus: "completed",
    status: "closed",
    isTurnRunning: false,
    closedAt: 1_780_639_000_000,
    providerSessionId: "codex-thread-99",
    originalSessionUnavailableReason: null,
    ...overrides,
  };
}

export function defaultAgentsActivityIssues() {
  return [
    {
      id: 20,
      number: 20,
      projectId: 1,
      title: "Existing issue",
      description: "Existing description",
      attachments: [],
      labels: [],
      status: "running" as const,
      linkedSessionId: 301,
      linkedSessionStatus: "running" as const,
      linkedSessionAttention: "none" as const,
      linkedSessionLogPath: null,
      linkedSessionLatestOutput: null,
      linkedSessionAgentProfileId: null,
      linkedSessionDisplayMode: null,
      linkedSessionProviderSessionId: null,
      linkedSessionAgentType: null,
      createdAt: 1_780_637_000_000,
      updatedAt: 1_780_637_000_000,
      statusChangedAt: 1_780_637_000_000,
    },
    {
      id: 21,
      number: 21,
      projectId: 1,
      title: "Running issue",
      description: "Running description",
      attachments: [],
      labels: [],
      status: "running" as const,
      linkedSessionId: 302,
      linkedSessionStatus: "running" as const,
      linkedSessionAttention: "none" as const,
      linkedSessionLogPath: null,
      linkedSessionLatestOutput: null,
      linkedSessionAgentProfileId: null,
      linkedSessionDisplayMode: null,
      linkedSessionProviderSessionId: null,
      linkedSessionAgentType: null,
      createdAt: 1_780_638_000_000,
      updatedAt: 1_780_638_000_000,
      statusChangedAt: 1_780_638_000_000,
    },
  ];
}

export function fileNode(path: string): WorkspaceFileTreeNode {
  const segments = path.split("/");
  const name = segments[segments.length - 1] ?? path;
  return {
    id: path,
    name,
    path,
    kind: "file",
    isIgnored: false,
  };
}

export async function findSessionList() {
  return screen.findByRole("list", { name: "Agent sessions" });
}

export function getSessionRowByIssue(
  sessionList: HTMLElement,
  issueId: number,
  issueTitle: string,
) {
  const row = within(sessionList)
    .getAllByRole("button")
    .find(
      (button) =>
        within(button).queryByText(issueTitle) !== null &&
        within(button).queryByText(`#${issueId}`) !== null,
    );

  if (!row) {
    throw new Error(`Unable to find session row for #${issueId} ${issueTitle}`);
  }

  return row;
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });

  return { promise, reject, resolve };
}

export async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
  });
}
