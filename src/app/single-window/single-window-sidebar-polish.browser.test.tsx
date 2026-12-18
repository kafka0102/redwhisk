import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { loadAppStylesheets } from "../../test/browser-stylesheets";
import {
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  runChromeMeasurement,
} from "../../test/chrome-measurement";

interface SidebarPolishThemeMeasurement {
  tabsTrackBg: string;
  tabsTrackBorderColor: string;
  activeTabBg: string;
  activeTabColor: string;
  activeTabBoxShadow: string;
  activeTabBorderTopColor: string;
  inactiveTabBg: string;
  inactiveTabBorderTopColor: string;
  cardTimeColor: string;
  cardMetaColor: string;
  cardSepColor: string;
  activeCardBg: string;
  activeCardTimeColor: string;
  activeCardMetaColor: string;
  activeCardSepColor: string;
  width200: {
    sidebarWidth: number;
    sidebarClientWidth: number;
    sidebarScrollWidth: number;
    headClientWidth: number;
    headScrollWidth: number;
    tabsClientWidth: number;
    tabsScrollWidth: number;
    tabWidths: number[];
    tabOverflows: boolean[];
    gapToPlus: number;
  };
  width230: {
    sidebarWidth: number;
    sidebarClientWidth: number;
    sidebarScrollWidth: number;
    headClientWidth: number;
    headScrollWidth: number;
    tabsClientWidth: number;
    tabsScrollWidth: number;
    tabWidths: number[];
    tabOverflows: boolean[];
    gapToPlus: number;
  };
}

function buildStylesheet(): string {
  const tokens = loadAppStylesheets(["src/shared/styles/tokens.css"], {
    includeAppCss: true,
  });
  const workbenchCss = readFileSync(
    resolve(process.cwd(), "src/app/single-window/single-window-workbench.css"),
    "utf8",
  );
  return `${tokens}\n${workbenchCss}`;
}

function renderSidebarFixture(prefix: string, widthPx: number): string {
  return `
<div class="sw-sidebar-container" style="--sw-sidebar-width: ${widthPx}px; height: 420px;">
  <aside id="${prefix}-sidebar" class="sw-sidebar exec-sidebar">
    <section class="exec-panel exec-panel--expanded">
      <div id="${prefix}-head" class="sw-sidebar-head exec-panel__head">
        <div id="${prefix}-tabs" role="tablist" class="sw-status-tabs">
          <button id="${prefix}-tab-all" type="button" role="tab" aria-selected="true" class="sw-status-tab is-active">
            <svg width="14" height="14" viewBox="0 0 24 24"></svg>
            <span class="sw-status-tab__count">12</span>
          </button>
          <button id="${prefix}-tab-running" type="button" role="tab" aria-selected="false" class="sw-status-tab">
            <svg width="14" height="14" viewBox="0 0 24 24"></svg>
            <span class="sw-status-tab__count">5</span>
          </button>
          <button id="${prefix}-tab-review" type="button" role="tab" aria-selected="false" class="sw-status-tab">
            <svg width="14" height="14" viewBox="0 0 24 24"></svg>
            <span class="sw-status-tab__count tab-count--danger">100+</span>
          </button>
        </div>
        <div id="${prefix}-actions" class="sw-sidebar-head__actions">
          <button type="button" class="sw-icon-btn">+</button>
        </div>
      </div>
      <div class="sw-session-list exec-panel__list">
        <button id="${prefix}-card" type="button" class="sw-session-item">
          <span class="sw-session-row-project">
            <span class="sw-session-project-name">redwhisk</span>
            <span id="${prefix}-time" class="sw-session-time">15 分钟前</span>
          </span>
          <span class="sw-session-row-title">
            <span class="sw-session-dot-slot"><span class="sw-session-status-dot exec-dot--running"></span></span>
            <span class="sw-session-title">实现侧栏三态图标标签</span>
          </span>
          <span id="${prefix}-meta" class="sw-session-meta">
            <span class="exec-item__left-meta">
              <span class="exec-item__stage">评审</span>
              <span id="${prefix}-sep" class="exec-item__sep">·</span>
              <span class="exec-item__wt">feat/571</span>
            </span>
            <span class="sw-session-meta-issue">#571</span>
          </span>
        </button>
        <button id="${prefix}-active-card" type="button" class="sw-session-item is-active">
          <span class="sw-session-row-project">
            <span class="sw-session-project-name">redwhisk</span>
            <span id="${prefix}-active-time" class="sw-session-time">32 分钟前</span>
          </span>
          <span class="sw-session-row-title">
            <span class="sw-session-dot-slot"><span class="sw-session-status-dot exec-dot--confirm"></span></span>
            <span class="sw-session-title">选中会话暗色对比度校验</span>
          </span>
          <span id="${prefix}-active-meta" class="sw-session-meta">
            <span class="exec-item__left-meta">
              <span class="exec-item__stage">开发</span>
              <span id="${prefix}-active-sep" class="exec-item__sep">·</span>
              <span class="exec-item__wt">main</span>
            </span>
            <span class="sw-session-meta-issue">#573</span>
          </span>
        </button>
      </div>
    </section>
  </aside>
</div>`;
}

