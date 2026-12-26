import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ListAgentModelsResult } from "../agent-stream-types";
import type { ListAgentSlashCommandsResponse } from "../agent-slash-commands";
import {
  AGENT_MODELS_CACHE_TTL_MS,
  MAX_AGENT_MODELS_CACHE_ENTRIES,
  clearAgentModelsCacheForProject,
  clearAgentModelsCacheForSession,
  clearAgentModelsCacheForTest,
  fetchAgentModelsCached,
  getAgentModelsVersionEntryCountForTest,
  primeAgentModelsCache,
} from "./agent-models-cache";
import {
  AGENT_SLASH_COMMANDS_CACHE_TTL_MS,
  MAX_AGENT_SLASH_COMMANDS_CACHE_ENTRIES,
  clearAgentSlashCommandsCacheForProject,
  clearAgentSlashCommandsCacheForSession,
  clearAgentSlashCommandsCacheForTest,
  fetchAgentSlashCommandsCached,
  getAgentSlashCommandsVersionEntryCountForTest,
  writeAgentSlashCommandsCache,
} from "./agent-slash-commands-cache";

const commandMocks = vi.hoisted(() => ({
  listAgentModels: vi.fn(),
  listAgentSlashCommands: vi.fn(),
}));

vi.mock("../agent-session-commands", () => ({
  listAgentModels: commandMocks.listAgentModels,
}));

