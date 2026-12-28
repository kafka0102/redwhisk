import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.fn();
const listenMock = vi.fn();

vi.mock("../commands/command-client", () => ({
  invokeCommand: (...args: unknown[]) => invokeCommandMock(...args),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => listenMock(...args),
}));

import {
  getSkillUsageRanking,
  SKILL_USAGE_UPDATED_EVENT,
  subscribeSkillUsageUpdated,
  type SkillUsageRankingResponse,
  type SkillUsageUpdatedEvent,
} from "./skill-usage-commands";

describe("skill-usage-commands", () => {
  beforeEach(() => {
    invokeCommandMock.mockReset();
    listenMock.mockReset();
  });

  it("getSkillUsageRanking invokes get_skill_usage_ranking with scene input", async () => {
    const response: SkillUsageRankingResponse = {
      scene: "issue_launch",
      recentUsage: [
        {
          skillKey: "tdd",
          skillName: "TDD",
          usageCount: 3,
          lastUsedAt: 1700000000000,
        },
      ],
      teamRoleSkills: [
        {
          skillKey: "review",
          skillName: "Review",
          memberCount: 2,
          requiredMemberCount: 1,
        },
      ],
    };
    invokeCommandMock.mockResolvedValueOnce(response);

    const result = await getSkillUsageRanking({ scene: "issue_launch" });

    expect(invokeCommandMock).toHaveBeenCalledWith("get_skill_usage_ranking", {
      input: { scene: "issue_launch" },
    });
    expect(result).toBe(response);
  });

  it("subscribeSkillUsageUpdated delivers payloads and unsubscribes safely", async () => {
    const unlisten = vi.fn();
    let capturedCallback:
      | ((event: { payload: SkillUsageUpdatedEvent }) => void)
      | undefined;

    listenMock.mockImplementationOnce(
      (
        _eventName: string,
        cb: (event: { payload: SkillUsageUpdatedEvent }) => void,
      ) => {
        capturedCallback = cb;
        return Promise.resolve(unlisten);
      },
    );

    const handler = vi.fn();
    const teardown = subscribeSkillUsageUpdated(handler);
    await Promise.resolve();

    expect(listenMock).toHaveBeenCalledWith(
      SKILL_USAGE_UPDATED_EVENT,
      expect.any(Function),
    );

    const payload: SkillUsageUpdatedEvent = { scene: "session_composer" };
    capturedCallback?.({ payload });
    expect(handler).toHaveBeenCalledWith(payload);

    teardown();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("subscribeSkillUsageUpdated unlistens immediately if teardown runs before listen resolves", async () => {
    let resolveListen!: (fn: () => void) => void;
    listenMock.mockImplementationOnce(
      () =>
        new Promise<() => void>((resolve) => {
          resolveListen = resolve;
        }),
    );

    const teardown = subscribeSkillUsageUpdated(vi.fn());
    teardown();

    const lateUnlisten = vi.fn();
    resolveListen(lateUnlisten);
    await Promise.resolve();

    expect(lateUnlisten).toHaveBeenCalledTimes(1);
  });
});
