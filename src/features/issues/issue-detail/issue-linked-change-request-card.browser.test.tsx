import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cleanup, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { IssueDetailSideCards } from "./issue-detail-side-cards";
import type { LinkedChangeRequestSummary } from "./issue-detail-commands";

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
}));

const CHROME_MEASUREMENT_TIMEOUT_MS = 20_000;
const SIDEBAR_WIDTH = 400;
const LONG_TITLE =
  "Fix-authentication-and-permission-handoff-across-repository-boundaries";

interface CardLayoutMeasurement {
  failures: string[];
}

interface CardCase {
  name: string;
  issueStatus: string;
  state: string;
  expectedMainAction: string;
  expectedMenuItems: string[];
}

const CARD_CASES: CardCase[] = [
  {
    name: "open",
    issueStatus: "review",
    state: "open",
    expectedMainAction: "应用内查看",
    expectedMenuItems: ["应用内查看", "打开 GitHub"],
  },
  {
    name: "closed-unmerged",
    issueStatus: "completed",
    state: "closed",
    expectedMainAction: "应用内查看",
    expectedMenuItems: ["应用内查看", "打开 GitHub", "重新打开 Issue"],
  },
];

function chromeBinary(): string {
  const fromEnv = process.env.CHROME_PATH;
  if (fromEnv !== undefined && fromEnv !== "" && existsSync(fromEnv)) {
    return fromEnv;
  }
  const candidates = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (found === undefined) {
    throw new Error(
      "Chrome not found. Set CHROME_PATH to measure linked change request cards.",
    );
  }
  return found;
}

function linkedRequest(state: string): LinkedChangeRequestSummary {
  return {
    provider: "github",
    url: "https://github.com/acme/redwhisk/pull/12",
    number: 12,
    state,
    checksOk: 2,
    checksFailed: 1,
    checksPending: 0,
    title: LONG_TITLE,
    sourceBranch: "feat/auth-handoff",
    targetBranch: "main",
  };
}

async function cardMarkup(
  testCase: CardCase,
  expandMenu: boolean,
): Promise<string> {
  const user = userEvent.setup();
  const { container } = render(
    <I18nProvider fixedLocale="zh">
      <IssueDetailSideCards
        canOpenSession={false}
        issueStatus={testCase.issueStatus}
        linkedChangeRequests={[linkedRequest(testCase.state)]}
        linkedSessionId={null}
        projectId={1}
        projection={null}
        writebackError={null}
        writebackPending={false}
        onOpenChangeRequest={() => undefined}
        onOpenSession={() => undefined}
        onReopenIssue={() => undefined}
        onRetryWriteback={() => undefined}
      />
    </I18nProvider>,
  );
  try {
    if (expandMenu) {
      await user.click(
        within(container).getByRole("button", { name: "打开关联 PR 选项" }),
      );
    }
    return container.innerHTML;
  } finally {
    cleanup();
  }
}

function stylesheet(): string {
  return [
    "src/shared/styles/tokens.css",
    "src/shared/styles/issue-detail.css",
    "src/shared/styles/session-side-panel.css",
  ]
    .map((file) => readFileSync(resolve(process.cwd(), file), "utf8"))
    .join("\n");
}

