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
import { describe, expect, it } from "vitest";

import { DEFAULT_ACTIVITY_SIDEBAR_WIDTH } from "../../shared/layout/sidebar-width";
import { loadAppStylesheets } from "../../test/browser-stylesheets";

const MEASUREMENT_TIMEOUT_MS = 20_000;

interface SingleWindowLayoutMeasurement {
  expanded: {
    sidebarWidth: number;
    collapseBtnLeft: number;
    projectTriggerTop: number;
    projectTriggerLeft: number;
    cardClientWidth: number;
    cardScrollWidth: number;
    innerSidebarWidth: number;
    workspacePillWidth: number;
    workspacePillRight: number;
    workspacePillClientWidth: number;
    workspacePillScrollWidth: number;
    workspacePillValueClientWidth: number;
    workspacePillValueScrollWidth: number;
    workspaceSelectContentWidth: number;
    workspaceSelectItemClientWidth: number;
    workspaceSelectItemScrollWidth: number;
    workspaceSelectItemTextClientWidth: number;
    workspaceSelectItemTextScrollWidth: number;
    workspaceSelectItemTextRight: number;
    workspaceSelectItemLabelClientWidth: number;
    workspaceSelectItemLabelScrollWidth: number;
    workspaceSelectItemLabelRight: number;
    workspaceSelectItemLabelTextOverflow: string;
    workspaceSelectItemIndicatorLeft: number;
    segmentedLeft: number;
  };
  darkStyles: {
    sidebarBackground: string;
    footerBackground: string;
    mainBackground: string;
    cardBorderBottomWidth: string;
    cardBorderBottomStyle: string;
    cardBorderBottomColor: string;
    cardBorderRadius: string;
    activeCardBackground: string;
  };
  collapsed: {
    sidebarWidth: number;
    expandBtnLeft: number;
    expandBtnRight: number;
    workspacePillLeft: number;
  };
  fullscreenCollapsed: {
    sidebarWidth: number;
    expandBtnLeft: number;
    expandBtnRight: number;
    workspacePillLeft: number;
  };
}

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
      "Chrome not found. Set CHROME_PATH to measure single-window layout.",
    );
  }
  return found;
}

function stylesheet(): string {
  const base = loadAppStylesheets(
    [
      "src/shared/styles/tokens.css",
      "src/shared/styles/workbench-shell.css",
      "src/shared/styles/code-workspace.css",
    ],
    { includeAppCss: true },
  );
  const singleWindowCss = readFileSync(
    resolve(process.cwd(), "src/app/single-window/single-window-workbench.css"),
    "utf8",
  );
  return `${base}\n${singleWindowCss}`;
}

