import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { selectShadcnOption } from "../../test/select-helpers";
import {
  clearMulticaPat,
  createMulticaIssueSource,
  testMulticaConnection,
  updateMulticaIssueSource,
  type ProjectIssueSourceRecord,
} from "./issue-source-multi-commands";
import { SettingsMulticaSourceDialog } from "./settings-multica-source-dialog";

vi.mock("./issue-source-multi-commands", () => ({
  listProjectIssueSources: vi.fn(),
  createMulticaIssueSource: vi.fn(),
  updateMulticaIssueSource: vi.fn(),
  deleteProjectIssueSource: vi.fn(),
  testMulticaConnection: vi.fn(),
  clearMulticaPat: vi.fn(),
  syncProjectIssueSource: vi.fn(),
}));

const testConnectionMock = vi.mocked(testMulticaConnection);
const createSourceMock = vi.mocked(createMulticaIssueSource);
const updateSourceMock = vi.mocked(updateMulticaIssueSource);
const clearPatMock = vi.mocked(clearMulticaPat);

function makeSource(
  overrides: Partial<ProjectIssueSourceRecord> = {},
): ProjectIssueSourceRecord {
  return {
    id: 55,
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
    workspaceName: "Workspace One",
    remoteProjectId: "proj-1",
    remoteProjectName: "Project Alpha",
    hasPat: true,
    authStatus: "ready",
    accountLogin: "alice@acme.dev",
    syncCursor: null,
    lastSyncedAt: null,
    lastSyncError: null,
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    ...overrides,
  };
}

