import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { DEFAULT_ISSUE_BOARD_STAGE_SETTINGS } from "../../../shared/issues/issue-stages";
import { makeIssueBoardRecord } from "../../../test/issue-fixture";
import { EMPTY_FORM } from "../issue-activity-types";
import { IssueReadOnlyPage } from "./issue-read-only-page";

const menuSpy = vi.hoisted(() => ({
  lastStageSettings: undefined as unknown,
}));

vi.mock("./issue-status-menu", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./issue-status-menu")>();
  const RealIssueStatusMenu = actual.IssueStatusMenu;
  return {
    ...actual,
    IssueStatusMenu: (props: Parameters<typeof RealIssueStatusMenu>[0]) => {
      menuSpy.lastStageSettings = props.stageSettings;
      return RealIssueStatusMenu(props);
    },
  };
});

vi.mock("./issue-detail-commands", () => ({
  applyIssueRecovery: vi.fn(),
  getIssueDetail: vi.fn(async () => ({
    projection: null,
    linkedChangeRequests: [],
    writebackPending: false,
    writebackError: null,
    unavailableBanner: null,
  })),
  refreshIssueRemoteAvailability: vi.fn(() => new Promise(() => {})),
  retryIssueCompletionWriteback: vi.fn(),
}));

vi.mock("../issue-commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../issue-commands")>();
  return {
    ...actual,
    getIssueTimeline: vi.fn(async () => ({ entries: [] })),
  };
});

vi.mock("../../settings/settings-commands", () => ({
  listProjectLabels: vi.fn(async () => ({ labels: [] })),
}));

describe("IssueReadOnlyPage stageSettings 默认值与透传隔离", () => {
  beforeEach(() => {
    menuSpy.lastStageSettings = undefined;
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("省略 stageSettings 时默认传出 7 阶段配置并展示全部 7 个状态选项，传入裁剪配置时相应裁剪", async () => {
    const user = userEvent.setup();
    const issue = makeIssueBoardRecord({
      id: 201,
      number: 201,
      status: "backlog",
      title: "Readonly Stage Menu",
    });

    const defaultView = render(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={issue}
          onAdvanceStatus={vi.fn()}
          onBack={vi.fn()}
          onDeleteIssue={vi.fn()}
          onDownloadAttachment={vi.fn()}
          onEditIssue={vi.fn()}
          onOpenLinkedSession={vi.fn()}
          onPreviewAttachment={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(menuSpy.lastStageSettings).toEqual(
        DEFAULT_ISSUE_BOARD_STAGE_SETTINGS,
      );
    });
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual([
      "待规划",
      "待办",
      "进行中",
      "待验收",
      "已阻塞",
      "已完成",
      "已取消",
    ]);
    defaultView.unmount();

    const trimmedSettings = {
      enablePlanningStage: false,
      enableBlockedStage: false,
      enableCancelledStage: false,
    };
    render(
      <I18nProvider fixedLocale="zh">
        <IssueReadOnlyPage
          canOpenAgentsActivity={false}
          errorMessage={null}
          form={EMPTY_FORM}
          hasLinkedSession={false}
          isSaving={false}
          selectedIssue={issue}
          stageSettings={trimmedSettings}
          onAdvanceStatus={vi.fn()}
          onBack={vi.fn()}
          onDeleteIssue={vi.fn()}
          onDownloadAttachment={vi.fn()}
          onEditIssue={vi.fn()}
          onOpenLinkedSession={vi.fn()}
          onPreviewAttachment={vi.fn()}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(menuSpy.lastStageSettings).toEqual(trimmedSettings);
    });
    await user.click(screen.getByRole("button", { name: "打开状态选项" }));
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["待办", "进行中", "待验收", "已完成"]);
  });
});
