import { describe, expect, it } from "vitest";

import {
  AGENT_SESSION_CONTROL_EVENT,
  isAgentSessionControlEventEnvelope,
} from "./agent-control-events";

describe("agent-control-events", () => {
  it("事件名常量与后端 kebab-case 契约一致", () => {
    expect(AGENT_SESSION_CONTROL_EVENT).toBe("agent-session-control-event");
  });

  it("接受四类合法控制事件载荷", () => {
    const base = {
      projectId: 1,
      sessionId: 2,
      seq: 3,
      epoch: "epoch-1",
    };

    expect(
      isAgentSessionControlEventEnvelope({
        ...base,
        event: {
          type: "permission_requested",
          request: {
            id: "req-1",
            kind: "tool",
            title: "Run tests",
            actions: [],
          },
        },
      }),
    ).toBe(true);

    expect(
      isAgentSessionControlEventEnvelope({
        ...base,
        event: {
          type: "permission_resolved",
          requestId: "req-1",
        },
      }),
    ).toBe(true);

    expect(
      isAgentSessionControlEventEnvelope({
        ...base,
        event: {
          type: "turn_completed",
          turnId: "turn-1",
        },
      }),
    ).toBe(true);

    expect(
      isAgentSessionControlEventEnvelope({
        ...base,
        event: {
          type: "turn_completed",
          turnId: null,
        },
      }),
    ).toBe(true);

    expect(
      isAgentSessionControlEventEnvelope({
        ...base,
        event: {
          type: "turn_failed",
          turnId: null,
          error: "boom",
        },
      }),
    ).toBe(true);
  });

  it("拒绝非对象、缺失外壳字段、非控制事件及畸形字段", () => {
    const validBase = {
      projectId: 1,
      sessionId: 2,
      seq: 3,
      epoch: "epoch-1",
    };

    expect(isAgentSessionControlEventEnvelope(null)).toBe(false);
    expect(isAgentSessionControlEventEnvelope("bad")).toBe(false);
    expect(isAgentSessionControlEventEnvelope([])).toBe(false);
    const validEnvelope = {
      ...validBase,
      event: { type: "turn_completed", turnId: null },
    };
    expect(
      isAgentSessionControlEventEnvelope(
        Object.assign(() => undefined, validEnvelope),
      ),
    ).toBe(false);
    expect(
      isAgentSessionControlEventEnvelope(Object.assign([], validEnvelope)),
    ).toBe(false);

    expect(
      isAgentSessionControlEventEnvelope({
        ...validBase,
        projectId: "1",
        event: { type: "turn_completed", turnId: null },
      }),
    ).toBe(false);
    expect(
      isAgentSessionControlEventEnvelope({
        ...validBase,
        sessionId: "2",
        event: { type: "turn_completed", turnId: null },
      }),
    ).toBe(false);
    expect(
      isAgentSessionControlEventEnvelope({
        ...validBase,
        seq: "3",
        event: { type: "turn_completed", turnId: null },
      }),
    ).toBe(false);
    expect(
      isAgentSessionControlEventEnvelope({
        ...validBase,
        epoch: 123,
        event: { type: "turn_completed", turnId: null },
      }),
    ).toBe(false);

    expect(
      isAgentSessionControlEventEnvelope({
        ...validBase,
        event: null,
      }),
    ).toBe(false);
    expect(
      isAgentSessionControlEventEnvelope({
        ...validBase,
        event: { type: "timeline", seq: 1, timestamp: 1, item: {} },
      }),
    ).toBe(false);
    expect(
      isAgentSessionControlEventEnvelope({
        ...validBase,
        event: { type: "permission_requested", request: null },
      }),
    ).toBe(false);
    expect(
      isAgentSessionControlEventEnvelope({
        ...validBase,
        event: {
          type: "permission_requested",
          request: { id: 1, kind: "tool", actions: [] },
        },
      }),
    ).toBe(false);
    expect(
      isAgentSessionControlEventEnvelope({
        ...validBase,
        event: {
          type: "permission_requested",
          request: { id: "req-1", kind: 1, actions: [] },
        },
      }),
    ).toBe(false);
    expect(
      isAgentSessionControlEventEnvelope({
        ...validBase,
        event: {
          type: "permission_requested",
          request: { id: "req-1", kind: "tool", actions: "bad" },
        },
      }),
    ).toBe(false);
    expect(
      isAgentSessionControlEventEnvelope({
        ...validBase,
        event: { type: "permission_resolved", requestId: 99 },
      }),
    ).toBe(false);
    expect(
      isAgentSessionControlEventEnvelope({
        ...validBase,
        event: { type: "turn_completed", turnId: 123 },
      }),
    ).toBe(false);
    expect(
      isAgentSessionControlEventEnvelope({
        ...validBase,
        event: { type: "turn_failed", turnId: 123, error: "boom" },
      }),
    ).toBe(false);
    expect(
      isAgentSessionControlEventEnvelope({
        ...validBase,
        event: { type: "turn_failed", turnId: "t1", error: 404 },
      }),
    ).toBe(false);
  });
});
