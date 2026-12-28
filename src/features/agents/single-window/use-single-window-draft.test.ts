import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import {
  deleteAgentSession,
  listAgentProfileModels,
  sendAgentMessage,
  startStandaloneAgentSession,
} from "../agent-session-commands";
import {
  getLaunchProjectGitBranches,
  listVisibleEnabledAgentProfiles,
  type LaunchAgentProfile,
} from "../session-create/standalone-session-commands";
import { resetStandaloneCreatePreferencesForTests } from "../session-create/standalone-session-preferences";
import {
  useSingleWindowDraft,
  type SingleWindowDraftProject,
} from "./use-single-window-draft";

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    deleteAgentSession: vi.fn(),
    listAgentProfileModels: vi.fn(),
    sendAgentMessage: vi.fn(),
    startStandaloneAgentSession: vi.fn(),
  };
});

vi.mock(
  "../session-create/standalone-session-commands",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../session-create/standalone-session-commands")
      >();
    return {
      ...actual,
      listVisibleEnabledAgentProfiles: vi.fn(),
      getLaunchProjectGitBranches: vi.fn(),
    };
  },
);

const listProfilesMock = vi.mocked(listVisibleEnabledAgentProfiles);
const getBranchesMock = vi.mocked(getLaunchProjectGitBranches);
const listModelsMock = vi.mocked(listAgentProfileModels);
const startStandaloneMock = vi.mocked(startStandaloneAgentSession);
const sendMessageMock = vi.mocked(sendAgentMessage);
const deleteSessionMock = vi.mocked(deleteAgentSession);

const DEMO_PROJECT: SingleWindowDraftProject = {
  id: 42,
  name: "RedWhisk",
  path: "/tmp/redwhisk",
  worktreeSetupCommand: "pnpm install",
};

const AGENT_ONE_PROFILE: LaunchAgentProfile = {
  id: 101,
  name: "Codex",
  agentType: "codex",
  scope: "global",
  projectId: null,
  displayMode: "json",
  enabled: true,
  displayOrder: 0,
};

const AGENT_TWO_PROFILE: LaunchAgentProfile = {
  id: 102,
  name: "OpenCode",
  agentType: "opencode",
  scope: "project",
  projectId: 42,
  displayMode: "tui",
  enabled: true,
  displayOrder: 1,
};

function wrapper({ children }: { children: ReactNode }) {
  return createElement(I18nProvider, { fixedLocale: "en", children });
}

