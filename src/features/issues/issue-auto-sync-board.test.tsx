import { act, fireEvent, render, screen } from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { getProjectIssueSourceSettings } from "../settings/issue-source-commands";
import { IssuesActivity } from "./issues-activity";
import { resetIssuePageStateCacheForTests } from "./issues-activity-cache";
import { listIssues, type IssueRecord } from "./issue-commands";
import { getIssueSyncStatus, syncProjectIssues } from "./issue-mirror-commands";

const focusListeners = vi.hoisted(() => new Set<(focused: boolean) => void>());

vi.mock("../../shared/window/use-window-focus", async () => {
  const React = await import("react");
  return {
    useWindowFocus: () => {
      const [focused, setFocused] = React.useState(true);
      React.useEffect(() => {
        const listener = (next: boolean) => {
          setFocused(next);
        };
        focusListeners.add(listener);
        return () => {
          focusListeners.delete(listener);
        };
      }, []);
      return focused;
    },
  };
});

vi.mock("./issue-form/issue-description-editor", () => ({
  IssueDescriptionEditor: ({
    ariaLabel,
    onChange,
    placeholder,
    value,
  }: {
    ariaLabel: string;
    onChange: (value: string) => void;
    placeholder: string;
    value: string;
  }) => (
    <textarea
      aria-label={ariaLabel}
      placeholder={placeholder}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));

vi.mock("./issue-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./issue-commands")>();
  return { ...actual, listIssues: vi.fn() };
});

vi.mock("./issue-mirror-commands", () => ({
  ISSUE_SYNC_CHANGED_EVENT: "issue-sync-changed",
  getIssueSyncStatus: vi.fn(),
  syncProjectIssues: vi.fn(),
}));

vi.mock("../settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings: vi.fn(),
  updateProjectIssueSourceSettings: vi.fn(),
}));

vi.mock("../settings/settings-commands", () => ({
  listProjectLabels: vi.fn(async () => ({ labels: [] })),
  listSavedAgentSkills: vi.fn(async () => ({ skills: [] })),
}));

vi.mock("../agents/agent-session-commands", () => ({
  listAgentProfiles: vi.fn(async () => ({ profiles: [] })),
  listAgentSessions: vi.fn(async () => ({ sessions: [] })),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => vi.fn()),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => `asset://${path}`,
}));

const listIssuesMock = vi.mocked(listIssues);
const syncProjectIssuesMock = vi.mocked(syncProjectIssues);
const getIssueSyncStatusMock = vi.mocked(getIssueSyncStatus);
const getProjectIssueSourceSettingsMock = vi.mocked(
  getProjectIssueSourceSettings,
);

function boardIssue(id: number): IssueRecord & { source: "local" } {
  return {
    id,
    number: id,
    projectId: 1,
    title: "Local issue",
    description: "",
    attachments: [],
    labels: [],
    status: "backlog",
    linkedSessionId: null,
    linkedSessionStatus: null,
    linkedSessionAttention: null,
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
    source: "local",
  };
}

function setWindowFocused(focused: boolean): void {
  for (const listener of focusListeners) {
    listener(focused);
  }
}

