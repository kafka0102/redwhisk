import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AGENT_SESSION_LIST_CHANGED_EVENT } from "../../features/agents/agent-session-events";
import { ISSUE_PAGE_SIZE } from "../../features/issues/issue-activity-types";
import {
  listIssues,
  type ListIssuesInput,
} from "../../features/issues/issue-commands";
import type { IssueBoardRecord } from "../../features/issues/issue-mirror-commands";
import { I18nProvider } from "../../shared/i18n/i18n";
import { makeIssueBoardRecord } from "../../test/issue-fixture";
import { SingleWindowGlobalIssuesBoard } from "./single-window-global-issues-board";

const tauriEventMocks = vi.hoisted(() => ({
  listeners: [] as Array<{
    eventName: string;
    callback: (event: { payload: unknown }) => void;
  }>,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    (eventName: string, callback: (event: { payload: unknown }) => void) => {
      const entry = { eventName, callback };
      tauriEventMocks.listeners.push(entry);
      return Promise.resolve(() => {
        const index = tauriEventMocks.listeners.indexOf(entry);
        if (index >= 0) {
          tauriEventMocks.listeners.splice(index, 1);
        }
      });
    },
  ),
}));
vi.mock("../../features/issues/issue-commands", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../features/issues/issue-commands")
    >();
  return { ...actual, listIssues: vi.fn() };
});

function emitTauriEvent(eventName: string, payload: unknown) {
  for (const listener of [...tauriEventMocks.listeners]) {
    if (listener.eventName === eventName) {
      listener.callback({ payload });
    }
  }
}

/** 与后端 `compare_board_records` 一致：状态进入时间/创建时间降序，再项目 id 升序，再 id 降序。 */
function backendOrder(left: IssueBoardRecord, right: IssueBoardRecord) {
  return (
    right.statusChangedAt - left.statusChangedAt ||
    right.createdAt - left.createdAt ||
    left.projectId - right.projectId ||
    right.id - left.id
  );
}

/** 模拟后端 `list_issues(projectId: null)`：首屏 perStatusLimit，翻页 status + limit + offset。 */
function installFakeBackend(all: IssueBoardRecord[]) {
  const sorted = [...all].sort(backendOrder);
  vi.mocked(listIssues).mockImplementation(async (input: ListIssuesInput) => {
    const totals = {
      backlog: sorted.filter((issue) => issue.status === "backlog").length,
      running: 0,
      review: 0,
      completed: 0,
    };
    if (input.perStatusLimit !== undefined) {
      return {
        issues: sorted
          .filter((issue) => issue.status === "backlog")
          .slice(0, input.perStatusLimit),
        statusTotals: totals,
      };
    }
    const offset = input.offset ?? 0;
    return {
      issues: sorted
        .filter((issue) => issue.status === input.status)
        .slice(offset, offset + (input.limit ?? sorted.length)),
      statusTotals: totals,
    };
  });
}

function makeBacklog(count: number, tie: boolean): IssueBoardRecord[] {
  return Array.from({ length: count }, (_, index) => {
    const id = index + 1;
    const stamp = tie ? 1_700_000_000_000 : 1_700_000_000_000 - id * 1000;
    return makeIssueBoardRecord({
      id,
      number: id,
      projectId: (id % 2) + 1,
      title: `Issue-${id}`,
      statusChangedAt: stamp,
      createdAt: stamp,
      updatedAt: stamp,
    });
  });
}

function renderBoard() {
  return render(
    <I18nProvider initialLocale="zh">
      <SingleWindowGlobalIssuesBoard
        projects={[]}
        hideHeader
        onOpenIssue={vi.fn()}
        onCreateIssueInProject={vi.fn()}
        onRequestAddProject={vi.fn()}
      />
    </I18nProvider>,
  );
}

function backlogCards(): HTMLElement {
  const lane = screen.getByRole("region", { name: "待办" });
  return lane.querySelector<HTMLElement>(".issue-lane__cards")!;
}

function cardTitles(): string[] {
  return within(backlogCards())
    .queryAllByRole("button")
    .map((button) => button.getAttribute("aria-label") ?? "")
    .filter((label) => label.startsWith("Issue-"));
}

