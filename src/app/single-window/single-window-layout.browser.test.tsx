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

interface PopoverVariantMeasurement {
  itemHeights: number[];
  clientHeight: number;
  scrollHeight: number;
  tenthBottom: number;
  eleventhTop: number;
  listBottom: number;
  scrolledTop: number;
  tenItemsClientHeight: number;
  tenItemsScrollHeight: number;
  sixItemsClientHeight: number;
  sixItemsScrollHeight: number;
  constrainedPopoverHeight: number;
  constrainedSearchHeight: number;
  constrainedListClientHeight: number;
  constrainedListScrollHeight: number;
}

interface SingleWindowPopoverMeasurement {
  scopePopover: PopoverVariantMeasurement;
  pickerPopover: PopoverVariantMeasurement;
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
<style>${stylesheet()}</style>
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
          <header class="sw-workspace-bar">
            <button id="ws-pill" type="button" class="sw-workspace-project-select">redwhisk</button>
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

const expanded = {
  sidebarWidth: Math.round(sb.getBoundingClientRect().width),
  collapseBtnLeft: Math.round(collapseBtn.getBoundingClientRect().left),
  projectTriggerTop: Math.round(projTrigger.getBoundingClientRect().top),
  projectTriggerLeft: Math.round(projTrigger.getBoundingClientRect().left),
  cardClientWidth: card.clientWidth,
  cardScrollWidth: card.scrollWidth,
  innerSidebarWidth: Math.round(innerSb.getBoundingClientRect().width),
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

function measurePopoverLayout(): SingleWindowPopoverMeasurement {
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>${stylesheet()}</style>
</head>
<body>
<div id="popover-root"></div>
<pre id="out" style="display:none"></pre>
<script>
const root = document.getElementById("popover-root");
const projectNames12 = [
  "shidianguji-crawler",
  "skills",
  "open-vibe-island",
  "rumengling",
  "eos-e2e-planb",
  "itsm-risk",
  "单窗口工作台",
  "redwhisk-core",
  "代码评审助手",
  "analytics-hub",
  "第十一个项目",
  "twelfth-project-very-long-name-overflow-check",
];

function buildScopePopover(names) {
  const popover = document.createElement("div");
  popover.className = "sw-popover";
  popover.innerHTML =
    '<button type="button" class="sw-menu-item is-active">' +
      '<span class="sw-menu-item__label">所有项目</span>' +
      '<span class="sw-menu-item__meta">19 运行</span>' +
    '</button>' +
    '<div class="sw-popover-divider"></div>' +
    '<div class="sw-popover-list">' +
      names.map((name) =>
        '<button type="button" class="sw-menu-item">' +
          '<span class="sw-menu-item__main">' +
            '<span aria-hidden="true" class="sw-project-dot"></span>' +
            '<span class="sw-menu-item__label">' + name + '</span>' +
          '</span>' +
        '</button>'
      ).join("") +
    '</div>' +
    '<button type="button" class="sw-menu-item">' +
      '<span class="sw-menu-item__main">' +
        '<span class="sw-menu-item__label">添加项目…</span>' +
      '</span>' +
    '</button>' +
    '<div class="sw-popover-divider"></div>' +
    '<input type="text" class="sw-popover-search" placeholder="搜索项目…" />';
  return popover;
}

function buildPickerPopover(names) {
  const popover = document.createElement("div");
  popover.className = "sw-popover";
  popover.innerHTML =
    '<div role="listbox" class="sw-popover-list">' +
      names.map((name, index) =>
        '<button type="button" role="option" class="sw-menu-item"' + (index === 0 ? ' data-highlighted="true"' : "") + '>' +
          '<span class="sw-menu-item__main">' +
            '<span aria-hidden="true" class="sw-project-dot"></span>' +
            '<span class="sw-menu-item__label">' + name + '</span>' +
          '</span>' +
        '</button>'
      ).join("") +
    '</div>' +
    '<div class="sw-popover-divider"></div>' +
    '<input type="text" class="sw-popover-search" placeholder="搜索项目…" />';
  return popover;
}

function measureVariant(builder) {
  root.replaceChildren();

  const pop12 = builder(projectNames12);
  root.appendChild(pop12);
  const list12 = pop12.querySelector(".sw-popover-list");
  const items12 = Array.from(list12.querySelectorAll(".sw-menu-item"));
  const itemHeights = items12.map((el) => Math.round(el.getBoundingClientRect().height));
  const listRect = list12.getBoundingClientRect();
  const tenthRect = items12[9].getBoundingClientRect();
  const eleventhRect = items12[10].getBoundingClientRect();
  const clientHeight = list12.clientHeight;
  const scrollHeight = list12.scrollHeight;
  list12.scrollTop = 60;
  const scrolledTop = list12.scrollTop;

  const pop10 = builder(projectNames12.slice(0, 10));
  root.appendChild(pop10);
  const list10 = pop10.querySelector(".sw-popover-list");
  const tenItemsClientHeight = list10.clientHeight;
  const tenItemsScrollHeight = list10.scrollHeight;

  const pop6 = builder(projectNames12.slice(0, 6));
  root.appendChild(pop6);
  const list6 = pop6.querySelector(".sw-popover-list");
  const sixItemsClientHeight = list6.clientHeight;
  const sixItemsScrollHeight = list6.scrollHeight;

  const popConstrained = builder(projectNames12);
  popConstrained.style.setProperty("--available-height", "260px");
  root.appendChild(popConstrained);
  const constrainedList = popConstrained.querySelector(".sw-popover-list");
  const constrainedSearch = popConstrained.querySelector(".sw-popover-search");

  return {
    itemHeights,
    clientHeight,
    scrollHeight,
    tenthBottom: Math.round(tenthRect.bottom),
    eleventhTop: Math.round(eleventhRect.top),
    listBottom: Math.round(listRect.bottom),
    scrolledTop,
    tenItemsClientHeight,
    tenItemsScrollHeight,
    sixItemsClientHeight,
    sixItemsScrollHeight,
    constrainedPopoverHeight: Math.round(popConstrained.getBoundingClientRect().height),
    constrainedSearchHeight: Math.round(constrainedSearch.getBoundingClientRect().height),
    constrainedListClientHeight: constrainedList.clientHeight,
    constrainedListScrollHeight: constrainedList.scrollHeight,
  };
}

document.getElementById("out").textContent = JSON.stringify({
  scopePopover: measureVariant(buildScopePopover),
  pickerPopover: measureVariant(buildPickerPopover),
});
</script>
</body>
</html>`;

  const directory = mkdtempSync(join(tmpdir(), "redwhisk-sw-popover-"));
  const filePath = join(directory, "popover.html");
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
        `Chrome did not return popover measurements\n${result.stderr ?? ""}`,
      );
    }
    return JSON.parse(match[1]) as SingleWindowPopoverMeasurement;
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

  it(
    "shows 10 project items cleanly in .sw-popover-list with scrolling for overflow and respects --available-height",
    () => {
      const measured = measurePopoverLayout();

      for (const variant of [measured.scopePopover, measured.pickerPopover]) {
        expect(variant.itemHeights).toEqual(Array(12).fill(28));
        expect(variant.clientHeight).toBe(298);
        expect(variant.scrollHeight).toBe(358);
        expect(variant.tenthBottom).toBeLessThanOrEqual(variant.listBottom);
        expect(variant.eleventhTop).toBeGreaterThanOrEqual(variant.listBottom);
        expect(variant.scrolledTop).toBe(60);

        expect(variant.tenItemsClientHeight).toBe(298);
        expect(variant.tenItemsScrollHeight).toBe(298);

        expect(variant.sixItemsClientHeight).toBe(178);
        expect(variant.sixItemsScrollHeight).toBe(178);

        expect(variant.constrainedPopoverHeight).toBeLessThanOrEqual(260);
        expect(variant.constrainedSearchHeight).toBe(28);
        expect(variant.constrainedListScrollHeight).toBeGreaterThan(
          variant.constrainedListClientHeight,
        );
      }
    },
    MEASUREMENT_TIMEOUT_MS,
  );
});
