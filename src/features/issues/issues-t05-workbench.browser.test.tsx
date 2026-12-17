import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import { loadAppStylesheets } from "../../test/browser-stylesheets";
import {
  buildChromeReactAssets,
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  CHROME_REACT_BUILD_TIMEOUT_MS,
  runChromeReactMeasurement,
  type ChromeReactAssets,
} from "../../test/chrome-react-harness";

const ROOT = process.cwd();

function src(path: string): string {
  return JSON.stringify(resolve(ROOT, "src", path));
}

const HARNESS_SOURCE = `
import { createRoot } from "react-dom/client";
import ${src("app/app.css")};
import ${src("app/single-window/single-window-workbench-styles.css")};
import { I18nProvider } from ${src("shared/i18n/i18n")};
import { IssuesActivity } from ${src("features/issues/issues-activity")};

const out = document.getElementById("out");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitFor(read, label) {
  for (let index = 0; index < 60; index += 1) {
    const value = read();
    if (value) return value;
    await sleep(25);
  }
  throw new Error("timeout waiting for " + label);
}

function press(element) {
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
    const Ctor = type.startsWith("pointer") ? PointerEvent : MouseEvent;
    element.dispatchEvent(
      new Ctor(type, { bubbles: true, cancelable: true, button: 0, pointerType: "mouse", isPrimary: true }),
    );
  }
}

function checkNoOverflow(el, label, failures) {
  if (el.scrollWidth > el.clientWidth + 1) {
    failures.push(label + " overflow: scrollWidth=" + el.scrollWidth + " > clientWidth=" + el.clientWidth);
  }
}

const NOW = Date.now();

function makeIssue(id, number, status, title) {
  return {
    id, number, projectId: 1, title, description: "描述正文",
    attachments: [], labels: [], status,
    linkedSessionId: null, linkedSessionStatus: null, linkedSessionAttention: null,
    linkedSessionLogPath: null, linkedSessionLatestOutput: null,
    linkedSessionAgentProfileId: null, linkedSessionDisplayMode: null,
    linkedSessionProviderSessionId: null, linkedSessionAgentType: null,
    createdAt: NOW - 60000, updatedAt: NOW - 30000, statusChangedAt: NOW - 30000,
    source: "github", provider: "github", externalNumber: number,
    remoteState: "open", remoteLabels: [], syncStatus: "synced",
    remoteClosedWhileRunning: false, remoteReopened: false, pullRequestUrl: null,
  };
}

const MOCK_PRS = [
  {
    id: 501, projectId: 1, provider: "github", number: 88,
    title: "feat: 全宽 PR 列表与独立详情流验证",
    url: "https://github.com/org/repo/pull/88", state: "open",
    authorLogin: "alice", sourceBranch: "feat/pr-flow", targetBranch: "main",
    reviewDecision: "APPROVED", checksOk: 3, checksFailed: 0, checksPending: 0,
    remoteUpdatedAt: NOW - 5000, linkedIssues: [{ issueId: 101, label: "#18", linkKind: "closes" }],
  },
  {
    id: 502, projectId: 1, provider: "github", number: 89,
    title: "fix: 修复看板列头计数对齐",
    url: "https://github.com/org/repo/pull/89", state: "open",
    authorLogin: "bob", sourceBranch: "fix/lane-count", targetBranch: "main",
    reviewDecision: null, checksOk: 1, checksFailed: 0, checksPending: 1,
    remoteUpdatedAt: NOW - 2000, linkedIssues: [],
  },
];

window.__invoke = async (command, args) => {
  switch (command) {
    case "get_issue_board_stage_settings":
      return window.__SCENARIO__ === "board-7col"
        ? { enablePlanningStage: true, enableBlockedStage: true, enableCancelledStage: true, planningCount: 1, blockedCount: 1, cancelledCount: 1 }
        : { enablePlanningStage: false, enableBlockedStage: false, enableCancelledStage: false, planningCount: 0, blockedCount: 0, cancelledCount: 0 };
    case "get_project_issue_source_settings":
    case "update_project_issue_source_settings":
      return {
        projectId: 1, issueSourceMode: "mixed", issueDisplayMode: args?.input?.issueDisplayMode ?? "board",
        issueSyncScope: "all_open", issueSyncLabel: null, issueSyncEnabled: false,
        issueSyncIntervalSeconds: 300, issueWritebackCloseOnComplete: true,
        issueWritebackCloseOnPrMerge: true, issueWritebackComment: true, issueCreateSource: "local",
        localIssueCount: 2, remoteIssueCount: 2,
        connection: { provider: "github", hostUrl: "https://github.com", repoPath: "org/repo", login: "alice", cliInstalled: true, cliAuthenticated: true, authStatus: "ready", checkedAt: NOW },
      };
    case "get_issue_sync_status":
      return { lastSyncedAt: NOW - 10000, syncError: null };
    case "list_issues":
      return {
        issues: [
          makeIssue(101, 18, "backlog", "实现 Issues 双模式与 PR 全宽流"),
          makeIssue(102, 19, "running", "验证超长代码块与三类评论头像"),
          makeIssue(103, 20, "review", "校验 4-7 列看板横向布局"),
          makeIssue(104, 21, "completed", "已归档交付任务"),
        ],
        statusTotals: { planning: 0, backlog: 1, running: 1, review: 1, blocked: 0, completed: 1, cancelled: 0 },
      };
    case "list_project_change_requests":
      return { rows: MOCK_PRS, tabCount: 2, counts: { open: 2, closed: 0 }, pullRequestRefs: [], lastSyncedAt: NOW - 5000, syncError: null };
    case "get_project_change_request":
      return {
        id: 501, provider: "github", number: 88,
        title: "feat: 全宽 PR 列表与独立详情流验证",
        url: "https://github.com/org/repo/pull/88", state: "open",
        body: "PR 正文说明", authorLogin: "alice", sourceBranch: "feat/pr-flow", targetBranch: "main",
        commitCount: 2, additions: 42, deletions: 8, labels: [], reviewers: [],
        mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "APPROVED",
        blockingReasons: [], mergeMethod: null, mergeCommitSha: null,
        detailStatus: "fresh", detailError: null,
        files: [], checks: [], reviews: [], comments: [],
        linkedIssues: [{ issueId: 101, label: "#18", linkKind: "closes" }],
        readySupported: false, reviewSupported: true, supportedMergeMethods: ["merge", "squash"], sourceBranchDeleted: null,
      };
    case "list_project_labels":
      return { labels: [] };
    default:
      return undefined;
  }
};

async function runBoardAndPrFlow(root) {
  const failures = [];
  root.render(
    <I18nProvider fixedLocale="zh">
      <div style={{ width: "100vw", height: "100vh", display: "grid", gridTemplateRows: "minmax(0, 1fr)" }}>
        <main className="activity-surface activity-surface--issues">
          <IssuesActivity projectId={1} projectName="RedWhisk" />
        </main>
      </div>
    </I18nProvider>,
  );

  const kanban = await waitFor(() => document.querySelector(".issues-kanban"), "kanban board");
  await sleep(60);

  // 1. 顶栏单行不溢出/不换行
  const header = await waitFor(() => document.querySelector(".issue-surface-header--activity"), "issues header");
  checkNoOverflow(header, "issues header", failures);
  const headerRect = header.getBoundingClientRect();
  if (headerRect.height > 56) {
    failures.push("issues header wrapped/too tall: height=" + headerRect.height);
  }
  const actions = header.querySelector(".issue-surface-header__actions");
  const centerYs = [...actions.children].map((el) => {
    const r = el.getBoundingClientRect();
    return (r.top + r.bottom) / 2;
  });
  if (Math.max(...centerYs) - Math.min(...centerYs) > 2) {
    failures.push("issues header actions wrapped onto multiple rows");
  }

  // 2. 4 列 vs 7 列横向自适应验证
  const lanes = [...kanban.querySelectorAll(".issue-lane")];
  const kanbanStyle = getComputedStyle(kanban);
  if (window.__SCENARIO__ === "board-4col") {
    if (lanes.length !== 4) failures.push("expected 4 lanes, got " + lanes.length);
    if (kanban.scrollWidth > kanban.clientWidth + 1) failures.push("4-col kanban overflowed");
    if (kanbanStyle.overflowX !== "hidden") failures.push("4-col kanban overflowX expected hidden, got " + kanbanStyle.overflowX);
  } else {
    if (lanes.length !== 7) failures.push("expected 7 lanes, got " + lanes.length);
    if (kanbanStyle.overflowX !== "auto") failures.push("7-col kanban overflowX expected auto, got " + kanbanStyle.overflowX);
    if (kanban.scrollWidth <= kanban.clientWidth) failures.push("7-col kanban expected horizontal scroll");
    for (const lane of lanes) {
      if (lane.getBoundingClientRect().width < 214) failures.push("7-col lane narrower than 215px: " + lane.getBoundingClientRect().width);
    }
    return { failures };
  }

  // 3. 切换列表模式并切回看板模式
  press(header.querySelector('button[aria-label="列表模式"]'));
  const listEl = await waitFor(() => document.querySelector(".issue-board-list"), "issue list mode");
  const modeBar = await waitFor(() => document.querySelector(".issue-board-mode"), "issue list mode bar");
  await sleep(40);
  checkNoOverflow(modeBar, "list mode bar", failures);
  checkNoOverflow(listEl, "issue board list", failures);
  press(header.querySelector('button[aria-label="看板模式"]'));
  await waitFor(() => document.querySelector(".issues-kanban"), "back to kanban");

  // 4. PR 图标按钮 -> 全宽 PR 列表 -> PR 详情 -> 纯「返回」回列表 -> 纯「返回」回看板
  const prBtn = await waitFor(() => document.querySelector(".issue-board-pr-btn"), "PR icon button");
  if (!prBtn.textContent.includes("2")) failures.push("PR count badge expected 2, got " + prBtn.textContent);
  press(prBtn);

  const prList = await waitFor(() => document.querySelector(".change-request-list"), "PR full-width list");
  await sleep(50);
  checkNoOverflow(prList, "PR full-width list", failures);
  const prListBack = [...document.querySelectorAll(".issue-surface-header--activity button")].find((b) => b.textContent.trim() === "返回");
  if (!prListBack) failures.push("PR list pure 返回 button missing");

  press(await waitFor(() => prList.querySelector(".change-request-row__hit"), "first PR row"));

  const prDetail = await waitFor(() => document.querySelector(".change-request-detail"), "PR detail page");
  await sleep(60);
  checkNoOverflow(prDetail, "PR detail page", failures);
  const prDetailBack = [...prDetail.querySelectorAll("button")].find((b) => b.textContent.trim() === "返回");
  if (!prDetailBack) {
    failures.push("PR detail pure 返回 button missing");
    return { failures };
  }
  press(prDetailBack);
  await waitFor(() => document.querySelector(".change-request-list"), "returned to PR list");

  const prListBack2 = [...document.querySelectorAll(".issue-surface-header--activity button")].find((b) => b.textContent.trim() === "返回");
  press(prListBack2);
  await waitFor(() => document.querySelector(".issues-kanban"), "returned to Issues kanban");

  return { failures };
}

async function main() {
  const root = createRoot(document.getElementById("root"));
  try {
    out.textContent = JSON.stringify(await runBoardAndPrFlow(root));
  } catch (error) {
    out.textContent = JSON.stringify({
      failures: ["harness error: " + String(error && error.message).replace(/[<>&]/g, "_")],
    });
  } finally {
    document.body.replaceChildren(out);
  }
}

void main();
`;