function measureSidebarPolish(
  theme: "light" | "dark",
): SidebarPolishThemeMeasurement {
  const html = `<!doctype html>
<html${theme === "dark" ? ' data-theme="dark"' : ""}>
<head>
<meta charset="utf-8" />
<style>
${buildStylesheet()}
html, body { width: 960px; height: 640px; margin: 0; display: flex; gap: 24px; padding: 16px; }
</style>
</head>
<body>
${renderSidebarFixture("w230", 230)}
${renderSidebarFixture("w200", 200)}
<pre id="out" style="display:none"></pre>
<script>
const round = (v) => Math.round(v * 10) / 10;
const measureWidthCase = (prefix) => {
  const sidebar = document.getElementById(prefix + "-sidebar");
  const head = document.getElementById(prefix + "-head");
  const tabs = document.getElementById(prefix + "-tabs");
  const actions = document.getElementById(prefix + "-actions");
  const tabEls = Array.from(tabs.querySelectorAll('[role="tab"]'));
  const tabsRect = tabs.getBoundingClientRect();
  const actionsRect = actions.getBoundingClientRect();
  return {
    sidebarWidth: round(sidebar.getBoundingClientRect().width),
    sidebarClientWidth: sidebar.clientWidth,
    sidebarScrollWidth: sidebar.scrollWidth,
    headClientWidth: head.clientWidth,
    headScrollWidth: head.scrollWidth,
    tabsClientWidth: tabs.clientWidth,
    tabsScrollWidth: tabs.scrollWidth,
    tabWidths: tabEls.map((el) => round(el.getBoundingClientRect().width)),
    tabOverflows: tabEls.map((el) => el.scrollWidth > el.clientWidth),
    gapToPlus: round(actionsRect.left - tabsRect.right),
  };
};

const tabsStyle = getComputedStyle(document.getElementById("w230-tabs"));
const activeTabStyle = getComputedStyle(document.getElementById("w230-tab-all"));
const inactiveTabStyle = getComputedStyle(document.getElementById("w230-tab-running"));
const cardTimeStyle = getComputedStyle(document.getElementById("w230-time"));
const cardMetaStyle = getComputedStyle(document.getElementById("w230-meta"));
const cardSepStyle = getComputedStyle(document.getElementById("w230-sep"));
const activeCardStyle = getComputedStyle(document.getElementById("w230-active-card"));
const activeCardTimeStyle = getComputedStyle(document.getElementById("w230-active-time"));
const activeCardMetaStyle = getComputedStyle(document.getElementById("w230-active-meta"));
const activeCardSepStyle = getComputedStyle(document.getElementById("w230-active-sep"));

document.getElementById("out").textContent = JSON.stringify({
  tabsTrackBg: tabsStyle.backgroundColor,
  tabsTrackBorderColor: tabsStyle.borderTopColor,
  activeTabBg: activeTabStyle.backgroundColor,
  activeTabColor: activeTabStyle.color,
  activeTabBoxShadow: activeTabStyle.boxShadow,
  activeTabBorderTopColor: activeTabStyle.borderTopColor,
  inactiveTabBg: inactiveTabStyle.backgroundColor,
  inactiveTabBorderTopColor: inactiveTabStyle.borderTopColor,
  cardTimeColor: cardTimeStyle.color,
  cardMetaColor: cardMetaStyle.color,
  cardSepColor: cardSepStyle.color,
  activeCardBg: activeCardStyle.backgroundColor,
  activeCardTimeColor: activeCardTimeStyle.color,
  activeCardMetaColor: activeCardMetaStyle.color,
  activeCardSepColor: activeCardSepStyle.color,
  width200: measureWidthCase("w200"),
  width230: measureWidthCase("w230"),
});
</script>
</body>
</html>`;

  return runChromeMeasurement<SidebarPolishThemeMeasurement>({
    html,
    tempPrefix: "redwhisk-sw-sidebar-polish-",
    fileName: `sidebar-polish-${theme}.html`,
    windowSize: "960,640",
    label: `sidebar polish (${theme})`,
  });
}

