import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { getIssueSyncStatus, syncProjectIssues } from "./issue-mirror-commands";
import type { AutoSyncResult } from "./use-issue-auto-sync";
import { useIssueSyncChrome } from "./use-issue-sync-chrome";

const getSettingsMock = vi.hoisted(() => vi.fn());
const autoSyncRef = vi.hoisted(() => ({
  current: null as null | {
    isActive: boolean;
    intervalSeconds: number;
    runSync: () => Promise<AutoSyncResult>;
  },
}));
const noteManualResultMock = vi.hoisted(() => vi.fn());

vi.mock("../../shared/tauri-event/use-tauri-event", () => ({
  subscribeTauriEvent: vi.fn(() => vi.fn()),
}));

vi.mock("../../shared/window/use-window-focus", () => ({
  useWindowFocus: vi.fn(() => true),
}));

vi.mock("../settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings: getSettingsMock,
  updateProjectIssueSourceSettings: vi.fn(),
}));

vi.mock("./issue-mirror-commands", () => ({
  ISSUE_SYNC_CHANGED_EVENT: "issue-sync-changed",
  getIssueSyncStatus: vi.fn(),
  syncProjectIssues: vi.fn(),
}));

vi.mock("./use-issue-auto-sync", () => ({
  usePageVisible: vi.fn(() => true),
  useIssueAutoSync: vi.fn((options) => {
    autoSyncRef.current = options;
    return { noteManualResult: noteManualResultMock };
  }),
}));

const getStatusMock = vi.mocked(getIssueSyncStatus);
const syncMock = vi.mocked(syncProjectIssues);

function ChromeHarness({ projectId }: { projectId: number }) {
  const { toolbar } = useIssueSyncChrome(projectId, vi.fn(), vi.fn());
  return <>{toolbar}</>;
}

describe("useIssueSyncChrome fullSync policy", () => {
  beforeEach(() => {
    autoSyncRef.current = null;
    noteManualResultMock.mockReset();
    getSettingsMock.mockReset().mockResolvedValue({
      projectId: 2,
      issueSourceMode: "mixed",
      issueSyncScope: "all_open",
      issueSyncLabel: null,
      issueSyncEnabled: true,
      issueSyncIntervalSeconds: 90,
      issueWritebackCloseOnComplete: true,
      issueWritebackCloseOnPrMerge: true,
      issueWritebackComment: true,
      issueCreateSource: "local",
      issueDisplayMode: "board",
      issueProgressMode: "card_plus_milestones",
      localIssueCount: 0,
      remoteIssueCount: 0,
      connection: {
        provider: "gitlab",
        hostUrl: "https://gitlab.example.com",
        repoPath: "chaos/itsm/itsm-risk",
        login: null,
        cliInstalled: true,
        cliAuthenticated: false,
        authStatus: "unknown",
        checkedAt: 1,
      },
    });
    getStatusMock.mockReset().mockResolvedValue({
      lastSyncedAt: Date.now(),
      syncError: null,
    });
    syncMock.mockReset().mockResolvedValue({ outcome: "synced" });
  });

  it("keeps auto sync incremental while manual toolbar refresh requests fullSync", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider fixedLocale="zh">
        <ChromeHarness projectId={2} />
      </I18nProvider>,
    );

    const refreshButton = await screen.findByRole("button", { name: "刷新" });
    expect(autoSyncRef.current?.isActive).toBe(true);

    let autoOutcome: AutoSyncResult | undefined;
    await act(async () => {
      autoOutcome = await autoSyncRef.current?.runSync();
    });
    expect(autoOutcome).toBe("synced");
    expect(syncMock).toHaveBeenCalledTimes(1);
    expect(syncMock).toHaveBeenNthCalledWith(1, 2);

    await user.click(refreshButton);
    expect(await screen.findByText("已同步 刚刚")).toBeInTheDocument();
    expect(syncMock).toHaveBeenCalledTimes(2);
    expect(syncMock).toHaveBeenNthCalledWith(2, 2, { fullSync: true });
    expect(noteManualResultMock).toHaveBeenCalledWith("synced");
  });
});
