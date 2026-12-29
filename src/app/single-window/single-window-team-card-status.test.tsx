import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { formatExecutionCardStatusLabel } from "../../features/agents/single-window/execution-card-model";
import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import { makeAgentSession } from "../../test/agent-session-fixture";
import { SingleWindowSidebarSessionRow } from "./single-window-sidebar-session-row";
import { makeSingleWindowProjectItem } from "./single-window-test-fixtures";
import { toSingleWindowProjectSummary } from "./single-window-types";

function StatusLabelProbe() {
  const { messages, t } = useI18n();
  const baseSession = makeAgentSession({
    sessionId: 1,
    status: "closed",
    isTurnRunning: false,
    issueStatus: "running",
  });
  return (
    <div>
      <span data-testid="agent-crashed">
        {formatExecutionCardStatusLabel(
          messages,
          t,
          { ...baseSession, status: "crashed" },
          { kind: "agent", statusTone: "done" },
        )}
      </span>
      <span data-testid="team-confirm">
        {formatExecutionCardStatusLabel(messages, t, baseSession, {
          kind: "team",
          statusTone: "confirm",
        })}
      </span>
      <span data-testid="team-running">
        {formatExecutionCardStatusLabel(messages, t, baseSession, {
          kind: "team",
          statusTone: "running",
        })}
      </span>
      <span data-testid="team-in-progress">
        {formatExecutionCardStatusLabel(
          messages,
          t,
          { ...baseSession, issueStatus: "running" },
          { kind: "team", statusTone: "in-progress" },
        )}
      </span>
      <span data-testid="team-review">
        {formatExecutionCardStatusLabel(
          messages,
          t,
          { ...baseSession, issueStatus: "review" },
          { kind: "team", statusTone: "in-progress" },
        )}
      </span>
      <span data-testid="team-done-cancelled">
        {formatExecutionCardStatusLabel(
          messages,
          t,
          { ...baseSession, issueStatus: "cancelled" },
          { kind: "team", statusTone: "done" },
        )}
      </span>
      <span data-testid="team-done-completed">
        {formatExecutionCardStatusLabel(
          messages,
          t,
          { ...baseSession, issueStatus: "completed" },
          { kind: "team", statusTone: "done" },
        )}
      </span>
    </div>
  );
}

describe("single-window team card status label & aria-label", () => {
  it("formatExecutionCardStatusLabel 对非 team 回退会话状态文案，对 team 按 statusTone 映射全部语义", () => {
    render(
      <I18nProvider initialLocale="en">
        <StatusLabelProbe />
      </I18nProvider>,
    );
    expect(screen.getByTestId("agent-crashed").textContent).toBe("Failed");
    expect(screen.getByTestId("team-confirm").textContent).toBe(
      "Waiting approval",
    );
    expect(screen.getByTestId("team-running").textContent).toBe("Running");
    expect(screen.getByTestId("team-in-progress").textContent).toBe(
      "In Progress",
    );
    expect(screen.getByTestId("team-review").textContent).toBe("Review");
    expect(screen.getByTestId("team-done-cancelled").textContent).toBe(
      "Completed",
    );
    expect(screen.getByTestId("team-done-completed").textContent).toBe("Done");
  });

  it("SingleWindowSidebarSessionRow 在锚点会话 closed 但小队运行/待确认/空闲时同步状态点与 aria-label", () => {
    const project = toSingleWindowProjectSummary(
      makeSingleWindowProjectItem(1, "redwhisk"),
    );
    const closedAnchor = makeAgentSession({
      sessionId: 11,
      projectId: 1,
      projectName: "redwhisk",
      issueId: 42,
      issueNumber: 42,
      issueTitle: "小队联调",
      issueStatus: "running",
      status: "closed",
      isTurnRunning: false,
      attention: "none",
    });

    const { rerender, container } = render(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebarSessionRow
          session={closedAnchor}
          project={project}
          executionMeta={{
            kind: "team",
            stageLabel: "开发",
            activeNodeStatus: "running",
            teamActivelyRunning: true,
          }}
          isActive={false}
          onSelectSession={() => undefined}
        />
      </I18nProvider>,
    );

    const runningDot = container.querySelector(".sw-session-status-dot");
    expect(runningDot?.className).toContain("exec-dot--running");
    expect(runningDot?.getAttribute("aria-label")).toContain("运行中");

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebarSessionRow
          session={{
            ...closedAnchor,
            status: "running",
            issueStatus: "review",
          }}
          project={project}
          executionMeta={{
            kind: "team",
            stageLabel: "互动",
            activeNodeStatus: "running",
            teamActivelyRunning: false,
          }}
          attentionContext={{
            pendingPermissionSessionIds: new Set(),
            unreadSoftConfirmSessionIds: new Set([11]),
          }}
          hasUnreadAttention
          isActive={false}
          onSelectSession={() => undefined}
        />
      </I18nProvider>,
    );
    const confirmDot = container.querySelector(".sw-session-status-dot");
    expect(confirmDot?.className).toContain("exec-dot--confirm");
    expect(container.querySelector(".exec-item--attention")).not.toBeNull();
    expect(confirmDot?.getAttribute("aria-label")).toContain("待确认");

    rerender(
      <I18nProvider initialLocale="zh">
        <SingleWindowSidebarSessionRow
          session={{
            ...closedAnchor,
            status: "running",
            issueStatus: "review",
          }}
          project={project}
          executionMeta={{
            kind: "team",
            stageLabel: "互动",
            activeNodeStatus: "running",
            teamActivelyRunning: false,
          }}
          attentionContext={{
            pendingPermissionSessionIds: new Set(),
            unreadSoftConfirmSessionIds: new Set(),
          }}
          isActive={false}
          onSelectSession={() => undefined}
        />
      </I18nProvider>,
    );
    const idleDot = container.querySelector(".sw-session-status-dot");
    expect(idleDot?.className).toContain("exec-dot--in-progress");
    expect(idleDot?.getAttribute("aria-label")).toContain("待验收");
  });
});
