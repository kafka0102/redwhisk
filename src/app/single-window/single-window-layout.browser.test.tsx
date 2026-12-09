import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { DEFAULT_ACTIVITY_SIDEBAR_WIDTH } from "../../shared/layout/sidebar-width";
import { loadAppStylesheets } from "../../test/browser-stylesheets";
import {
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  runChromeMeasurement,
} from "../../test/chrome-measurement";

const TRANSPARENT_PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

interface SingleWindowLayoutMeasurement {
  expanded: {
    sidebarWidth: number;
    collapseBtnLeft: number;
    projectTriggerTop: number;
    projectTriggerLeft: number;
    cardClientWidth: number;
    cardScrollWidth: number;
    cardProjectNameClientWidth: number;
    cardProjectNameScrollWidth: number;
    cardProjectNameLeft: number;
    cardProjectNameRight: number;
    cardProjectNameTextOverflow: string;
    cardProjectNameWhiteSpace: string;
    cardTimeLeft: number;
    cardTimeClientWidth: number;
    cardTimeScrollWidth: number;
    cardTitleLeft: number;
    cardTitleClientWidth: number;
    cardTitleScrollWidth: number;
    cardTitleTextOverflow: string;
    cardTitleWhiteSpace: string;
    cardBranchClientWidth: number;
    cardBranchScrollWidth: number;
    cardBranchTextOverflow: string;
    cardBranchWhiteSpace: string;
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
  lightStyles: {
    activeCardBackground: string;
    activeCardBoxShadow: string;
    activeProjectNameColor: string;
    activeTitleColor: string;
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
    activeCardBoxShadow: string;
    activeProjectNameColor: string;
    activeTitleColor: string;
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
  fullscreenExpanded: {
    chromeHeight: number;
    brandDisplay: string;
    logoWidth: number;
    logoHeight: number;
    logoLeft: number;
    logoRight: number;
    nameLeft: number;
    projectTriggerContentLeft: number;
    brandRight: number;
    collapseBtnLeft: number;
    narrowBrandNameScrollWidth: number;
    narrowBrandNameClientWidth: number;
    narrowBrandNameTextOverflow: string;
    narrowBrandNameWhiteSpace: string;
    narrowBrandRight: number;
    narrowCollapseBtnLeft: number;
    narrowCollapseBtnRight: number;
    narrowSidebarRight: number;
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

interface StatusIconAlignmentMeasurement {
  itemHeights: number[];
  dividerCount: number;
  pinnedShort: {
    itemRight: number;
    labelRight: number;
    pinLeft: number;
    pinRight: number;
    pinWidth: number;
    pinHeight: number;
    iconsDisplay: string;
    iconsFlexShrink: string;
  };
  pinnedLong: {
    itemClientWidth: number;
    itemScrollWidth: number;
    labelClientWidth: number;
    labelScrollWidth: number;
    labelRight: number;
    pinLeft: number;
    pinRight: number;
  };
  hiddenShort: {
    hiddenLeft: number;
    hiddenRight: number;
    hiddenWidth: number;
    hiddenHeight: number;
    iconsDisplay: string;
    iconsFlexShrink: string;
  };
  hiddenLong: {
    itemClientWidth: number;
    itemScrollWidth: number;
    labelClientWidth: number;
    labelScrollWidth: number;
    labelRight: number;
    hiddenLeft: number;
    hiddenRight: number;
  };
  bothPinnedHidden: {
    hiddenRight: number;
    pinLeft: number;
    pinRight: number;
    pinWidth: number;
    pinHeight: number;
    iconsDisplay: string;
    iconsFlexShrink: string;
  };
}

interface SingleWindowPopoverMeasurement {
  scopePopover: PopoverVariantMeasurement;
  pickerPopover: PopoverVariantMeasurement;
  statusIconAlignment: StatusIconAlignmentMeasurement;
}

interface GlobalIssueCardLayoutMeasurement {
  badgeWidth: number;
  badgeRight: number;
  badgeNameScrollWidth: number;
  badgeNameClientWidth: number;
  badgeNameTextOverflow: string;
  badgeNameWhiteSpace: string;
  asideLeft: number;
  metaAsideFlexShrink: string;
  metaAsideColor: string;
  updatedScrollWidth: number;
  updatedClientWidth: number;
  titleIdentityDisplay: string;
  titleIdentityFlexShrink: string;
  titleIdentityAlignItems: string;
  titleIdentityFontSize: string;
  titleIdentityLineHeight: string;
  titleIdentityFontVariantNumeric: string;
  titleIdentityColor: string;
  markRight: number;
  markCenterY: number;
  idLeft: number;
  idRight: number;
  idCenterY: number;
  idScrollWidth: number;
  idClientWidth: number;
  titleLeft: number;
  titleCenterY: number;
  titleHeight: number;
  titleScrollWidth: number;
  titleClientWidth: number;
  titleWhiteSpace: string;
  titleTextOverflow: string;
  titleRowRight: number;
  runLeft: number;
  laneCardsScrollWidth: number;
  laneCardsClientWidth: number;
  shortIdLineWidth: number;
  shortIdLineRight: number;
  shortIdLineFlexGrow: string;
  shortBadgeWidth: number;
  shortAsideLeft: number;
  shortAsideFlexShrink: string;
  singleTitleWhiteSpace: string;
  singleTitleHeight: number;
  prBadgeMaxWidth: string;
  prBadgeWidth: number;
}

interface ProjectGuideLayoutMeasurement {
  cardMaxWidth: string;
  cardWidth: number;
  narrowCardWidth: number;
  narrowHostInnerWidth: number;
  itemClientWidth: number;
  itemScrollWidth: number;
  nameWhiteSpace: string;
  nameFlexShrink: string;
  nameScrollWidth: number;
  nameClientWidth: number;
  nameHeight: number;
  nameRight: number;
  pathLeft: number;
  nameCenterY: number;
  pathCenterY: number;
  pathWhiteSpace: string;
  pathTextOverflow: string;
  pathScrollWidth: number;
  pathClientWidth: number;
  branchDotWidth: number;
  branchDotHeight: number;
  branchDotFlexShrink: string;
  branchTextWhiteSpace: string;
  branchTextOverflow: string;
  branchTextScrollWidth: number;
  branchTextClientWidth: number;
  branchTriggerScrollWidth: number;
  branchTriggerClientWidth: number;
}

function stylesheet(): string {
  const base = loadAppStylesheets(
    [
      "src/shared/styles/tokens.css",
      "src/shared/styles/workbench-shell.css",
      "src/shared/styles/code-workspace.css",
      "src/shared/styles/issues-board.css",
    ],
    { includeAppCss: true },
  );
  const singleWindowCss = readFileSync(
    resolve(process.cwd(), "src/app/single-window/single-window-workbench.css"),
    "utf8",
  );
  return `${base}\n${singleWindowCss}`;
}

function runLayoutChromeMeasurement<T>(html: string): T {
  return runChromeMeasurement<T>({
    html,
    tempPrefix: "redwhisk-sw-layout-",
    fileName: "layout.html",
    windowSize: "1200,780",
    label: "single-window layout",
  });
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
        <div id="sidebar-chrome" class="sw-sidebar-chrome">
          <div id="sidebar-brand" class="sw-sidebar-brand" style="display:none"><img id="sidebar-brand-logo" class="sw-sidebar-brand__logo" src="${TRANSPARENT_PNG_DATA_URI}" alt="" width="18" height="18" draggable="false" /><span id="sidebar-brand-name" class="sw-sidebar-brand__name">RedWhisk</span></div><button id="collapse-btn" type="button" class="sw-icon-btn">C</button>
        </div>
        <div class="sw-sidebar-head">
          <button id="proj-trigger" type="button" class="sw-project-trigger">
            <span id="proj-trigger-label" class="sw-project-trigger__label">All projects</span>
          </button>
          <button type="button" class="sw-icon-btn">+</button>
        </div>
        <div class="sw-session-list">
          <button id="session-card" type="button" class="sw-session-item">
            <span class="sw-session-row-project"><span class="sw-session-project-monogram">VR</span><span id="card-project-name" class="sw-session-project-name">very-long-enterprise-repository-name-overflow-check</span><span id="card-time" class="sw-session-time">4 分钟前</span></span>
            <span class="sw-session-row-title"><span class="sw-session-dot-slot"><span class="sw-session-status-dot sw-session-status-dot--running"></span></span><span id="card-title" class="sw-session-title">超长会话标题测试验证窄侧栏下的单行省略与防溢出效果</span></span>
            <span class="sw-session-meta"><span class="sw-session-agent-logo"></span><span class="sw-session-meta-issue">#42</span><span class="sw-session-meta-branch"><span class="sw-session-meta-branch-icon" style="width:11px;height:11px"></span><span id="card-branch-name" class="sw-session-meta-branch-name">feat/very-long-enterprise-branch-name-overflow-check</span></span></span>
          </button>
          <button id="session-card-active" type="button" class="sw-session-item is-active">
            <span class="sw-session-row-project"><span class="sw-session-project-icon"><img class="sw-session-project-icon__img" src="${TRANSPARENT_PNG_DATA_URI}" alt="" /></span><span id="active-card-project-name" class="sw-session-project-name">redwhisk</span><span class="sw-session-time">刚刚</span></span>
            <span class="sw-session-row-title"><span class="sw-session-dot-slot"><span class="sw-session-status-dot sw-session-status-dot--review"></span></span><span id="active-card-title" class="sw-session-title">Active session</span></span>
            <span class="sw-session-meta"><span class="sw-session-agent-logo"></span><span class="sw-session-meta-branch"><span class="sw-session-meta-branch-name">main</span></span></span>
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
const sidebarChrome = document.getElementById("sidebar-chrome");
const sidebarBrand = document.getElementById("sidebar-brand");
const sidebarBrandLogo = document.getElementById("sidebar-brand-logo");
const sidebarBrandName = document.getElementById("sidebar-brand-name");
const collapseBtn = document.getElementById("collapse-btn");
const projTrigger = document.getElementById("proj-trigger");
const projTriggerLabel = document.getElementById("proj-trigger-label");
const card = document.getElementById("session-card");
const cardProjectName = document.getElementById("card-project-name");
const cardTime = document.getElementById("card-time");
const cardTitle = document.getElementById("card-title");
const cardBranchName = document.getElementById("card-branch-name");
const activeCard = document.getElementById("session-card-active");
const activeCardProjectName = document.getElementById("active-card-project-name");
const activeCardTitle = document.getElementById("active-card-title");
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

const cardProjectNameRect = cardProjectName.getBoundingClientRect();
const cardTimeRect = cardTime.getBoundingClientRect();
const cardTitleRect = cardTitle.getBoundingClientRect();
const cardProjectNameStyle = getComputedStyle(cardProjectName);
const cardTitleStyle = getComputedStyle(cardTitle);
const cardBranchStyle = getComputedStyle(cardBranchName);

const expanded = {
  sidebarWidth: Math.round(sb.getBoundingClientRect().width),
  collapseBtnLeft: Math.round(collapseBtn.getBoundingClientRect().left),
  projectTriggerTop: Math.round(projTrigger.getBoundingClientRect().top),
  projectTriggerLeft: Math.round(projTrigger.getBoundingClientRect().left),
  cardClientWidth: card.clientWidth,
  cardScrollWidth: card.scrollWidth,
  cardProjectNameClientWidth: cardProjectName.clientWidth,
  cardProjectNameScrollWidth: cardProjectName.scrollWidth,
  cardProjectNameLeft: cardProjectNameRect.left,
  cardProjectNameRight: cardProjectNameRect.right,
  cardProjectNameTextOverflow: cardProjectNameStyle.textOverflow,
  cardProjectNameWhiteSpace: cardProjectNameStyle.whiteSpace,
  cardTimeLeft: cardTimeRect.left,
  cardTimeClientWidth: cardTime.clientWidth,
  cardTimeScrollWidth: cardTime.scrollWidth,
  cardTitleLeft: cardTitleRect.left,
  cardTitleClientWidth: cardTitle.clientWidth,
  cardTitleScrollWidth: cardTitle.scrollWidth,
  cardTitleTextOverflow: cardTitleStyle.textOverflow,
  cardTitleWhiteSpace: cardTitleStyle.whiteSpace,
  cardBranchClientWidth: cardBranchName.clientWidth,
  cardBranchScrollWidth: cardBranchName.scrollWidth,
  cardBranchTextOverflow: cardBranchStyle.textOverflow,
  cardBranchWhiteSpace: cardBranchStyle.whiteSpace,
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

const lightActiveCardStyle = getComputedStyle(activeCard);
const lightStyles = {
  activeCardBackground: lightActiveCardStyle.backgroundColor,
  activeCardBoxShadow: lightActiveCardStyle.boxShadow,
  activeProjectNameColor: getComputedStyle(activeCardProjectName).color,
  activeTitleColor: getComputedStyle(activeCardTitle).color,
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
  activeCardBoxShadow: activeCardStyle.boxShadow,
  activeProjectNameColor: getComputedStyle(activeCardProjectName).color,
  activeTitleColor: getComputedStyle(activeCardTitle).color,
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

wb.classList.remove("sw-workbench--sidebar-collapsed");
sbContainer.classList.remove("sw-sidebar-container--collapsed");
sbContainer.removeAttribute("hidden");
expandAnchor.style.display = "none";
sidebarBrand.style.display = "";

const chromeRect = sidebarChrome.getBoundingClientRect();
const logoRect = sidebarBrandLogo.getBoundingClientRect();
const brandNameRect = sidebarBrandName.getBoundingClientRect();
const brandRect = sidebarBrand.getBoundingClientRect();
const projTriggerLabelRect = projTriggerLabel.getBoundingClientRect();
const fullscreenCollapseRect = collapseBtn.getBoundingClientRect();

const fullscreenExpandedBase = {
  chromeHeight: Math.round(chromeRect.height),
  brandDisplay: getComputedStyle(sidebarBrand).display,
  logoWidth: Math.round(logoRect.width),
  logoHeight: Math.round(logoRect.height),
  logoLeft: Math.round(logoRect.left),
  logoRight: Math.round(logoRect.right),
  nameLeft: Math.round(brandNameRect.left),
  projectTriggerContentLeft: Math.round(projTriggerLabelRect.left),
  brandRight: Math.round(brandRect.right),
  collapseBtnLeft: Math.round(fullscreenCollapseRect.left),
};

sidebarBrandName.textContent = "RedWhisk Enterprise Super Long Brand Name Overflow Check";
sbContainer.style.setProperty("--sw-sidebar-width", "200px");
const narrowBrandStyle = getComputedStyle(sidebarBrandName);
const narrowBrandRect = sidebarBrand.getBoundingClientRect();
const narrowCollapseRect = collapseBtn.getBoundingClientRect();
const narrowSidebarRect = sb.getBoundingClientRect();

const fullscreenExpanded = {
  ...fullscreenExpandedBase,
  narrowBrandNameScrollWidth: sidebarBrandName.scrollWidth,
  narrowBrandNameClientWidth: sidebarBrandName.clientWidth,
  narrowBrandNameTextOverflow: narrowBrandStyle.textOverflow,
  narrowBrandNameWhiteSpace: narrowBrandStyle.whiteSpace,
  narrowBrandRight: Math.round(narrowBrandRect.right),
  narrowCollapseBtnLeft: Math.round(narrowCollapseRect.left),
  narrowCollapseBtnRight: Math.round(narrowCollapseRect.right),
  narrowSidebarRight: Math.round(narrowSidebarRect.right),
};

document.getElementById("out").textContent = JSON.stringify({ expanded, lightStyles, darkStyles, collapsed, fullscreenCollapsed, fullscreenExpanded });
</script>
</body>
</html>`;

  return runLayoutChromeMeasurement<SingleWindowLayoutMeasurement>(html);
}

function measureGlobalIssueCardLayout(): GlobalIssueCardLayoutMeasurement {
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>${stylesheet()}</style>
</head>
<body>
<div id="root">
  <div class="sw-workbench">
    <div class="sw-sidebar-container">
      <aside class="sw-sidebar"></aside>
    </div>
    <main class="sw-main">
      <div class="sw-main-content">
        <section class="sw-global-issues-shell">
          <header class="issue-surface-header issue-surface-header--activity"></header>
          <div class="sw-global-issues-body">
            <section class="issues-kanban">
              <section class="issue-lane issue-lane--backlog">
                <div class="issue-lane__header">
                  <div class="issue-lane__title-row">
                    <span class="issue-lane__status-dot"></span>
                    <h3>待办</h3>
                    <span class="issue-lane__count">1</span>
                  </div>
                </div>
                <div id="global-lane-cards" class="issue-lane__cards" role="list">
                  <div role="listitem">
                    <div id="global-card" class="issue-card__shell">
                      <button type="button" class="issue-card issue-card__hit" aria-label="Global issue"></button>
                      <span class="issue-card__meta-row">
                        <span class="issue-card__id-line">
                          <span id="global-badge" class="sw-issue-project-badge">
                            <span class="sw-project-dot" style="background-color: #2563eb"></span>
                            <span id="global-badge-name" class="sw-issue-project-badge__name">weread-exporter-super-long-repository-name</span>
                          </span>
                        </span>
                        <span id="global-meta-aside" class="issue-card__meta-aside">
                          <span id="global-updated" class="issue-card__updated">3 天前</span>
                          <span class="issue-assignee"><span class="issue-assignee__avatar">U</span></span>
                        </span>
                      </span>
                      <div class="issue-card__body-row">
                        <div class="issue-card__body">
                          <span id="global-title-row" class="issue-card__title-row">
                            <span id="global-title-identity" class="issue-card__title-identity"><span id="global-source-mark" class="issue-source-mark" role="img"><svg viewBox="0 0 16 16"></svg></span><span id="global-issue-id" class="issue-card__id">#446</span></span>
                            <span id="global-title" class="issue-card__title">在全局看板窄列卡片中验证超长标题保持单行省略且不与右侧运行按钮发生碰撞或引发横向溢出</span>
                          </span>
                        </div>
                        <button id="global-run-btn" type="button" class="issue-card__run">R</button>
                      </div>
                    </div>
                  </div>
                </div>
              </section>
              <section class="issue-lane issue-lane--running">
                <div class="issue-lane__header"><div class="issue-lane__title-row"><h3>进行中</h3></div></div>
                <div class="issue-lane__cards" role="list">
                  <div role="listitem">
                    <div id="short-global-card" class="issue-card__shell">
                      <button type="button" class="issue-card issue-card__hit" aria-label="Short global issue"></button>
                      <span class="issue-card__meta-row">
                        <span id="short-id-line" class="issue-card__id-line">
                          <span id="short-badge" class="sw-issue-project-badge">
                            <span class="sw-project-dot" style="background-color: #2563eb"></span>
                            <span class="sw-issue-project-badge__name">Alpha</span>
                          </span>
                        </span>
                        <span id="short-meta-aside" class="issue-card__meta-aside">
                          <span class="issue-card__updated">1 小时前</span>
                          <span class="issue-assignee"><span class="issue-assignee__avatar">A</span></span>
                        </span>
                      </span>
                      <div class="issue-card__body-row">
                        <div class="issue-card__body">
                          <span class="issue-card__title-row">
                            <span class="issue-card__title-identity"><span class="issue-source-mark" role="img"><svg viewBox="0 0 16 16"></svg></span><span class="issue-card__id">#12</span></span>
                            <span class="issue-card__title">短项目名全局卡片</span>
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </section>
              <section class="issue-lane issue-lane--review">
                <div class="issue-lane__header"><div class="issue-lane__title-row"><h3>待审核</h3></div></div>
                <div class="issue-lane__cards" role="list"></div>
              </section>
              <section class="issue-lane issue-lane--completed">
                <div class="issue-lane__header"><div class="issue-lane__title-row"><h3>已完成</h3></div></div>
                <div class="issue-lane__cards" role="list">
                  <div role="listitem">
                    <div class="issue-card__shell">
                      <button type="button" class="issue-card issue-card__hit" aria-label="Single issue"></button>
                      <span class="issue-card__meta-row">
                        <span class="issue-card__id-line">
                          <span class="issue-source-mark" role="img"><svg viewBox="0 0 16 16"></svg></span>
                          <span class="issue-card__id">#11</span>
                        </span>
                        <span class="issue-card__meta-aside">
                          <span class="issue-card__updated">刚刚</span>
                        </span>
                      </span>
                      <div class="issue-card__body-row">
                        <div class="issue-card__body">
                          <span id="single-title" class="issue-card__title">单项目看板卡片标题在未传项目徽标时保持多行自然折行展示以完整呈现任务内容</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </section>
            </section>
          </div>
        </section>
        <section class="sw-global-issues-shell" style="flex: 0 0 80px">
          <div class="change-request-list">
            <div class="change-request-title__text">
              <p class="change-request-meta">
                <span id="pr-badge" class="sw-issue-project-badge">
                  <span class="sw-project-dot" style="background-color: #16a34a"></span>
                  <span class="sw-issue-project-badge__name">weread-exporter-super-long-repository-name</span>
                </span>
                · #88
              </p>
            </div>
          </div>
        </section>
      </div>
    </main>
  </div>
</div>
<pre id="out" style="display:none"></pre>
<script>
const laneCards = document.getElementById("global-lane-cards");
const badge = document.getElementById("global-badge");
const badgeName = document.getElementById("global-badge-name");
const metaAside = document.getElementById("global-meta-aside");
const updated = document.getElementById("global-updated");
const titleIdentity = document.getElementById("global-title-identity");
const mark = document.getElementById("global-source-mark");
const issueId = document.getElementById("global-issue-id");
const titleRow = document.getElementById("global-title-row");
const title = document.getElementById("global-title");
const runBtn = document.getElementById("global-run-btn");
const shortIdLine = document.getElementById("short-id-line");
const shortBadge = document.getElementById("short-badge");
const shortMetaAside = document.getElementById("short-meta-aside");
const singleTitle = document.getElementById("single-title");
const prBadge = document.getElementById("pr-badge");

const badgeRect = badge.getBoundingClientRect();
const asideRect = metaAside.getBoundingClientRect();
const markRect = mark.getBoundingClientRect();
const idRect = issueId.getBoundingClientRect();
const titleRect = title.getBoundingClientRect();
const titleRowRect = titleRow.getBoundingClientRect();
const runRect = runBtn.getBoundingClientRect();
const shortIdLineRect = shortIdLine.getBoundingClientRect();
const shortBadgeRect = shortBadge.getBoundingClientRect();
const shortAsideRect = shortMetaAside.getBoundingClientRect();
const singleTitleRect = singleTitle.getBoundingClientRect();
const prBadgeRect = prBadge.getBoundingClientRect();

const badgeNameStyle = getComputedStyle(badgeName);
const metaAsideStyle = getComputedStyle(metaAside);
const titleIdentityStyle = getComputedStyle(titleIdentity);
const titleStyle = getComputedStyle(title);
const shortIdLineStyle = getComputedStyle(shortIdLine);
const shortAsideStyle = getComputedStyle(shortMetaAside);
const singleTitleStyle = getComputedStyle(singleTitle);
const prBadgeStyle = getComputedStyle(prBadge);

const centerY = (rect) => (rect.top + rect.bottom) / 2;

document.getElementById("out").textContent = JSON.stringify({
  badgeWidth: badgeRect.width,
  badgeRight: badgeRect.right,
  badgeNameScrollWidth: badgeName.scrollWidth,
  badgeNameClientWidth: badgeName.clientWidth,
  badgeNameTextOverflow: badgeNameStyle.textOverflow,
  badgeNameWhiteSpace: badgeNameStyle.whiteSpace,
  asideLeft: asideRect.left,
  metaAsideFlexShrink: metaAsideStyle.flexShrink,
  metaAsideColor: metaAsideStyle.color,
  updatedScrollWidth: updated.scrollWidth,
  updatedClientWidth: updated.clientWidth,
  titleIdentityDisplay: titleIdentityStyle.display,
  titleIdentityFlexShrink: titleIdentityStyle.flexShrink,
  titleIdentityAlignItems: titleIdentityStyle.alignItems,
  titleIdentityFontSize: titleIdentityStyle.fontSize,
  titleIdentityLineHeight: titleIdentityStyle.lineHeight,
  titleIdentityFontVariantNumeric: titleIdentityStyle.fontVariantNumeric,
  titleIdentityColor: titleIdentityStyle.color,
  markRight: markRect.right,
  markCenterY: centerY(markRect),
  idLeft: idRect.left,
  idRight: idRect.right,
  idCenterY: centerY(idRect),
  idScrollWidth: issueId.scrollWidth,
  idClientWidth: issueId.clientWidth,
  titleLeft: titleRect.left,
  titleCenterY: centerY(titleRect),
  titleHeight: titleRect.height,
  titleScrollWidth: title.scrollWidth,
  titleClientWidth: title.clientWidth,
  titleWhiteSpace: titleStyle.whiteSpace,
  titleTextOverflow: titleStyle.textOverflow,
  titleRowRight: titleRowRect.right,
  runLeft: runRect.left,
  laneCardsScrollWidth: laneCards.scrollWidth,
  laneCardsClientWidth: laneCards.clientWidth,
  shortIdLineWidth: shortIdLineRect.width,
  shortIdLineRight: shortIdLineRect.right,
  shortIdLineFlexGrow: shortIdLineStyle.flexGrow,
  shortBadgeWidth: shortBadgeRect.width,
  shortAsideLeft: shortAsideRect.left,
  shortAsideFlexShrink: shortAsideStyle.flexShrink,
  singleTitleWhiteSpace: singleTitleStyle.whiteSpace,
  singleTitleHeight: singleTitleRect.height,
  prBadgeMaxWidth: prBadgeStyle.maxWidth,
  prBadgeWidth: prBadgeRect.width,
});
</script>
</body>
</html>`;

  return runLayoutChromeMeasurement<GlobalIssueCardLayoutMeasurement>(html);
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

function measureStatusIconAlignment() {
  root.replaceChildren();
  const popover = document.createElement("div");
  popover.className = "sw-popover";

  function renderRow(key, name, isPinned, isHidden) {
    const hiddenHtml = isHidden
      ? '<span class="sw-menu-item__status-icon sw-menu-item__hidden-icon" role="img" aria-label="全局隐藏"><svg width="12" height="12" viewBox="0 0 24 24"></svg></span>'
      : "";
    const pinHtml = isPinned
      ? '<span class="sw-menu-item__status-icon sw-menu-item__pin-icon" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 24 24"></svg></span>'
      : "";
    const iconsHtml = isPinned || isHidden
      ? '<span class="sw-menu-item__status-icons">' + hiddenHtml + pinHtml + '</span>'
      : "";
    return (
      '<button type="button" class="sw-menu-item" data-case="' + key + '">' +
        '<span class="sw-menu-item__main">' +
          '<span aria-hidden="true" class="sw-project-dot"></span>' +
          '<span class="sw-menu-item__label">' + name + '</span>' +
        '</span>' +
        iconsHtml +
      '</button>'
    );
  }

  popover.innerHTML =
    '<button type="button" class="sw-menu-item is-active">' +
      '<span class="sw-menu-item__label">所有项目</span>' +
    '</button>' +
    '<div class="sw-popover-divider"></div>' +
    '<div class="sw-popover-list">' +
      renderRow("pinned-short", "itsm-risk", true, false) +
      renderRow("pinned-long", "pinned-project-with-an-extremely-long-name-overflow-alignment-check", true, false) +
      renderRow("both-pinned-hidden", "pinned-hidden", true, true) +
      '<div class="sw-popover-divider"></div>' +
      renderRow("normal-short", "we-workspace", false, false) +
      '<div class="sw-popover-divider"></div>' +
      renderRow("hidden-short", "it-idc-index", false, true) +
      renderRow("hidden-long", "hidden-project-with-an-extremely-long-name-overflow-alignment-check", false, true) +
    '</div>' +
    '<button type="button" class="sw-menu-item">' +
      '<span class="sw-menu-item__main">' +
        '<span class="sw-menu-item__label">添加项目…</span>' +
      '</span>' +
    '</button>' +
    '<div class="sw-popover-divider"></div>' +
    '<input type="text" class="sw-popover-search" placeholder="搜索项目…" />';

  root.appendChild(popover);

  const list = popover.querySelector(".sw-popover-list");
  const listItems = Array.from(list.querySelectorAll(".sw-menu-item"));
  const dividerCount = list.querySelectorAll(".sw-popover-divider").length;

  function row(key) {
    return list.querySelector('[data-case="' + key + '"]');
  }

  const pinnedShortRow = row("pinned-short");
  const pinnedShortLabel = pinnedShortRow.querySelector(".sw-menu-item__label");
  const pinnedShortIcons = pinnedShortRow.querySelector(".sw-menu-item__status-icons");
  const pinnedShortPin = pinnedShortRow.querySelector(".sw-menu-item__pin-icon");
  const pinnedShortIconsStyle = getComputedStyle(pinnedShortIcons);
  const pinnedShortRowRect = pinnedShortRow.getBoundingClientRect();
  const pinnedShortLabelRect = pinnedShortLabel.getBoundingClientRect();
  const pinnedShortPinRect = pinnedShortPin.getBoundingClientRect();

  const pinnedLongRow = row("pinned-long");
  const pinnedLongLabel = pinnedLongRow.querySelector(".sw-menu-item__label");
  const pinnedLongPin = pinnedLongRow.querySelector(".sw-menu-item__pin-icon");
  const pinnedLongLabelRect = pinnedLongLabel.getBoundingClientRect();
  const pinnedLongPinRect = pinnedLongPin.getBoundingClientRect();

  const hiddenShortRow = row("hidden-short");
  const hiddenShortIcons = hiddenShortRow.querySelector(".sw-menu-item__status-icons");
  const hiddenShortIcon = hiddenShortRow.querySelector(".sw-menu-item__hidden-icon");
  const hiddenShortIconsStyle = getComputedStyle(hiddenShortIcons);
  const hiddenShortIconRect = hiddenShortIcon.getBoundingClientRect();

  const hiddenLongRow = row("hidden-long");
  const hiddenLongLabel = hiddenLongRow.querySelector(".sw-menu-item__label");
  const hiddenLongIcon = hiddenLongRow.querySelector(".sw-menu-item__hidden-icon");
  const hiddenLongLabelRect = hiddenLongLabel.getBoundingClientRect();
  const hiddenLongIconRect = hiddenLongIcon.getBoundingClientRect();

  const bothRow = row("both-pinned-hidden");
  const bothIcons = bothRow.querySelector(".sw-menu-item__status-icons");
  const bothHidden = bothRow.querySelector(".sw-menu-item__hidden-icon");
  const bothPin = bothRow.querySelector(".sw-menu-item__pin-icon");
  const bothIconsStyle = getComputedStyle(bothIcons);
  const bothHiddenRect = bothHidden.getBoundingClientRect();
  const bothPinRect = bothPin.getBoundingClientRect();

  return {
    itemHeights: listItems.map((el) => Math.round(el.getBoundingClientRect().height)),
    dividerCount,
    pinnedShort: {
      itemRight: pinnedShortRowRect.right,
      labelRight: pinnedShortLabelRect.right,
      pinLeft: pinnedShortPinRect.left,
      pinRight: pinnedShortPinRect.right,
      pinWidth: pinnedShortPinRect.width,
      pinHeight: pinnedShortPinRect.height,
      iconsDisplay: pinnedShortIconsStyle.display,
      iconsFlexShrink: pinnedShortIconsStyle.flexShrink,
    },
    pinnedLong: {
      itemClientWidth: pinnedLongRow.clientWidth,
      itemScrollWidth: pinnedLongRow.scrollWidth,
      labelClientWidth: pinnedLongLabel.clientWidth,
      labelScrollWidth: pinnedLongLabel.scrollWidth,
      labelRight: pinnedLongLabelRect.right,
      pinLeft: pinnedLongPinRect.left,
      pinRight: pinnedLongPinRect.right,
    },
    hiddenShort: {
      hiddenLeft: hiddenShortIconRect.left,
      hiddenRight: hiddenShortIconRect.right,
      hiddenWidth: hiddenShortIconRect.width,
      hiddenHeight: hiddenShortIconRect.height,
      iconsDisplay: hiddenShortIconsStyle.display,
      iconsFlexShrink: hiddenShortIconsStyle.flexShrink,
    },
    hiddenLong: {
      itemClientWidth: hiddenLongRow.clientWidth,
      itemScrollWidth: hiddenLongRow.scrollWidth,
      labelClientWidth: hiddenLongLabel.clientWidth,
      labelScrollWidth: hiddenLongLabel.scrollWidth,
      labelRight: hiddenLongLabelRect.right,
      hiddenLeft: hiddenLongIconRect.left,
      hiddenRight: hiddenLongIconRect.right,
    },
    bothPinnedHidden: {
      hiddenRight: bothHiddenRect.right,
      pinLeft: bothPinRect.left,
      pinRight: bothPinRect.right,
      pinWidth: bothPinRect.width,
      pinHeight: bothPinRect.height,
      iconsDisplay: bothIconsStyle.display,
      iconsFlexShrink: bothIconsStyle.flexShrink,
    },
  };
}

document.getElementById("out").textContent = JSON.stringify({
  scopePopover: measureVariant(buildScopePopover),
  pickerPopover: measureVariant(buildPickerPopover),
  statusIconAlignment: measureStatusIconAlignment(),
});
</script>
</body>
</html>`;

  return runChromeMeasurement<SingleWindowPopoverMeasurement>({
    html,
    tempPrefix: "redwhisk-sw-popover-",
    fileName: "popover.html",
    windowSize: "1200,780",
    label: "popover",
  });
}

function measureProjectGuideLayout(): ProjectGuideLayoutMeasurement {
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>${stylesheet()}</style>
</head>
<body style="margin:0">
<div id="wide-host" style="width:1200px;height:400px;display:flex">
  <section class="sw-anchor-guide" aria-label="guide">
    <div id="guide-card" class="sw-anchor-guide__card">
      <h2 class="sw-anchor-guide__title">选择一个项目以继续</h2>
      <div class="sw-anchor-guide__list">
        <button id="guide-item" type="button" class="sw-anchor-guide__item">
          <span aria-hidden="true" class="sw-project-dot" style="background-color:#2563eb"></span><span class="sw-anchor-guide__item-text"><span id="guide-item-name" class="sw-anchor-guide__item-name">enterprise-very-long-project-name-no-wrap-check</span><span id="guide-item-path" class="sw-anchor-guide__item-path">/Users/developer/workspace/organization/division/department/project-repository-super-long-path-for-ellipsis-truncation</span></span>
        </button>
      </div>
    </div>
  </section>
</div>
<div id="narrow-host" style="width:420px;height:200px;display:flex">
  <section class="sw-anchor-guide" aria-label="narrow-guide">
    <div id="narrow-guide-card" class="sw-anchor-guide__card">
      <h2 class="sw-anchor-guide__title">选择一个项目以继续</h2>
    </div>
  </section>
</div>
<div style="width:900px;height:120px">
  <section class="code-workspace">
    <aside class="code-workspace__sidebar">
      <div class="code-workspace__branch-bar">
        <button type="button" class="code-workspace__back-project" aria-label="返回项目列表"></button><button id="ws-branch-trigger" type="button" class="code-workspace__branch"><span class="code-workspace__branch-label"><span id="ws-branch-dot" aria-hidden="true" class="code-workspace__branch-dot" style="background-color:#2563eb"></span><span id="ws-branch-text" class="code-workspace__branch-text">super-long-project-prefix-name / feat/extremely-long-branch-name-single-line-truncation-check</span></span><svg width="14" height="14" aria-hidden="true"></svg></button><button type="button" class="code-workspace__refresh" aria-label="搜索"></button>
      </div>
    </aside>
    <div class="code-workspace__splitter"></div>
    <main class="code-workspace__main"></main>
  </section>
</div>
<pre id="out" style="display:none"></pre>
<script>
const card = document.getElementById("guide-card");
const narrowCard = document.getElementById("narrow-guide-card");
const narrowGuide = narrowCard.parentElement;
const item = document.getElementById("guide-item");
const itemName = document.getElementById("guide-item-name");
const itemPath = document.getElementById("guide-item-path");
const branchDot = document.getElementById("ws-branch-dot");
const branchText = document.getElementById("ws-branch-text");
const branchTrigger = document.getElementById("ws-branch-trigger");

const cardStyle = getComputedStyle(card);
const nameStyle = getComputedStyle(itemName);
const pathStyle = getComputedStyle(itemPath);
const dotStyle = getComputedStyle(branchDot);
const branchTextStyle = getComputedStyle(branchText);

const cardRect = card.getBoundingClientRect();
const narrowCardRect = narrowCard.getBoundingClientRect();
const narrowGuideStyle = getComputedStyle(narrowGuide);
const narrowHostInnerWidth =
  narrowGuide.clientWidth -
  parseFloat(narrowGuideStyle.paddingLeft) -
  parseFloat(narrowGuideStyle.paddingRight);
const nameRect = itemName.getBoundingClientRect();
const pathRect = itemPath.getBoundingClientRect();
const dotRect = branchDot.getBoundingClientRect();

const centerY = (rect) => (rect.top + rect.bottom) / 2;

document.getElementById("out").textContent = JSON.stringify({
  cardMaxWidth: cardStyle.maxWidth,
  cardWidth: Math.round(cardRect.width),
  narrowCardWidth: Math.round(narrowCardRect.width),
  narrowHostInnerWidth: Math.round(narrowHostInnerWidth),
  itemClientWidth: item.clientWidth,
  itemScrollWidth: item.scrollWidth,
  nameWhiteSpace: nameStyle.whiteSpace,
  nameFlexShrink: nameStyle.flexShrink,
  nameScrollWidth: itemName.scrollWidth,
  nameClientWidth: itemName.clientWidth,
  nameHeight: Math.round(nameRect.height),
  nameRight: nameRect.right,
  pathLeft: pathRect.left,
  nameCenterY: centerY(nameRect),
  pathCenterY: centerY(pathRect),
  pathWhiteSpace: pathStyle.whiteSpace,
  pathTextOverflow: pathStyle.textOverflow,
  pathScrollWidth: itemPath.scrollWidth,
  pathClientWidth: itemPath.clientWidth,
  branchDotWidth: Math.round(dotRect.width),
  branchDotHeight: Math.round(dotRect.height),
  branchDotFlexShrink: dotStyle.flexShrink,
  branchTextWhiteSpace: branchTextStyle.whiteSpace,
  branchTextOverflow: branchTextStyle.textOverflow,
  branchTextScrollWidth: branchText.scrollWidth,
  branchTextClientWidth: branchText.clientWidth,
  branchTriggerScrollWidth: branchTrigger.scrollWidth,
  branchTriggerClientWidth: branchTrigger.clientWidth,
});
</script>
</body>
</html>`;

  return runChromeMeasurement<ProjectGuideLayoutMeasurement>({
    html,
    tempPrefix: "redwhisk-sw-guide-",
    fileName: "guide.html",
    windowSize: "1200,780",
    label: "project-guide",
  });
}

describe("single-window browser layout geometry", () => {
  it(
    "keeps 230px outer sidebars, 320px code/changes sidebars, traffic-light safe areas, and card truncation overflow-free",
    () => {
      const measured = measureSingleWindowLayout();

      expect(measured.expanded.sidebarWidth).toBe(230);
      expect(measured.expanded.innerSidebarWidth).toBe(320);
      expect(measured.expanded.workspacePillWidth).toBe(230);
      expect(measured.expanded.workspacePillWidth).toBe(
        measured.expanded.sidebarWidth,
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
      expect(measured.expanded.cardProjectNameScrollWidth).toBeGreaterThan(
        measured.expanded.cardProjectNameClientWidth,
      );
      expect(measured.expanded.cardProjectNameTextOverflow).toBe("ellipsis");
      expect(measured.expanded.cardProjectNameWhiteSpace).toBe("nowrap");
      expect(measured.expanded.cardProjectNameRight).toBeLessThanOrEqual(
        measured.expanded.cardTimeLeft - 5.5,
      );
      expect(measured.expanded.cardTimeScrollWidth).toBeLessThanOrEqual(
        measured.expanded.cardTimeClientWidth + 0.5,
      );
      expect(measured.expanded.cardTitleScrollWidth).toBeGreaterThan(
        measured.expanded.cardTitleClientWidth,
      );
      expect(measured.expanded.cardTitleTextOverflow).toBe("ellipsis");
      expect(measured.expanded.cardTitleWhiteSpace).toBe("nowrap");
      expect(measured.expanded.cardBranchScrollWidth).toBeGreaterThan(
        measured.expanded.cardBranchClientWidth,
      );
      expect(measured.expanded.cardBranchTextOverflow).toBe("ellipsis");
      expect(measured.expanded.cardBranchWhiteSpace).toBe("nowrap");
      expect(
        Math.abs(
          measured.expanded.cardProjectNameLeft -
            measured.expanded.cardTitleLeft,
        ),
      ).toBeLessThanOrEqual(1);

      expect(measured.collapsed.sidebarWidth).toBe(0);
      expect(measured.collapsed.expandBtnLeft).toBeGreaterThanOrEqual(78);
      expect(measured.collapsed.workspacePillLeft).toBeGreaterThanOrEqual(
        measured.collapsed.expandBtnRight,
      );
      expect(measured.collapsed.workspacePillLeft).toBeGreaterThanOrEqual(112);

      expect(measured.lightStyles.activeCardBackground).toBe(
        "rgb(233, 234, 238)",
      );
      expect(measured.lightStyles.activeCardBoxShadow).toBe(
        "rgb(17, 17, 17) 2px 0px 0px 0px inset",
      );
      expect(measured.lightStyles.activeProjectNameColor).toBe(
        "rgb(23, 24, 26)",
      );
      expect(measured.lightStyles.activeTitleColor).toBe("rgb(17, 17, 17)");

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
      expect(measured.darkStyles.activeCardBackground).toBe("rgb(22, 23, 25)");
      expect(measured.darkStyles.activeCardBoxShadow).toBe(
        "rgb(255, 255, 255) 2px 0px 0px 0px inset",
      );
      expect(measured.darkStyles.activeProjectNameColor).toBe(
        "rgb(243, 244, 246)",
      );
      expect(measured.darkStyles.activeTitleColor).toBe("rgb(255, 255, 255)");

      expect(measured.fullscreenCollapsed.sidebarWidth).toBe(0);
      expect(measured.fullscreenCollapsed.expandBtnLeft).toBe(8);
      expect(measured.fullscreenCollapsed.workspacePillLeft).toBe(42);
      expect(
        measured.fullscreenCollapsed.workspacePillLeft,
      ).toBeGreaterThanOrEqual(measured.fullscreenCollapsed.expandBtnRight);

      expect(measured.fullscreenExpanded.chromeHeight).toBe(36);
      expect(measured.fullscreenExpanded.brandDisplay).toBe("flex");
      expect(measured.fullscreenExpanded.logoWidth).toBe(18);
      expect(measured.fullscreenExpanded.logoHeight).toBe(18);
      expect(measured.fullscreenExpanded.logoLeft).toBe(12);
      expect(
        measured.fullscreenExpanded.nameLeft -
          measured.fullscreenExpanded.logoRight,
      ).toBe(7);
      expect(
        Math.abs(
          measured.fullscreenExpanded.logoLeft -
            measured.fullscreenExpanded.projectTriggerContentLeft,
        ),
      ).toBeLessThanOrEqual(1);
      expect(measured.fullscreenExpanded.brandRight + 8).toBeLessThanOrEqual(
        measured.fullscreenExpanded.collapseBtnLeft,
      );
      expect(
        measured.fullscreenExpanded.narrowBrandNameScrollWidth,
      ).toBeGreaterThan(measured.fullscreenExpanded.narrowBrandNameClientWidth);
      expect(measured.fullscreenExpanded.narrowBrandNameTextOverflow).toBe(
        "ellipsis",
      );
      expect(measured.fullscreenExpanded.narrowBrandNameWhiteSpace).toBe(
        "nowrap",
      );
      expect(
        measured.fullscreenExpanded.narrowBrandRight + 8,
      ).toBeLessThanOrEqual(measured.fullscreenExpanded.narrowCollapseBtnLeft);
      expect(
        measured.fullscreenExpanded.narrowCollapseBtnRight,
      ).toBeLessThanOrEqual(measured.fullscreenExpanded.narrowSidebarRight - 8);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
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

      const alignment = measured.statusIconAlignment;
      expect(alignment.dividerCount).toBe(2);
      expect(alignment.itemHeights).toEqual(Array(6).fill(28));

      // 置顶短名项图标贴右且与文字之间留有明显空白
      expect(
        Math.abs(
          alignment.pinnedShort.itemRight - 8 - alignment.pinnedShort.pinRight,
        ),
      ).toBeLessThanOrEqual(0.5);
      expect(alignment.pinnedShort.pinLeft).toBeGreaterThan(
        alignment.pinnedShort.labelRight + 20,
      );
      expect(alignment.pinnedShort.iconsDisplay).toBe("flex");
      expect(alignment.pinnedShort.iconsFlexShrink).toBe("0");
      expect(Math.abs(alignment.pinnedShort.pinWidth - 14)).toBeLessThanOrEqual(
        0.5,
      );
      expect(
        Math.abs(alignment.pinnedShort.pinHeight - 14),
      ).toBeLessThanOrEqual(0.5);

      // 隐藏短名项图标与置顶短名项图标严格垂直对齐
      expect(
        Math.abs(
          alignment.hiddenShort.hiddenLeft - alignment.pinnedShort.pinLeft,
        ),
      ).toBeLessThanOrEqual(0.5);
      expect(
        Math.abs(
          alignment.hiddenShort.hiddenRight - alignment.pinnedShort.pinRight,
        ),
      ).toBeLessThanOrEqual(0.5);
      expect(
        Math.abs(
          alignment.hiddenShort.hiddenWidth - alignment.pinnedShort.pinWidth,
        ),
      ).toBeLessThanOrEqual(0.5);
      expect(alignment.hiddenShort.iconsDisplay).toBe("flex");
      expect(alignment.hiddenShort.iconsFlexShrink).toBe("0");
      expect(
        Math.abs(alignment.hiddenShort.hiddenHeight - 14),
      ).toBeLessThanOrEqual(0.5);

      // 超长名置顶项与超长名隐藏项：省略、无重叠、无横向溢出且图标仍与短名项严格对齐
      expect(alignment.pinnedLong.labelScrollWidth).toBeGreaterThan(
        alignment.pinnedLong.labelClientWidth,
      );
      expect(alignment.pinnedLong.pinLeft).toBeGreaterThanOrEqual(
        alignment.pinnedLong.labelRight + 7.5,
      );
      expect(alignment.pinnedLong.itemScrollWidth).toBeLessThanOrEqual(
        alignment.pinnedLong.itemClientWidth,
      );
      expect(
        Math.abs(alignment.pinnedLong.pinLeft - alignment.pinnedShort.pinLeft),
      ).toBeLessThanOrEqual(0.5);
      expect(
        Math.abs(
          alignment.pinnedLong.pinRight - alignment.pinnedShort.pinRight,
        ),
      ).toBeLessThanOrEqual(0.5);

      expect(alignment.hiddenLong.labelScrollWidth).toBeGreaterThan(
        alignment.hiddenLong.labelClientWidth,
      );
      expect(alignment.hiddenLong.hiddenLeft).toBeGreaterThanOrEqual(
        alignment.hiddenLong.labelRight + 7.5,
      );
      expect(alignment.hiddenLong.itemScrollWidth).toBeLessThanOrEqual(
        alignment.hiddenLong.itemClientWidth,
      );
      expect(
        Math.abs(
          alignment.hiddenLong.hiddenLeft - alignment.pinnedShort.pinLeft,
        ),
      ).toBeLessThanOrEqual(0.5);
      expect(
        Math.abs(
          alignment.hiddenLong.hiddenRight - alignment.pinnedShort.pinRight,
        ),
      ).toBeLessThanOrEqual(0.5);

      // 同时置顶 + 隐藏项：最右置顶图标与单图标行严格垂直对齐，隐藏图标位于其左侧间隔 4px
      expect(alignment.bothPinnedHidden.iconsDisplay).toBe("flex");
      expect(alignment.bothPinnedHidden.iconsFlexShrink).toBe("0");
      expect(
        Math.abs(
          alignment.bothPinnedHidden.pinLeft - alignment.pinnedShort.pinLeft,
        ),
      ).toBeLessThanOrEqual(0.5);
      expect(
        Math.abs(
          alignment.bothPinnedHidden.pinRight - alignment.pinnedShort.pinRight,
        ),
      ).toBeLessThanOrEqual(0.5);
      expect(
        Math.abs(alignment.bothPinnedHidden.pinWidth - 14),
      ).toBeLessThanOrEqual(0.5);
      expect(
        Math.abs(alignment.bothPinnedHidden.pinHeight - 14),
      ).toBeLessThanOrEqual(0.5);
      expect(
        Math.abs(
          alignment.bothPinnedHidden.pinLeft -
            alignment.bothPinnedHidden.hiddenRight -
            4,
        ),
      ).toBeLessThanOrEqual(0.5);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "expands global issue project badges, aligns single-line title identity, preserves single-project wrapping and PR badge cap",
    () => {
      const measured = measureGlobalIssueCardLayout();

      // AC-5: 全局卡片第一行项目徽标宽度 > 96px 且单行省略，不与 meta-aside 重合且更新日期不截断；短项目名时 id-line 仍撑满可用宽度，meta-aside 不收缩
      expect(measured.badgeWidth).toBeGreaterThan(96);
      expect(measured.badgeNameScrollWidth).toBeGreaterThan(
        measured.badgeNameClientWidth,
      );
      expect(measured.badgeNameTextOverflow).toBe("ellipsis");
      expect(measured.badgeNameWhiteSpace).toBe("nowrap");
      expect(measured.badgeRight).toBeLessThanOrEqual(measured.asideLeft - 7.5);
      expect(measured.updatedScrollWidth).toBeLessThanOrEqual(
        measured.updatedClientWidth + 0.5,
      );
      expect(measured.metaAsideFlexShrink).toBe("0");
      expect(measured.shortIdLineWidth).toBeGreaterThan(
        measured.shortBadgeWidth + 20,
      );
      expect(measured.shortIdLineRight).toBeGreaterThanOrEqual(
        measured.shortAsideLeft - 8.5,
      );
      expect(measured.shortIdLineFlexGrow).toBe("1");
      expect(measured.shortAsideFlexShrink).toBe("0");

      // AC-6: 全局卡片标题行图标/ID/标题同行顺序对齐，title-identity 锁定紧凑间距与样式，超长标题单行省略，不与运行按钮重合且无横向溢出
      expect(measured.markRight).toBeLessThan(measured.idLeft);
      expect(measured.idLeft - measured.markRight).toBeGreaterThanOrEqual(5.5);
      // .issue-card__title-identity 在 .issue-card__title-row (display: flex) 内作为 flex item 被块化，inline-flex 计算为 "flex"（删掉声明则回落为 "block"）
      expect(measured.titleIdentityDisplay).toBe("flex");
      expect(measured.titleIdentityFlexShrink).toBe("0");
      expect(measured.titleIdentityAlignItems).toBe("center");
      expect(measured.titleIdentityFontSize).toBe("11px");
      expect(
        Math.abs(parseFloat(measured.titleIdentityLineHeight) - 13.2),
      ).toBeLessThanOrEqual(0.1);
      expect(measured.titleIdentityFontVariantNumeric).toBe("tabular-nums");
      expect(measured.titleIdentityColor).toBe(measured.metaAsideColor);
      expect(measured.idRight).toBeLessThan(measured.titleLeft);
      expect(
        Math.abs(measured.markCenterY - measured.idCenterY),
      ).toBeLessThanOrEqual(2);
      expect(
        Math.abs(measured.idCenterY - measured.titleCenterY),
      ).toBeLessThanOrEqual(2);
      expect(
        Math.abs(measured.markCenterY - measured.titleCenterY),
      ).toBeLessThanOrEqual(2);
      expect(measured.idScrollWidth).toBeLessThanOrEqual(
        measured.idClientWidth + 0.5,
      );
      expect(measured.titleWhiteSpace).toBe("nowrap");
      expect(measured.titleTextOverflow).toBe("ellipsis");
      expect(measured.titleScrollWidth).toBeGreaterThan(
        measured.titleClientWidth,
      );
      expect(measured.titleHeight).toBeLessThanOrEqual(22);
      expect(measured.titleRowRight).toBeLessThanOrEqual(
        measured.runLeft - 7.5,
      );
      expect(measured.laneCardsScrollWidth).toBeLessThanOrEqual(
        measured.laneCardsClientWidth + 1,
      );

      // AC-3: 单项目卡片标题保持多行自然折行
      expect(measured.singleTitleWhiteSpace).toBe("normal");
      expect(measured.singleTitleHeight).toBeGreaterThan(22);

      // AC-7: PR 列表保持 .sw-issue-project-badge 最大宽度 96px
      expect(measured.prBadgeMaxWidth).toBe("96px");
      expect(measured.prBadgeWidth).toBeLessThanOrEqual(96.5);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "renders SingleWindowProjectGuide at 600px max width with single-line non-wrapping project names, ellipsis paths, and overflow-free branch dot header",
    () => {
      const measured = measureProjectGuideLayout();

      expect(measured.cardMaxWidth).toBe("600px");
      expect(measured.cardWidth).toBe(600);
      expect(measured.cardWidth).toBeGreaterThan(440);
      expect(measured.narrowCardWidth).toBeLessThanOrEqual(
        measured.narrowHostInnerWidth,
      );

      expect(measured.itemScrollWidth).toBeLessThanOrEqual(
        measured.itemClientWidth,
      );
      expect(measured.nameWhiteSpace).toBe("nowrap");
      expect(measured.nameFlexShrink).toBe("0");
      expect(measured.nameScrollWidth).toBeLessThanOrEqual(
        measured.nameClientWidth,
      );
      expect(measured.nameHeight).toBeLessThanOrEqual(24);
      expect(
        Math.abs(measured.nameCenterY - measured.pathCenterY),
      ).toBeLessThanOrEqual(2);
      expect(measured.pathLeft - measured.nameRight).toBeGreaterThanOrEqual(
        7.5,
      );
      expect(measured.pathWhiteSpace).toBe("nowrap");
      expect(measured.pathTextOverflow).toBe("ellipsis");
      expect(measured.pathScrollWidth).toBeGreaterThan(
        measured.pathClientWidth,
      );

      expect(measured.branchDotWidth).toBe(7);
      expect(measured.branchDotHeight).toBe(7);
      expect(measured.branchDotFlexShrink).toBe("0");
      expect(measured.branchTextWhiteSpace).toBe("nowrap");
      expect(measured.branchTextOverflow).toBe("ellipsis");
      expect(measured.branchTextScrollWidth).toBeGreaterThan(
        measured.branchTextClientWidth,
      );
      expect(measured.branchTriggerScrollWidth).toBeLessThanOrEqual(
        measured.branchTriggerClientWidth,
      );
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
