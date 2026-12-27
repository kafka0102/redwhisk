import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import type { AgentMessageAttachment } from "../agent-session-commands";
import type { LaunchAgentProfile } from "../session-create/standalone-session-commands";
import { resetStandaloneCreatePreferencesForTests } from "../session-create/standalone-session-preferences";
import { useSingleWindowDraft } from "./use-single-window-draft";

const dialogMocks = vi.hoisted(() => ({
  open: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: dialogMocks.open,
}));

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    deleteAgentSession: vi.fn(),
    listAgentProfileModels: vi.fn(),
    saveAgentAttachment: vi.fn(),
    sendAgentMessage: vi.fn(),
    startStandaloneAgentSession: vi.fn(),
  };
});

vi.mock("../session-create/standalone-session-commands", () => ({
  getLaunchProjectGitBranches: vi.fn(),
  listVisibleEnabledAgentProfiles: vi.fn(),
}));

vi.mock("../../../shared/commands/agent-launch-preference-commands", () => ({
  getLastUsedAgentLaunch: vi.fn(),
}));

const {
  deleteAgentSession,
  listAgentProfileModels,
  saveAgentAttachment,
  sendAgentMessage,
  startStandaloneAgentSession,
} = await import("../agent-session-commands");
const { getLaunchProjectGitBranches, listVisibleEnabledAgentProfiles } =
  await import("../session-create/standalone-session-commands");
const { getLastUsedAgentLaunch } =
  await import("../../../shared/commands/agent-launch-preference-commands");

const sendAgentMessageMock = vi.mocked(sendAgentMessage);
const saveAgentAttachmentMock = vi.mocked(saveAgentAttachment);
const listAgentProfileModelsMock = vi.mocked(listAgentProfileModels);
const startStandaloneMock = vi.mocked(startStandaloneAgentSession);
const deleteSessionMock = vi.mocked(deleteAgentSession);
const getBranchesMock = vi.mocked(getLaunchProjectGitBranches);
const listProfilesMock = vi.mocked(listVisibleEnabledAgentProfiles);
const getLastUsedLaunchMock = vi.mocked(getLastUsedAgentLaunch);

const IMAGE_ATTACHMENT: AgentMessageAttachment = {
  path: "/data/agent-attachments/10/shot.png",
  displayName: "shot.png",
  kind: "image",
};

const JSON_PROFILE: LaunchAgentProfile = {
  id: 101,
  name: "Codex",
  agentType: "codex",
  scope: "global",
  projectId: null,
  displayMode: "json",
  enabled: true,
  displayOrder: 0,
};

const TUI_PROFILE: LaunchAgentProfile = {
  id: 102,
  name: "OpenCode",
  agentType: "opencode",
  scope: "project",
  projectId: 42,
  displayMode: "tui",
  enabled: true,
  displayOrder: 1,
};

function zhWrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetStandaloneCreatePreferencesForTests();
  dialogMocks.open.mockResolvedValue(null);
  sendAgentMessageMock.mockResolvedValue(undefined);
  startStandaloneMock.mockResolvedValue({ sessionId: 501 });
  deleteSessionMock.mockResolvedValue({ sessionId: 501 });
  getLastUsedLaunchMock.mockResolvedValue({
    agentProfileId: null,
    modelId: null,
  });
  getBranchesMock.mockResolvedValue({
    currentBranch: "main",
    localBranches: ["main"],
  });
  listProfilesMock.mockResolvedValue([JSON_PROFILE, TUI_PROFILE]);
  listAgentProfileModelsMock.mockResolvedValue({
    models: [
      {
        modelId: "gpt-5",
        isDefault: true,
        supportedReasoningEfforts: [],
      },
    ],
    isReadOnly: false,
    capabilities: {
      modelTypeLabel: "Codex",
      canShowModel: true,
      supportsModelSwitching: true,
      supportsReasoningEffort: false,
      supportsModes: false,
      supportsTuiResume: false,
    },
  });
  saveAgentAttachmentMock.mockImplementation(async ({ displayName }) => ({
    path: `/data/agent-attachments/10/${displayName}`,
    displayName,
    kind: displayName.endsWith(".png")
      ? "image"
      : displayName.endsWith(".pdf")
        ? "pdf"
        : "text",
  }));
});

