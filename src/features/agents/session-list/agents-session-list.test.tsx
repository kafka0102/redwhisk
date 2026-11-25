import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { makeAgentSession } from "../../../test/agent-session-fixture";
import { AgentsSessionList } from "./agents-session-list";

function renderSessionList(isLoading: boolean): void {
  render(
    <I18nProvider fixedLocale="zh">
      <AgentsSessionList
        errorMessage={null}
        isLoading={isLoading}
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
});
