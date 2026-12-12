import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { AgentSessionView } from "./agent-session-view";

vi.mock("../../../shared/paths/use-home-path", () => ({
  useHomePath: () => "/Users/test",
}));

vi.mock("../composer/use-agent-models", () => ({
  SAFE_DEFAULT_CAPABILITIES: {
    modelTypeLabel: "Codex",
    canShowModel: false,
    supportsModelSwitching: false,
    supportsReasoningEffort: false,
    supportsModes: false,
    supportsTuiResume: false,
  },
  useAgentModels: () => ({
    capabilities: {
      modelTypeLabel: "Codex",
      canShowModel: false,
      supportsModelSwitching: false,
      supportsReasoningEffort: false,
      supportsModes: false,
      supportsTuiResume: false,
    },
    models: [],
    isLoading: false,
    error: null,
    reload: vi.fn(),
  }),
}));

vi.mock("../composer/use-agent-slash-commands", () => ({
  useAgentSlashCommands: () => ({
    commands: [],
    isLoading: false,
  }),
}));

vi.mock("../agent-session-commands", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../agent-session-commands")>();
  return {
    ...actual,
    resumeAgentSession: vi.fn(),
    sendAgentMessage: vi.fn(),
  };
});

const stubStream = {
  state: {
    entries: [],
    pendingPermissions: [],
    turnStatus: "idle" as const,
    subagents: [],
    usage: null,
    model: null,
    effort: null,
    isLoading: false,
    error: null,
  },
  dispatch: vi.fn(),
};

describe("AgentSessionView 7 阶段只读门控", () => {
  it("cancelled Issue 会话以只读展示（不渲染消息输入区），blocked Issue 保留可发送输入区", () => {
    const cancelledView = render(
      <I18nProvider fixedLocale="zh">
        <AgentSessionView
          agentProfileId={1}
          agentProfileName="Codex"
          agentType="codex"
          issueStatus="cancelled"
          projectId={1}
          sessionId={101}
          sessionStatus="closed"
          stream={stubStream as never}
        />
      </I18nProvider>,
    );
    expect(screen.getByLabelText("智能体结构化会话视图")).toBeInTheDocument();
    expect(screen.queryByRole("form", { name: "消息表单" })).toBeNull();
    cancelledView.unmount();

    render(
      <I18nProvider fixedLocale="zh">
        <AgentSessionView
          agentProfileId={1}
          agentProfileName="Codex"
          agentType="codex"
          issueStatus="blocked"
          projectId={1}
          sessionId={102}
          sessionStatus="stopped"
          stream={stubStream as never}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("form", { name: "消息表单" })).toBeInTheDocument();
  });
});