function setPageVisibility(value: "hidden" | "visible"): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => value,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("issue auto sync gate", () => {
  beforeAll(async () => {
    await Promise.all([
      import("./issue-detail/issue-editable-page"),
      import("./issue-detail/issue-read-only-page"),
    ]);
  });

  beforeEach(() => {
    focusListeners.clear();
    resetIssuePageStateCacheForTests();
    setPageVisibility("visible");
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
    });
    listIssuesMock.mockReset();
    syncProjectIssuesMock.mockReset();
    getIssueSyncStatusMock.mockReset();
    getProjectIssueSourceSettingsMock.mockReset();
    listIssuesMock.mockResolvedValue({
      issues: [boardIssue(12)],
      statusTotals: {
        planning: 0,
        backlog: 1,
        running: 0,
        review: 0,
        blocked: 0,
        completed: 0,
        cancelled: 0,
      },
    });
    getIssueSyncStatusMock.mockResolvedValue({
      lastSyncedAt: null,
      syncError: null,
    });
    getProjectIssueSourceSettingsMock.mockResolvedValue({
      projectId: 1,
      issueSourceMode: "mixed",
      issueDisplayMode: "board",
      issueSyncScope: "all_open",
      issueSyncLabel: null,
      issueSyncEnabled: true,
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
        hostUrl: "https://github.com",
        repoPath: "acme/redwhisk",
        login: "octocat",
        cliInstalled: true,
        cliAuthenticated: true,
        authStatus: "ready",
        checkedAt: 1,
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("syncs immediately, then every 90 seconds, and pauses while hidden or blurred", async () => {
    syncProjectIssuesMock.mockResolvedValue({ outcome: "synced" });
    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );
    await flush();
    await flush();
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(89_000);
    });
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    await flush();
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(2);

    act(() => {
      setPageVisibility("hidden");
    });
    await flush();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(90_000);
    });
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(2);
    act(() => {
      setPageVisibility("visible");
    });
    await flush();
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(3);

    act(() => {
      setWindowFocused(false);
    });
    await flush();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(90_000);
    });
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(3);
    act(() => {
      setWindowFocused(true);
    });
    await flush();
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(4);
  });

  it("backs off after automatic failures and lets a manual refresh run immediately", async () => {
    syncProjectIssuesMock.mockResolvedValue({ outcome: "cache_failed" });
    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );
    await flush();
    await flush();
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    await flush();
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(170_000);
    });
    await flush();
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(360_000);
    });
    await flush();
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(4);
    syncProjectIssuesMock.mockResolvedValue({ outcome: "synced" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(720_000);
    });
    await flush();
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(5);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(89_000);
    });
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(5);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    await flush();
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(6);
  });

  it("does not increase the delay past 900 seconds", async () => {
    syncProjectIssuesMock.mockResolvedValue({ outcome: "credential_expired" });
    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );
    await flush();
    await flush();
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180_000);
    });
    await flush();
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(360_000);
    });
    await flush();
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(720_000);
    });
    await flush();
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(4);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(899_000);
    });
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(4);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    await flush();
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(5);
  });

  it("does not start auto sync for local mode", async () => {
    getProjectIssueSourceSettingsMock.mockResolvedValue({
      projectId: 1,
      issueSourceMode: "local",
      issueDisplayMode: "board",
      issueSyncScope: "all_open",
      issueSyncLabel: null,
      issueSyncEnabled: true,
      issueSyncIntervalSeconds: 90,
      issueWritebackCloseOnComplete: false,
      issueWritebackCloseOnPrMerge: false,
      issueWritebackComment: false,
      issueCreateSource: "local",
      issueProgressMode: "card_plus_milestones",
      localIssueCount: 0,
      remoteIssueCount: 0,
      connection: {
        provider: "gitlab",
        hostUrl: "https://gitlab.example.com/",
        repoPath: "acme/redwhisk",
        login: "octocat",
        cliInstalled: true,
        cliAuthenticated: true,
        authStatus: "ready",
        checkedAt: 1,
      },
    });
    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );
    await flush();
    await flush();
    expect(syncProjectIssuesMock).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(90_000);
    });
    expect(syncProjectIssuesMock).not.toHaveBeenCalled();
  });

  it("starts the existing auto sync timer for remote mode", async () => {
    getProjectIssueSourceSettingsMock.mockResolvedValue({
      projectId: 1,
      issueSourceMode: "remote",
      issueDisplayMode: "board",
      issueSyncScope: "all_open",
      issueSyncLabel: null,
      issueSyncEnabled: true,
      issueSyncIntervalSeconds: 90,
      issueWritebackCloseOnComplete: false,
      issueWritebackCloseOnPrMerge: false,
      issueWritebackComment: false,
      issueCreateSource: "local",
      issueProgressMode: "card_plus_milestones",
      localIssueCount: 0,
      remoteIssueCount: 0,
      connection: {
        provider: "gitlab",
        hostUrl: "https://gitlab.example.com/",
        repoPath: "acme/redwhisk",
        login: "octocat",
        cliInstalled: true,
        cliAuthenticated: true,
        authStatus: "ready",
        checkedAt: 1,
      },
    });
    syncProjectIssuesMock.mockResolvedValue({ outcome: "synced" });
    render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );
    await flush();
    await flush();
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(89_000);
    });
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    await flush();
    expect(syncProjectIssuesMock).toHaveBeenCalledTimes(2);
  });

  it("编辑不在首屏分页的 Issue 时窗口失焦后聚焦触发自动同步仍保留编辑页与未保存改动", async () => {
    const firstPage = Array.from({ length: 20 }, (_, index) => ({
      ...boardIssue(index + 1),
      title: `首屏待办 ${index + 1}`,
      statusChangedAt: 1000 - index,
      createdAt: 1000 - index,
    }));
    const secondPageIssue: IssueRecord & { source: "local" } = {
      ...boardIssue(55),
      title: "第二页编辑目标",
      description: "原始描述",
      statusChangedAt: 10,
      createdAt: 10,
    };

    listIssuesMock.mockImplementation(async (input) => {
      const offset = (input as { offset?: number }).offset ?? 0;
      if (offset === 20) {
        return {
          issues: [secondPageIssue],
          statusTotals: {
            planning: 0,
            backlog: 21,
            running: 0,
            review: 0,
            blocked: 0,
            completed: 0,
            cancelled: 0,
          },
        };
      }
      return {
        issues: firstPage,
        statusTotals: {
          planning: 0,
          backlog: 21,
          running: 0,
          review: 0,
          blocked: 0,
          completed: 0,
          cancelled: 0,
        },
      };
    });
    syncProjectIssuesMock.mockResolvedValue({ outcome: "synced" });

    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <IssuesActivity projectId={1} />
      </I18nProvider>,
    );
    await flush();
    await flush();

    // 滚动待办甬道加载第二页的 #55
    const backlogCards = container.querySelector(
      ".issue-lane--backlog .issue-lane__cards",
    ) as HTMLElement;
    Object.defineProperty(backlogCards, "scrollHeight", {
      value: 400,
      configurable: true,
    });
    Object.defineProperty(backlogCards, "clientHeight", {
      value: 400,
      configurable: true,
    });
    fireEvent.scroll(backlogCards);
    await flush();
    await flush();

    fireEvent.click(screen.getByRole("button", { name: "第二页编辑目标" }));
    await flush();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    await flush();
    await flush();

    const titleInput = container.querySelector(
      'input[name="title"]',
    ) as HTMLInputElement;
    const descInput = screen.getByLabelText("描述") as HTMLTextAreaElement;
    expect(titleInput).toHaveValue("第二页编辑目标");
    expect(descInput).toHaveValue("原始描述");

    fireEvent.change(titleInput, { target: { value: "未保存分页标题" } });
    fireEvent.change(descInput, { target: { value: "未保存分页正文" } });
    await flush();

    const listCallsBeforeBlur = listIssuesMock.mock.calls.length;
    const syncCallsBeforeBlur = syncProjectIssuesMock.mock.calls.length;

    act(() => {
      setWindowFocused(false);
    });
    await flush();

    act(() => {
      setWindowFocused(true);
    });
    await flush();
    await flush();

    expect(syncProjectIssuesMock.mock.calls.length).toBeGreaterThan(
      syncCallsBeforeBlur,
    );
    expect(listIssuesMock.mock.calls.length).toBeGreaterThan(
      listCallsBeforeBlur,
    );

    expect(container.querySelector('input[name="title"]')).toHaveValue(
      "未保存分页标题",
    );
    expect(screen.getByLabelText("描述")).toHaveValue("未保存分页正文");
  });
});
