import { describe, expect, it } from "vitest";
import {
  isCompletedStandaloneSession,
  isSessionCompleted,
} from "./agent-session-completed";

describe("agent-session-completed", () => {
  it("仅将 issueId === null 且 status === closed 且处于 session-logs/archive 下的独立 session 判定为已完成", () => {
    expect(
      isCompletedStandaloneSession({
        issueId: null,
        status: "closed",
        logPath: "/tmp/projects/demo/session-logs/archive/project-1/s1.log",
      }),
    ).toBe(true);

    expect(
      isCompletedStandaloneSession({
        issueId: null,
        status: "closed",
        logPath: "C:\\data\\session-logs\\archive\\project-1\\s1.log",
      }),
    ).toBe(true);

    expect(
      isSessionCompleted({
        issueId: null,
        issueStatus: null,
        status: "closed",
        logPath: "/tmp/projects/demo/session-logs/archive/project-1/s1.log",
      }),
    ).toBe(true);
  });

  it("严格排除 null/undefined、非 null 的 issueId、stopped/crashed/running 及 runtime/ 下 closed", () => {
    expect(isCompletedStandaloneSession(null)).toBe(false);
    expect(isCompletedStandaloneSession(undefined)).toBe(false);
    expect(isSessionCompleted(null)).toBe(false);
    expect(isSessionCompleted(undefined)).toBe(false);

    // 缺少 issueId（undefined）或带关联 issueId 时，不得误判为独立已完成。
    expect(
      isCompletedStandaloneSession({
        status: "closed",
        logPath: "/tmp/demo/session-logs/archive/project-1/s1.log",
      }),
    ).toBe(false);
    expect(
      isCompletedStandaloneSession({
        issueId: 0,
        status: "closed",
        logPath: "/tmp/demo/session-logs/archive/project-1/s1.log",
      }),
    ).toBe(false);
    expect(
      isSessionCompleted({
        issueId: 8,
        issueStatus: "running",
        status: "closed",
        logPath: "/tmp/demo/session-logs/archive/project-1/s1.log",
      }),
    ).toBe(false);

    // stopped / crashed / running 即使带有 archive 路径也绝不判定为已完成。
    expect(
      isCompletedStandaloneSession({
        issueId: null,
        status: "stopped",
        logPath: "/tmp/demo/session-logs/archive/project-1/s1.log",
      }),
    ).toBe(false);
    expect(
      isCompletedStandaloneSession({
        issueId: null,
        status: "crashed",
        logPath: "/tmp/demo/session-logs/archive/project-1/s1.log",
      }),
    ).toBe(false);
    expect(
      isCompletedStandaloneSession({
        issueId: null,
        status: "running",
        logPath: "/tmp/demo/session-logs/archive/project-1/s1.log",
      }),
    ).toBe(false);

    // runtime 目录下 closed（如 TUI 正常 /exit）严禁误判为已完成。
    expect(
      isCompletedStandaloneSession({
        issueId: null,
        status: "closed",
        logPath: "/tmp/demo/session-logs/runtime/project-1/s1.log",
      }),
    ).toBe(false);
    expect(
      isCompletedStandaloneSession({
        issueId: null,
        status: "closed",
        logPath: null,
      }),
    ).toBe(false);
  });

  it("对 issueStatus === completed 的关联 Issue 会话返回 true", () => {
    expect(
      isSessionCompleted({
        issueId: 10,
        issueStatus: "completed",
        status: "closed",
        logPath: null,
      }),
    ).toBe(true);
    expect(
      isCompletedStandaloneSession({
        issueId: 10,
        status: "closed",
        logPath: "/tmp/demo/session-logs/archive/project-1/s1.log",
      }),
    ).toBe(false);
  });
});