describe("useSingleWindowDraft", () => {
  beforeEach(() => {
    resetStandaloneCreatePreferencesForTests();
    listProfilesMock.mockReset();
    getBranchesMock.mockReset();
    listModelsMock.mockReset();
    startStandaloneMock.mockReset();
    sendMessageMock.mockReset();
    deleteSessionMock.mockReset();

    listProfilesMock.mockResolvedValue([AGENT_ONE_PROFILE, AGENT_TWO_PROFILE]);
    getBranchesMock.mockResolvedValue({
      currentBranch: "main",
      localBranches: ["main", "develop"],
    });
    listModelsMock.mockImplementation(async ({ agentProfileId }) => ({
      models:
        agentProfileId === AGENT_TWO_PROFILE.id
          ? [
              {
                modelId: "free-model",
                isDefault: true,
                costTier: "free",
                supportedReasoningEfforts: [],
              },
            ]
          : [
              {
                modelId: "gpt-5.3-codex",
                isDefault: true,
                supportedReasoningEfforts: [],
              },
              {
                modelId: "gpt-5.2-codex",
                isDefault: false,
                supportedReasoningEfforts: [],
              },
            ],
      isReadOnly: false,
      capabilities: {
        modelTypeLabel: "Model",
        canShowModel: true,
        supportsModelSwitching: true,
        supportsReasoningEffort: true,
        supportsModes: true,
        supportsTuiResume: true,
      },
    }));
    startStandaloneMock.mockResolvedValue({ sessionId: 501 });
    sendMessageMock.mockResolvedValue(undefined);
    deleteSessionMock.mockResolvedValue({ sessionId: 501 });
  });

  it("AC-2: 同帧依次调用 handleSelectAgentAndModel 与 handlePickerOpenChange(false/true) 时不退回旧闭包覆写 effectiveBrowsingAgentId", async () => {
    const { result } = renderHook(
      () =>
        useSingleWindowDraft({
          project: DEMO_PROJECT,
          onSessionCreated: vi.fn(),
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.selectedProfileId).toBe(101);
      expect(result.current.effectiveBrowsingAgentId).toBe(101);
      expect(result.current.selectedModelId).toBe("gpt-5.3-codex");
    });

    // 同一 act 帧内先选定 Agent2 + 自定义模型再触发关闭：不得用旧闭包或未更新的 ref 把 browsingAgentId 覆写回 101
    act(() => {
      result.current.handleSelectAgentAndModel(102, "custom-model");
      result.current.handlePickerOpenChange(false);
    });

    expect(result.current.selectedProfileId).toBe(102);
    expect(result.current.effectiveBrowsingAgentId).toBe(102);
    expect(result.current.selectedModelId).toBe("custom-model");

    // 再次打开弹窗（open=true）同步定位到当前已选 Agent 102
    act(() => {
      result.current.handlePickerOpenChange(true);
    });

    expect(result.current.selectedProfileId).toBe(102);
    expect(result.current.effectiveBrowsingAgentId).toBe(102);
    expect(result.current.selectedModelId).toBe("custom-model");

    // 同帧切回 101 后立即触发 open=true，同样保持同步到 101
    act(() => {
      result.current.handleSelectAgentAndModel(101, "gpt-5.2-codex");
      result.current.handlePickerOpenChange(true);
    });

    expect(result.current.selectedProfileId).toBe(101);
    expect(result.current.effectiveBrowsingAgentId).toBe(101);
    expect(result.current.selectedModelId).toBe("gpt-5.2-codex");
  });

  it("AC-10: 提交在途时并发重复触发 handleSubmit 只会创建一次会话", async () => {
    let resolveStart: ((value: { sessionId: number }) => void) | undefined;
    startStandaloneMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStart = resolve;
        }),
    );

    const { result } = renderHook(
      () =>
        useSingleWindowDraft({
          project: DEMO_PROJECT,
          onSessionCreated: vi.fn(),
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.selectedProfileId).toBe(101);
    });

    act(() => {
      result.current.setDraftText("并发防护测试");
    });

    act(() => {
      void result.current.handleSubmit();
      void result.current.handleSubmit();
    });

    await waitFor(() => {
      expect(startStandaloneMock).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      resolveStart?.({ sessionId: 502 });
      await Promise.resolve();
    });
  });

  it("自动加载失败静默不报错、手动刷新失败写入错误；切换 project.id 后旧项目延迟 resolve/reject 均被忽略", async () => {
    listModelsMock.mockRejectedValueOnce(new Error("auto models fetch failed"));

    const { result, rerender } = renderHook(
      ({ project }: { project: SingleWindowDraftProject }) =>
        useSingleWindowDraft({
          project,
          onSessionCreated: vi.fn(),
        }),
      {
        initialProps: { project: DEMO_PROJECT },
        wrapper,
      },
    );

    await waitFor(() => {
      expect(result.current.browsingModelsEntry.loaded).toBe(true);
      expect(result.current.browsingModelsEntry.isLoading).toBe(false);
      expect(result.current.browsingModelsEntry.error).toBeNull();
    });

    listModelsMock.mockRejectedValueOnce(new Error("models fetch failed"));
    act(() => {
      result.current.handleRefreshModels(101);
    });

    await waitFor(() => {
      expect(result.current.browsingModelsEntry.loaded).toBe(true);
      expect(result.current.browsingModelsEntry.isLoading).toBe(false);
      expect(result.current.browsingModelsEntry.error).toBe(
        "models fetch failed",
      );
    });

    // 验证切换 project.id 时，旧项目的挂起 resolve 与 reject 均被丢弃
    let resolveStaleResolve:
      | ((value: Awaited<ReturnType<typeof listAgentProfileModels>>) => void)
      | undefined;
    let rejectStaleError: ((reason?: unknown) => void) | undefined;

    listModelsMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStaleResolve = resolve;
        }),
    );

    act(() => {
      result.current.handleRefreshModels(101);
    });

    rerender({ project: { ...DEMO_PROJECT, id: 43, name: "Project 43" } });

    await waitFor(() => {
      expect(result.current.browsingModelsEntry.models).toEqual([
        {
          modelId: "gpt-5.3-codex",
          isDefault: true,
          supportedReasoningEfforts: [],
        },
        {
          modelId: "gpt-5.2-codex",
          isDefault: false,
          supportedReasoningEfforts: [],
        },
      ]);
    });

    await act(async () => {
      resolveStaleResolve?.({
        models: [
          {
            modelId: "stale-project-42-model",
            isDefault: true,
            supportedReasoningEfforts: [],
          },
        ],
        isReadOnly: false,
        capabilities: {
          modelTypeLabel: "Model",
          canShowModel: true,
          supportsModelSwitching: true,
          supportsReasoningEffort: true,
          supportsModes: true,
          supportsTuiResume: true,
        },
      });
      await Promise.resolve();
    });

    expect(result.current.selectedModelId).toBe("gpt-5.3-codex");

    listModelsMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectStaleError = reject;
        }),
    );
    act(() => {
      result.current.handleRefreshModels(101);
    });

    rerender({ project: { ...DEMO_PROJECT, id: 44, name: "Project 44" } });
    await waitFor(() => {
      expect(result.current.browsingModelsEntry.error).toBeNull();
      expect(result.current.browsingModelsEntry.loaded).toBe(true);
    });

    await act(async () => {
      rejectStaleError?.(new Error("stale project 43 failure"));
      await Promise.resolve();
    });

    expect(result.current.browsingModelsEntry.error).toBeNull();
  });

  it("同 Agent 触发刷新后，旧序号请求晚到 reject 被忽略，不影响最新成功目录", async () => {
    let rejectFirstRefresh: ((reason?: unknown) => void) | undefined;
    let resolveSecondRefresh:
      | ((value: Awaited<ReturnType<typeof listAgentProfileModels>>) => void)
      | undefined;

    const { result } = renderHook(
      () =>
        useSingleWindowDraft({
          project: DEMO_PROJECT,
          onSessionCreated: vi.fn(),
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.browsingModelsEntry.loaded).toBe(true);
    });

    listModelsMock
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectFirstRefresh = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecondRefresh = resolve;
          }),
      );

    act(() => {
      result.current.handleRefreshModels(101);
      result.current.handleRefreshModels(101);
    });

    await act(async () => {
      resolveSecondRefresh?.({
        models: [
          {
            modelId: "fresh-model",
            isDefault: true,
            supportedReasoningEfforts: [],
          },
        ],
        isReadOnly: false,
        capabilities: {
          modelTypeLabel: "Model",
          canShowModel: true,
          supportsModelSwitching: true,
          supportsReasoningEffort: true,
          supportsModes: true,
          supportsTuiResume: true,
        },
      });
      await Promise.resolve();
    });

    await act(async () => {
      rejectFirstRefresh?.(new Error("stale seq failure"));
      await Promise.resolve();
    });

    expect(result.current.browsingModelsEntry.error).toBeNull();
    expect(result.current.browsingModelsEntry.models).toEqual([
      {
        modelId: "fresh-model",
        isDefault: true,
        supportedReasoningEfforts: [],
      },
    ]);
  });
});