describe("useSingleWindowDraft 纯附件提交", () => {
  const project = { id: 42, name: "RedWhisk", path: "/tmp/redwhisk" };

  it("空文本且无附件时禁发且 handleSubmit 不创建会话", async () => {
    const { result } = renderHook(
      () =>
        useSingleWindowDraft({
          project,
          onSessionCreated: vi.fn(),
        }),
      { wrapper: zhWrapper },
    );

    await waitFor(() => {
      expect(result.current.selectedProfileId).toBe(101);
    });

    expect(result.current.canSend).toBe(false);
    await act(async () => {
      await result.current.handleSubmit();
    });
    expect(startStandaloneMock).not.toHaveBeenCalled();
  });

  it("JSON 模式空文本 + 附件放行提交并随 sendAgentMessage 发送空 text 与附件", async () => {
    const onSessionCreated = vi.fn();
    dialogMocks.open.mockResolvedValueOnce("/tmp/shot.png");
    const { result } = renderHook(
      () =>
        useSingleWindowDraft({
          project,
          onSessionCreated,
        }),
      { wrapper: zhWrapper },
    );

    await waitFor(() => {
      expect(result.current.selectedProfileId).toBe(101);
    });

    await act(async () => {
      await result.current.handleAddAttachment();
    });
    expect(result.current.canSend).toBe(true);

    await act(async () => {
      await result.current.handleSubmit();
    });

    expect(startStandaloneMock).toHaveBeenCalledTimes(1);
    expect(saveAgentAttachmentMock).toHaveBeenCalledWith({
      projectId: 42,
      sessionId: 501,
      sourcePath: "/tmp/shot.png",
      displayName: "shot.png",
    });
    expect(sendAgentMessageMock).toHaveBeenCalledWith({
      projectId: 42,
      sessionId: 501,
      message: "",
      attachments: [IMAGE_ATTACHMENT],
    });
    expect(onSessionCreated).toHaveBeenCalledWith(501, 42);
  });

  it("TUI 模式空文本 + 附件放行提交并传 initialAttachments", async () => {
    dialogMocks.open.mockResolvedValueOnce("/tmp/spec.pdf");
    const { result } = renderHook(
      () =>
        useSingleWindowDraft({
          project,
          onSessionCreated: vi.fn(),
        }),
      { wrapper: zhWrapper },
    );

    await waitFor(() => {
      expect(result.current.selectedProfileId).toBe(101);
    });

    act(() => {
      result.current.handleSelectAgentAndModel(102, "gpt-5");
    });
    await act(async () => {
      await result.current.handleAddAttachment();
    });
    expect(result.current.canSend).toBe(true);

    await act(async () => {
      await result.current.handleSubmit();
    });

    expect(startStandaloneMock).toHaveBeenCalledWith(
      expect.objectContaining({
        agentProfileId: 102,
        initialPrompt: "",
        initialAttachments: [
          {
            sourcePath: "/tmp/spec.pdf",
            displayName: "spec.pdf",
          },
        ],
      }),
    );
  });

  it("无附件但有文本时 canSend 为 true 且可正常提交", async () => {
    const { result } = renderHook(
      () =>
        useSingleWindowDraft({
          project,
          onSessionCreated: vi.fn(),
        }),
      { wrapper: zhWrapper },
    );

    await waitFor(() => {
      expect(result.current.selectedProfileId).toBe(101);
    });
    act(() => {
      result.current.setDraftText("只有文字");
    });
    expect(result.current.canSend).toBe(true);

    await act(async () => {
      await result.current.handleSubmit();
    });
    expect(sendAgentMessageMock).toHaveBeenCalledWith({
      projectId: 42,
      sessionId: 501,
      message: "只有文字",
    });
  });

  it("提交中、Profile 加载中与无可用 Profile 时均禁发并阻止提交", async () => {
    let releaseProfiles!: (profiles: LaunchAgentProfile[]) => void;
    listProfilesMock.mockReturnValueOnce(
      new Promise((resolve) => {
        releaseProfiles = resolve;
      }),
    );
    const loadingHook = renderHook(
      () =>
        useSingleWindowDraft({
          project,
          onSessionCreated: vi.fn(),
        }),
      { wrapper: zhWrapper },
    );

    act(() => {
      loadingHook.result.current.setDraftText("加载中");
    });
    expect(loadingHook.result.current.isLoadingProfiles).toBe(true);
    expect(loadingHook.result.current.canSend).toBe(false);

    await act(async () => {
      releaseProfiles([]);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(loadingHook.result.current.isLoadingProfiles).toBe(false);
    });
    expect(loadingHook.result.current.selectedProfileId).toBeNull();
    expect(loadingHook.result.current.canSend).toBe(false);
    await act(async () => {
      await loadingHook.result.current.handleSubmit();
    });
    expect(startStandaloneMock).not.toHaveBeenCalled();

    let releaseStart!: (value: { sessionId: number }) => void;
    startStandaloneMock.mockReturnValueOnce(
      new Promise((resolve) => {
        releaseStart = resolve;
      }),
    );
    const submittingHook = renderHook(
      () =>
        useSingleWindowDraft({
          project,
          onSessionCreated: vi.fn(),
        }),
      { wrapper: zhWrapper },
    );
    await waitFor(() => {
      expect(submittingHook.result.current.selectedProfileId).toBe(101);
    });
    act(() => {
      submittingHook.result.current.setDraftText("提交中");
    });
    let submitPromise!: Promise<void>;
    act(() => {
      submitPromise = submittingHook.result.current.handleSubmit();
    });
    await waitFor(() => {
      expect(submittingHook.result.current.isSubmitting).toBe(true);
    });
    expect(submittingHook.result.current.canSend).toBe(false);

    await act(async () => {
      releaseStart({ sessionId: 501 });
      await submitPromise;
    });
  });
});