interface WorkbenchMeasurement {
  failures: string[];
}

function measure(
  assets: ChromeReactAssets,
  scenario: "board-4col" | "board-7col",
): Promise<WorkbenchMeasurement> {
  return runChromeReactMeasurement<WorkbenchMeasurement>({
    assets,
    beforeScript: `window.__SCENARIO__ = ${JSON.stringify(scenario)};`,
    tempPrefix: "redwhisk-issues-t05-workbench-",
    windowSize: "1280,800",
    label: `issues t05 ${scenario}`,
  });
}

describe("Issues T05 顶栏、双模式与 PR 全宽导航真实浏览器验证", () => {
  let assets: ChromeReactAssets;

  beforeAll(async () => {
    assets = await buildChromeReactAssets({
      entryPath: "src/__issues-t05-workbench-harness__.jsx",
      entrySource: HARNESS_SOURCE,
      tempPrefix: "redwhisk-issues-t05-build-",
      moduleStubs: {
        "/command-client":
          "export async function invokeCommand(command, args) { return window.__invoke(command, args); }",
        "@tauri-apps/api/core":
          "export async function invoke(command, args) { return window.__invoke(command, args); } export function convertFileSrc(p) { return p; }",
        "@tauri-apps/api/event":
          "export async function listen() { return () => undefined; }",
        "@tauri-apps/plugin-dialog":
          "export async function open() { return null; } export async function save() { return null; }",
        "@tauri-apps/plugin-opener":
          "export async function openUrl() { return undefined; } export async function openPath() { return undefined; }",
        "@tauri-apps/api/path":
          'export async function homeDir() { return "/Users/tester"; }',
        "@tauri-apps/api/window":
          "export function getCurrentWindow() { return { isFocused: async () => true, onFocusChanged: async () => () => undefined, isFullscreen: async () => false, onResized: async () => () => undefined }; }",
      },
    });
  }, CHROME_REACT_BUILD_TIMEOUT_MS + 10_000);

  it("harness CSS 包含 issues-board.css 与 change-request-detail.css 关键布局类", () => {
    const css = loadAppStylesheets([
      "src/shared/styles/issues-board.css",
      "src/shared/styles/change-request-detail.css",
    ]);
    expect(css).toContain(".issue-surface-header--activity");
    expect(css).toContain(".change-request-detail");
    expect(assets.css).toContain(".issue-surface-header--activity");
  });

  it(
    "顶栏单行不溢出、双模式切换、4 列看板自适应及 PR 全宽列表↔详情纯返回闭环",
    async () => {
      expect((await measure(assets, "board-4col")).failures).toEqual([]);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "7 列看板启用全阶段时横向自适应滚动且每列不窄于 215px",
    async () => {
      expect((await measure(assets, "board-7col")).failures).toEqual([]);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
