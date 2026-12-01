import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { AgentsSessionList } from "./agents-session-list";

function renderSessionList(
  isLoading: boolean,
  options?: { onCreateSession?: () => void; isCreateDisabled?: boolean },
): void {
  render(
    <I18nProvider fixedLocale="zh">
      <AgentsSessionList
        errorMessage={null}
        isCreateDisabled={options?.isCreateDisabled}
        isLoading={isLoading}
        onCreateSession={options?.onCreateSession}
        onSelectSession={() => undefined}
        selectedSessionId={null}
        sessions={isLoading ? [] : [makeAgentSession()]}
        title="会话"
      />
    </I18nProvider>,
  );
}

describe("AgentsSessionList", () => {
  it("does not show a loading sessions prompt while sessions are loading", () => {
    renderSessionList(true);

    expect(screen.queryByText("正在加载会话...")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "会话" })).toBeInTheDocument();
  });

  it("renders sessions after loading finishes", () => {
    renderSessionList(false);

    expect(screen.getByRole("button", { name: /Demo/ })).toBeInTheDocument();
  });

  it("renders the + button in header when onCreateSession is provided", () => {
    const onCreateSession = vi.fn();
    renderSessionList(false, { onCreateSession });

    const createButton = screen.getByRole("button", { name: "新建会话" });
    expect(createButton).toHaveClass("agents-toolbar-button");
    fireEvent.click(createButton);
    expect(onCreateSession).toHaveBeenCalledTimes(1);
  });

  it("disables the + button while create check is pending", () => {
    renderSessionList(false, {
      onCreateSession: vi.fn(),
      isCreateDisabled: true,
    });

    expect(screen.getByRole("button", { name: "新建会话" })).toBeDisabled();
  });
});
