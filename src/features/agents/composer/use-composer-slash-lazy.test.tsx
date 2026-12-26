import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentType } from "../../../shared/agents/agent-type";
import { I18nProvider } from "../../../shared/i18n/i18n";
import type {
  AgentSlashCommand,
  ListAgentSlashCommandsResponse,
} from "../agent-slash-commands";
import type {
  AgentStreamEventEnvelope,
  ListAgentModelsResult,
} from "../agent-stream-types";
import { useAgentTuiSessionResume } from "../session-pane/use-agent-tui-session-resume";
import { clearAgentModelsCacheForTest } from "./agent-models-cache";
import { clearAgentSlashCommandsCacheForTest } from "./agent-slash-commands-cache";
import { useAgentModels } from "./use-agent-models";
import { useComposerTriggerMenu } from "./use-composer-trigger-menu";

const sessionMocks = vi.hoisted(() => ({
  listAgentModels: vi.fn(),
  listAgentProfileModels: vi.fn(),
  setAgentModel: vi.fn(),
  readAgentSessionTerminal: vi.fn(),
  resumeAgentSession: vi.fn(),
}));

const slashMocks = vi.hoisted(() => ({
  listAgentSlashCommands: vi.fn(),
  streamHandler: null as ((envelope: AgentStreamEventEnvelope) => void) | null,
  subscribeAgentSessionStream: vi.fn(),
}));

vi.mock("../../../shared/agent-skills/use-agent-skills", () => ({
  useAgentSkills: () => ({
    skills: [],
    globalStatus: "ready",
    projectStatus: "ready",
    isLoading: false,
    isRefreshing: false,
    error: null,
    refresh: vi.fn().mockResolvedValue([]),
  }),
}));

vi.mock("../agent-slash-commands", () => ({
  listAgentSlashCommands: slashMocks.listAgentSlashCommands,
}));

vi.mock("../message-stream/agent-stream-events", () => ({
  subscribeAgentSessionStream: slashMocks.subscribeAgentSessionStream,
}));

vi.mock("../agent-session-commands", () => ({
  listAgentModels: sessionMocks.listAgentModels,
  listAgentProfileModels: sessionMocks.listAgentProfileModels,
  setAgentModel: sessionMocks.setAgentModel,
  readAgentSessionTerminal: sessionMocks.readAgentSessionTerminal,
  resumeAgentSession: sessionMocks.resumeAgentSession,
}));

function wrapper({ children }: { children: ReactNode }) {
  return <I18nProvider fixedLocale="zh">{children}</I18nProvider>;
}

function makeCommand(name: string): AgentSlashCommand {
  return {
    name,
    description: `${name} cmd`,
    inputHint: null,
    source: "built_in",
  };
}

