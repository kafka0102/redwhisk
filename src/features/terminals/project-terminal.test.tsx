import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProjectTerminal } from "./project-terminal";

const terminalMocks = vi.hoisted(() => ({
  capturedIsActive: undefined as boolean | undefined,
  capturedTransport: null as {
    subscribeOutput: (
      handler: (event: { sequence: number; data: string }) => void,
    ) => Promise<() => void>;
  } | null,
  listenMock: vi.fn(),
  listener: null as
    | ((event: {
        payload: {
          projectId: number;
          sessionId: number;
          sequence: number;
          data: string;
        };
      }) => void)
    | null,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: (
    name: string,
    cb: (event: {
      payload: {
        projectId: number;
        sessionId: number;
        sequence: number;
        data: string;
      };
    }) => void,
  ) => {
    terminalMocks.listener = cb;
    terminalMocks.listenMock(name);
    return Promise.resolve(() => {});
  },
}));

vi.mock("./terminal-surface", () => ({
  TerminalSurface: ({
    isActive,
    transport,
  }: {
    isActive?: boolean;
    transport: {
      subscribeOutput: (
        handler: (event: { sequence: number; data: string }) => void,
      ) => Promise<() => void>;
    };
  }) => {
    terminalMocks.capturedIsActive = isActive;
    terminalMocks.capturedTransport = transport;
    return <div data-testid="mock-terminal-surface" />;
  },
}));

vi.mock("./project-terminal-status-bar", () => ({
  ProjectTerminalStatusBar: () => <div data-testid="mock-status-bar" />,
}));

describe("ProjectTerminal subscribeOutput 路由", () => {
  beforeEach(() => {
    terminalMocks.capturedIsActive = undefined;
    terminalMocks.capturedTransport = null;
    terminalMocks.listener = null;
    terminalMocks.listenMock.mockClear();
  });

  it("将 isActive 透传给 TerminalSurface", () => {
    const { rerender } = render(
      <ProjectTerminal isActive={false} projectId={3} sessionId={55} />,
    );
    expect(terminalMocks.capturedIsActive).toBe(false);

    rerender(<ProjectTerminal isActive projectId={3} sessionId={55} />);
    expect(terminalMocks.capturedIsActive).toBe(true);
  });

  it("按 sessionId 订阅终端输出并过滤不匹配的 projectId / sessionId", async () => {
    render(<ProjectTerminal projectId={3} sessionId={55} />);

    const onOutput = vi.fn();
    const unlisten =
      await terminalMocks.capturedTransport?.subscribeOutput(onOutput);

    expect(terminalMocks.listenMock).toHaveBeenCalledTimes(1);
    expect(terminalMocks.listenMock).toHaveBeenCalledWith(
      "agent-session-terminal-output",
    );

    // 不匹配的 projectId 被忽略
    terminalMocks.listener?.({
      payload: {
        projectId: 99,
        sessionId: 55,
        sequence: 1,
        data: "skip-proj",
      },
    });
    // 不匹配的 sessionId 被忽略
    terminalMocks.listener?.({
      payload: {
        projectId: 3,
        sessionId: 88,
        sequence: 2,
        data: "skip-sess",
      },
    });
    expect(onOutput).not.toHaveBeenCalled();

    // 匹配事件精准投递
    terminalMocks.listener?.({
      payload: {
        projectId: 3,
        sessionId: 55,
        sequence: 3,
        data: "ok-data",
      },
    });
    expect(onOutput).toHaveBeenCalledTimes(1);
    expect(onOutput).toHaveBeenCalledWith({
      sequence: 3,
      data: "ok-data",
    });

    unlisten?.();
  });
});
