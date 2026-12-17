import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import type { ChangeRequestListRow } from "./change-request-commands";
import { ChangeRequestPanel } from "./change-request-panel";
import type { ChangeRequestData } from "./use-change-request-data";

const detailSpy = vi.hoisted(() => ({
  moduleEvaluations: 0,
}));

vi.mock("../../shared/window/use-window-focus", () => ({
  useWindowFocus: () => true,
}));

vi.mock("./change-request-commands", () => ({
  CHANGE_REQUEST_SYNC_CHANGED_EVENT: "change-request-sync-changed",
  getProjectChangeRequest: vi.fn(),
  listProjectChangeRequests: vi.fn(),
  syncProjectChangeRequests: vi.fn(),
}));

vi.mock("./change-request-detail", () => {
  detailSpy.moduleEvaluations += 1;
  return {
    ChangeRequestDetailPage: ({
      number,
      projectId,
      provider,
      listRow,
      onBack,
    }: {
      number: number;
      projectId: number;
      provider: string;
      listRow?: { title: string };
      onBack: () => void;
    }) => (
      <div data-testid="mock-change-request-detail">
        <span>
          {`${provider}#${number}@${projectId}:${listRow?.title ?? "direct"}`}
        </span>
        <button type="button" onClick={onBack}>
          返回列表
        </button>
      </div>
    ),
  };
});

function makeRow(): ChangeRequestListRow {
  return {
    id: 1,
    projectId: 1,
    provider: "github",
    number: 42,
    title: "Fix lazy panel",
    url: "https://github.com/org/repo/pull/42",
    state: "open",
    authorLogin: "alice",
    sourceBranch: "feat/lazy",
    targetBranch: "main",
    reviewDecision: "approved",
    checksOk: 1,
    checksFailed: 0,
    checksPending: 0,
    remoteUpdatedAt: 1_700_000_000_000,
    linkedIssues: [],
  };
}

function makeSuppliedData(): ChangeRequestData {
  const row = makeRow();
  return {
    filter: "open",
    response: {
      rows: [row],
      tabCount: 1,
      counts: { open: 1, closed: 0 },
      pullRequestRefs: [],
      lastSyncedAt: 1_700_000_000_000,
      syncError: null,
    },
    status: null,
    syncError: null,
    syncing: false,
    selectFilter: vi.fn(),
    reload: vi.fn().mockResolvedValue(undefined),
    runSync: vi.fn().mockResolvedValue("synced"),
    noteManualResult: vi.fn(),
  };
}

describe("ChangeRequestPanel ChangeRequestDetailPage 懒加载隔离", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("仅列表态或传入 openDetail 但缺 projectId 时保持列表态且不解析详情模块", () => {
    const onDetailOpenChange = vi.fn();

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <ChangeRequestPanel
          projectId={1}
          sourceMode="remote"
          data={makeSuppliedData()}
          onDetailOpenChange={onDetailOpenChange}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByRole("button", { name: "Fix lazy panel" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("mock-change-request-detail")).toBeNull();
    expect(onDetailOpenChange).toHaveBeenLastCalledWith(false);
    expect(detailSpy.moduleEvaluations).toBe(0);

    rerender(
      <I18nProvider fixedLocale="zh">
        <ChangeRequestPanel
          projectId={null}
          sourceMode="remote"
          openDetail={{ provider: "github", number: 42 }}
          data={makeSuppliedData()}
          onDetailOpenChange={onDetailOpenChange}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByRole("button", { name: "Fix lazy panel" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("mock-change-request-detail")).toBeNull();
    expect(onDetailOpenChange).toHaveBeenLastCalledWith(false);
    expect(detailSpy.moduleEvaluations).toBe(0);
  });

  it("点击列表行按需加载详情，点击返回恢复列表态", async () => {
    const user = userEvent.setup();
    const onDetailOpenChange = vi.fn();
    const onOpenDetailConsumed = vi.fn();

    render(
      <I18nProvider fixedLocale="zh">
        <ChangeRequestPanel
          projectId={1}
          sourceMode="remote"
          data={makeSuppliedData()}
          onDetailOpenChange={onDetailOpenChange}
          onOpenDetailConsumed={onOpenDetailConsumed}
        />
      </I18nProvider>,
    );

    expect(detailSpy.moduleEvaluations).toBe(0);
    await user.click(screen.getByRole("button", { name: "Fix lazy panel" }));

    expect(
      await screen.findByTestId("mock-change-request-detail"),
    ).toBeInTheDocument();
    expect(screen.getByText("github#42@1:Fix lazy panel")).toBeInTheDocument();
    expect(detailSpy.moduleEvaluations).toBe(1);
    expect(onDetailOpenChange).toHaveBeenLastCalledWith(true);

    await user.click(screen.getByRole("button", { name: "返回列表" }));
    expect(
      screen.getByRole("button", { name: "Fix lazy panel" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("mock-change-request-detail")).toBeNull();
    expect(onOpenDetailConsumed).toHaveBeenCalledTimes(1);
    expect(onDetailOpenChange).toHaveBeenLastCalledWith(false);
  });

  it("传入 openDetail 且存在有效 projectId 时按需挂载详情", async () => {
    const onDetailOpenChange = vi.fn();

    render(
      <I18nProvider fixedLocale="zh">
        <ChangeRequestPanel
          projectId={null}
          sourceMode="remote"
          openDetail={{ projectId: 7, provider: "gitlab", number: 99 }}
          data={makeSuppliedData()}
          onDetailOpenChange={onDetailOpenChange}
        />
      </I18nProvider>,
    );

    expect(
      await screen.findByTestId("mock-change-request-detail"),
    ).toBeInTheDocument();
    expect(screen.getByText("gitlab#99@7:direct")).toBeInTheDocument();
    expect(onDetailOpenChange).toHaveBeenLastCalledWith(true);
  });

  it("已点选列表行后不清除 selected 直接传入 openDetail 时不透传旧 listRow", async () => {
    const user = userEvent.setup();

    const { rerender } = render(
      <I18nProvider fixedLocale="zh">
        <ChangeRequestPanel
          projectId={1}
          sourceMode="remote"
          data={makeSuppliedData()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Fix lazy panel" }));
    expect(
      await screen.findByText("github#42@1:Fix lazy panel"),
    ).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <ChangeRequestPanel
          projectId={1}
          sourceMode="remote"
          openDetail={{ projectId: 7, provider: "gitlab", number: 99 }}
          data={makeSuppliedData()}
        />
      </I18nProvider>,
    );

    expect(await screen.findByText("gitlab#99@7:direct")).toBeInTheDocument();
    expect(screen.queryByText(/Fix lazy panel/)).toBeNull();
  });
});