function makeModelsResponse(modelId: string): ListAgentModelsResult {
  return {
    models: [
      {
        modelId,
        displayName: modelId,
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
      supportsTuiResume: true,
    },
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useComposerTriggerMenu slash 按需激活与缓存联动", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearAgentModelsCacheForTest();
    clearAgentSlashCommandsCacheForTest();
    slashMocks.streamHandler = null;
    slashMocks.subscribeAgentSessionStream.mockImplementation(
      async (handler: (envelope: AgentStreamEventEnvelope) => void) => {
        slashMocks.streamHandler = handler;
        return () => {
          slashMocks.streamHandler = null;
        };
      },
    );
    slashMocks.listAgentSlashCommands.mockResolvedValue({
      commands: [makeCommand("review")],
      availability: "ready",
    } satisfies ListAgentSlashCommandsResponse);
  });

  it("未输入 / 或 disabled=true 时零调用；首次 / 激活拉取并在同作用域清空再敲 / 命中缓存", async () => {
    const ref = { current: null };
    const { result, rerender } = renderHook(
      (props: { value: string; disabled: boolean }) =>
        useComposerTriggerMenu({
          textareaRef: ref,
          value: props.value,
          onChangeValue: vi.fn(),
          disabled: props.disabled,
          agentType: "codex",
          projectId: 1,
          sessionId: 10,
          agentProfileId: 2,
          workspacePath: "/repo",
        }),
      { initialProps: { value: "", disabled: false } },
    );

    expect(slashMocks.listAgentSlashCommands).not.toHaveBeenCalled();
    expect(slashMocks.subscribeAgentSessionStream).not.toHaveBeenCalled();

    // 普通文本与 $skill 均不触发 slash 拉取
    act(() => {
      result.current.handleTextareaChange("hello $skill", 12);
    });
    rerender({ value: "hello $skill", disabled: false });
    expect(slashMocks.listAgentSlashCommands).not.toHaveBeenCalled();

    // disabled=true 时即使输入 / 也不激活
    act(() => {
      result.current.handleTextareaChange("/re", 3);
    });
    rerender({ value: "/re", disabled: true });
    expect(slashMocks.listAgentSlashCommands).not.toHaveBeenCalled();
    expect(slashMocks.subscribeAgentSessionStream).not.toHaveBeenCalled();

    // 首次启用且首行输入 / 激活拉取
    act(() => {
      result.current.handleTextareaChange("/", 1);
    });
    rerender({ value: "/", disabled: false });
    await waitFor(() => {
      expect(slashMocks.listAgentSlashCommands).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(result.current.menuProps.commands.map((c) => c.name)).toEqual([
        "review",
      ]);
    });

    // 同 contextKey 清空后 sticky 保持，且流式监听仍挂载
    act(() => {
      result.current.handleTextareaChange("", 0);
    });
    rerender({ value: "", disabled: false });
    expect(slashMocks.streamHandler).not.toBeNull();
    expect(slashMocks.listAgentSlashCommands).toHaveBeenCalledTimes(1);

    // 再次键入 / 命中缓存零重复 IPC
    act(() => {
      result.current.handleTextareaChange("/re", 3);
    });
    rerender({ value: "/re", disabled: false });
    expect(result.current.menuProps.commands.map((c) => c.name)).toEqual([
      "review",
    ]);
    expect(slashMocks.listAgentSlashCommands).toHaveBeenCalledTimes(1);

    // 已激活后切换 disabled=true 仍须断开 slash 拉取与流式订阅
    rerender({ value: "/re", disabled: true });
    await waitFor(() => {
      expect(slashMocks.streamHandler).toBeNull();
    });
    expect(slashMocks.listAgentSlashCommands).toHaveBeenCalledTimes(1);
  });

  it("available_commands_updated 覆写缓存，卸载重挂载后敲 / 直接展示最新命令", async () => {
    const ref = { current: null };
    const first = renderHook(
      ({ value }: { value: string }) =>
        useComposerTriggerMenu({
          textareaRef: ref,
          value,
          onChangeValue: vi.fn(),
          agentType: "antigravity",
          projectId: 1,
          sessionId: 42,
          agentProfileId: 5,
          workspacePath: "/repo",
        }),
      { initialProps: { value: "/" } },
    );

    await waitFor(() => {
      expect(slashMocks.streamHandler).not.toBeNull();
    });
    await waitFor(() => {
      expect(
        first.result.current.menuProps.commands.map((c) => c.name),
      ).toEqual(["review"]);
    });

    await act(async () => {
      slashMocks.streamHandler?.({
        projectId: 1,
        sessionId: 42,
        seq: 1,
        epoch: "e1",
        event: {
          type: "available_commands_updated",
          commands: [makeCommand("live-plan")],
        },
      });
    });
    expect(first.result.current.menuProps.commands.map((c) => c.name)).toEqual([
      "live-plan",
    ]);
    first.unmount();

    const second = renderHook(() =>
      useComposerTriggerMenu({
        textareaRef: ref,
        value: "/",
        onChangeValue: vi.fn(),
        agentType: "antigravity",
        projectId: 1,
        sessionId: 42,
        agentProfileId: 5,
        workspacePath: "/repo",
      }),
    );
    await waitFor(() => {
      expect(
        second.result.current.menuProps.commands.map((c) => c.name),
      ).toEqual(["live-plan"]);
    });
    expect(slashMocks.listAgentSlashCommands).toHaveBeenCalledTimes(1);
  });

  it("A -> B -> A 切换上下文复位 slash 激活态，且以 / 直接切入新上下文时立即激活", async () => {
    const ref = { current: null };
    const { rerender, result } = renderHook(
      (props: {
        value: string;
        agentType: AgentType;
        sessionId: number;
        agentProfileId: number;
      }) =>
        useComposerTriggerMenu({
          textareaRef: ref,
          value: props.value,
          onChangeValue: vi.fn(),
          agentType: props.agentType,
          projectId: 1,
          sessionId: props.sessionId,
          agentProfileId: props.agentProfileId,
          workspacePath: "/repo",
        }),
      {
        initialProps: {
          value: "/",
          agentType: "codex" as AgentType,
          sessionId: 10,
          agentProfileId: 1,
        },
      },
    );

    await waitFor(() => {
      expect(slashMocks.listAgentSlashCommands).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(result.current.menuProps.commands.map((c) => c.name)).toEqual([
        "review",
      ]);
    });

    // 清空后切到 B（sessionId=20）再切回 A（sessionId=10）：均不触发新拉取或订阅
    slashMocks.listAgentSlashCommands.mockClear();
    slashMocks.subscribeAgentSessionStream.mockClear();
    rerender({
      value: "",
      agentType: "codex",
      sessionId: 20,
      agentProfileId: 1,
    });
    rerender({
      value: "",
      agentType: "codex",
      sessionId: 10,
      agentProfileId: 1,
    });
    expect(slashMocks.listAgentSlashCommands).not.toHaveBeenCalled();
    expect(slashMocks.subscribeAgentSessionStream).not.toHaveBeenCalled();

    // 以 / 直接切入 B 时立即激活 B
    rerender({
      value: "/",
      agentType: "claude",
      sessionId: 20,
      agentProfileId: 2,
    });
    await waitFor(() => {
      expect(slashMocks.listAgentSlashCommands).toHaveBeenCalledWith({
        projectId: 1,
        sessionId: 20,
        agentProfileId: 2,
        workspacePath: "/repo",
      });
    });
  });
});