vi.mock("../agent-slash-commands", () => ({
  listAgentSlashCommands: commandMocks.listAgentSlashCommands,
}));

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeModelsResult(modelId: string): ListAgentModelsResult {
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

function makeSlashResult(
  name: string,
  availability: ListAgentSlashCommandsResponse["availability"] = "ready",
): ListAgentSlashCommandsResponse {
  return {
    commands: [
      {
        name,
        description: `${name} desc`,
        inputHint: null,
        source: "built_in",
      },
    ],
    availability,
  };
}

describe("agent-models-cache", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T00:00:00.000Z"));
    commandMocks.listAgentModels.mockReset();
    clearAgentModelsCacheForTest();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("按 projectId:sessionId 在 TTL 内命中缓存，到期后重新拉取，不同作用域隔离", async () => {
    commandMocks.listAgentModels
      .mockResolvedValueOnce(makeModelsResult("m-1"))
      .mockResolvedValueOnce(makeModelsResult("m-2"))
      .mockResolvedValueOnce(makeModelsResult("m-1-fresh"));

    const first = await fetchAgentModelsCached({ projectId: 1, sessionId: 10 });
    expect(first.models[0].modelId).toBe("m-1");
    expect(commandMocks.listAgentModels).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(AGENT_MODELS_CACHE_TTL_MS - 1);
    const hit = await fetchAgentModelsCached({ projectId: 1, sessionId: 10 });
    expect(hit.models[0].modelId).toBe("m-1");
    expect(commandMocks.listAgentModels).toHaveBeenCalledTimes(1);

    // 不同 sessionId 独立请求
    const other = await fetchAgentModelsCached({ projectId: 1, sessionId: 20 });
    expect(other.models[0].modelId).toBe("m-2");
    expect(commandMocks.listAgentModels).toHaveBeenCalledTimes(2);

    // 推进至刚好达到 TTL 后过期重拉
    vi.advanceTimersByTime(1);
    const expired = await fetchAgentModelsCached({
      projectId: 1,
      sessionId: 10,
    });
    expect(expired.models[0].modelId).toBe("m-1-fresh");
    expect(commandMocks.listAgentModels).toHaveBeenCalledTimes(3);
  });

  it("同作用域并发 in-flight Promise 去重，失败不缓存且允许重试", async () => {
    const deferred = createDeferred<ListAgentModelsResult>();
    commandMocks.listAgentModels.mockReturnValueOnce(deferred.promise);

    const p1 = fetchAgentModelsCached({ projectId: 1, sessionId: 10 });
    const p2 = fetchAgentModelsCached({ projectId: 1, sessionId: 10 });
    expect(commandMocks.listAgentModels).toHaveBeenCalledTimes(1);

    deferred.reject(new Error("network down"));
    await expect(p1).rejects.toThrow("network down");
    await expect(p2).rejects.toThrow("network down");

    commandMocks.listAgentModels.mockResolvedValueOnce(
      makeModelsResult("recovered"),
    );
    const retry = await fetchAgentModelsCached({ projectId: 1, sessionId: 10 });
    expect(retry.models[0].modelId).toBe("recovered");
    expect(commandMocks.listAgentModels).toHaveBeenCalledTimes(2);
  });

  it("forceRefresh 跳过缓存与已有 in-flight 复用并覆写缓存，且慢旧请求不覆写新值", async () => {
    const slowInitial = createDeferred<ListAgentModelsResult>();
    const fastForced = createDeferred<ListAgentModelsResult>();
    commandMocks.listAgentModels
      .mockReturnValueOnce(slowInitial.promise)
      .mockReturnValueOnce(fastForced.promise);

    const initialPromise = fetchAgentModelsCached({
      projectId: 1,
      sessionId: 10,
    });
    const forcedPromise = fetchAgentModelsCached(
      { projectId: 1, sessionId: 10 },
      { forceRefresh: true },
    );
    expect(commandMocks.listAgentModels).toHaveBeenCalledTimes(2);

    fastForced.resolve(makeModelsResult("forced-model"));
    expect((await forcedPromise).models[0].modelId).toBe("forced-model");

    // 慢旧请求晚到，不应覆写强制刷新的缓存
    slowInitial.resolve(makeModelsResult("stale-initial"));
    expect((await initialPromise).models[0].modelId).toBe("stale-initial");

    const cached = await fetchAgentModelsCached({
      projectId: 1,
      sessionId: 10,
    });
    expect(cached.models[0].modelId).toBe("forced-model");
    expect(commandMocks.listAgentModels).toHaveBeenCalledTimes(2);

    // 已命中缓存时传 forceRefresh 仍穿透重发
    commandMocks.listAgentModels.mockResolvedValueOnce(
      makeModelsResult("forced-again"),
    );
    const forcedAgain = await fetchAgentModelsCached(
      { projectId: 1, sessionId: 10 },
      { forceRefresh: true },
    );
    expect(forcedAgain.models[0].modelId).toBe("forced-again");
    expect(commandMocks.listAgentModels).toHaveBeenCalledTimes(3);
  });

  it("primeAgentModelsCache 同步写入刷新 TTL 并阻止在途旧请求覆写", async () => {
    const inFlight = createDeferred<ListAgentModelsResult>();
    commandMocks.listAgentModels.mockReturnValueOnce(inFlight.promise);

    const pending = fetchAgentModelsCached({ projectId: 1, sessionId: 10 });
    primeAgentModelsCache(
      { projectId: 1, sessionId: 10 },
      makeModelsResult("primed-model"),
    );

    inFlight.resolve(makeModelsResult("older-inflight"));
    await pending;

    const hit = await fetchAgentModelsCached({ projectId: 1, sessionId: 10 });
    expect(hit.models[0].modelId).toBe("primed-model");
    expect(commandMocks.listAgentModels).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(AGENT_MODELS_CACHE_TTL_MS - 1);
    const stillHit = await fetchAgentModelsCached({
      projectId: 1,
      sessionId: 10,
    });
    expect(stillHit.models[0].modelId).toBe("primed-model");
    expect(commandMocks.listAgentModels).toHaveBeenCalledTimes(1);
  });

  it("项目/会话清理按精确边界执行，且 epoch 阻止清理前在途请求陈旧回写与误删新在途", async () => {
    commandMocks.listAgentModels
      .mockResolvedValueOnce(makeModelsResult("p1-s1"))
      .mockResolvedValueOnce(makeModelsResult("p1-s10"))
      .mockResolvedValueOnce(makeModelsResult("p10-s1"));

    await fetchAgentModelsCached({ projectId: 1, sessionId: 1 });
    await fetchAgentModelsCached({ projectId: 1, sessionId: 10 });
    await fetchAgentModelsCached({ projectId: 10, sessionId: 1 });

    // 清理 session 1 不误清 session 10，但清掉所有 project 的 session 1
    clearAgentModelsCacheForSession(1);
    commandMocks.listAgentModels
      .mockResolvedValueOnce(makeModelsResult("p1-s1-new"))
      .mockResolvedValueOnce(makeModelsResult("p10-s1-new"));

    expect(
      (await fetchAgentModelsCached({ projectId: 1, sessionId: 10 })).models[0]
        .modelId,
    ).toBe("p1-s10");
    expect(
      (await fetchAgentModelsCached({ projectId: 1, sessionId: 1 })).models[0]
        .modelId,
    ).toBe("p1-s1-new");
    expect(
      (await fetchAgentModelsCached({ projectId: 10, sessionId: 1 })).models[0]
        .modelId,
    ).toBe("p10-s1-new");

    // 清理 project 1 不误清 project 10
    clearAgentModelsCacheForProject(1);
    commandMocks.listAgentModels.mockResolvedValueOnce(
      makeModelsResult("p1-s10-after-proj-clear"),
    );
    expect(
      (await fetchAgentModelsCached({ projectId: 10, sessionId: 1 })).models[0]
        .modelId,
    ).toBe("p10-s1-new");
    expect(
      (await fetchAgentModelsCached({ projectId: 1, sessionId: 10 })).models[0]
        .modelId,
    ).toBe("p1-s10-after-proj-clear");

    // epoch 防陈旧回写且不删除清理后的新 in-flight
    const oldReq = createDeferred<ListAgentModelsResult>();
    const newReq = createDeferred<ListAgentModelsResult>();
    commandMocks.listAgentModels
      .mockReturnValueOnce(oldReq.promise)
      .mockReturnValueOnce(newReq.promise);

    const oldPromise = fetchAgentModelsCached({ projectId: 2, sessionId: 20 });
    clearAgentModelsCacheForSession(20);
    const newPromise1 = fetchAgentModelsCached({ projectId: 2, sessionId: 20 });
    oldReq.resolve(makeModelsResult("stale-after-clear"));
    await oldPromise;

    // 新请求仍在途时再次请求应复用 newReq 而非重发
    const newPromise2 = fetchAgentModelsCached({ projectId: 2, sessionId: 20 });
    expect(commandMocks.listAgentModels).toHaveBeenCalledTimes(8);
    newReq.resolve(makeModelsResult("fresh-after-clear"));
    expect((await newPromise1).models[0].modelId).toBe("fresh-after-clear");
    expect((await newPromise2).models[0].modelId).toBe("fresh-after-clear");

    const cached = await fetchAgentModelsCached({
      projectId: 2,
      sessionId: 20,
    });
    expect(cached.models[0].modelId).toBe("fresh-after-clear");
    expect(commandMocks.listAgentModels).toHaveBeenCalledTimes(8);

    // 清理后旧请求 resolve 也不写入空缓存
    const dangling = createDeferred<ListAgentModelsResult>();
    commandMocks.listAgentModels.mockReturnValueOnce(dangling.promise);
    const danglingPromise = fetchAgentModelsCached({
      projectId: 3,
      sessionId: 30,
    });
    clearAgentModelsCacheForProject(3);
    dangling.resolve(makeModelsResult("ghost"));
    await danglingPromise;

    commandMocks.listAgentModels.mockResolvedValueOnce(
      makeModelsResult("fresh-3"),
    );
    expect(
      (await fetchAgentModelsCached({ projectId: 3, sessionId: 30 })).models[0]
        .modelId,
    ).toBe("fresh-3");
  });

  it("LRU 超过 200 条淘汰最旧未访问项，且命中缓存刷新访问序", async () => {
    for (let i = 0; i < MAX_AGENT_MODELS_CACHE_ENTRIES; i += 1) {
      commandMocks.listAgentModels.mockResolvedValueOnce(
        makeModelsResult(`m-${i}`),
      );
      await fetchAgentModelsCached({ projectId: 1, sessionId: i });
    }

    // 命中 sessionId=0 刷新 LRU 序，使 sessionId=1 成为最旧条目
    await fetchAgentModelsCached({ projectId: 1, sessionId: 0 });
    expect(commandMocks.listAgentModels).toHaveBeenCalledTimes(
      MAX_AGENT_MODELS_CACHE_ENTRIES,
    );

    commandMocks.listAgentModels.mockResolvedValueOnce(
      makeModelsResult("m-200"),
    );
    await fetchAgentModelsCached({ projectId: 1, sessionId: 200 });

    // sessionId=0 仍在缓存
    expect(
      (await fetchAgentModelsCached({ projectId: 1, sessionId: 0 })).models[0]
        .modelId,
    ).toBe("m-0");
    expect(commandMocks.listAgentModels).toHaveBeenCalledTimes(
      MAX_AGENT_MODELS_CACHE_ENTRIES + 1,
    );

    // sessionId=1 已被淘汰，再次读取触发新 IPC
    commandMocks.listAgentModels.mockResolvedValueOnce(
      makeModelsResult("m-1-refetched"),
    );
    expect(
      (await fetchAgentModelsCached({ projectId: 1, sessionId: 1 })).models[0]
        .modelId,
    ).toBe("m-1-refetched");
    expect(commandMocks.listAgentModels).toHaveBeenCalledTimes(
      MAX_AGENT_MODELS_CACHE_ENTRIES + 2,
    );
  });

  it("失败后清理 latestVersionByKey 且连续失败不突破 LRU 200 上界", async () => {
    commandMocks.listAgentModels.mockRejectedValueOnce(new Error("single"));
    await expect(
      fetchAgentModelsCached({ projectId: 1, sessionId: 10 }),
    ).rejects.toThrow("single");
    expect(getAgentModelsVersionEntryCountForTest()).toBe(0);

    for (let i = 0; i < MAX_AGENT_MODELS_CACHE_ENTRIES + 50; i += 1) {
      commandMocks.listAgentModels.mockRejectedValueOnce(
        new Error(`fail-${i}`),
      );
      await expect(
        fetchAgentModelsCached({ projectId: 9, sessionId: i }),
      ).rejects.toThrow(`fail-${i}`);
    }
    expect(getAgentModelsVersionEntryCountForTest()).toBe(0);
  });

  it("成功写入或 forceRefresh 失败但原缓存存在时保留版本记录，且旧 v1 不误删 v2 或陈旧回写", async () => {
    // 成功写入后应保留 latestVersionByKey（!modelsCache.has(key) 为 false）
    commandMocks.listAgentModels.mockResolvedValueOnce(
      makeModelsResult("cached-v1"),
    );
    await fetchAgentModelsCached({ projectId: 1, sessionId: 10 });
    expect(getAgentModelsVersionEntryCountForTest()).toBe(1);

    // forceRefresh 失败但原缓存仍存在时，不误删受缓存保护的 key
    commandMocks.listAgentModels.mockRejectedValueOnce(
      new Error("refresh failed"),
    );
    await expect(
      fetchAgentModelsCached(
        { projectId: 1, sessionId: 10 },
        { forceRefresh: true },
      ),
    ).rejects.toThrow("refresh failed");
    expect(getAgentModelsVersionEntryCountForTest()).toBe(1);
    expect(
      (await fetchAgentModelsCached({ projectId: 1, sessionId: 10 })).models[0]
        .modelId,
    ).toBe("cached-v1");
    expect(commandMocks.listAgentModels).toHaveBeenCalledTimes(2);

    // 无缓存场景：有更新版本 v2 在途时，旧 v1 失败不误删 v2，v2 完成后仍可写入缓存
    clearAgentModelsCacheForTest();
    const oldReq = createDeferred<ListAgentModelsResult>();
    const newReq = createDeferred<ListAgentModelsResult>();
    commandMocks.listAgentModels
      .mockReturnValueOnce(oldReq.promise)
      .mockReturnValueOnce(newReq.promise);

    const oldPromise = fetchAgentModelsCached({ projectId: 4, sessionId: 40 });
    clearAgentModelsCacheForSession(40);
    const newPromise = fetchAgentModelsCached({ projectId: 4, sessionId: 40 });
    oldReq.reject(new Error("stale failed"));
    await expect(oldPromise).rejects.toThrow("stale failed");
    expect(getAgentModelsVersionEntryCountForTest()).toBe(1);

    newReq.resolve(makeModelsResult("v2-fresh"));
    expect((await newPromise).models[0].modelId).toBe("v2-fresh");
    expect(
      (await fetchAgentModelsCached({ projectId: 4, sessionId: 40 })).models[0]
        .modelId,
    ).toBe("v2-fresh");
    expect(commandMocks.listAgentModels).toHaveBeenCalledTimes(4);

    // 无缓存场景：forceRefresh 的 v2 失败后删 v2，随后晚到的旧 v1 仍不会陈旧回写
    clearAgentModelsCacheForTest();
    const reqA = createDeferred<ListAgentModelsResult>();
    const reqB = createDeferred<ListAgentModelsResult>();
    commandMocks.listAgentModels
      .mockReturnValueOnce(reqA.promise)
      .mockReturnValueOnce(reqB.promise);

    const promiseA = fetchAgentModelsCached({ projectId: 6, sessionId: 60 });
    const promiseB = fetchAgentModelsCached(
      { projectId: 6, sessionId: 60 },
      { forceRefresh: true },
    );
    reqB.reject(new Error("forced failed"));
    await expect(promiseB).rejects.toThrow("forced failed");
    expect(getAgentModelsVersionEntryCountForTest()).toBe(0);

    reqA.resolve(makeModelsResult("stale-a"));
    expect((await promiseA).models[0].modelId).toBe("stale-a");
    expect(getAgentModelsVersionEntryCountForTest()).toBe(0);

    commandMocks.listAgentModels.mockResolvedValueOnce(
      makeModelsResult("fresh-after-ab"),
    );
    expect(
      (await fetchAgentModelsCached({ projectId: 6, sessionId: 60 })).models[0]
        .modelId,
    ).toBe("fresh-after-ab");
  });
});

