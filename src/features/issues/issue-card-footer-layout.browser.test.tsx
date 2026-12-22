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
import { I18nProvider } from ${src("shared/i18n/i18n")};
import { IssuesKanban } from ${src("features/issues/issues-kanban")};

const out = document.getElementById("out");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitFor(read, label) {
  for (let index = 0; index < 80; index += 1) {
    const value = read();
    if (value) return value;
    await sleep(25);
  }
  throw new Error("timeout waiting for " + label);
}

const round = (value) => Math.round(value * 10) / 10;
const box = (el) => {
  const rect = el.getBoundingClientRect();
  return {
    left: round(rect.left),
    right: round(rect.right),
    top: round(rect.top),
    bottom: round(rect.bottom),
    width: round(rect.width),
    height: round(rect.height),
  };
};

const NOW = Date.now();
const LANE_LOAD = {
  planning: { hasMore: false, isLoadingMore: false },
  backlog: { hasMore: false, isLoadingMore: false },
  running: { hasMore: false, isLoadingMore: false },
  review: { hasMore: false, isLoadingMore: false },
  blocked: { hasMore: false, isLoadingMore: false },
  completed: { hasMore: false, isLoadingMore: false },
  cancelled: { hasMore: false, isLoadingMore: false },
};

function makeIssue(overrides) {
  return {
    id: 1,
    number: 1,
    projectId: 1,
    title: "测试卡片",
    description: "卡片描述摘要",
    attachments: [],
    labels: [],
    status: "backlog",
    source: "remote",
    provider: "github",
    externalNumber: 1,
    remoteState: "open",
    remoteLabels: [],
    syncStatus: "synced",
    remoteClosedWhileRunning: false,
    remoteReopened: false,
    pullRequestUrl: null,
    remoteAssignee: null,
    linkedSessionId: null,
    linkedSessionStatus: null,
    linkedSessionAttention: null,
    linkedSessionLogPath: null,
    linkedSessionLatestOutput: null,
    linkedSessionAgentProfileId: null,
    linkedSessionDisplayMode: null,
    linkedSessionProviderSessionId: null,
    linkedSessionAgentType: null,
    createdAt: NOW - 60000,
    updatedAt: NOW - 30000,
    statusChangedAt: NOW - 30000,
    parentIssueId: null,
    stage: 0,
    ...overrides,
  };
}

const THREE_LABELS = [
  { id: 1, projectId: 1, name: "bug", color: "#dc2626" },
  { id: 2, projectId: 1, name: "frontend", color: "#2563eb" },
];
const FIVE_PROJECT_LABELS = [
  { id: 11, projectId: 1, name: "bug", color: "#dc2626" },
  { id: 12, projectId: 1, name: "frontend", color: "#2563eb" },
  { id: 13, projectId: 1, name: "performance", color: "#16a34a" },
];

