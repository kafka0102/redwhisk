import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import {
  clearMulticaPat,
  createMulticaIssueSource,
  deleteProjectIssueSource,
  listProjectIssueSources,
  syncProjectIssueSource,
  testMulticaConnection,
  updateMulticaIssueSource,
  type ProjectIssueSourceRecord,
} from "./issue-source-multi-commands";
import { SettingsIssueSourcesListCard } from "./settings-issue-sources-list-card";

vi.mock("./issue-source-multi-commands", () => ({
  listProjectIssueSources: vi.fn(),
  createMulticaIssueSource: vi.fn(),
  updateMulticaIssueSource: vi.fn(),
  deleteProjectIssueSource: vi.fn(),
  testMulticaConnection: vi.fn(),
  clearMulticaPat: vi.fn(),
  syncProjectIssueSource: vi.fn(),
}));

const listSourcesMock = vi.mocked(listProjectIssueSources);
const deleteSourceMock = vi.mocked(deleteProjectIssueSource);
const syncSourceMock = vi.mocked(syncProjectIssueSource);
const updateMulticaMock = vi.mocked(updateMulticaIssueSource);

function makeSource(
  overrides: Partial<ProjectIssueSourceRecord> = {},
): ProjectIssueSourceRecord {
  return {
    id: 1,
    projectId: 7,
    trackerKind: "multica",
    trackerInstance: "multica.acme.dev",
    scope: "ws-1/proj-1",
    enabled: true,
    syncScope: "project",
    syncFilterJson: "{}",
    syncIntervalSeconds: 90,
    createDefault: false,
    writebackCloseOnComplete: true,
    writebackCloseOnPrMerge: true,
    writebackComment: true,
    defaultProgressMode: "card_plus_milestones",
    baseUrl: "https://multica.acme.dev",
    workspaceId: "ws-1",
    workspaceName: "Acme Workspace",
    remoteProjectId: "proj-1",
    remoteProjectName: "Core Platform",
    hasPat: true,
    authStatus: "ready",
    accountLogin: "alice@acme.dev",
    syncCursor: "cur-1",
    lastSyncedAt: 1700000000000,
    lastSyncError: null,
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    ...overrides,
  };
}