describe("agent-slash-commands-cache", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T00:00:00.000Z"));
    commandMocks.listAgentSlashCommands.mockReset();
    clearAgentSlashCommandsCacheForTest();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("按 projectId::sessionId::agentProfileId::workspacePath 缓存并归一化缺省字段，TTL 过期重拉", async () => {
    commandMocks.listAgentSlashCommands
      .mockResolvedValueOnce(makeSlashResult("draft-cmd"))
      .mockResolvedValueOnce(makeSlashResult("wt-cmd"))
      .mockResolvedValueOnce(makeSlashResult("draft-fresh"));

    // 缺省可选参数与显式 null 共享同一缓存键
    const first = await fetchAgentSlashCommandsCached({ projectId: 1 });
    expect(first.commands[0].name).toBe("draft-cmd");
    const second = await fetchAgentSlashCommandsCached({
      projectId: 1,
      sessionId: null,
      agentProfileId: null,
      workspacePath: null,
    });
    expect(second.commands[0].name).toBe("draft-cmd");
    expect(commandMocks.listAgentSlashCommands).toHaveBeenCalledTimes(1);
    expect(commandMocks.listAgentSlashCommands).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: null,
      agentProfileId: null,
      workspacePath: null,
    });

    // 不同 workspacePath 独立缓存
    const wt = await fetchAgentSlashCommandsCached({
      projectId: 1,
      sessionId: null,
      agentProfileId: null,
      workspacePath: "/repo/wt",
    });
    expect(wt.commands[0].name).toBe("wt-cmd");
    expect(commandMocks.listAgentSlashCommands).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(AGENT_SLASH_COMMANDS_CACHE_TTL_MS - 1);
    expect(
      (await fetchAgentSlashCommandsCached({ projectId: 1 })).commands[0].name,
    ).toBe("draft-cmd");
    expect(commandMocks.listAgentSlashCommands).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(1);
    expect(
      (await fetchAgentSlashCommandsCached({ projectId: 1 })).commands[0].name,
    ).toBe("draft-fresh");
    expect(commandMocks.listAgentSlashCommands).toHaveBeenCalledTimes(3);
  });

  it("pending_connection 与失败均不缓存；unsupported 与 ready 缓存；并发 in-flight 去重", async () => {
    const pendingDeferred = createDeferred<ListAgentSlashCommandsResponse>();
    commandMocks.listAgentSlashCommands.mockReturnValueOnce(
      pendingDeferred.promise,
    );

    const p1 = fetchAgentSlashCommandsCached({ projectId: 1, sessionId: 5 });
    const p2 = fetchAgentSlashCommandsCached({ projectId: 1, sessionId: 5 });
    expect(commandMocks.listAgentSlashCommands).toHaveBeenCalledTimes(1);

    pendingDeferred.resolve(makeSlashResult("pending", "pending_connection"));
    expect((await p1).availability).toBe("pending_connection");
    expect((await p2).availability).toBe("pending_connection");

    // pending_connection 不缓存 -> 再次调用重新拉取，本次 reject 也不缓存
    commandMocks.listAgentSlashCommands.mockRejectedValueOnce(
      new Error("boom"),
    );
    await expect(
      fetchAgentSlashCommandsCached({ projectId: 1, sessionId: 5 }),
    ).rejects.toThrow("boom");
    expect(commandMocks.listAgentSlashCommands).toHaveBeenCalledTimes(2);

    // unsupported 可缓存
    commandMocks.listAgentSlashCommands.mockResolvedValueOnce({
      commands: [],
      availability: "unsupported",
    });
    const unsupported = await fetchAgentSlashCommandsCached({
      projectId: 1,
      sessionId: 5,
    });
    expect(unsupported.availability).toBe("unsupported");
    const unsupportedHit = await fetchAgentSlashCommandsCached({
      projectId: 1,
      sessionId: 5,
    });
    expect(unsupportedHit.availability).toBe("unsupported");
    expect(commandMocks.listAgentSlashCommands).toHaveBeenCalledTimes(3);
  });

  it("writeAgentSlashCommandsCache 覆写并刷新 TTL，忽略 pending_connection，且阻止旧在途请求覆写", async () => {
    const inFlight = createDeferred<ListAgentSlashCommandsResponse>();
    commandMocks.listAgentSlashCommands.mockReturnValueOnce(inFlight.promise);

    const pending = fetchAgentSlashCommandsCached({
      projectId: 1,
      sessionId: 42,
      agentProfileId: 7,
      workspacePath: "/repo",
    });

    writeAgentSlashCommandsCache(
      {
        projectId: 1,
        sessionId: 42,
        agentProfileId: 7,
        workspacePath: "/repo",
      },
      makeSlashResult("live-cmd", "ready"),
    );

    // 传入 pending_connection 不覆写已有 ready 缓存
    writeAgentSlashCommandsCache(
      {
        projectId: 1,
        sessionId: 42,
        agentProfileId: 7,
        workspacePath: "/repo",
      },
      makeSlashResult("ignored", "pending_connection"),
    );

    inFlight.resolve(makeSlashResult("stale-fetch", "ready"));
    await pending;

    vi.advanceTimersByTime(AGENT_SLASH_COMMANDS_CACHE_TTL_MS - 1);
    const hit = await fetchAgentSlashCommandsCached({
      projectId: 1,
      sessionId: 42,
      agentProfileId: 7,
      workspacePath: "/repo",
    });
    expect(hit.commands[0].name).toBe("live-cmd");
    expect(commandMocks.listAgentSlashCommands).toHaveBeenCalledTimes(1);
  });

  it("项目/会话清理按精确边界执行，且 epoch 阻止清理前在途请求陈旧回写与误删新在途", async () => {
    commandMocks.listAgentSlashCommands
      .mockResolvedValueOnce(makeSlashResult("p1-s1"))
      .mockResolvedValueOnce(makeSlashResult("p1-s10"))
      .mockResolvedValueOnce(makeSlashResult("p1-draft"))
      .mockResolvedValueOnce(makeSlashResult("p10-s1"));

    await fetchAgentSlashCommandsCached({ projectId: 1, sessionId: 1 });
    await fetchAgentSlashCommandsCached({ projectId: 1, sessionId: 10 });
    await fetchAgentSlashCommandsCached({ projectId: 1, sessionId: null });
    await fetchAgentSlashCommandsCached({ projectId: 10, sessionId: 1 });

    clearAgentSlashCommandsCacheForSession(1);
    commandMocks.listAgentSlashCommands
      .mockResolvedValueOnce(makeSlashResult("p1-s1-new"))
      .mockResolvedValueOnce(makeSlashResult("p10-s1-new"));

    expect(
      (await fetchAgentSlashCommandsCached({ projectId: 1, sessionId: 10 }))
        .commands[0].name,
    ).toBe("p1-s10");
    expect(
      (await fetchAgentSlashCommandsCached({ projectId: 1, sessionId: null }))
        .commands[0].name,
    ).toBe("p1-draft");
    expect(
      (await fetchAgentSlashCommandsCached({ projectId: 1, sessionId: 1 }))
        .commands[0].name,
    ).toBe("p1-s1-new");
    expect(
      (await fetchAgentSlashCommandsCached({ projectId: 10, sessionId: 1 }))
        .commands[0].name,
    ).toBe("p10-s1-new");

    clearAgentSlashCommandsCacheForProject(1);
    commandMocks.listAgentSlashCommands.mockResolvedValueOnce(
      makeSlashResult("p1-draft-new"),
    );
    expect(
      (await fetchAgentSlashCommandsCached({ projectId: 10, sessionId: 1 }))
        .commands[0].name,
    ).toBe("p10-s1-new");
    expect(
      (await fetchAgentSlashCommandsCached({ projectId: 1, sessionId: null }))
        .commands[0].name,
    ).toBe("p1-draft-new");

    const oldReq = createDeferred<ListAgentSlashCommandsResponse>();
    const newReq = createDeferred<ListAgentSlashCommandsResponse>();
    commandMocks.listAgentSlashCommands
      .mockReturnValueOnce(oldReq.promise)
      .mockReturnValueOnce(newReq.promise);

    const oldPromise = fetchAgentSlashCommandsCached({
      projectId: 2,
      sessionId: 20,
    });
    clearAgentSlashCommandsCacheForSession(20);
    const newPromise1 = fetchAgentSlashCommandsCached({
      projectId: 2,
      sessionId: 20,
    });
    oldReq.resolve(makeSlashResult("stale-after-clear"));
    await oldPromise;

    const newPromise2 = fetchAgentSlashCommandsCached({
      projectId: 2,
      sessionId: 20,
    });
    expect(commandMocks.listAgentSlashCommands).toHaveBeenCalledTimes(9);
    newReq.resolve(makeSlashResult("fresh-after-clear"));
    expect((await newPromise1).commands[0].name).toBe("fresh-after-clear");
    expect((await newPromise2).commands[0].name).toBe("fresh-after-clear");
    expect(
      (await fetchAgentSlashCommandsCached({ projectId: 2, sessionId: 20 }))
        .commands[0].name,
    ).toBe("fresh-after-clear");
    expect(commandMocks.listAgentSlashCommands).toHaveBeenCalledTimes(9);
  });

  it("LRU 超过 200 条淘汰最旧未访问项，命中缓存刷新访问序", async () => {
    for (let i = 0; i < MAX_AGENT_SLASH_COMMANDS_CACHE_ENTRIES; i += 1) {
      commandMocks.listAgentSlashCommands.mockResolvedValueOnce(
        makeSlashResult(`cmd-${i}`),
      );
      await fetchAgentSlashCommandsCached({ projectId: 1, sessionId: i });
    }

    await fetchAgentSlashCommandsCached({ projectId: 1, sessionId: 0 });
    expect(commandMocks.listAgentSlashCommands).toHaveBeenCalledTimes(
      MAX_AGENT_SLASH_COMMANDS_CACHE_ENTRIES,
    );

    commandMocks.listAgentSlashCommands.mockResolvedValueOnce(
      makeSlashResult("cmd-200"),
    );
    await fetchAgentSlashCommandsCached({ projectId: 1, sessionId: 200 });

    expect(
      (await fetchAgentSlashCommandsCached({ projectId: 1, sessionId: 0 }))
        .commands[0].name,
    ).toBe("cmd-0");
    expect(commandMocks.listAgentSlashCommands).toHaveBeenCalledTimes(
      MAX_AGENT_SLASH_COMMANDS_CACHE_ENTRIES + 1,
    );

    commandMocks.listAgentSlashCommands.mockResolvedValueOnce(
      makeSlashResult("cmd-1-refetched"),
    );
    expect(
      (await fetchAgentSlashCommandsCached({ projectId: 1, sessionId: 1 }))
        .commands[0].name,
    ).toBe("cmd-1-refetched");
    expect(commandMocks.listAgentSlashCommands).toHaveBeenCalledTimes(
      MAX_AGENT_SLASH_COMMANDS_CACHE_ENTRIES + 2,
    );
  });

  it("pending_connection 与失败后清理 latestVersionByKey 且不突破 LRU 200 上界", async () => {
    commandMocks.listAgentSlashCommands.mockResolvedValueOnce(
      makeSlashResult("pending", "pending_connection"),
    );
    await fetchAgentSlashCommandsCached({ projectId: 1, sessionId: 5 });
    expect(getAgentSlashCommandsVersionEntryCountForTest()).toBe(0);

    commandMocks.listAgentSlashCommands.mockRejectedValueOnce(
      new Error("single"),
    );
    await expect(
      fetchAgentSlashCommandsCached({ projectId: 1, sessionId: 6 }),
    ).rejects.toThrow("single");
    expect(getAgentSlashCommandsVersionEntryCountForTest()).toBe(0);

    for (let i = 0; i < MAX_AGENT_SLASH_COMMANDS_CACHE_ENTRIES + 50; i += 1) {
      if (i % 2 === 0) {
        commandMocks.listAgentSlashCommands.mockResolvedValueOnce(
          makeSlashResult(`pending-${i}`, "pending_connection"),
        );
        await fetchAgentSlashCommandsCached({ projectId: 9, sessionId: i });
      } else {
        commandMocks.listAgentSlashCommands.mockRejectedValueOnce(
          new Error(`fail-${i}`),
        );
        await expect(
          fetchAgentSlashCommandsCached({ projectId: 9, sessionId: i }),
        ).rejects.toThrow(`fail-${i}`);
      }
    }
    expect(getAgentSlashCommandsVersionEntryCountForTest()).toBe(0);
  });

  it("成功写入后保留版本记录，且旧 v1 失败或 pending_connection 不误删 v2 或陈旧回写", async () => {
    commandMocks.listAgentSlashCommands.mockResolvedValueOnce(
      makeSlashResult("cached-v1", "ready"),
    );
    await fetchAgentSlashCommandsCached({ projectId: 1, sessionId: 10 });
    expect(getAgentSlashCommandsVersionEntryCountForTest()).toBe(1);

    // 无缓存场景：有更新版本 v2 在途时，旧 v1 返回 pending_connection 不误删 v2
    clearAgentSlashCommandsCacheForTest();
    const oldPending = createDeferred<ListAgentSlashCommandsResponse>();
    const newReq1 = createDeferred<ListAgentSlashCommandsResponse>();
    commandMocks.listAgentSlashCommands
      .mockReturnValueOnce(oldPending.promise)
      .mockReturnValueOnce(newReq1.promise);

    const oldPendingPromise = fetchAgentSlashCommandsCached({
      projectId: 4,
      sessionId: 40,
    });
    clearAgentSlashCommandsCacheForSession(40);
    const newPromise1 = fetchAgentSlashCommandsCached({
      projectId: 4,
      sessionId: 40,
    });
    oldPending.resolve(makeSlashResult("stale-pending", "pending_connection"));
    await oldPendingPromise;
    expect(getAgentSlashCommandsVersionEntryCountForTest()).toBe(1);

    newReq1.resolve(makeSlashResult("v2-fresh", "ready"));
    expect((await newPromise1).commands[0].name).toBe("v2-fresh");
    expect(
      (await fetchAgentSlashCommandsCached({ projectId: 4, sessionId: 40 }))
        .commands[0].name,
    ).toBe("v2-fresh");
    expect(commandMocks.listAgentSlashCommands).toHaveBeenCalledTimes(3);

    // 无缓存场景：v2 失败后删 v2，随后晚到的旧 v1 resolve ready 仍不陈旧回写
    clearAgentSlashCommandsCacheForTest();
    const reqA = createDeferred<ListAgentSlashCommandsResponse>();
    const reqB = createDeferred<ListAgentSlashCommandsResponse>();
    commandMocks.listAgentSlashCommands
      .mockReturnValueOnce(reqA.promise)
      .mockReturnValueOnce(reqB.promise);

    const promiseA = fetchAgentSlashCommandsCached({
      projectId: 6,
      sessionId: 60,
    });
    clearAgentSlashCommandsCacheForSession(60);
    const promiseB = fetchAgentSlashCommandsCached({
      projectId: 6,
      sessionId: 60,
    });
    reqB.reject(new Error("v2 failed"));
    await expect(promiseB).rejects.toThrow("v2 failed");
    expect(getAgentSlashCommandsVersionEntryCountForTest()).toBe(0);

    reqA.resolve(makeSlashResult("stale-a", "ready"));
    expect((await promiseA).commands[0].name).toBe("stale-a");
    expect(getAgentSlashCommandsVersionEntryCountForTest()).toBe(0);

    commandMocks.listAgentSlashCommands.mockResolvedValueOnce(
      makeSlashResult("fresh-after-ab", "ready"),
    );
    expect(
      (await fetchAgentSlashCommandsCached({ projectId: 6, sessionId: 60 }))
        .commands[0].name,
    ).toBe("fresh-after-ab");

    // writeAgentSlashCommandsCache 写入后，旧在途 v1 失败也不误删受缓存保护的 key
    clearAgentSlashCommandsCacheForTest();
    const inFlight = createDeferred<ListAgentSlashCommandsResponse>();
    commandMocks.listAgentSlashCommands.mockReturnValueOnce(inFlight.promise);
    const inFlightPromise = fetchAgentSlashCommandsCached({
      projectId: 7,
      sessionId: 70,
    });
    writeAgentSlashCommandsCache(
      { projectId: 7, sessionId: 70 },
      makeSlashResult("live-cmd", "ready"),
    );
    inFlight.reject(new Error("stale in-flight failed"));
    await expect(inFlightPromise).rejects.toThrow("stale in-flight failed");
    expect(getAgentSlashCommandsVersionEntryCountForTest()).toBe(1);
    expect(
      (await fetchAgentSlashCommandsCached({ projectId: 7, sessionId: 70 }))
        .commands[0].name,
    ).toBe("live-cmd");
  });
});
