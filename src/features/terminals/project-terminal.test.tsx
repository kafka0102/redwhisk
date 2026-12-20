import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProjectTerminal } from "./project-terminal";

const terminalMocks = vi.hoisted(() => ({
  capturedIsActive: undefined as boolean | undefined,
  surfaceRenderCount: 0,
  restoreProjectTerminal: vi.fn().mockResolvedValue({}),
  subscribeProjectTerminalOutput: vi.fn().mockResolvedValue(undefined),
  unsubscribeProjectTerminalOutput: vi.fn().mockResolvedValue(undefined),
  capturedTransport: null as {
    restore: (sinceSequence?: number) => Promise<unknown>;
    setLiveSubscription: (active: boolean) => Promise<unknown>;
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

vi.mock("./project-terminal-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./project-terminal-commands")>();
  return {
    ...actual,
    restoreProjectTerminal: (...args: unknown[]) =>
      terminalMocks.restoreProjectTerminal(...args),
    subscribeProjectTerminalOutput: (...args: unknown[]) =>
      terminalMocks.subscribeProjectTerminalOutput(...args),
    unsubscribeProjectTerminalOutput: (...args: unknown[]) =>
      terminalMocks.unsubscribeProjectTerminalOutput(...args),
  };
});

vi.mock("./terminal-surface", () => ({
  TerminalSurface: ({
    isActive,
    transport,
  }: {
    isActive?: boolean;
    transport: {
      restore: (sinceSequence?: number) => Promise<unknown>;
      setLiveSubscription: (active: boolean) => Promise<unknown>;
      subscribeOutput: (
        handler: (event: { sequence: number; data: string }) => void,
      ) => Promise<() => void>;
    };
  }) => {
    terminalMocks.surfaceRenderCount += 1;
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
    terminalMocks.surfaceRenderCount = 0;
    terminalMocks.restoreProjectTerminal.mockClear();
    terminalMocks.subscribeProjectTerminalOutput.mockClear();
    terminalMocks.unsubscribeProjectTerminalOutput.mockClear();
    terminalMocks.capturedTransport = null;
    terminalMocks.listener = null;
    terminalMocks.listenMock.mockClear();
  });

  it("父组件以相同 props 重渲染时不重渲染 TerminalSurface，且切换 isActive 时 transport 引用稳定", async () => {
    const { rerender } = render(
      <ProjectTerminal isActive={false} projectId={3} sessionId={55} />,
    );
    const initialRenders = terminalMocks.surfaceRenderCount;
    const initialTransport = terminalMocks.capturedTransport;

    rerender(<ProjectTerminal isActive={false} projectId={3} sessionId={55} />);
    expect(terminalMocks.surfaceRenderCount).toBe(initialRenders);

    rerender(<ProjectTerminal isActive projectId={3} sessionId={55} />);
    expect(terminalMocks.capturedTransport).toBe(initialTransport);

    await terminalMocks.capturedTransport?.restore();
    expect(terminalMocks.restoreProjectTerminal).toHaveBeenLastCalledWith({
      projectId: 3,
      sessionId: 55,
    });
    await terminalMocks.capturedTransport?.restore(5);
    expect(terminalMocks.restoreProjectTerminal).toHaveBeenLastCalledWith({
      projectId: 3,
      sessionId: 55,
      sinceSequence: 5,
    });
    await terminalMocks.capturedTransport?.setLiveSubscription(true);
    expect(terminalMocks.subscribeProjectTerminalOutput).toHaveBeenCalledWith({
      projectId: 3,
      sessionId: 55,
    });
    await terminalMocks.capturedTransport?.setLiveSubscription(false);
    expect(terminalMocks.unsubscribeProjectTerminalOutput).toHaveBeenCalledWith(
      {
        projectId: 3,
        sessionId: 55,
      },
    );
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