describe("SettingsIssueSourcesListCard", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows empty state prompt when project has no configured sources", async () => {
    listSourcesMock.mockResolvedValueOnce([]);

    render(
      <I18nProvider fixedLocale="zh">
        <SettingsIssueSourcesListCard projectId={7} />
      </I18nProvider>,
    );

    expect(
      await screen.findByText(/尚未配置任何远端 Issue 来源/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "+ 添加 Multica 来源" }),
    ).toBeInTheDocument();
  });

  it("renders mixed GitHub, GitLab and multiple Multica sources with pat, authStatus and syncError", async () => {
    listSourcesMock.mockResolvedValueOnce([
      makeSource({
        id: 10,
        trackerKind: "github",
        trackerInstance: "github.com",
        scope: "acme/redwhisk",
        baseUrl: "",
        workspaceId: "",
        workspaceName: "",
        remoteProjectId: "",
        remoteProjectName: "",
        hasPat: false,
        authStatus: "ready",
        lastSyncedAt: 1700000000000,
        lastSyncError: null,
      }),
      makeSource({
        id: 11,
        trackerKind: "gitlab",
        trackerInstance: "gitlab.com",
        scope: "acme/mirror",
        baseUrl: "",
        workspaceId: "",
        workspaceName: "",
        remoteProjectId: "",
        remoteProjectName: "",
        hasPat: false,
        authStatus: "expired",
        lastSyncedAt: null,
        lastSyncError: null,
      }),
      makeSource({
        id: 12,
        workspaceName: "Workspace Alpha",
        remoteProjectName: "Project One",
        hasPat: true,
        authStatus: "ready",
        lastSyncError: null,
      }),
      makeSource({
        id: 13,
        scope: "ws-2/proj-2",
        workspaceId: "ws-2",
        workspaceName: "Workspace Beta",
        remoteProjectId: "proj-2",
        remoteProjectName: "Project Two",
        enabled: false,
        hasPat: false,
        authStatus: "unconfigured",
        lastSyncedAt: null,
        lastSyncError: "multicaPatMissing",
      }),
    ]);

    render(
      <I18nProvider fixedLocale="zh">
        <SettingsIssueSourcesListCard projectId={7} />
      </I18nProvider>,
    );

    expect(await screen.findByText("acme/redwhisk")).toBeInTheDocument();
    expect(screen.getByText("acme/mirror")).toBeInTheDocument();
    expect(
      screen.getByText("Workspace Alpha / Project One"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Workspace Beta / Project Two"),
    ).toBeInTheDocument();
    expect(screen.getByText("GH")).toBeInTheDocument();
    expect(screen.getByText("GL")).toBeInTheDocument();
    expect(screen.getAllByText("MUL")).toHaveLength(2);
    expect(screen.getByText("钥匙串 PAT 已配置")).toBeInTheDocument();
    expect(screen.getByText("未配置 PAT")).toBeInTheDocument();
    expect(screen.getByText(/multicaPatMissing/)).toBeInTheDocument();
  });

  it("requires secondary confirmation dialog before calling deleteProjectIssueSource", async () => {
    const user = userEvent.setup();
    const multicaSource = makeSource({
      id: 21,
      workspaceName: "WS Delete",
      remoteProjectName: "Proj Delete",
    });
    listSourcesMock
      .mockResolvedValueOnce([multicaSource])
      .mockResolvedValueOnce([]);
    deleteSourceMock.mockResolvedValueOnce(undefined);

    render(
      <I18nProvider fixedLocale="zh">
        <SettingsIssueSourcesListCard projectId={7} />
      </I18nProvider>,
    );

    expect(
      await screen.findByText("WS Delete / Proj Delete"),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "删除" }));
    expect(deleteSourceMock).not.toHaveBeenCalled();

    const confirmDialog = await screen.findByRole("dialog", {
      name: "确认删除 Issue 来源？",
    });
    await user.click(
      within(confirmDialog).getByRole("button", { name: "取消" }),
    );
    expect(deleteSourceMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "删除" }));
    const confirmDialogAgain = await screen.findByRole("dialog", {
      name: "确认删除 Issue 来源？",
    });
    await user.click(
      within(confirmDialogAgain).getByRole("button", { name: "确认删除" }),
    );

    expect(deleteSourceMock).toHaveBeenCalledWith(7, 21);
    await waitFor(() => {
      expect(
        screen.queryByText("WS Delete / Proj Delete"),
      ).not.toBeInTheDocument();
    });
  });

  it("syncs a single source and toggles enabled state", async () => {
    const user = userEvent.setup();
    const source = makeSource({ id: 31, enabled: true });
    const disabledSource = makeSource({ id: 31, enabled: false });
    listSourcesMock.mockResolvedValue([source]);
    syncSourceMock.mockResolvedValueOnce({
      sourceId: 31,
      trackerKind: "multica",
      outcome: "synced",
      importedCount: 2,
      updatedCount: 1,
      timelinesSynced: 3,
      syncCursor: "cur-2",
      lastSyncedAt: 1700001000000,
      lastSyncError: null,
    });
    updateMulticaMock.mockResolvedValueOnce(disabledSource);

    render(
      <I18nProvider fixedLocale="zh">
        <SettingsIssueSourcesListCard projectId={7} />
      </I18nProvider>,
    );

    await screen.findByText("Acme Workspace / Core Platform");
    await user.click(screen.getByRole("button", { name: "立即同步" }));
    expect(syncSourceMock).toHaveBeenCalledWith(7, 31);

    await user.click(screen.getByRole("button", { name: "停用" }));
    expect(updateMulticaMock).toHaveBeenCalledWith({
      projectId: 7,
      sourceId: 31,
      enabled: false,
    });
  });

  it("opens create and edit Multica dialogs cleanly", async () => {
    const user = userEvent.setup();
    const source = makeSource({ id: 41 });
    listSourcesMock.mockResolvedValue([source]);
    vi.mocked(testMulticaConnection).mockResolvedValue({
      authStatus: "ready",
      accountLogin: "alice",
      viewerName: "Alice",
      workspaces: [],
    });
    vi.mocked(createMulticaIssueSource).mockResolvedValue(source);
    vi.mocked(clearMulticaPat).mockResolvedValue(
      makeSource({ id: 41, hasPat: false, authStatus: "unconfigured" }),
    );

    render(
      <I18nProvider fixedLocale="zh">
        <SettingsIssueSourcesListCard projectId={7} />
      </I18nProvider>,
    );

    await screen.findByText("Acme Workspace / Core Platform");
    await user.click(
      screen.getByRole("button", { name: "+ 添加 Multica 来源" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "添加 Multica 来源" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "取消" }));

    await user.click(screen.getByRole("button", { name: "编辑" }));
    expect(
      await screen.findByRole("dialog", { name: "编辑 Multica 来源" }),
    ).toBeInTheDocument();
  });

  it("covers fallback scope labels, authStatus invalid/unreachable, enable toggle, and command error alerts", async () => {
    const user = userEvent.setup();
    listSourcesMock.mockRejectedValueOnce(new Error("load failed"));

    const { unmount } = render(
      <I18nProvider fixedLocale="zh">
        <SettingsIssueSourcesListCard projectId={7} />
      </I18nProvider>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("load failed");
    unmount();

    const fallbackSources = [
      makeSource({
        id: 51,
        workspaceName: "",
        remoteProjectName: "",
        workspaceId: "ws-raw",
        remoteProjectId: "proj-raw",
        enabled: false,
        authStatus: "invalid",
      }),
      makeSource({
        id: 52,
        trackerKind: "github",
        trackerInstance: "github.enterprise.local",
        scope: "",
        baseUrl: "",
        workspaceId: "",
        workspaceName: "",
        remoteProjectId: "",
        remoteProjectName: "",
        hasPat: false,
        authStatus: "unreachable",
      }),
    ];
    listSourcesMock.mockResolvedValue(fallbackSources);
    syncSourceMock.mockRejectedValueOnce(new Error("sync err"));
    updateMulticaMock.mockRejectedValueOnce(new Error("toggle err"));
    deleteSourceMock.mockRejectedValueOnce(new Error("delete err"));

    render(
      <I18nProvider fixedLocale="zh">
        <SettingsIssueSourcesListCard projectId={7} />
      </I18nProvider>,
    );

    expect(await screen.findByText("ws-raw / proj-raw")).toBeInTheDocument();
    expect(screen.getByText("github.enterprise.local")).toBeInTheDocument();
    expect(screen.getByText("凭据无效")).toBeInTheDocument();
    expect(screen.getByText("不可达")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "启用" })).toBeInTheDocument();

    const syncButtons = screen.getAllByRole("button", { name: "立即同步" });
    await user.click(syncButtons[0]!);
    expect(await screen.findByRole("alert")).toHaveTextContent("sync err");

    await user.click(screen.getByRole("button", { name: "启用" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("toggle err");

    const deleteButtons = screen.getAllByRole("button", { name: "删除" });
    await user.click(deleteButtons[0]!);
    const confirmDialog = await screen.findByRole("dialog", {
      name: "确认删除 Issue 来源？",
    });
    await user.click(
      within(confirmDialog).getByRole("button", { name: "确认删除" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("delete err");
  });

  it("updates existing source in place and appends created source alongside other rows, and dismisses delete dialog on Escape", async () => {
    const user = userEvent.setup();
    const initial = makeSource({
      id: 61,
      workspaceName: "Initial WS",
      remoteProjectName: "Initial Proj",
    });
    const other = makeSource({
      id: 62,
      workspaceName: "Other WS",
      remoteProjectName: "Other Proj",
    });
    const edited = makeSource({
      id: 61,
      workspaceName: "Updated WS",
      remoteProjectName: "Updated Proj",
    });
    const created = makeSource({
      id: 63,
      workspaceName: "Created WS",
      remoteProjectName: "Created Proj",
    });
    listSourcesMock.mockResolvedValueOnce([initial, other]);
    updateMulticaMock.mockResolvedValueOnce(edited);
    updateMulticaMock.mockResolvedValueOnce({ ...other, enabled: false });
    vi.mocked(testMulticaConnection).mockResolvedValueOnce({
      authStatus: "ready",
      accountLogin: "alice",
      viewerName: "Alice",
      workspaces: [
        {
          id: "ws-new",
          name: "Created WS",
          slug: "ws-new",
          projects: [{ id: "proj-new", name: "Created Proj", key: null }],
        },
      ],
    });
    vi.mocked(createMulticaIssueSource).mockResolvedValueOnce(created);

    render(
      <I18nProvider fixedLocale="zh">
        <SettingsIssueSourcesListCard projectId={7} />
      </I18nProvider>,
    );

    await screen.findByText("Initial WS / Initial Proj");

    const disableButtons = screen.getAllByRole("button", { name: "停用" });
    await user.click(disableButtons[1]!);

    const editButtons = screen.getAllByRole("button", { name: "编辑" });
    await user.click(editButtons[0]!);
    const editDialog = await screen.findByRole("dialog", {
      name: "编辑 Multica 来源",
    });
    await user.click(
      within(editDialog).getByRole("button", { name: "保存修改" }),
    );

    expect(
      await screen.findByText("Updated WS / Updated Proj"),
    ).toBeInTheDocument();
    expect(screen.getByText("Other WS / Other Proj")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "+ 添加 Multica 来源" }),
    );
    const createDialog = await screen.findByRole("dialog", {
      name: "添加 Multica 来源",
    });
    await user.type(
      within(createDialog).getByLabelText("服务地址（Server URL）"),
      "https://multica.acme.dev",
    );
    await user.type(
      within(createDialog).getByLabelText("Personal Access Token（mul_）"),
      "mul_new",
    );
    await user.click(
      within(createDialog).getByRole("button", { name: "测试连接" }),
    );
    expect(await within(createDialog).findByText(/Alice/)).toBeInTheDocument();
    await user.click(
      within(createDialog).getByRole("button", { name: "添加来源" }),
    );
    expect(
      await screen.findByText("Created WS / Created Proj"),
    ).toBeInTheDocument();

    const deleteButtons = screen.getAllByRole("button", { name: "删除" });
    await user.click(deleteButtons[0]!);
    await screen.findByRole("dialog", { name: "确认删除 Issue 来源？" });
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "确认删除 Issue 来源？" }),
      ).not.toBeInTheDocument();
    });
  });

  it("handles one-sided empty names/IDs when formatting Multica source scope", async () => {
    listSourcesMock.mockResolvedValueOnce([
      makeSource({
        id: 71,
        scope: "ws-71/proj-71",
        workspaceId: "ws-71",
        workspaceName: "Only WS Name",
        remoteProjectId: "proj-id-only",
        remoteProjectName: "",
      }),
      makeSource({
        id: 72,
        scope: "ws-72/proj-72",
        workspaceId: "ws-id-only",
        workspaceName: "",
        remoteProjectId: "proj-72",
        remoteProjectName: "Only Proj Name",
      }),
      makeSource({
        id: 73,
        scope: "fallback-missing-proj",
        workspaceId: "ws-73",
        workspaceName: "WS Without Proj",
        remoteProjectId: "",
        remoteProjectName: "",
      }),
      makeSource({
        id: 74,
        scope: "fallback-missing-ws",
        workspaceId: "",
        workspaceName: "",
        remoteProjectId: "proj-74",
        remoteProjectName: "Proj Without WS",
      }),
    ]);

    render(
      <I18nProvider fixedLocale="zh">
        <SettingsIssueSourcesListCard projectId={7} />
      </I18nProvider>,
    );

    expect(
      await screen.findByText("Only WS Name / proj-id-only"),
    ).toBeInTheDocument();
    expect(screen.getByText("ws-id-only / Only Proj Name")).toBeInTheDocument();
    expect(screen.getByText("fallback-missing-proj")).toBeInTheDocument();
    expect(screen.getByText("fallback-missing-ws")).toBeInTheDocument();
  });
});