describe("Issue #571 侧栏三态图标标签与暗色卡片对比度真实 Chrome 测量", () => {
  it(
    "暗色模式卡片普通态(#a6adb9)与选中态(#b8bdc7)对比度、浅/深色 Tab 选中背景与透明边框符合规范",
    () => {
      const light = measureSidebarPolish("light");
      const dark = measureSidebarPolish("dark");

      // 浅色 Tab 轨道与选中背景加深（无阴影、透明边框）
      expect(light.tabsTrackBg).toBe("rgb(247, 248, 250)");
      expect(light.activeTabBg).toBe("rgb(228, 231, 238)");
      expect(light.activeTabBoxShadow).toBe("none");
      expect(light.activeTabBorderTopColor).toBe("rgba(0, 0, 0, 0)");
      expect(light.inactiveTabBorderTopColor).toBe("rgba(0, 0, 0, 0)");

      // 深色 Tab 轨道与选中背景加深（内阴影、白字、透明边框）
      expect(dark.tabsTrackBg).toBe("rgb(34, 35, 37)");
      expect(dark.tabsTrackBorderColor).toBe("rgb(60, 63, 69)");
      expect(dark.activeTabBg).toBe("rgb(20, 21, 23)");
      expect(dark.activeTabColor).toBe("rgb(255, 255, 255)");
      expect(dark.activeTabBoxShadow).not.toBe("none");
      expect(dark.activeTabBorderTopColor).toBe("rgba(0, 0, 0, 0)");
      expect(dark.inactiveTabBorderTopColor).toBe("rgba(0, 0, 0, 0)");

      // 深色卡片时间、meta、分隔点普通态 #a6adb9 与选中态 #b8bdc7
      expect(dark.cardTimeColor).toBe("rgb(166, 173, 185)");
      expect(dark.cardMetaColor).toBe("rgb(166, 173, 185)");
      expect(dark.cardSepColor).toBe("rgb(166, 173, 185)");
      expect(dark.activeCardBg).toBe("rgb(22, 23, 25)");
      expect(dark.activeCardTimeColor).toBe("rgb(184, 189, 199)");
      expect(dark.activeCardMetaColor).toBe("rgb(184, 189, 199)");
      expect(dark.activeCardSepColor).toBe("rgb(184, 189, 199)");
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "200px 与 230px 侧栏宽度下 3 个图标 Tab 等宽铺满、紧贴 + 按钮(约 6px)且零横向溢出",
    () => {
      const m = measureSidebarPolish("light");

      for (const box of [m.width200, m.width230]) {
        expect(box.sidebarScrollWidth).toBeLessThanOrEqual(
          box.sidebarClientWidth,
        );
        expect(box.headScrollWidth).toBeLessThanOrEqual(box.headClientWidth);
        expect(box.tabsScrollWidth).toBeLessThanOrEqual(box.tabsClientWidth);
        expect(box.tabOverflows).toEqual([false, false, false]);
        expect(box.tabWidths).toHaveLength(3);
        const minW = Math.min(...box.tabWidths);
        const maxW = Math.max(...box.tabWidths);
        expect(maxW - minW).toBeLessThanOrEqual(1);
        expect(box.gapToPlus).toBeGreaterThanOrEqual(5);
        expect(box.gapToPlus).toBeLessThanOrEqual(7);
      }
      expect(m.width200.sidebarWidth).toBe(200);
      expect(m.width230.sidebarWidth).toBe(230);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
