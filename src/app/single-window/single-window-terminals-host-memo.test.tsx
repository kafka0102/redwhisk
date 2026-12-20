import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useCallback, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import type { ProjectTerminalsActivityState } from "../../features/terminals/project-terminals-activity-state";
import type { ProjectSummary } from "../app";
import { SingleWindowTerminalsHost } from "./single-window-terminals-host";
import type { SingleWindowPrimaryView } from "./single-window-types";

const terminalHostSpies = vi.hoisted(() => ({
  renderCountByProjectId: new Map<number, number>(),
}));

vi.mock("../../features/terminals/project-terminals-activity", () => ({
  ProjectTerminalsActivity: ({
    projectId,
    isVisible,
  }: {
    projectId: number;
    isVisible?: boolean;
  }) => {
    terminalHostSpies.renderCountByProjectId.set(
      projectId,
      (terminalHostSpies.renderCountByProjectId.get(projectId) ?? 0) + 1,
    );
    return (
      <div
        data-testid={`memo-terminal:${projectId}`}
        data-visible={String(isVisible)}
      />
    );
  },
}));

const PROJECTS: ProjectSummary[] = [
  {
    id: 1,
    name: "proj-1",
    path: "/tmp/proj-1",
    worktreeLocation: "repo_sibling",
    worktreeSetupCommand: "",
    recentOpenedAt: "2026-12-20T00:00:00Z",
    status: "available",
    codeWorkspaces: [],
  },
];

const EMPTY_SESSIONS: never[] = [];
const EMPTY_OPENED_IDS: number[] = [];
const EMPTY_STATE_BY_PROJECT: Record<number, ProjectTerminalsActivityState> =
  {};

describe("SingleWindowTerminalsHost 重渲染隔离（P2）", () => {
  beforeEach(() => {
    terminalHostSpies.renderCountByProjectId.clear();
  });

  it("在 sessions 视图重渲染与 mruProjectIds 变更时，隐藏的项目终端宿主零重渲染", async () => {
    const user = userEvent.setup();

    function Harness() {
      const [activeView, setActiveView] =
        useState<SingleWindowPrimaryView>("terminals");
      const [mruProjectIds, setMruProjectIds] = useState<number[]>([1]);
      const [unrelatedTick, setUnrelatedTick] = useState(0);
      const noop = useCallback(() => {}, []);

      return (
        <I18nProvider fixedLocale="zh">
          <button type="button" onClick={() => setActiveView("sessions")}>
            to-sessions
          </button>
          <button type="button" onClick={() => setUnrelatedTick((v) => v + 1)}>
            bump-session-{unrelatedTick}
          </button>
          <button type="button" onClick={() => setMruProjectIds([2, 1])}>
            bump-mru
          </button>
          <SingleWindowTerminalsHost
            activeView={activeView}
            allSessions={EMPTY_SESSIONS}
            mruProjectIds={mruProjectIds}
            openedTerminalProjectIds={EMPTY_OPENED_IDS}
            projectScope={1}
            projectTerminalsStateByProjectId={EMPTY_STATE_BY_PROJECT}
            projects={PROJECTS}
            onMarkTerminalProjectOpened={noop}
            onProjectTerminalsStateChange={noop}
            onRequestAddProject={noop}
            onSyncTerminalProjectActiveState={noop}
            onTouchProjectMru={noop}
          />
        </I18nProvider>
      );
    }

    render(<Harness />);
    expect(await screen.findByTestId("memo-terminal:1")).toHaveAttribute(
      "data-visible",
      "true",
    );

    await user.click(screen.getByRole("button", { name: "to-sessions" }));
    expect(screen.getByTestId("memo-terminal:1")).toHaveAttribute(
      "data-visible",
      "false",
    );

    const rendersAfterHide =
      terminalHostSpies.renderCountByProjectId.get(1) ?? 0;
    await user.click(screen.getByRole("button", { name: /bump-session-/ }));
    await user.click(screen.getByRole("button", { name: "bump-mru" }));

    expect(terminalHostSpies.renderCountByProjectId.get(1)).toBe(
      rendersAfterHide,
    );
  });
});
