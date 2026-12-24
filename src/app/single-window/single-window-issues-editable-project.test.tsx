import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { listIssues } from "../../features/issues/issue-commands";
import { INITIAL_LANE_TOTALS } from "../../features/issues/issue-lane-helpers";
import { resetIssuePageStateCacheForTests } from "../../features/issues/issues-activity-cache";
import { I18nProvider } from "../../shared/i18n/i18n";
import { getIssueBoardStageSettings } from "../../shared/issues/issue-board-stage-commands";
import { DEFAULT_ISSUE_BOARD_STAGE_SETTINGS } from "../../shared/issues/issue-stages";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import { SingleWindowIssuesView } from "./single-window-issues-view";
import {
  DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
  makeSingleWindowProjectItem,
} from "./single-window-test-fixtures";
import { toSingleWindowProjectSummary } from "./single-window-types";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => undefined),
}));
vi.mock("../../features/issues/issue-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../features/issues/issue-commands")
    >();
  return {
    ...actual,
    listIssues: vi.fn(),
  };
});
vi.mock("../../features/issues/issue-mirror-commands", () => ({
  ISSUE_SYNC_CHANGED_EVENT: "issue-sync-changed",
  getIssueSyncStatus: vi.fn(async () => ({
    lastSyncedAt: null,
    syncError: null,
  })),
  syncProjectIssues: vi.fn(),
}));
vi.mock("../../features/issues/change-request-commands", () => ({
  CHANGE_REQUEST_SYNC_CHANGED_EVENT: "change-request-sync-changed",
  listProjectChangeRequests: vi.fn(async () => ({
    rows: [],
    tabCount: 0,
    counts: { open: 0, closed: 0 },
    pullRequestRefs: [],
    lastSyncedAt: null,
    syncError: null,
  })),
  syncProjectChangeRequests: vi.fn(async () => ({ outcome: "skipped" })),
}));
vi.mock("../../features/settings/issue-source-commands", () => ({
  getProjectIssueSourceSettings: vi.fn(async (projectId: number) => ({
    ...DEFAULT_SINGLE_WINDOW_ISSUE_SOURCE_SETTINGS,
    projectId,
    issueSourceMode: "local",
  })),
  updateProjectIssueSourceSettings: vi.fn(),
}));
vi.mock("../../features/settings/settings-commands", () => ({
  listAgentProfiles: vi.fn(async () => ({ profiles: [] })),
  listProjectLabels: vi.fn(async () => ({ labels: [] })),
  listSavedAgentSkills: vi.fn(async () => ({ skills: [] })),
}));
vi.mock(
  "../../shared/issues/issue-board-stage-commands",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../shared/issues/issue-board-stage-commands")
      >();
    return {
      ...actual,
      getIssueBoardStageSettings: vi.fn(
        async () => DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
      ),
    };
  },
);

describe("SingleWindowIssuesView editable project projection", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    resetIssuePageStateCacheForTests();
    vi.mocked(listIssues).mockResolvedValue({
      issues: [],
      statusTotals: INITIAL_LANE_TOTALS,
    });
    vi.mocked(getIssueBoardStageSettings).mockResolvedValue(
      DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
    );
    await import("../../features/issues/issue-detail/issue-editable-page");
  });

  afterEach(() => {
    cleanup();
  });

  it("passes matched project name and icon color in single-project scope", async () => {
    const alpha = toSingleWindowProjectSummary(
      makeSingleWindowProjectItem(1, "AlphaRepo"),
    );
    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowIssuesView
          projects={[alpha]}
          projectScope={1}
          issuesDrill={null}
          requestedIssue={null}
          issueCreateRequest={{ projectId: 1, token: 1 }}
          onAnchorProject={vi.fn()}
          onRequestAddProject={vi.fn()}
          onOpenAgentSession={vi.fn()}
          onOpenIssueInProject={vi.fn()}
          onCreateIssueInProject={vi.fn()}
          onExitIssuesDrill={vi.fn()}
          onOpenProjectSettingsLabels={vi.fn()}
          onOpenProjectSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    const card = await screen.findByRole("region", { name: "Issue 信息" });
    expect(within(card).getByText("AlphaRepo")).toHaveAttribute(
      "title",
      "AlphaRepo",
    );
    expect(card.querySelector(".issue-info-card__project-dot")).toHaveStyle({
      backgroundColor: getProjectIconColor(alpha),
    });
    expect(
      container.querySelector("header.issue-surface-header"),
    ).not.toHaveTextContent("AlphaRepo");
  });

  it("falls back to #id and derived color when single-project scope is missing from projects", async () => {
    const alpha = toSingleWindowProjectSummary(
      makeSingleWindowProjectItem(1, "AlphaRepo"),
    );
    render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowIssuesView
          projects={[alpha]}
          projectScope={99}
          issuesDrill={null}
          requestedIssue={null}
          issueCreateRequest={{ projectId: 99, token: 2 }}
          onAnchorProject={vi.fn()}
          onRequestAddProject={vi.fn()}
          onOpenAgentSession={vi.fn()}
          onOpenIssueInProject={vi.fn()}
          onCreateIssueInProject={vi.fn()}
          onExitIssuesDrill={vi.fn()}
          onOpenProjectSettingsLabels={vi.fn()}
          onOpenProjectSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    const card = await screen.findByRole("region", { name: "Issue 信息" });
    expect(within(card).getByText("#99")).toHaveAttribute("title", "#99");
    expect(card.querySelector(".issue-info-card__project-dot")).toHaveStyle({
      backgroundColor: getProjectIconColor({
        id: 99,
        name: "#99",
        path: "",
      }),
    });
  });

  it("passes drilled project name and icon color in All scope drill", async () => {
    const alpha = toSingleWindowProjectSummary(
      makeSingleWindowProjectItem(1, "AlphaRepo"),
    );
    const beta = toSingleWindowProjectSummary(
      makeSingleWindowProjectItem(2, "BetaService"),
    );
    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <SingleWindowIssuesView
          projects={[alpha, beta]}
          projectScope="all"
          issuesDrill={{ projectId: 2 }}
          requestedIssue={null}
          issueCreateRequest={{ projectId: 2, token: 3 }}
          onAnchorProject={vi.fn()}
          onRequestAddProject={vi.fn()}
          onOpenAgentSession={vi.fn()}
          onOpenIssueInProject={vi.fn()}
          onCreateIssueInProject={vi.fn()}
          onExitIssuesDrill={vi.fn()}
          onOpenProjectSettingsLabels={vi.fn()}
          onOpenProjectSettings={vi.fn()}
        />
      </I18nProvider>,
    );

    const card = await screen.findByRole("region", { name: "Issue 信息" });
    expect(within(card).getByText("BetaService")).toHaveAttribute(
      "title",
      "BetaService",
    );
    expect(card.querySelector(".issue-info-card__project-dot")).toHaveStyle({
      backgroundColor: getProjectIconColor(beta),
    });
    expect(
      container.querySelector("header.issue-surface-header"),
    ).not.toHaveTextContent("BetaService");
  });
});
