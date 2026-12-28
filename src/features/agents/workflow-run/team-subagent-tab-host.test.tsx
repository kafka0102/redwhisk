import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeAgentSession } from "../../../test/agent-session-fixture";
import type { SessionFileLinks } from "../message-stream/session-file-links";
import type { SubagentDisplayItem } from "../message-stream/subagent-roster";
import { TeamSubagentTabHost } from "./team-subagent-tab-host";

const useAgentMessageStreamSpy = vi.fn();
const useExpandTimelineEntrySpy = vi.fn();
const tabViewSpy = vi.fn();

vi.mock("../../../shared/paths/use-home-path", () => ({
  useHomePath: () => "/Users/tester",
}));

const mockLoadLater = vi.fn();
const mockJumpToLatest = vi.fn();

vi.mock("../message-stream/use-agent-message-stream", () => ({
  useAgentMessageStream: (args: unknown) => {
    useAgentMessageStreamSpy(args);
    return {
      state: {
        entries: [],
        turnStatus: "idle",
        pendingPermissions: [],
        subagents: [],
        usage: null,
        model: null,
        effort: null,
        turnInterrupted: false,
        interruptedStopReason: null,
        subagentInterrupted: false,
      },
      dispatch: vi.fn(),
      loadLater: mockLoadLater,
      jumpToLatest: mockJumpToLatest,
    };
  },
}));

const mockExpandHandler = vi.fn();
vi.mock("../message-stream/use-expand-timeline-entry", () => ({
  useExpandTimelineEntry: (...args: unknown[]) => {
    useExpandTimelineEntrySpy(...args);
    return mockExpandHandler;
  },
}));

vi.mock("../session-workspace/session-subagent-tab-view", () => ({
  SessionSubagentTabView: (props: {
    agentLabel?: string | null;
    agentType: string;
    isActive: boolean;
    subagent: SubagentDisplayItem | null;
    subagentId: string;
    sessionFileLinks?: SessionFileLinks;
    onBackToMain: () => void;
    onEntryExpandedChange?: (id: string, expanded: boolean) => void;
  }) => {
    tabViewSpy(props);
    return (
      <div
        data-agent-label={props.agentLabel ?? ""}
        data-agent-type={props.agentType}
        data-has-subagent={String(props.subagent !== null)}
        data-subagent-id={props.subagentId}
        data-testid="mock-subagent-tab-view"
      >
        <button type="button" onClick={props.onBackToMain}>
          back
        </button>
        <button
          type="button"
          onClick={() => props.sessionFileLinks?.openFilePath("src/a.ts")}
        >
          open-file
        </button>
      </div>
    );
  },
}));

const subagentItem: SubagentDisplayItem = {
  subagentId: "sub-1",
  title: "Scanner",
  status: "running",
  isRunning: true,
  latestSummary: "扫描中",
  lastActivityOrder: 1,
  endedOrder: null,
  startedAtMs: 1_700_000_000_000,
  endedAtMs: null,
  ordinal: 1,
};