async function runScenario() {
  const host = document.getElementById("root");
  const root = createRoot(host);

  const backlogCard = makeIssue({
    id: 101,
    number: 101,
    status: "backlog",
    title: "待办标签与启动同行",
    labels: THREE_LABELS,
    remoteLabels: ["ui"],
  });
  const runningLabeled = makeIssue({
    id: 102,
    number: 102,
    status: "running",
    title: "进行中标签与徽章同行",
    labels: THREE_LABELS,
    linkedSessionId: 12,
    linkedSessionStatus: "running",
  });
  const runningPlain = makeIssue({
    id: 103,
    number: 103,
    status: "running",
    title: "进行中无标签右对齐",
    labels: [],
    linkedSessionId: 13,
    linkedSessionStatus: "running",
  });
  const narrowFiveLabels = makeIssue({
    id: 104,
    number: 104,
    status: "running",
    title: "窄卡五标签折叠",
    labels: FIVE_PROJECT_LABELS,
    remoteLabels: ["urgent", "triage"],
    linkedSessionId: 14,
    linkedSessionStatus: "running",
  });

  const lanes = [
    { status: "backlog", label: "待办", issues: [backlogCard], total: 1 },
    {
      status: "running",
      label: "进行中",
      issues: [runningLabeled, runningPlain],
      total: 2,
    },
  ];

  let openedIssueIds = [];
  root.render(
    <I18nProvider fixedLocale="zh">
      <div id="wide-board" style={{ width: "860px", padding: "12px" }}>
        <IssuesKanban
          canRunIssue={() => true}
          cardRefs={{ current: new Map() }}
          isLoading={false}
          laneLoadState={LANE_LOAD}
          lanes={lanes}
          selectedIssueId={null}
          toDescriptionExcerpt={(md) => md}
          onLoadMore={() => undefined}
          onOpenIssue={(issue) => openedIssueIds.push(issue.id)}
          onRunIssue={() => undefined}
        />
      </div>
      <div id="narrow-board" style={{ width: "215px", padding: "12px" }}>
        <IssuesKanban
          canRunIssue={() => false}
          cardRefs={{ current: new Map() }}
          isLoading={false}
          laneLoadState={LANE_LOAD}
          lanes={[
            {
              status: "running",
              label: "进行中",
              issues: [narrowFiveLabels],
              total: 1,
            },
          ]}
          selectedIssueId={null}
          toDescriptionExcerpt={(md) => md}
          onLoadMore={() => undefined}
          onOpenIssue={(issue) => openedIssueIds.push(issue.id)}
          onRunIssue={() => undefined}
        />
      </div>
    </I18nProvider>,
  );

  const narrowOverflow = await waitFor(() => {
    const btn = document.querySelector(
      "#narrow-board .issue-card__label-overflow",
    );
    const wideFoot = document.querySelector(
      "#wide-board .issue-card__foot-right",
    );
    return btn &&
      btn.getBoundingClientRect().width > 0 &&
      wideFoot &&
      wideFoot.getBoundingClientRect().width > 0
      ? btn
      : null;
  }, "narrow overflow button and wide board footer");

  const shellByTitle = (scope, title) =>
    document.querySelector(scope + ' button[aria-label="' + title + '"]')?.closest(".issue-card__shell");

  const backlogShell = shellByTitle("#wide-board", "待办标签与启动同行");
  const runningLabeledShell = shellByTitle("#wide-board", "进行中标签与徽章同行");
  const runningPlainShell = shellByTitle("#wide-board", "进行中无标签右对齐");
  const narrowShell = shellByTitle("#narrow-board", "窄卡五标签折叠");

  const narrowBadge = narrowShell.querySelector(".issue-card__foot-badge");
  const narrowBadgeRange = document.createRange();
  narrowBadgeRange.selectNodeContents(narrowBadge.querySelector("span"));

  // 点击 +N 不打开卡片
  narrowOverflow.click();
  await Promise.resolve();
  const openedAfterOverflowClick = [...openedIssueIds];

  // 聚焦触发 @base-ui/react/tooltip Portal 挂到 document.body
  narrowOverflow.focus();
  const tooltipContent = await waitFor(
    () => document.querySelector('[data-slot="tooltip-content"]'),
    "portal tooltip content",
  );
  const tooltipChips = Array.from(
    tooltipContent.querySelectorAll(".issue-card__label-chip"),
  ).map((chip) => ({
    text: chip.textContent,
    isRemote: chip.classList.contains("issue-card__label-chip--remote"),
    backgroundColor: getComputedStyle(chip).backgroundColor,
  }));

  return {
    backlog: {
      labels: box(backlogShell.querySelector(".issue-card__labels")),
      rightSlot: box(backlogShell.querySelector(".issue-card__foot-right")),
      run: box(backlogShell.querySelector(".issue-card__run")),
    },
    runningLabeled: {
      foot: box(runningLabeledShell.querySelector(".issue-card__foot")),
      labels: box(runningLabeledShell.querySelector(".issue-card__labels")),
      rightSlot: box(runningLabeledShell.querySelector(".issue-card__foot-right")),
      badge: box(runningLabeledShell.querySelector(".issue-card__foot-badge")),
    },
    runningPlain: {
      foot: box(runningPlainShell.querySelector(".issue-card__foot")),
      hasLabels: runningPlainShell.querySelector(".issue-card__labels") !== null,
      badge: box(runningPlainShell.querySelector(".issue-card__foot-badge")),
    },
    narrow: {
      foot: box(narrowShell.querySelector(".issue-card__foot")),
      labels: box(narrowShell.querySelector(".issue-card__labels")),
      rightSlot: box(narrowShell.querySelector(".issue-card__foot-right")),
      badge: box(narrowBadge),
      badgeLineCount: narrowBadgeRange.getClientRects().length,
      overflowText: narrowOverflow.textContent,
      openedAfterOverflowClick,
      tooltipInBody: document.body.contains(tooltipContent),
      tooltipInsideShell: narrowShell.contains(tooltipContent),
      tooltipChips,
    },
  };
}