function scrollLaneToBottom(container: HTMLElement) {
  Object.defineProperty(container, "scrollHeight", {
    configurable: true,
    value: 2000,
  });
  Object.defineProperty(container, "clientHeight", {
    configurable: true,
    value: 600,
  });
  container.scrollTop = 1400;
  fireEvent.scroll(container);
}

describe("SingleWindowGlobalIssuesBoard 翻页稳定性", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tauriEventMocks.listeners.length = 0;
  });

  it("翻到第二页后收到刷新事件，已加载的卡片不应被截回第一页", async () => {
    installFakeBackend(makeBacklog(45, false));
    renderBoard();
    await waitFor(() => {
      expect(cardTitles()).toHaveLength(ISSUE_PAGE_SIZE);
    });

    scrollLaneToBottom(backlogCards());
    await waitFor(() => {
      expect(cardTitles()).toHaveLength(ISSUE_PAGE_SIZE * 2);
    });

    await act(async () => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 10,
        reason: "turn_started",
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
    });

    expect(cardTitles()).toHaveLength(ISSUE_PAGE_SIZE * 2);
  });

  it("状态进入时间相同时，翻页合并后的卡片顺序须与后端分页顺序一致（不得向上插入已滚过的位置）", async () => {
    const all = makeBacklog(45, true);
    installFakeBackend(all);
    renderBoard();
    await waitFor(() => {
      expect(cardTitles()).toHaveLength(ISSUE_PAGE_SIZE);
    });
    const firstPage = cardTitles();

    scrollLaneToBottom(backlogCards());
    await waitFor(() => {
      expect(cardTitles()).toHaveLength(ISSUE_PAGE_SIZE * 2);
    });

    const expected = [...all]
      .sort(backendOrder)
      .slice(0, ISSUE_PAGE_SIZE * 2)
      .map((issue) => issue.title);
    expect(cardTitles().slice(0, ISSUE_PAGE_SIZE)).toEqual(firstPage);
    expect(cardTitles()).toEqual(expected);
  });

  it("整板重载进行中完成了翻页追加时，过期的重载结果须丢弃并补一次重载而不是截回第一页", async () => {
    const all = makeBacklog(45, false);
    installFakeBackend(all);
    renderBoard();
    await waitFor(() => {
      expect(cardTitles()).toHaveLength(ISSUE_PAGE_SIZE);
    });

    const realImpl = vi.mocked(listIssues).getMockImplementation()!;
    let releaseReload: () => void = () => {};
    vi.mocked(listIssues).mockImplementationOnce(async (input) => {
      await new Promise<void>((resolve) => {
        releaseReload = resolve;
      });
      return realImpl(input);
    });

    await act(async () => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 10,
        reason: "turn_started",
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
    });

    scrollLaneToBottom(backlogCards());
    await waitFor(() => {
      expect(cardTitles()).toHaveLength(ISSUE_PAGE_SIZE * 2);
    });

    await act(async () => {
      releaseReload();
      await new Promise((resolve) => setTimeout(resolve, 400));
    });

    expect(cardTitles()).toHaveLength(ISSUE_PAGE_SIZE * 2);
  });

  it("翻页请求在途时整板重载先落地，过期的翻页结果须作废且之后仍可继续翻页", async () => {
    installFakeBackend(makeBacklog(45, false));
    renderBoard();
    await waitFor(() => {
      expect(cardTitles()).toHaveLength(ISSUE_PAGE_SIZE);
    });

    const realImpl = vi.mocked(listIssues).getMockImplementation()!;
    let releaseMore: () => void = () => {};
    vi.mocked(listIssues).mockImplementationOnce(async (input) => {
      await new Promise<void>((resolve) => {
        releaseMore = resolve;
      });
      return realImpl(input);
    });

    scrollLaneToBottom(backlogCards());
    await act(async () => {
      emitTauriEvent(AGENT_SESSION_LIST_CHANGED_EVENT, {
        projectId: 1,
        sessionId: 10,
        reason: "turn_started",
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    await act(async () => {
      releaseMore();
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(cardTitles()).toHaveLength(ISSUE_PAGE_SIZE);

    scrollLaneToBottom(backlogCards());
    await waitFor(() => {
      expect(cardTitles()).toHaveLength(ISSUE_PAGE_SIZE * 2);
    });
    expect(new Set(cardTitles()).size).toBe(ISSUE_PAGE_SIZE * 2);
  });
});