describe("SettingsMulticaSourceDialog", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("tests connection, surfaces errors, cascades Workspace -> Project selects, and creates source with syncScope=status", async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    const onOpenChange = vi.fn();

    testConnectionMock
      .mockRejectedValueOnce({
        code: "FORGE_UNAVAILABLE",
        reason: "multicaPatMissing",
        message: "Invalid PAT",
      })
      .mockResolvedValueOnce({
        authStatus: "ready",
        accountLogin: "alice@acme.dev",
        viewerName: "Alice",
        workspaces: [
          {
            id: "ws-a",
            name: "Workspace A",
            slug: "ws-a",
            projects: [
              { id: "proj-a1", name: "Alpha One", key: "ALP" },
              { id: "proj-a2", name: "Alpha Two", key: "ALT" },
            ],
          },
          {
            id: "ws-b",
            name: "Workspace B",
            slug: "ws-b",
            projects: [{ id: "proj-b1", name: "Beta One", key: "BET" }],
          },
        ],
      });

    const createdRecord = makeSource({
      id: 99,
      workspaceId: "ws-b",
      workspaceName: "Workspace B",
      remoteProjectId: "proj-b1",
      remoteProjectName: "Beta One",
      syncScope: "status",
      syncFilterJson: '{"status":"in_progress"}',
    });
    createSourceMock.mockResolvedValueOnce(createdRecord);

    render(
      <I18nProvider fixedLocale="zh">
        <SettingsMulticaSourceDialog
          open={true}
          projectId={7}
          source={null}
          onOpenChange={onOpenChange}
          onSaved={onSaved}
        />
      </I18nProvider>,
    );

    const patInput = screen.getByLabelText("Personal Access Token（mul_）");
    expect(patInput).toHaveAttribute("type", "password");
    expect(
      screen.queryByRole("button", { name: "清除钥匙串 PAT" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/防误触安全护栏/)).toBeInTheDocument();
    expect(screen.getByText(/RedWhisk 同步汇报/)).toBeInTheDocument();

    await user.type(
      screen.getByLabelText("服务地址（Server URL）"),
      "https://multica.acme.dev",
    );
    await user.type(patInput, "mul_secret_123");

    await user.click(screen.getByRole("button", { name: "测试连接" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "测试连接" }));
    expect(await screen.findByText(/Alice/)).toBeInTheDocument();

    await selectShadcnOption(
      user,
      screen,
      "工作区（Workspace）",
      "Workspace B",
    );
    await selectShadcnOption(user, screen, "远端项目（Project）", "Beta One");
    await selectShadcnOption(user, screen, "拉取范围", "指定状态");

    const statusFilterInput = screen.getByLabelText("过滤状态名");
    await user.type(statusFilterInput, "in_progress");

    await user.click(screen.getByRole("button", { name: "添加来源" }));

    expect(createSourceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 7,
        baseUrl: "https://multica.acme.dev",
        pat: "mul_secret_123",
        workspaceId: "ws-b",
        workspaceName: "Workspace B",
        remoteProjectId: "proj-b1",
        remoteProjectName: "Beta One",
        syncScope: "status",
        syncFilterJson: '{"status":"in_progress"}',
        accountLogin: "alice@acme.dev",
      }),
    );
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith(createdRecord);
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
  });

  it("in edit mode preserves existing keychain PAT when blank and clears PAT via clearMulticaPat", async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    const onOpenChange = vi.fn();
    const existing = makeSource({
      id: 55,
      hasPat: true,
      syncScope: "project",
    });
    const updated = makeSource({
      id: 55,
      syncScope: "all_open",
    });
    const cleared = makeSource({
      id: 55,
      hasPat: false,
      authStatus: "unconfigured",
    });

    updateSourceMock.mockResolvedValueOnce(updated);
    clearPatMock.mockResolvedValueOnce(cleared);

    render(
      <I18nProvider fixedLocale="zh">
        <SettingsMulticaSourceDialog
          open={true}
          projectId={7}
          source={existing}
          onOpenChange={onOpenChange}
          onSaved={onSaved}
        />
      </I18nProvider>,
    );

    const patInput = screen.getByLabelText(
      "Personal Access Token（mul_）",
    ) as HTMLInputElement;
    expect(patInput.value).toBe("");

    await selectShadcnOption(user, screen, "拉取范围", "全部未关闭");
    await user.click(screen.getByRole("button", { name: "保存修改" }));

    expect(updateSourceMock).toHaveBeenCalledTimes(1);
    const updatePayload = updateSourceMock.mock.calls[0]?.[0];
    expect(updatePayload).toMatchObject({
      projectId: 7,
      sourceId: 55,
      baseUrl: "https://multica.acme.dev",
      workspaceId: "ws-1",
      remoteProjectId: "proj-1",
      syncScope: "all_open",
    });
    expect(updatePayload).not.toHaveProperty("pat");

    const clearBtn = screen.getByRole("button", { name: "清除钥匙串 PAT" });
    await user.click(clearBtn);
    expect(clearPatMock).toHaveBeenCalledWith(7, 55);
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "清除钥匙串 PAT" }),
      ).not.toBeInTheDocument();
    });
  });

  it("validates required baseUrl, pat, workspace/project scope, label filter, and handles clear/save errors", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider fixedLocale="zh">
        <SettingsMulticaSourceDialog
          open={true}
          projectId={7}
          source={null}
          onOpenChange={vi.fn()}
          onSaved={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "测试连接" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "请填写有效的 Multica 服务地址。",
    );

    await user.click(screen.getByRole("button", { name: "添加来源" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "请填写有效的 Multica 服务地址。",
    );

    await user.type(
      screen.getByLabelText("服务地址（Server URL）"),
      "https://multica.acme.dev",
    );
    await user.click(screen.getByRole("button", { name: "添加来源" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "新建 Multica 来源必须填写 PAT。",
    );

    await user.type(
      screen.getByLabelText("Personal Access Token（mul_）"),
      "mul_123",
    );
    await user.click(screen.getByRole("button", { name: "添加来源" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "请先测试连接并选择目标 Workspace 与 Project。",
    );
  });

  it("supports label syncScope, progressMode changes, invalid filterJson, edit without hasPat, and error alerts", async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    const editWithoutNames = makeSource({
      id: 77,
      hasPat: false,
      workspaceName: "",
      remoteProjectName: "",
      syncScope: "label",
      syncFilterJson: "{invalid-json",
    });

    clearPatMock.mockRejectedValueOnce(new Error("clear failed"));
    updateSourceMock.mockRejectedValueOnce(new Error("update failed"));

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SettingsMulticaSourceDialog
          open={true}
          projectId={7}
          source={editWithoutNames}
          onOpenChange={vi.fn()}
          onSaved={onSaved}
        />
      </I18nProvider>,
    );

    expect(
      screen.queryByRole("button", { name: "清除钥匙串 PAT" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "保存修改" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "拉取范围为「指定标签」时必须填写标签名。",
    );

    await user.type(screen.getByLabelText("过滤标签名"), "backend");
    await selectShadcnOption(user, screen, "默认进展回写模式", "仅原地进度卡");
    await user.click(screen.getByRole("button", { name: "保存修改" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("update failed");

    expect(updateSourceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        workspaceName: "ws-1",
        remoteProjectId: "proj-1",
        remoteProjectName: "proj-1",
        syncScope: "label",
        syncFilterJson: '{"label":"backend"}',
        defaultProgressMode: "card",
      }),
    );

    rerender(
      <I18nProvider fixedLocale="zh">
        <SettingsMulticaSourceDialog
          open={true}
          projectId={7}
          source={makeSource({ id: 88, hasPat: true })}
          onOpenChange={vi.fn()}
          onSaved={onSaved}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "清除钥匙串 PAT" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("clear failed");
  });

  it("handles edit testConnection without PAT, empty workspaces/projects, and create without accountLogin", async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();

    testConnectionMock
      .mockResolvedValueOnce({
        authStatus: "ready",
        accountLogin: null,
        viewerName: null,
        workspaces: [],
      })
      .mockResolvedValueOnce({
        authStatus: "ready",
        accountLogin: null,
        viewerName: null,
        workspaces: [
          {
            id: "ws-empty",
            name: "Empty WS",
            slug: null,
            projects: [],
          },
          {
            id: "ws-ok",
            name: "OK WS",
            slug: null,
            projects: [
              { id: "p-first", name: "First Proj", key: null },
              { id: "p-ok", name: "OK Proj", key: null },
            ],
          },
        ],
      });
    createSourceMock.mockResolvedValueOnce(makeSource({ id: 91 }));

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SettingsMulticaSourceDialog
          open={true}
          projectId={7}
          source={makeSource({
            id: 90,
            remoteProjectId: "",
            syncFilterJson: '{"label":"l1","status":"s1"}',
          })}
          onOpenChange={vi.fn()}
          onSaved={onSaved}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "测试连接" }));
    expect(testConnectionMock).toHaveBeenCalledWith({
      projectId: 7,
      sourceId: 90,
      baseUrl: "https://multica.acme.dev",
    });
    expect(await screen.findByText("连接成功：OK")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <SettingsMulticaSourceDialog
          open={true}
          projectId={7}
          source={null}
          onOpenChange={vi.fn()}
          onSaved={onSaved}
        />
      </I18nProvider>,
    );

    await user.type(
      screen.getByLabelText("服务地址（Server URL）"),
      "https://multica.acme.dev",
    );
    await user.type(
      screen.getByLabelText("Personal Access Token（mul_）"),
      "mul_no_login",
    );
    await user.click(screen.getByRole("button", { name: "测试连接" }));
    expect(await screen.findByText("连接成功：OK")).toBeInTheDocument();

    await selectShadcnOption(user, screen, "工作区（Workspace）", "OK WS");
    await selectShadcnOption(user, screen, "远端项目（Project）", "OK Proj");
    await selectShadcnOption(user, screen, "工作区（Workspace）", "Empty WS");
    await selectShadcnOption(user, screen, "工作区（Workspace）", "OK WS");
    await selectShadcnOption(user, screen, "远端项目（Project）", "OK Proj");
    await user.click(screen.getByRole("button", { name: "添加来源" }));

    expect(createSourceMock).toHaveBeenCalledTimes(1);
    expect(createSourceMock.mock.calls[0]?.[0]).not.toHaveProperty(
      "accountLogin",
    );
  });

  function assertDialogBusyControls(
    expectedDisabled: boolean,
    options: {
      testButtonName: string;
      submitButtonName: string;
      clearButtonName?: string;
    },
  ): void {
    const controls = [
      screen.getByLabelText("服务地址（Server URL）"),
      screen.getByLabelText("Personal Access Token（mul_）"),
      screen.getByRole("button", { name: options.testButtonName }),
      screen.getByRole("combobox", { name: "工作区（Workspace）" }),
      screen.getByRole("combobox", { name: "远端项目（Project）" }),
      screen.getByRole("combobox", { name: "拉取范围" }),
      screen.getByRole("combobox", { name: "默认进展回写模式" }),
      screen.getByRole("button", { name: "取消" }),
      screen.getByRole("button", { name: options.submitButtonName }),
      ...(options.clearButtonName
        ? [screen.getByRole("button", { name: options.clearButtonName })]
        : []),
    ];
    for (const control of controls) {
      if (expectedDisabled) {
        expect(control).toBeDisabled();
      } else {
        expect(control).toBeEnabled();
      }
    }
  }

  it("disables interactive controls while testMulticaConnection, clearMulticaPat, updateMulticaIssueSource, or createMulticaIssueSource is pending", async () => {
    const user = userEvent.setup();

    let resolveTest!: (
      value: Awaited<ReturnType<typeof testMulticaConnection>>,
    ) => void;
    let resolveClear!: (
      value: Awaited<ReturnType<typeof clearMulticaPat>>,
    ) => void;
    let resolveUpdate!: (
      value: Awaited<ReturnType<typeof updateMulticaIssueSource>>,
    ) => void;
    let resolveCreate!: (
      value: Awaited<ReturnType<typeof createMulticaIssueSource>>,
    ) => void;

    testConnectionMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveTest = resolve;
      }),
    );
    clearPatMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveClear = resolve;
      }),
    );
    updateSourceMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveUpdate = resolve;
      }),
    );
    createSourceMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveCreate = resolve;
      }),
    );

    const editable = makeSource({ id: 101, hasPat: true });
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SettingsMulticaSourceDialog
          open={true}
          projectId={7}
          source={editable}
          onOpenChange={vi.fn()}
          onSaved={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "测试连接" }));
    assertDialogBusyControls(true, {
      testButtonName: "测试中...",
      clearButtonName: "清除钥匙串 PAT",
      submitButtonName: "保存修改",
    });

    resolveTest({
      authStatus: "ready",
      accountLogin: "alice@acme.dev",
      viewerName: "Alice",
      workspaces: [
        {
          id: "ws-1",
          name: "Workspace One",
          slug: "ws-1",
          projects: [{ id: "proj-1", name: "Project Alpha", key: "ALP" }],
        },
      ],
    });
    await waitFor(() => {
      assertDialogBusyControls(false, {
        testButtonName: "测试连接",
        clearButtonName: "清除钥匙串 PAT",
        submitButtonName: "保存修改",
      });
    });

    await user.click(screen.getByRole("button", { name: "保存修改" }));
    assertDialogBusyControls(true, {
      testButtonName: "测试连接",
      clearButtonName: "清除钥匙串 PAT",
      submitButtonName: "保存中...",
    });

    resolveUpdate(editable);
    await waitFor(() => {
      assertDialogBusyControls(false, {
        testButtonName: "测试连接",
        clearButtonName: "清除钥匙串 PAT",
        submitButtonName: "保存修改",
      });
    });

    await user.click(screen.getByRole("button", { name: "清除钥匙串 PAT" }));
    assertDialogBusyControls(true, {
      testButtonName: "测试连接",
      clearButtonName: "清除中...",
      submitButtonName: "保存修改",
    });

    resolveClear(makeSource({ id: 101, hasPat: false }));
    await waitFor(() => {
      assertDialogBusyControls(false, {
        testButtonName: "测试连接",
        submitButtonName: "保存修改",
      });
    });

    rerender(
      <I18nProvider fixedLocale="zh">
        <SettingsMulticaSourceDialog
          open={true}
          projectId={7}
          source={null}
          onOpenChange={vi.fn()}
          onSaved={vi.fn()}
        />
      </I18nProvider>,
    );

    testConnectionMock.mockResolvedValueOnce({
      authStatus: "ready",
      accountLogin: "alice@acme.dev",
      viewerName: "Alice",
      workspaces: [
        {
          id: "ws-new",
          name: "New WS",
          slug: "ws-new",
          projects: [{ id: "proj-new", name: "New Proj", key: "NP" }],
        },
      ],
    });

    await user.type(
      screen.getByLabelText("服务地址（Server URL）"),
      "https://multica.acme.dev",
    );
    await user.type(
      screen.getByLabelText("Personal Access Token（mul_）"),
      "mul_pending_create",
    );
    await user.click(screen.getByRole("button", { name: "测试连接" }));
    expect(await screen.findByText(/Alice/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "添加来源" }));
    assertDialogBusyControls(true, {
      testButtonName: "测试连接",
      submitButtonName: "保存中...",
    });

    resolveCreate(makeSource({ id: 102 }));
    await waitFor(() => {
      assertDialogBusyControls(false, {
        testButtonName: "测试连接",
        submitButtonName: "添加来源",
      });
    });
  });

  it("disables workspace and project selects before connection test, and keeps project select disabled for empty workspace", async () => {
    const user = userEvent.setup();
    testConnectionMock.mockResolvedValueOnce({
      authStatus: "ready",
      accountLogin: "alice@acme.dev",
      viewerName: "Alice",
      workspaces: [
        {
          id: "ws-empty",
          name: "Empty WS",
          slug: null,
          projects: [],
        },
        {
          id: "ws-with-proj",
          name: "Full WS",
          slug: null,
          projects: [{ id: "p-1", name: "Proj 1", key: null }],
        },
      ],
    });

    render(
      <I18nProvider fixedLocale="zh">
        <SettingsMulticaSourceDialog
          open={true}
          projectId={7}
          source={null}
          onOpenChange={vi.fn()}
          onSaved={vi.fn()}
        />
      </I18nProvider>,
    );

    const workspaceSelect = screen.getByRole("combobox", {
      name: "工作区（Workspace）",
    });
    const projectSelect = screen.getByRole("combobox", {
      name: "远端项目（Project）",
    });
    expect(workspaceSelect).toBeDisabled();
    expect(projectSelect).toBeDisabled();

    await user.type(
      screen.getByLabelText("服务地址（Server URL）"),
      "https://multica.acme.dev",
    );
    await user.type(
      screen.getByLabelText("Personal Access Token（mul_）"),
      "mul_123",
    );
    await user.click(screen.getByRole("button", { name: "测试连接" }));
    expect(await screen.findByText(/Alice/)).toBeInTheDocument();

    expect(workspaceSelect).toBeEnabled();
    expect(projectSelect).toBeDisabled();
  });

  it("renders PAT placeholder by create/hasPat state and falls back workspace/project combobox labels to IDs", () => {
    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <SettingsMulticaSourceDialog
          open={true}
          projectId={7}
          source={null}
          onOpenChange={vi.fn()}
          onSaved={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByLabelText("Personal Access Token（mul_）"),
    ).toHaveAttribute("placeholder", "mul_...");

    rerender(
      <I18nProvider fixedLocale="zh">
        <SettingsMulticaSourceDialog
          open={true}
          projectId={7}
          source={makeSource({
            id: 201,
            hasPat: false,
            workspaceId: "ws-1",
            workspaceName: "",
            remoteProjectId: "proj-1",
            remoteProjectName: "",
          })}
          onOpenChange={vi.fn()}
          onSaved={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByLabelText("Personal Access Token（mul_）"),
    ).toHaveAttribute("placeholder", "mul_...");
    expect(
      screen.getByRole("combobox", { name: "工作区（Workspace）" }),
    ).toHaveTextContent("ws-1");
    expect(
      screen.getByRole("combobox", { name: "远端项目（Project）" }),
    ).toHaveTextContent("proj-1");

    rerender(
      <I18nProvider fixedLocale="zh">
        <SettingsMulticaSourceDialog
          open={true}
          projectId={7}
          source={makeSource({ id: 202, hasPat: true })}
          onOpenChange={vi.fn()}
          onSaved={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByLabelText("Personal Access Token（mul_）"),
    ).toHaveAttribute("placeholder", "留空则保持钥匙串中已有的 PAT");
  });

  it("blocks submit when only remoteProjectId is missing and serializes blank status filter as {}", async () => {
    const user = userEvent.setup();
    testConnectionMock.mockResolvedValueOnce({
      authStatus: "ready",
      accountLogin: "alice@acme.dev",
      viewerName: "Alice",
      workspaces: [
        {
          id: "ws-empty",
          name: "Empty WS",
          slug: null,
          projects: [],
        },
        {
          id: "ws-valid",
          name: "Valid WS",
          slug: null,
          projects: [{ id: "proj-v", name: "Valid Proj", key: null }],
        },
      ],
    });
    createSourceMock.mockResolvedValueOnce(makeSource({ id: 301 }));

    render(
      <I18nProvider fixedLocale="zh">
        <SettingsMulticaSourceDialog
          open={true}
          projectId={7}
          source={null}
          onOpenChange={vi.fn()}
          onSaved={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.type(
      screen.getByLabelText("服务地址（Server URL）"),
      "https://multica.acme.dev",
    );
    await user.type(
      screen.getByLabelText("Personal Access Token（mul_）"),
      "mul_scope_test",
    );
    await user.click(screen.getByRole("button", { name: "测试连接" }));
    expect(await screen.findByText(/Alice/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "添加来源" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "请先测试连接并选择目标 Workspace 与 Project。",
    );
    expect(createSourceMock).not.toHaveBeenCalled();

    await selectShadcnOption(user, screen, "工作区（Workspace）", "Valid WS");
    await selectShadcnOption(user, screen, "拉取范围", "指定状态");
    await user.type(screen.getByLabelText("过滤状态名"), "   ");
    await user.click(screen.getByRole("button", { name: "添加来源" }));

    expect(createSourceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-valid",
        remoteProjectId: "proj-v",
        syncScope: "status",
        syncFilterJson: "{}",
      }),
    );
  });
});