describe("useAgentModels 与 useAgentTuiSessionResume 共享模型缓存", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearAgentModelsCacheForTest();
    sessionMocks.readAgentSessionTerminal.mockResolvedValue({
      sessionId: 10,
      snapshot: "",
      isActive: true,
    });
    sessionMocks.resumeAgentSession.mockResolvedValue({
      sessionId: 10,
      threadId: "t-10",
    });
  });

  it("并发挂载共享 in-flight，JSON -> TUI 与活跃 TUI 切回零重复 listAgentModels", async () => {
    const deferred = createDeferred<ListAgentModelsResult>();
    sessionMocks.listAgentModels.mockReturnValueOnce(deferred.promise);

    const modelsHook = renderHook(
      () =>
        useAgentModels({
          projectId: 1,
          sessionId: 10,
          enabled: true,
        }),
      { wrapper },
    );
    const tuiHook = renderHook(
      ({ isActive }: { isActive: boolean }) =>
        useAgentTuiSessionResume({
          projectId: 1,
          sessionId: 10,
          sessionStatus: "running",
          isActive,
        }),
      { wrapper, initialProps: { isActive: true } },
    );

    expect(sessionMocks.listAgentModels).toHaveBeenCalledTimes(1);

    await act(async () => {
      deferred.resolve(makeModelsResponse("gpt-5"));
    });
    await waitFor(() => {
      expect(modelsHook.result.current.models[0]?.modelId).toBe("gpt-5");
      expect(sessionMocks.readAgentSessionTerminal).toHaveBeenCalledTimes(1);
    });

    // 活跃 TUI 切走再切回：复用缓存不重发 listAgentModels
    tuiHook.rerender({ isActive: false });
    tuiHook.rerender({ isActive: true });
    await waitFor(() => {
      expect(sessionMocks.readAgentSessionTerminal).toHaveBeenCalledTimes(2);
    });
    expect(sessionMocks.listAgentModels).toHaveBeenCalledTimes(1);

    // 卸载后重新挂载 useAgentModels 同样复用缓存
    modelsHook.unmount();
    const remounted = renderHook(
      () =>
        useAgentModels({
          projectId: 1,
          sessionId: 10,
          enabled: true,
        }),
      { wrapper },
    );
    await waitFor(() => {
      expect(remounted.result.current.models[0]?.modelId).toBe("gpt-5");
    });
    expect(sessionMocks.listAgentModels).toHaveBeenCalledTimes(1);
  });

  it("refreshModels 走 listAgentProfileModels 时 prime 缓存；无 profile 或返回非法数据时 forceRefresh 穿透覆写缓存", async () => {
    sessionMocks.listAgentModels.mockResolvedValueOnce(
      makeModelsResponse("initial-model"),
    );
    sessionMocks.listAgentProfileModels.mockResolvedValueOnce(
      makeModelsResponse("profile-refreshed"),
    );

    const hook = renderHook(
      () =>
        useAgentModels({
          projectId: 1,
          sessionId: 10,
          agentProfileId: 7,
          enabled: true,
        }),
      { wrapper },
    );
    await waitFor(() => {
      expect(hook.result.current.models[0]?.modelId).toBe("initial-model");
    });

    await act(async () => {
      await hook.result.current.refreshModels();
    });
    expect(hook.result.current.models[0]?.modelId).toBe("profile-refreshed");

    // 卸载重挂命中 primed 缓存，不重复调用 listAgentModels
    hook.unmount();
    const afterPrime = renderHook(
      () =>
        useAgentModels({
          projectId: 1,
          sessionId: 10,
          enabled: true,
        }),
      { wrapper },
    );
    await waitFor(() => {
      expect(afterPrime.result.current.models[0]?.modelId).toBe(
        "profile-refreshed",
      );
    });
    expect(sessionMocks.listAgentModels).toHaveBeenCalledTimes(1);

    // 无 agentProfileId 时 refreshModels 走 forceRefresh 穿透覆写缓存
    sessionMocks.listAgentModels.mockResolvedValueOnce(
      makeModelsResponse("forced-session-refresh"),
    );
    await act(async () => {
      await afterPrime.result.current.refreshModels();
    });
    expect(afterPrime.result.current.models[0]?.modelId).toBe(
      "forced-session-refresh",
    );
    expect(sessionMocks.listAgentModels).toHaveBeenCalledTimes(2);

    afterPrime.unmount();
    const afterForce = renderHook(
      () =>
        useAgentModels({
          projectId: 1,
          sessionId: 10,
          enabled: true,
        }),
      { wrapper },
    );
    await waitFor(() => {
      expect(afterForce.result.current.models[0]?.modelId).toBe(
        "forced-session-refresh",
      );
    });
    expect(sessionMocks.listAgentModels).toHaveBeenCalledTimes(2);
  });

  it("refreshModels 期间切换 session 或卸载时不 prime 旧会话缓存", async () => {
    const profileDeferred = createDeferred<ListAgentModelsResult>();
    sessionMocks.listAgentModels
      .mockResolvedValueOnce(makeModelsResponse("s10-old"))
      .mockResolvedValueOnce(makeModelsResponse("s20-model"));
    sessionMocks.listAgentProfileModels.mockReturnValueOnce(
      profileDeferred.promise,
    );

    const hook = renderHook(
      ({ sessionId }: { sessionId: number }) =>
        useAgentModels({
          projectId: 1,
          sessionId,
          agentProfileId: 7,
          enabled: true,
        }),
      { wrapper, initialProps: { sessionId: 10 } },
    );
    await waitFor(() => {
      expect(hook.result.current.models[0]?.modelId).toBe("s10-old");
    });

    let refreshPromise!: Promise<void>;
    act(() => {
      refreshPromise = hook.result.current.refreshModels();
    });

    // 切换 session 使旧 refresh seq 过期
    hook.rerender({ sessionId: 20 });
    await waitFor(() => {
      expect(hook.result.current.models[0]?.modelId).toBe("s20-model");
    });

    await act(async () => {
      profileDeferred.resolve(makeModelsResponse("stale-prime"));
      await refreshPromise;
    });

    // 切回 session 10 仍为 s10-old 而非 stale-prime
    hook.rerender({ sessionId: 10 });
    await waitFor(() => {
      expect(hook.result.current.models[0]?.modelId).toBe("s10-old");
    });

    // 卸载时（requestSeq 未变但 mountedRef.current 为 false）也不 prime 缓存
    const unmountDeferred = createDeferred<ListAgentModelsResult>();
    sessionMocks.listAgentProfileModels.mockReturnValueOnce(
      unmountDeferred.promise,
    );
    let unmountRefresh!: Promise<void>;
    act(() => {
      unmountRefresh = hook.result.current.refreshModels();
    });
    hook.unmount();

    await act(async () => {
      unmountDeferred.resolve(makeModelsResponse("unmounted-prime"));
      await unmountRefresh;
    });

    const remountAfterUnmount = renderHook(
      () =>
        useAgentModels({
          projectId: 1,
          sessionId: 10,
          enabled: true,
        }),
      { wrapper },
    );
    await waitFor(() => {
      expect(remountAfterUnmount.result.current.models[0]?.modelId).toBe(
        "s10-old",
      );
    });
  });
});
