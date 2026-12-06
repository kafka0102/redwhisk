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

function runChromeMeasurement<T>(html: string): T {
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
    return JSON.parse(match[1]) as T;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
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

  return runChromeMeasurement<SingleWindowLayoutMeasurement>(html);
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
        <section class="sw-prs-shell" style="flex: 0 0 80px">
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

  return runChromeMeasurement<GlobalIssueCardLayoutMeasurement>(html);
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
    MEASUREMENT_TIMEOUT_MS,
  );
});