function measureSingleWindowLayout(): SingleWindowLayoutMeasurement {
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
@layer utilities {
  .relative { position: relative; }
  .absolute { position: absolute; }
  .right-2 { right: 8px; }
  .flex { display: flex; }
  .inline-flex { display: inline-flex; }
  .block { display: block; }
  .w-fit { width: fit-content; }
  .w-full { width: 100%; }
  .min-w-36 { min-width: 144px; }
  .min-h-9 { min-height: 36px; }
  .size-4 { width: 16px; height: 16px; }
  .flex-1 { flex: 1; }
  .shrink-0 { flex-shrink: 0; }
  .min-w-0 { min-width: 0; }
  .items-center { align-items: center; }
  .justify-between { justify-content: space-between; }
  .justify-center { justify-content: center; }
  .gap-1\\.5 { gap: 6px; }
  .gap-2 { gap: 8px; }
  .overflow-x-hidden { overflow-x: hidden; }
  .overflow-y-auto { overflow-y: auto; }
  .whitespace-nowrap { white-space: nowrap; }
  .truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .py-2 { padding-block: 8px; }
  .pr-2 { padding-right: 8px; }
  .pr-8 { padding-right: 32px; }
  .pl-1\\.5 { padding-left: 6px; }
  .pl-2\\.5 { padding-left: 10px; }
  .text-sm { font-size: 14px; line-height: 20px; }
  .border { border-width: 1px; border-style: solid; border-color: var(--color-border); }
  .rounded-md { border-radius: 6px; }
  .rounded-lg { border-radius: 8px; }
  .pointer-events-none { pointer-events: none; }
  .select-none { user-select: none; }
}
${stylesheet()}
</style>
</head>
<body>
<div id="root">
  <div id="wb" class="sw-workbench">
    <div id="sb-container" class="sw-sidebar-container">
      <aside id="sb" class="sw-sidebar">
        <div class="sw-sidebar-chrome">
          <button id="collapse-btn" type="button" class="sw-icon-btn">C</button>
        </div>
        <div class="sw-sidebar-head">
          <button id="proj-trigger" type="button" class="sw-project-trigger">
            <span class="sw-project-trigger__label">All projects</span>
          </button>
          <button type="button" class="sw-icon-btn">+</button>
        </div>
        <div class="sw-session-list">
          <button id="session-card" type="button" class="sw-session-item">
            <span class="sw-session-row-top">
              <span class="sw-session-title">超长会话标题测试验证窄侧栏下的单行省略与防溢出效果</span>
              <span class="sw-session-time">4 分钟前</span>
            </span>
            <span class="sw-session-row-output">
              <span class="sw-session-status-dot sw-session-status-dot--running"></span>
              <span class="sw-session-latest-output">Running pnpm test -- --run single-window-sidebar.test.tsx with very long arguments</span>
            </span>
            <span class="sw-session-meta">
              <span class="sw-session-agent-logo"></span>
              <span class="sw-proj-chip"><span class="sw-proj-chip__name">very-long-enterprise-repository-name</span></span>
            </span>
          </button>
          <button id="session-card-active" type="button" class="sw-session-item is-active">
            <span class="sw-session-row-top">
              <span class="sw-session-title">Active session</span>
              <span class="sw-session-time">刚刚</span>
            </span>
            <span class="sw-session-row-output">
              <span class="sw-session-status-dot sw-session-status-dot--review"></span>
              <span class="sw-session-latest-output">Ready for review</span>
            </span>
            <span class="sw-session-meta">
              <span class="sw-session-agent-logo"></span>
              <span class="sw-proj-chip"><span class="sw-proj-chip__name">redwhisk</span></span>
            </span>
          </button>
        </div>
        <nav id="sb-footer" class="sw-sidebar-footer"></nav>
      </aside>
    </div>
    <main id="sw-main" class="sw-main">
      <div id="expand-anchor" class="sw-collapsed-expand-anchor" style="display:none">
        <button id="expand-btn" type="button" class="sw-icon-btn">E</button>
      </div>
      <div class="sw-main-content">
        <section class="sw-workspace-shell">
          <header
            class="sw-workspace-bar"
            style="--sw-workspace-project-select-width: ${DEFAULT_ACTIVITY_SIDEBAR_WIDTH}px;"
          >
            <button
              id="ws-pill"
              type="button"
              class="flex w-fit items-center justify-between gap-1.5 rounded-lg border py-2 pr-2 pl-2.5 whitespace-nowrap sw-workspace-project-select"
            >
              <span class="inline-flex min-w-0 flex-1 items-center gap-1.5">
                <span aria-hidden="true" class="sw-project-dot"></span>
                <span
                  id="ws-pill-value"
                  data-slot="select-value"
                  class="block min-w-0 flex-1 truncate"
                >very-long-enterprise-workspace-project-repository-name-overflow-check</span>
              </span>
              <span aria-hidden="true" style="width:16px;height:16px;flex-shrink:0"></span>
            </button>
            <div id="ws-segmented" role="group" class="sw-workspace-segmented">
              <button type="button" class="sw-workspace-seg-btn is-active">代码</button>
              <button type="button" class="sw-workspace-seg-btn">分支</button>
              <button type="button" class="sw-workspace-seg-btn">终端</button>
            </div>
          </header>
          <div class="sw-workspace-body">
            <section class="code-workspace">
              <aside id="inner-sb" class="code-workspace__sidebar">inner</aside>
              <div class="code-workspace__splitter"></div>
              <main class="code-workspace__main">main</main>
            </section>
          </div>
        </section>
      </div>
    </main>
  </div>
</div>
<div style="position: fixed; top: 48px; left: 240px;">
  <div
    id="ws-select-content"
    data-slot="select-content"
    class="relative min-w-36 overflow-x-hidden overflow-y-auto rounded-lg sw-workspace-project-select-content"
    style="--sw-workspace-project-select-width: ${DEFAULT_ACTIVITY_SIDEBAR_WIDTH}px;"
  >
    <div role="listbox">
      <div
        id="ws-select-item"
        data-slot="select-item"
        role="option"
        aria-selected="true"
        class="relative flex min-h-9 w-full items-center gap-1.5 rounded-md py-2 pr-8 pl-1.5 text-sm select-none"
      >
        <div
          id="ws-select-item-text"
          data-slot="select-item-text"
          class="flex min-w-0 flex-1 gap-2 whitespace-nowrap"
        >
          <span class="inline-flex min-w-0 flex-1 items-center gap-1.5">
            <span aria-hidden="true" class="sw-project-dot"></span>
            <span
              id="ws-select-item-label"
              class="truncate"
            >very-long-enterprise-workspace-project-repository-name-overflow-check</span>
          </span>
        </div>
        <span
          id="ws-select-item-indicator"
          aria-hidden="true"
          class="pointer-events-none absolute right-2 flex size-4 items-center justify-center"
        >
          <svg class="pointer-events-none size-4" viewBox="0 0 24 24" aria-hidden="true"></svg>
        </span>
      </div>
    </div>
  </div>
</div>
<pre id="out" style="display:none"></pre>
<script>
const wb = document.getElementById("wb");
const sbContainer = document.getElementById("sb-container");
const sb = document.getElementById("sb");
const sbFooter = document.getElementById("sb-footer");
const swMain = document.getElementById("sw-main");
const collapseBtn = document.getElementById("collapse-btn");
const projTrigger = document.getElementById("proj-trigger");
const card = document.getElementById("session-card");
const activeCard = document.getElementById("session-card-active");
const innerSb = document.getElementById("inner-sb");
const expandAnchor = document.getElementById("expand-anchor");
const expandBtn = document.getElementById("expand-btn");
const wsPill = document.getElementById("ws-pill");
const wsPillValue = document.getElementById("ws-pill-value");
const wsSelectContent = document.getElementById("ws-select-content");
const wsSelectItem = document.getElementById("ws-select-item");
const wsSelectItemText = document.getElementById("ws-select-item-text");
const wsSelectItemLabel = document.getElementById("ws-select-item-label");
const wsSelectItemIndicator = document.getElementById("ws-select-item-indicator");
const wsSegmented = document.getElementById("ws-segmented");
const wsPillRect = wsPill.getBoundingClientRect();
const wsSelectContentRect = wsSelectContent.getBoundingClientRect();
const wsSelectItemTextRect = wsSelectItemText.getBoundingClientRect();
const wsSelectItemLabelRect = wsSelectItemLabel.getBoundingClientRect();
const wsSelectItemIndicatorRect = wsSelectItemIndicator.getBoundingClientRect();

const expanded = {
  sidebarWidth: Math.round(sb.getBoundingClientRect().width),
  collapseBtnLeft: Math.round(collapseBtn.getBoundingClientRect().left),
  projectTriggerTop: Math.round(projTrigger.getBoundingClientRect().top),
  projectTriggerLeft: Math.round(projTrigger.getBoundingClientRect().left),
  cardClientWidth: card.clientWidth,
  cardScrollWidth: card.scrollWidth,
  innerSidebarWidth: Math.round(innerSb.getBoundingClientRect().width),
  workspacePillWidth: Math.round(wsPillRect.width),
  workspacePillRight: Math.round(wsPillRect.right),
  workspacePillClientWidth: wsPill.clientWidth,
  workspacePillScrollWidth: wsPill.scrollWidth,
  workspacePillValueClientWidth: wsPillValue.clientWidth,
  workspacePillValueScrollWidth: wsPillValue.scrollWidth,
  workspaceSelectContentWidth: Math.round(wsSelectContentRect.width),
  workspaceSelectItemClientWidth: wsSelectItem.clientWidth,
  workspaceSelectItemScrollWidth: wsSelectItem.scrollWidth,
  workspaceSelectItemTextClientWidth: wsSelectItemText.clientWidth,
  workspaceSelectItemTextScrollWidth: wsSelectItemText.scrollWidth,
  workspaceSelectItemTextRight: wsSelectItemTextRect.right,
  workspaceSelectItemLabelClientWidth: wsSelectItemLabel.clientWidth,
  workspaceSelectItemLabelScrollWidth: wsSelectItemLabel.scrollWidth,
  workspaceSelectItemLabelRight: wsSelectItemLabelRect.right,
  workspaceSelectItemLabelTextOverflow: getComputedStyle(wsSelectItemLabel).textOverflow,
  workspaceSelectItemIndicatorLeft: wsSelectItemIndicatorRect.left,
  segmentedLeft: Math.round(wsSegmented.getBoundingClientRect().left),
};

document.documentElement.setAttribute("data-theme", "dark");
const sbStyle = getComputedStyle(sb);
const footerStyle = getComputedStyle(sbFooter);
const mainStyle = getComputedStyle(swMain);
const cardStyle = getComputedStyle(card);
const activeCardStyle = getComputedStyle(activeCard);
const darkStyles = {
  sidebarBackground: sbStyle.backgroundColor,
  footerBackground: footerStyle.backgroundColor,
  mainBackground: mainStyle.backgroundColor,
  cardBorderBottomWidth: cardStyle.borderBottomWidth,
  cardBorderBottomStyle: cardStyle.borderBottomStyle,
  cardBorderBottomColor: cardStyle.borderBottomColor,
  cardBorderRadius: cardStyle.borderRadius,
  activeCardBackground: activeCardStyle.backgroundColor,
};
document.documentElement.removeAttribute("data-theme");

wb.classList.add("sw-workbench--sidebar-collapsed");
sbContainer.classList.add("sw-sidebar-container--collapsed");
sbContainer.setAttribute("hidden", "");
expandAnchor.style.display = "flex";

const collapsed = {
  sidebarWidth: Math.round(sb.getBoundingClientRect().width),
  expandBtnLeft: Math.round(expandBtn.getBoundingClientRect().left),
  expandBtnRight: Math.round(expandBtn.getBoundingClientRect().right),
  workspacePillLeft: Math.round(wsPill.getBoundingClientRect().left),
};

wb.classList.add("sw-workbench--window-fullscreen");
const fullscreenCollapsed = {
  sidebarWidth: Math.round(sb.getBoundingClientRect().width),
  expandBtnLeft: Math.round(expandBtn.getBoundingClientRect().left),
  expandBtnRight: Math.round(expandBtn.getBoundingClientRect().right),
  workspacePillLeft: Math.round(wsPill.getBoundingClientRect().left),
};

document.getElementById("out").textContent = JSON.stringify({ expanded, darkStyles, collapsed, fullscreenCollapsed });
</script>
</body>
</html>`;

  const directory = mkdtempSync(join(tmpdir(), "redwhisk-sw-layout-"));
  const filePath = join(directory, "layout.html");
  try {
    writeFileSync(filePath, html);
    const result = spawnSync(
      chromeBinary(),
      [
        "--headless",
        "--disable-gpu",
        "--window-size=1200,780",
        "--virtual-time-budget=3000",
        "--dump-dom",
        filePath,
      ],
      {
        encoding: "utf8",
        timeout: MEASUREMENT_TIMEOUT_MS,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    if (result.error) {
      throw new Error(result.error.message);
    }
    if (result.status !== 0) {
      throw new Error(`Chrome exited ${result.status}: ${result.stderr ?? ""}`);
    }
    const match = (result.stdout ?? "").match(
      /<pre id="out"[^>]*>([\s\S]*?)<\/pre>/,
    );
    if (match?.[1] === undefined || match[1] === "") {
      throw new Error(
        `Chrome did not return single-window measurements\n${result.stderr ?? ""}`,
      );
    }
    return JSON.parse(match[1]) as SingleWindowLayoutMeasurement;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("single-window browser layout geometry", () => {
  it(
    "keeps 230px sidebars, traffic-light safe areas, and card truncation overflow-free",
    () => {
      const measured = measureSingleWindowLayout();

      expect(measured.expanded.sidebarWidth).toBe(230);
      expect(measured.expanded.innerSidebarWidth).toBe(230);
      expect(measured.expanded.workspacePillWidth).toBe(230);
      expect(measured.expanded.workspacePillWidth).toBe(
        measured.expanded.innerSidebarWidth,
      );
      expect(measured.expanded.workspacePillScrollWidth).toBeLessThanOrEqual(
        measured.expanded.workspacePillClientWidth,
      );
      expect(measured.expanded.workspacePillValueScrollWidth).toBeGreaterThan(
        measured.expanded.workspacePillValueClientWidth,
      );
      expect(measured.expanded.workspaceSelectContentWidth).toBe(230);
      expect(
        measured.expanded.workspaceSelectItemScrollWidth,
      ).toBeLessThanOrEqual(measured.expanded.workspaceSelectItemClientWidth);
      expect(
        measured.expanded.workspaceSelectItemTextScrollWidth,
      ).toBeLessThanOrEqual(
        measured.expanded.workspaceSelectItemTextClientWidth,
      );
      expect(
        measured.expanded.workspaceSelectItemLabelScrollWidth,
      ).toBeGreaterThan(measured.expanded.workspaceSelectItemLabelClientWidth);
      expect(measured.expanded.workspaceSelectItemLabelTextOverflow).toBe(
        "ellipsis",
      );
      expect(
        measured.expanded.workspaceSelectItemTextRight,
      ).toBeLessThanOrEqual(measured.expanded.workspaceSelectItemIndicatorLeft);
      expect(
        measured.expanded.workspaceSelectItemLabelRight,
      ).toBeLessThanOrEqual(measured.expanded.workspaceSelectItemIndicatorLeft);
      expect(measured.expanded.segmentedLeft).toBe(
        measured.expanded.workspacePillRight + 12,
      );
      expect(measured.expanded.collapseBtnLeft).toBeGreaterThanOrEqual(78);
      expect(measured.expanded.projectTriggerTop).toBeGreaterThanOrEqual(36);
      expect(measured.expanded.cardScrollWidth).toBeLessThanOrEqual(
        measured.expanded.cardClientWidth,
      );

      expect(measured.collapsed.sidebarWidth).toBe(0);
      expect(measured.collapsed.expandBtnLeft).toBeGreaterThanOrEqual(78);
      expect(measured.collapsed.workspacePillLeft).toBeGreaterThanOrEqual(
        measured.collapsed.expandBtnRight,
      );
      expect(measured.collapsed.workspacePillLeft).toBeGreaterThanOrEqual(112);

      expect(measured.darkStyles.mainBackground).toBe("rgb(42, 42, 43)");
      expect(measured.darkStyles.sidebarBackground).toBe(
        measured.darkStyles.mainBackground,
      );
      expect(measured.darkStyles.footerBackground).toBe(
        measured.darkStyles.mainBackground,
      );
      expect(measured.darkStyles.cardBorderBottomWidth).toBe("1px");
      expect(measured.darkStyles.cardBorderBottomStyle).toBe("solid");
      expect(measured.darkStyles.cardBorderBottomColor).toBe("rgb(70, 73, 79)");
      expect(measured.darkStyles.cardBorderRadius).toBe("0px");
      expect(measured.darkStyles.activeCardBackground).toBe("rgb(67, 69, 74)");

      expect(measured.fullscreenCollapsed.sidebarWidth).toBe(0);
      expect(measured.fullscreenCollapsed.expandBtnLeft).toBe(8);
      expect(measured.fullscreenCollapsed.workspacePillLeft).toBe(42);
      expect(
        measured.fullscreenCollapsed.workspacePillLeft,
      ).toBeGreaterThanOrEqual(measured.fullscreenCollapsed.expandBtnRight);
    },
    MEASUREMENT_TIMEOUT_MS,
  );
});