async function main() {
  try {
    out.textContent = JSON.stringify(await runScenario());
  } catch (error) {
    out.textContent = JSON.stringify({
      error: String(error && error.message ? error.message : error),
    });
  } finally {
    document.head.replaceChildren();
    document.body.replaceChildren(out);
  }
}

void main();
`;

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

interface FooterMeasurement {
  error?: string;
  backlog: { labels: Box; rightSlot: Box; run: Box };
  runningLabeled: { foot: Box; labels: Box; rightSlot: Box; badge: Box };
  runningPlain: { foot: Box; hasLabels: boolean; badge: Box };
  narrow: {
    foot: Box;
    labels: Box;
    rightSlot: Box;
    badge: Box;
    badgeLineCount: number;
    overflowText: string;
    openedAfterOverflowClick: number[];
    tooltipInBody: boolean;
    tooltipInsideShell: boolean;
    tooltipChips: Array<{
      text: string;
      isRemote: boolean;
      backgroundColor: string;
    }>;
  };
}

function overlapsVertically(a: Box, b: Box): boolean {
  return a.bottom > b.top && a.top < b.bottom;
}

describe("Issue 卡片底栏单行自适应标签真实 Chrome 几何测量", () => {
  let assets: ChromeReactAssets;

  beforeAll(async () => {
    assets = await buildChromeReactAssets({
      entryPath: "src/__issue-card-footer-layout-harness__.jsx",
      entrySource: HARNESS_SOURCE,
      tempPrefix: "redwhisk-issue-card-footer-build-",
    });
  }, CHROME_REACT_BUILD_TIMEOUT_MS + 10_000);

  it(
    "待办/进行中同行对齐、无标签右对齐、215px 窄卡折叠 +N 与 Portal Tooltip 展示全部 5 个标签",
    async () => {
      const extraCss = `${loadAppStylesheets(
        ["src/shared/styles/tokens.css", "src/shared/styles/issues-board.css"],
        { includeAppCss: true },
      )}
html, body { width: 1200px; height: 900px; margin: 0; }
#wide-board .issues-kanban { grid-template-columns: repeat(2, 1fr); height: auto; }
#narrow-board .issues-kanban { grid-template-columns: minmax(0, 1fr); height: auto; }
#narrow-board .issue-lane { padding: 0; }`;

      const measured = await runChromeReactMeasurement<FooterMeasurement>({
        assets,
        extraCss,
        tempPrefix: "redwhisk-issue-card-footer-layout-",
        windowSize: "1200,900",
        label: "issue card footer layout",
      });

      expect(measured.error).toBeUndefined();

      expect(
        overlapsVertically(measured.backlog.labels, measured.backlog.run),
      ).toBe(true);
      expect(measured.backlog.labels.right).toBeLessThanOrEqual(
        measured.backlog.rightSlot.left + 0.5,
      );

      expect(
        overlapsVertically(
          measured.runningLabeled.labels,
          measured.runningLabeled.badge,
        ),
      ).toBe(true);
      expect(measured.runningLabeled.labels.right).toBeLessThanOrEqual(
        measured.runningLabeled.rightSlot.left + 0.5,
      );
      expect(
        Math.abs(
          measured.runningLabeled.badge.right -
            measured.runningLabeled.foot.right,
        ),
      ).toBeLessThanOrEqual(1);

      expect(measured.runningPlain.hasLabels).toBe(false);
      expect(
        Math.abs(
          measured.runningPlain.badge.right - measured.runningPlain.foot.right,
        ),
      ).toBeLessThanOrEqual(1);

      expect(measured.narrow.overflowText).toMatch(/^\+[1-4]$/);
      expect(
        overlapsVertically(measured.narrow.labels, measured.narrow.badge),
      ).toBe(true);
      expect(measured.narrow.labels.right).toBeLessThanOrEqual(
        measured.narrow.rightSlot.left + 0.5,
      );
      expect(measured.narrow.badgeLineCount).toBe(1);
      expect(measured.narrow.openedAfterOverflowClick).toEqual([]);

      expect(measured.narrow.tooltipInBody).toBe(true);
      expect(measured.narrow.tooltipInsideShell).toBe(false);
      expect(measured.narrow.tooltipChips.map((chip) => chip.text)).toEqual([
        "bug",
        "frontend",
        "performance",
        "urgent",
        "triage",
      ]);
      expect(measured.narrow.tooltipChips[0]?.backgroundColor).toBe(
        "rgb(220, 38, 38)",
      );
      expect(measured.narrow.tooltipChips[3]?.isRemote).toBe(true);
      expect(measured.narrow.tooltipChips[4]?.isRemote).toBe(true);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
