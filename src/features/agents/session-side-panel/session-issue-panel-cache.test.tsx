import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.fn();
const eventHandlers = new Map<string, (payload: unknown) => void>();

vi.mock("../../../shared/commands/command-client", () => ({
  invokeCommand: (...args: unknown[]) => invokeCommandMock(...args),
}));

vi.mock("../../../shared/tauri-event/use-tauri-event", () => ({
  subscribeTauriEvent: () => () => undefined,
  useTauriEvent: (name: string, handler: (payload: unknown) => void) => {
    eventHandlers.set(name, handler);
  },
}));

vi.mock("../../../shared/commands/clipboard-commands", () => ({
  writeClipboardText: vi.fn(),
}));

import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import {
  ISSUE_DETAIL_CHANGED_EVENT,
  ISSUE_SYNC_CHANGED_EVENT,
  clearIssueQueryCacheForTest,
} from "../../../shared/issues/issue-query-commands";
import type { IssueRecord } from "../../../shared/issues/issue-record-types";
import { SessionIssueDrawer } from "./session-issue-drawer";
import { SessionIssuePanel } from "./session-issue-panel";
import {
  clearSessionSkillReceiptsCacheForProject,
  clearSessionSkillReceiptsCacheForTest,
} from "./session-skill-receipts-cache";

function makeIssue(overrides: Partial<IssueRecord> = {}): IssueRecord {
  return {
    id: 8,
    number: 8,
    projectId: 1,
    title: "Issue V1",
    description: "Body V1",
    attachments: [],
    labels: [],
    status: "running",
    linkedSessionId: 44,
    linkedSessionStatus: "running",
    linkedSessionAttention: "none",
    linkedSessionLogPath: null,
    linkedSessionLatestOutput: null,
    linkedSessionAgentProfileId: null,
    linkedSessionDisplayMode: null,
    linkedSessionProviderSessionId: null,
    linkedSessionAgentType: null,
    createdAt: 1,
    updatedAt: 1,
    statusChangedAt: 1,
    parentIssueId: null,
    stage: 0,
    ...overrides,
  };
}