async function measureCard(
  testCase: CardCase,
  expandMenu: boolean,
): Promise<CardLayoutMeasurement> {
  const markup = await cardMarkup(testCase, expandMenu);
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${stylesheet()}
* { box-sizing: border-box; }
html, body { margin: 0; }
body { padding: 20px; }
.measure-sidebar {
  width: ${SIDEBAR_WIDTH}px;
}
</style>
</head>
<body>
<div id="sidebar" class="measure-sidebar issue-page__side issue-page__side--readonly">
${markup}
</div>
<pre id="out"></pre>
<script>
const expectExpandedMenu = ${JSON.stringify(expandMenu)};
const sidebar = document.getElementById("sidebar");
const card = sidebar.querySelector(".issue-detail-side-card");
const header = card?.querySelector(".session-issue-panel__header");
const heading = header?.querySelector(".issue-detail__title");
const splitAction = card?.querySelector(".issue-linked-pr-card__split-action");
const splitMain = splitAction?.querySelector(".issue-linked-pr-card__split-main");
const splitToggle = splitAction?.querySelector(".issue-linked-pr-card__split-toggle");
const divider = card?.querySelector(".issue-detail__divider");
const metaList = card?.querySelector(".session-issue-panel__meta-list");
const metaRows = metaList ? [...metaList.querySelectorAll(".session-issue-panel__meta-row")] : [];
const statePill = card?.querySelector(".issue-linked-pr-card__state-pill");
const menu = card?.querySelector("[role='menu']");
const failures = [];
const epsilon = 0.5;

if (!card || !header || !heading || !splitAction || !splitMain || !splitToggle || !divider || !metaList || metaRows.length === 0 || !statePill) {
  document.getElementById("out").textContent = JSON.stringify({
    failures: ["linked change request card structure missing"],
  });
} else {
  const contentRect = (element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      left: rect.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
      right: rect.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight),
      top: rect.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop),
      bottom: rect.bottom - parseFloat(style.borderBottomWidth) - parseFloat(style.paddingBottom),
    };
  };
  const rect = (element) => {
    const value = element.getBoundingClientRect();
    return {
      left: value.left,
      right: value.right,
      top: value.top,
      bottom: value.bottom,
    };
  };
  const overlaps = (first, second) =>
    first.left < second.right - epsilon &&
    first.right > second.left + epsilon &&
    first.top < second.bottom - epsilon &&
    first.bottom > second.top + epsilon;
  const outside = (child, parent) =>
    child.left < parent.left - epsilon ||
    child.right > parent.right + epsilon ||
    child.top < parent.top - epsilon ||
    child.bottom > parent.bottom + epsilon;
  const noHorizontalOverflow = (element, label) => {
    if (element.scrollWidth > element.clientWidth + 1) {
      failures.push(
        label + " horizontal overflow: " + element.scrollWidth + " > " + element.clientWidth,
      );
    }
  };

  noHorizontalOverflow(sidebar, "sidebar");
  noHorizontalOverflow(card, "card");
  noHorizontalOverflow(header, "header");
  noHorizontalOverflow(heading, "heading");
  noHorizontalOverflow(splitAction, "splitAction");
  noHorizontalOverflow(splitMain, "splitMain");
  noHorizontalOverflow(splitToggle, "splitToggle");
  noHorizontalOverflow(metaList, "metaList");

  if (overlaps(rect(heading), rect(splitAction))) {
    failures.push("heading and splitAction overlap");
  }
  if (overlaps(rect(splitMain), rect(splitToggle))) {
    failures.push("splitMain and splitToggle overlap");
  }

  const cardContent = contentRect(card);
  for (const [label, element] of [
    ["header", header],
    ["heading", heading],
    ["splitAction", splitAction],
    ["divider", divider],
    ["metaList", metaList],
    ["statePill", statePill],
  ]) {
    if (outside(rect(element), cardContent)) {
      failures.push(label + " exceeds card content box");
    }
  }

  const children = [...card.children]
    .filter((element) => getComputedStyle(element).display !== "none")
    .map(rect);
  for (let index = 1; index < children.length; index += 1) {
    if (children[index - 1].bottom > children[index].top + epsilon) {
      failures.push("card sections " + (index - 1) + " and " + index + " overlap vertically");
    }
  }

  const rowRects = metaRows.map(rect);
  for (let index = 0; index < metaRows.length; index += 1) {
    const row = metaRows[index];
    noHorizontalOverflow(row, "metaRow " + (index + 1));
    const dt = row.querySelector("dt");
    const dd = row.querySelector("dd");
    if (!dt || !dd) {
      failures.push("metaRow " + (index + 1) + " missing dt or dd");
      continue;
    }
    noHorizontalOverflow(dt, "metaRow " + (index + 1) + " dt");
    noHorizontalOverflow(dd, "metaRow " + (index + 1) + " dd");
    if (overlaps(rect(dt), rect(dd))) {
      failures.push("metaRow " + (index + 1) + " dt and dd overlap");
    }
    if (outside(rect(row), cardContent)) {
      failures.push("metaRow " + (index + 1) + " exceeds card content box");
    }
    if (index > 0 && rowRects[index - 1].bottom > rowRects[index].top + epsilon) {
      failures.push("metaRows " + index + " and " + (index + 1) + " overlap vertically");
    }
  }

  let menuLabels = [];
  if (expectExpandedMenu) {
    if (!menu) {
      failures.push("expanded menu missing");
    } else {
      noHorizontalOverflow(menu, "menu");
      const menuRect = rect(menu);
      if (menuRect.left < cardContent.left - epsilon || menuRect.right > cardContent.right + epsilon) {
        failures.push("menu exceeds card horizontal content box");
      }
      const items = [...menu.querySelectorAll("[role='menuitem']")];
      menuLabels = items.map((item) => item.textContent.trim());
      const itemRects = items.map(rect);
      const menuContent = contentRect(menu);
      for (let index = 0; index < items.length; index += 1) {
        noHorizontalOverflow(items[index], "menuItem " + (index + 1));
        if (outside(itemRects[index], menuContent)) {
          failures.push("menuItem " + (index + 1) + " exceeds menu box");
        }
        if (index > 0 && itemRects[index - 1].bottom > itemRects[index].top + epsilon) {
          failures.push("menuItems " + index + " and " + (index + 1) + " overlap vertically");
        }
      }
    }
  } else if (menu) {
    failures.push("menu should be closed when not expanded");
  }

  document.getElementById("out").textContent = JSON.stringify({
    failures,
    sidebarWidth: sidebar.getBoundingClientRect().width,
    mainActionLabel: splitMain.textContent.trim(),
    menuLabels,
  });
}
</script>
</body>
</html>`;

  const directory = mkdtempSync(join(tmpdir(), "redwhisk-linked-pr-card-"));
  const filePath = join(directory, "layout.html");
  try {
    writeFileSync(filePath, html);
    const result = spawnSync(
      chromeBinary(),
      [
        "--headless",
        "--disable-gpu",
        "--force-device-scale-factor=1",
        "--window-size=800,900",
        "--virtual-time-budget=3000",
        "--dump-dom",
        filePath,
      ],
      {
        encoding: "utf8",
        timeout: CHROME_MEASUREMENT_TIMEOUT_MS,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const stderr = result.stderr ?? "";
    if (result.error) {
      throw chromeMeasurementError(
        `Chrome ${testCase.name} card measurement failed: ${result.error.message}`,
        stderr,
      );
    }
    if (result.status !== 0) {
      throw chromeMeasurementError(
        `Chrome ${testCase.name} card measurement exited ${result.status}`,
        stderr,
      );
    }
    const match = (result.stdout ?? "").match(
      /<pre id="out">([\s\S]*?)<\/pre>/,
    );
    if (match?.[1] === undefined || match[1] === "") {
      throw chromeMeasurementError(
        `Chrome did not return ${testCase.name} card measurements`,
        stderr,
      );
    }
    const parsed = JSON.parse(match[1]) as CardLayoutMeasurement & {
      sidebarWidth: number;
      mainActionLabel: string;
      menuLabels: string[];
    };
    const metaFailures: string[] = [];
    if (parsed.sidebarWidth !== SIDEBAR_WIDTH) {
      metaFailures.push(
        `sidebar width ${parsed.sidebarWidth}px is not ${SIDEBAR_WIDTH}px`,
      );
    }
    if (parsed.mainActionLabel !== testCase.expectedMainAction) {
      metaFailures.push(
        `main action ${JSON.stringify(parsed.mainActionLabel)} is not ${JSON.stringify(testCase.expectedMainAction)}`,
      );
    }
    if (
      expandMenu &&
      JSON.stringify(parsed.menuLabels) !==
        JSON.stringify(testCase.expectedMenuItems)
    ) {
      metaFailures.push(
        `menu items ${JSON.stringify(parsed.menuLabels)} are not ${JSON.stringify(testCase.expectedMenuItems)}`,
      );
    }
    return {
      failures: [...parsed.failures, ...metaFailures],
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function chromeMeasurementError(message: string, stderr: string): Error {
  const detail = stderr.trim();
  return new Error(detail === "" ? message : `${message}\n${detail}`);
}

describe("关联 PR 卡片真实布局", { retry: 1 }, () => {
  for (const testCase of CARD_CASES) {
    it(
      `${testCase.name} 状态在 400px 侧栏内无重叠和无横向溢出`,
      async () => {
        expect((await measureCard(testCase, false)).failures).toEqual([]);
      },
      CHROME_MEASUREMENT_TIMEOUT_MS,
    );

    it(
      `${testCase.name} 菜单展开态在 400px 侧栏内无重叠和无横向溢出`,
      async () => {
        expect((await measureCard(testCase, true)).failures).toEqual([]);
      },
      CHROME_MEASUREMENT_TIMEOUT_MS,
    );
  }
});
