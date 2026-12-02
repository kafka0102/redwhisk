import type { TFunction } from "i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentType } from "../agent-session-commands";

vi.mock("../agent-session-commands", () => ({
  steerAgentTurn: vi.fn(),
  sendAgentMessage: vi.fn(),
}));

const { sendAgentMessage, steerAgentTurn } =
  await import("../agent-session-commands");
const { canSteerRunningTurnForAgent, steerOrStartRunningTurn } =
  await import("./steer-running-turn");

const steerAgentTurnMock = vi.mocked(steerAgentTurn);
const sendAgentMessageMock = vi.mocked(sendAgentMessage);

const fakeT = ((key: string) => key) as unknown as TFunction;

const EXPECTED_STEER_SUPPORT: Record<AgentType, boolean> = {
  codex: true,
  antigravity: true,
  grok: true,
  claude: false,
  claude_code: false,
  opencode: false,
  deepseek: false,
};

beforeEach(() => {
  steerAgentTurnMock.mockReset();
  steerAgentTurnMock.mockResolvedValue(undefined);
  sendAgentMessageMock.mockReset();
  sendAgentMessageMock.mockResolvedValue(undefined);
});

describe("canSteerRunningTurnForAgent", () => {
  it.each(
    Object.entries(EXPECTED_STEER_SUPPORT) as Array<[AgentType, boolean]>,
  )("对于 %s 返回 %s", (agentType, expected) => {
    expect(canSteerRunningTurnForAgent(agentType)).toBe(expected);
  });
});

describe("steerOrStartRunningTurn", () => {
  it("steerAgentTurn 成功时返回 steered 且不新开一轮", async () => {
    const onBeforeSend = vi.fn().mockResolvedValue(undefined);
    const onMessageSent = vi.fn();

    const outcome = await steerOrStartRunningTurn({
      projectId: 1,
      sessionId: 10,
      message: "插进这一轮",
      attachments: [],
      onBeforeSend,
      onMessageSent,
      t: fakeT,
    });

    expect(outcome).toEqual({ kind: "steered" });
    expect(onBeforeSend).toHaveBeenCalledTimes(1);
    expect(steerAgentTurnMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
      message: "插进这一轮",
      attachments: [],
    });
    expect(sendAgentMessageMock).not.toHaveBeenCalled();
    expect(onMessageSent).toHaveBeenCalledWith("插进这一轮");
  });

  it("遇到 noSteerableTurn 时回落调用 sendAgentMessage 并返回 started", async () => {
    steerAgentTurnMock.mockRejectedValueOnce({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: "没有可插入的 Turn。",
      reason: "noSteerableTurn",
    });
    const onMessageSent = vi.fn();

    const outcome = await steerOrStartRunningTurn({
      projectId: 1,
      sessionId: 10,
      message: "改开新一轮",
      attachments: [],
      onMessageSent,
      t: fakeT,
    });

    expect(outcome).toEqual({ kind: "started" });
    expect(sendAgentMessageMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 10,
      message: "改开新一轮",
      attachments: [],
    });
    expect(onMessageSent).toHaveBeenCalledWith("改开新一轮");
  });

  it("遇到 turnSteerRejected 时回落 queue", async () => {
    steerAgentTurnMock.mockRejectedValueOnce({
      code: "AGENT_SESSION_STREAM_FAILED",
      message: "Turn 插入失败：Method not found",
      reason: "turnSteerRejected",
    });
    const onMessageSent = vi.fn();

    const outcome = await steerOrStartRunningTurn({
      projectId: 1,
      sessionId: 10,
      message: "退回排队",
      attachments: [],
      onMessageSent,
      t: fakeT,
    });

    expect(outcome).toEqual({ kind: "queue" });
    expect(sendAgentMessageMock).not.toHaveBeenCalled();
    expect(onMessageSent).not.toHaveBeenCalled();
  });

  it("noSteerableTurn 回落 sendAgentMessage 失败时返回 failed", async () => {
    steerAgentTurnMock.mockRejectedValueOnce({
      code: "AGENT_SESSION_VALIDATION_FAILED",
      message: "没有可插入的 Turn。",
      reason: "noSteerableTurn",
    });
    sendAgentMessageMock.mockRejectedValueOnce(new Error("网络错误"));
    const onMessageSent = vi.fn();

    const outcome = await steerOrStartRunningTurn({
      projectId: 1,
      sessionId: 10,
      message: "发送失败",
      attachments: [],
      onMessageSent,
      t: fakeT,
    });

    expect(outcome).toEqual({ kind: "failed", message: "网络错误" });
    expect(onMessageSent).not.toHaveBeenCalled();
  });
});