describe("TeamSubagentTabHost", () => {
  beforeEach(() => {
    useAgentMessageStreamSpy.mockClear();
    useExpandTimelineEntrySpy.mockClear();
    tabViewSpy.mockClear();
  });

  it("sourceSession 为 null 时安全渲染空态且不订阅消息流", async () => {
    const user = userEvent.setup();
    const onBackToMain = vi.fn();

    render(
      <TeamSubagentTabHost
        agentLabel="架构师"
        isActive
        sourceSession={null}
        sourceSessionId={501}
        subagent={subagentItem}
        subagentId="sub-1"
        onBackToMain={onBackToMain}
      />,
    );

    expect(useAgentMessageStreamSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId("mock-subagent-tab-view")).toHaveAttribute(
      "data-has-subagent",
      "false",
    );
    expect(screen.getByTestId("mock-subagent-tab-view")).toHaveAttribute(
      "data-agent-label",
      "架构师",
    );
    expect(tabViewSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        agentType: "claude",
        sessionFileLinks: undefined,
        subagent: null,
        subagentId: "sub-1",
      }),
    );

    await user.click(screen.getByRole("button", { name: "back" }));
    expect(onBackToMain).toHaveBeenCalledTimes(1);
  });

  it("sourceSession 缺失 agentLabel 时传 null，避免空态报错", () => {
    render(
      <TeamSubagentTabHost
        isActive={false}
        sourceSession={null}
        sourceSessionId={501}
        subagent={null}
        subagentId="sub-missing"
        onBackToMain={vi.fn()}
      />,
    );

    expect(tabViewSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        agentLabel: null,
        isActive: false,
        subagent: null,
      }),
    );
  });

  it("按 sourceSessionId 订阅消息流，正确判定只读态、agentLabel 优先级与 file links 透传", async () => {
    const user = userEvent.setup();
    const onOpenFilePath = vi.fn();
    const runningSession = makeAgentSession({
      sessionId: 501,
      projectId: 9,
      agentType: "codex",
      agentProfileName: "档案名称",
      status: "running",
      issueStatus: "running",
      workspacePath: "/repo/wt",
      logPath: "/tmp/runtime/501.log",
    });

    const { rerender } = render(
      <TeamSubagentTabHost
        agentLabel="  显式名称  "
        isActive
        sourceSession={runningSession}
        sourceSessionId={501}
        subagent={subagentItem}
        subagentId="sub-1"
        onBackToMain={vi.fn()}
        onOpenFilePath={onOpenFilePath}
      />,
    );

    expect(useAgentMessageStreamSpy).toHaveBeenCalledWith({
      projectId: 9,
      sessionId: 501,
      readOnly: false,
      isActive: true,
      viewScope: "subagent",
      subagentId: "sub-1",
    });
    expect(tabViewSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        agentLabel: "显式名称",
        agentType: "codex",
        onEntryExpandedChange: mockExpandHandler,
        onJumpToLatest: mockJumpToLatest,
        onLoadLater: mockLoadLater,
        sessionFileLinks: expect.objectContaining({
          projectId: 9,
          sessionId: 501,
          workspacePath: "/repo/wt",
          homePath: "/Users/tester",
          verifyFileLinks: false,
        }),
      }),
    );

    await user.click(screen.getByRole("button", { name: "open-file" }));
    expect(onOpenFilePath).toHaveBeenCalledWith(501, "src/a.ts");

    // 回退到 agentProfileName，且 closed 会话切换 readOnly 与 verifyFileLinks
    rerender(
      <TeamSubagentTabHost
        agentLabel="   "
        isActive={false}
        sourceSession={{ ...runningSession, status: "closed" }}
        sourceSessionId={501}
        subagent={subagentItem}
        subagentId="sub-1"
        onBackToMain={vi.fn()}
      />,
    );
    expect(useAgentMessageStreamSpy).toHaveBeenLastCalledWith({
      projectId: 9,
      sessionId: 501,
      readOnly: true,
      isActive: false,
      viewScope: "subagent",
      subagentId: "sub-1",
    });
    expect(tabViewSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        agentLabel: "档案名称",
        sessionFileLinks: undefined,
      }),
    );

    // 再回退到 agentType 默认标签，且归档路径与终态 Issue 均视为只读
    rerender(
      <TeamSubagentTabHost
        isActive
        sourceSession={{
          ...runningSession,
          agentProfileName: "   ",
          status: "stopped",
          issueStatus: "completed",
        }}
        sourceSessionId={501}
        subagent={subagentItem}
        subagentId="sub-1"
        onBackToMain={vi.fn()}
      />,
    );
    expect(useAgentMessageStreamSpy).toHaveBeenLastCalledWith({
      projectId: 9,
      sessionId: 501,
      readOnly: true,
      isActive: true,
      viewScope: "subagent",
      subagentId: "sub-1",
    });
    expect(tabViewSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        agentLabel: "Codex",
      }),
    );

    rerender(
      <TeamSubagentTabHost
        isActive
        sourceSession={{
          ...runningSession,
          status: "stopped",
          issueStatus: "running",
          logPath: "/tmp/session-logs/archive/session-501.log",
        }}
        sourceSessionId={501}
        subagent={subagentItem}
        subagentId="sub-1"
        onBackToMain={vi.fn()}
      />,
    );
    expect(useAgentMessageStreamSpy).toHaveBeenLastCalledWith({
      projectId: 9,
      sessionId: 501,
      readOnly: true,
      isActive: true,
      viewScope: "subagent",
      subagentId: "sub-1",
    });
  });
});