describe("SessionIssuePanel & SessionIssueDrawer get_issue 缓存与事件失效", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    eventHandlers.clear();
    clearIssueQueryCacheForTest();
    clearSessionSkillReceiptsCacheForTest();
  });

  it("shares get_issue cache between SessionIssuePanel and SessionIssueDrawer and refreshes on matching events", async () => {
    invokeCommandMock.mockImplementation(
      async (
        command: string,
        args?: { input?: { projectId: number; issueId: number } },
      ) => {
        if (command === "list_session_skill_receipts") {
          return { receipts: [] };
        }
        if (command === "get_issue" && args?.input) {
          const callIndex = invokeCommandMock.mock.calls.filter(
            ([name]) => name === "get_issue",
          ).length;
          return makeIssue({
            projectId: args.input.projectId,
            id: args.input.issueId,
            title: `Issue V${callIndex}`,
            description: `Body V${callIndex}`,
          });
        }
        if (command === "set_app_theme") {
          return undefined;
        }
        throw new Error(`Unexpected command: ${command}`);
      },
    );

    const panel = render(
      <I18nProvider fixedLocale="zh">
        <SessionIssuePanel
          issueId={8}
          issueTitle="Fallback"
          projectId={1}
          session={null}
          onOpenIssue={() => undefined}
        />
      </I18nProvider>,
    );

    expect(await screen.findByText("Issue V1")).toBeInTheDocument();
    expect(
      invokeCommandMock.mock.calls.filter(([name]) => name === "get_issue"),
    ).toEqual([["get_issue", { input: { projectId: 1, issueId: 8 } }]]);

    // Mounting SessionIssueDrawer hits the same (projectId, issueId) cache without extra IPC.
    const drawer = render(
      <I18nProvider fixedLocale="zh">
        <SessionIssueDrawer
          issueId={8}
          issueTitle="Fallback"
          projectId={1}
          onClose={() => undefined}
        />
      </I18nProvider>,
    );
    expect(await screen.findByText("Body V1")).toBeInTheDocument();
    expect(
      invokeCommandMock.mock.calls.filter(([name]) => name === "get_issue"),
    ).toHaveLength(1);
    drawer.unmount();

    // Non-matching project sync event and non-matching issue detail event do not invalidate.
    act(() => {
      eventHandlers.get(ISSUE_SYNC_CHANGED_EVENT)?.({
        projectId: 2,
        outcome: "synced",
      });
      eventHandlers.get(ISSUE_DETAIL_CHANGED_EVENT)?.({ issueId: 99 });
    });
    await waitFor(() => {
      expect(screen.getByText("Issue V1")).toBeInTheDocument();
    });
    expect(
      invokeCommandMock.mock.calls.filter(([name]) => name === "get_issue"),
    ).toHaveLength(1);

    // Matching issue-sync-changed invalidates and reloads V2.
    act(() => {
      eventHandlers.get(ISSUE_SYNC_CHANGED_EVENT)?.({
        projectId: 1,
        outcome: "synced",
      });
    });
    expect(await screen.findByText("Issue V2")).toBeInTheDocument();

    // Matching issue-detail-changed invalidates and reloads V3.
    act(() => {
      eventHandlers.get(ISSUE_DETAIL_CHANGED_EVENT)?.({ issueId: 8 });
    });
    expect(await screen.findByText("Issue V3")).toBeInTheDocument();
    expect(
      invokeCommandMock.mock.calls.filter(([name]) => name === "get_issue"),
    ).toHaveLength(3);

    panel.unmount();
  });

  it("ignores issue-sync-changed reload when issueId is null and handles drawer errors cleanly", async () => {
    invokeCommandMock.mockImplementation(async (command: string) => {
      if (command === "set_app_theme") {
        return undefined;
      }
      if (command === "get_issue") {
        throw {
          code: "ISSUE_NOT_FOUND",
          message: "Issue not found.",
          reason: "issueNotFound",
        };
      }
      return { receipts: [] };
    });

    const panel = render(
      <I18nProvider fixedLocale="zh">
        <SessionIssuePanel
          issueId={null}
          issueTitle={null}
          projectId={1}
          session={null}
          onOpenIssue={() => undefined}
        />
      </I18nProvider>,
    );
    act(() => {
      eventHandlers.get(ISSUE_SYNC_CHANGED_EVENT)?.({
        projectId: 1,
        outcome: "synced",
      });
      eventHandlers.get(ISSUE_DETAIL_CHANGED_EVENT)?.({ issueId: 8 });
    });
    expect(
      invokeCommandMock.mock.calls.filter(([name]) => name === "get_issue"),
    ).toHaveLength(0);
    panel.unmount();

    render(
      <I18nProvider fixedLocale="zh">
        <SessionIssueDrawer
          issueId={8}
          issueTitle="Fallback"
          projectId={1}
          onClose={() => undefined}
        />
      </I18nProvider>,
    );
    expect(await screen.findByText("Issue 不存在。")).toBeInTheDocument();
  });

  it("forwards projectId from SessionIssuePanel to SessionSkillReceiptsSection so project clear invalidates receipts", async () => {
    const session = makeAgentSession({
      sessionId: 77,
      projectId: 7,
      issueId: null,
      issueTitle: null,
      issueStatus: null,
      status: "running",
    });
    let receiptCall = 0;
    invokeCommandMock.mockImplementation(async (command: string) => {
      if (command === "set_app_theme") {
        return undefined;
      }
      if (command === "list_session_skill_receipts") {
        receiptCall += 1;
        return {
          receipts: [
            {
              id: receiptCall,
              sessionId: 77,
              skillId: 1,
              sourceKind: "managed",
              skillName: `receipt-v${receiptCall}`,
              deliveryMode: "pointer_cli",
              materializedPath: ".codex/skills/test",
              byteSize: 64,
              contentSha256: "abc",
              verified: true,
              createdAt: 1_700_000_000,
            },
          ],
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    const first = render(
      <I18nProvider fixedLocale="zh">
        <SessionIssuePanel
          issueId={null}
          issueTitle={null}
          projectId={7}
          session={session}
          onOpenIssue={() => undefined}
        />
      </I18nProvider>,
    );
    expect(await screen.findByText("receipt-v1")).toBeInTheDocument();
    expect(receiptCall).toBe(1);
    first.unmount();

    clearSessionSkillReceiptsCacheForProject(8);
    const second = render(
      <I18nProvider fixedLocale="zh">
        <SessionIssuePanel
          issueId={null}
          issueTitle={null}
          projectId={7}
          session={session}
          onOpenIssue={() => undefined}
        />
      </I18nProvider>,
    );
    expect(await screen.findByText("receipt-v1")).toBeInTheDocument();
    expect(receiptCall).toBe(1);
    second.unmount();

    clearSessionSkillReceiptsCacheForProject(7);
    render(
      <I18nProvider fixedLocale="zh">
        <SessionIssuePanel
          issueId={null}
          issueTitle={null}
          projectId={7}
          session={session}
          onOpenIssue={() => undefined}
        />
      </I18nProvider>,
    );
    expect(await screen.findByText("receipt-v2")).toBeInTheDocument();
    expect(receiptCall).toBe(2);
  });
});
