import { describe, expect, it } from "vitest";

import { loadAppStylesheets } from "../../test/browser-stylesheets";
import {
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  runChromeMeasurement,
} from "../../test/chrome-measurement";

interface ListSpacingMeasurement {
  topGap: number;
  bottomGap: number;
}

interface BoardSpacingMeasurement {
  topGap: number;
  bottomGap: number;
}

interface AvatarMeasurement {
  glyphInsideCircularContent: boolean;
  glyphVisibleBoundsSvg: {
    left: number;
    right: number;
    top: number;
    bottom: number;
  };
  photoObjectFit: string;
}

interface ButtonStateMeasurement {
  background: string;
  border: string;
  color: string;
  contrastRatio: number;
  shadow: string;
}

interface CreateButtonMeasurement {
  accentColor: string;
  accentMutedColor: string;
  appColor: string;
  surfaceColor: string;
  textColor: string;
  base: ButtonStateMeasurement;
  hover: ButtonStateMeasurement;
  focusVisible: boolean;
  focus: ButtonStateMeasurement;
}

interface StatusRowMeasurement {
  withoutError: {
    rowCount: number;
    hasStatusArea: boolean;
  };
  withError: {
    rowCount: number;
    hasStatusArea: boolean;
    statusHeight: number;
    contentBelowStatus: boolean;
  };
}

interface ChangeRequestDetailFontSample {
  tab: number;
  description: number;
  markdownHeading: number;
  summary: number;
  linkedIssue: number;
  chip: number;
  stateChip: number;
  mergePanel: number;
  file: number;
  fileHeading: number;
  check: number;
  checkStatus: number;
  discussion: number;
  discussionMeta: number;
  title: number;
  titleWeight: string;
  titleLineHeight: number;
  diff: number;
  branch: number;
}

interface ChangeRequestShortContentMeasurement {
  tabsHeight: number;
  tabHeight: number;
  headingBodyGap: number;
  loadingVerticalCenterDelta: number;
}

interface ChangeRequestDetailSurfaceMeasurement {
  parentRowCount: number;
  issueHeaderHeight: number;
  prHeaderHeight: number;
  issueHeaderTop: number;
  prHeaderTop: number;
  issueBodyTopGap: number;
  prBodyTopGap: number;
  prFirstContentGap: number;
  prHeaderBackground: string;
  prPageBackground: string;
  prHeaderBorderBottomWidth: number;
  appColor: string;
  surfaceColor: string;
  headerPaddingLeft: number;
  headerPaddingRight: number;
  actionRightGap: number;
  issueContentLeft: number;
  prContentLeft: number;
  sideWidth: number;
  columnCount: number;
  loadingPaddingLeft: number;
  loadingPaddingRight: number;
  loadingShellLeft: number;
  loadingShellMinHeight: number;
  loadingShellAlignContent: string;
  viewportWidth: number;
  linkedIssueAlign: string;
  listStyles: Array<{
    listStyleType: string;
    paddingLeft: number;
  }>;
  longFileStatsHeight: number;
  longFileStatsWhiteSpace: string;
  longFilePathDoesNotOverlapStats: boolean;
  longFileRowContainedInPanel: boolean;
  diffContainedInContent: boolean;
  diffScrollsLocally: boolean;
  markdownPanelNoOverflow: boolean;
  markdownNoOverflow: boolean;
  markdownPreScrollsLocally: boolean;
  lastCheckRowBorderBottom: number;
  lastCheckRowPaddingBottom: number;
  checkRowAlignItems: string;
  firstDiscussionBorderBottom: number;
  lastDiscussionBorderBottom: number;
  lastDiscussionPaddingBottom: number;
  fontsAt18: ChangeRequestDetailFontSample;
  fontsAt14: ChangeRequestDetailFontSample;
  fontsAt20: ChangeRequestDetailFontSample;
}

interface ChangeRequestListRowMeasurement {
  rowGap: number;
  titleMetaGap: number;
  rows: Array<{
    paddingTop: number;
    paddingBottom: number;
    borderTopWidth: number;
    borderRightWidth: number;
    borderBottomWidth: number;
    borderLeftWidth: number;
  }>;
}

const BASE_STYLESHEETS = [
  "src/shared/styles/tokens.css",
  "src/shared/styles/workbench-shell.css",
  "src/shared/styles/issues-board.css",
  "src/shared/styles/change-request-detail.css",
  "src/shared/styles/issue-detail.css",
] as const;

function stylesheet(withResponsive = false): string {
  return loadAppStylesheets(
    withResponsive
      ? [...BASE_STYLESHEETS, "src/shared/styles/global-responsive.css"]
      : BASE_STYLESHEETS,
    { includeAppCss: true },
  );
}

function measurementHoverStylesheet(): string {
  return stylesheet().replace(
    /\.issue-board-mode__create:hover/g,
    ".issue-board-mode__create[data-measure-hover]",
  );
}

function measureListSpacing(): ListSpacingMeasurement {
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${stylesheet()}
html, body { width: 1200px; height: 800px; margin: 0; }
</style>
</head>
<body>
<main class="activity-surface activity-surface--issues">
  <header id="tabs" class="issue-surface-header issue-surface-header--activity">
    <div class="issue-board-tabs" role="tablist" aria-label="board tabs">
      <button class="issue-board-tab" role="tab" aria-selected="true" type="button">Issues</button>
    </div>
  </header>
  <div class="issue-board-mode">
    <div class="issue-board-mode__filters" role="group" aria-label="filters">
      <button class="issue-board-mode__filter" type="button">Open</button>
      <button class="issue-board-mode__filter" type="button">Closed</button>
    </div>
    <div class="issue-board-mode__tools">
      <input class="issue-board-mode__search" aria-label="search" />
      <button class="issue-board-mode__view" type="button">board</button>
      <button class="issue-board-mode__view" type="button">list</button>
      <button id="create" class="issue-board-mode__create" type="button">New Issue</button>
    </div>
  </div>
  <section class="issue-board-list" aria-label="issue list">
    <article class="issue-list-row">
      <button class="issue-list-row__hit" type="button"></button>
      <div class="issue-list-row__top"><span class="issue-list-row__name">Issue one</span></div>
    </article>
  </section>
</main>
<pre id="out"></pre>
<script>
const tabs = document.getElementById("tabs").getBoundingClientRect();
const create = document.getElementById("create").getBoundingClientRect();
const firstRow = document.querySelector(".issue-list-row").getBoundingClientRect();
const round = (value) => Math.round(value * 10) / 10;
document.getElementById("out").textContent = JSON.stringify({
  topGap: round(create.top - tabs.bottom),
  bottomGap: round(firstRow.top - create.bottom),
});
</script>
</body>
</html>`;

  return measureWithChrome<ListSpacingMeasurement>(html, "list spacing");
}

function measureBoardSpacing(): BoardSpacingMeasurement {
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${stylesheet()}
html, body { width: 1200px; height: 800px; margin: 0; }
</style>
</head>
<body>
<main class="activity-surface activity-surface--issues">
  <header id="tabs" class="issue-surface-header issue-surface-header--activity">
    <div class="issue-board-tabs" role="tablist" aria-label="board tabs">
      <button class="issue-board-tab" role="tab" aria-selected="true" type="button">Issues</button>
    </div>
  </header>
  <div class="issue-board-mode">
    <div></div>
    <div class="issue-board-mode__tools">
      <input class="issue-board-mode__search" aria-label="search" />
      <button class="issue-board-mode__view" type="button">board</button>
      <button class="issue-board-mode__view" type="button">list</button>
      <button id="create" class="issue-board-mode__create" type="button">New Issue</button>
    </div>
  </div>
  <section class="issues-kanban" aria-label="Issues kanban">
    <section class="issue-lane issue-lane--backlog" aria-label="Backlog">
      <div class="issue-lane__header">Backlog</div>
    </section>
  </section>
</main>
<pre id="out"></pre>
<script>
const tabs = document.getElementById("tabs").getBoundingClientRect();
const create = document.getElementById("create").getBoundingClientRect();
const firstLane = document.querySelector(".issue-lane").getBoundingClientRect();
const round = (value) => Math.round(value * 10) / 10;
document.getElementById("out").textContent = JSON.stringify({
  topGap: round(create.top - tabs.bottom),
  bottomGap: round(firstLane.top - create.bottom),
});
</script>
</body>
</html>`;

  return measureWithChrome<BoardSpacingMeasurement>(html, "board spacing");
}

function measureAvatar(): AvatarMeasurement {
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${stylesheet()}
html, body { margin: 0; }
body { padding: 20px; }
</style>
</head>
<body>
<span class="issue-assignee">
  <span id="avatar" class="issue-assignee__avatar" role="img">
    <svg id="glyph" class="issue-assignee__glyph" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="6.2" fill="currentColor" r="2.1"></circle>
      <path d="M5.2 11.2c.45-1.7 1.4-2.5 2.8-2.5s2.35.8 2.8 2.5c.08.3-.14.55-.42.55H5.62c-.28 0-.5-.25-.42-.55z" fill="currentColor"></path>
    </svg>
  </span>
</span>
<span class="issue-assignee">
  <span class="issue-assignee__avatar" role="img">
    <img id="photo" alt="" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" />
  </span>
</span>
<pre id="out"></pre>
<script>
const avatar = document.getElementById("avatar");
const glyph = document.getElementById("glyph");
const avatarRect = avatar.getBoundingClientRect();
const style = getComputedStyle(avatar);
const contentLeft = avatarRect.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
const contentRight = avatarRect.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
const contentTop = avatarRect.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop);
const contentBottom = avatarRect.bottom - parseFloat(style.borderBottomWidth) - parseFloat(style.paddingBottom);
const toScreen = (x, y) => {
  const point = glyph.createSVGPoint();
  point.x = x;
  point.y = y;
  return point.matrixTransform(glyph.getScreenCTM());
};
const circleBox = glyph.querySelector("circle").getBBox();
const pathBox = glyph.querySelector("path").getBBox();
const glyphVisibleBoundsSvg = {
  left: Math.min(circleBox.x, pathBox.x),
  right: Math.max(circleBox.x + circleBox.width, pathBox.x + pathBox.width),
  top: Math.min(circleBox.y, pathBox.y),
  bottom: Math.max(circleBox.y + circleBox.height, pathBox.y + pathBox.height),
};
const contentCenterX = (contentLeft + contentRight) / 2;
const contentCenterY = (contentTop + contentBottom) / 2;
const contentRadius = Math.min(contentRight - contentLeft, contentBottom - contentTop) / 2;
const corners = [
  toScreen(glyphVisibleBoundsSvg.left, glyphVisibleBoundsSvg.top),
  toScreen(glyphVisibleBoundsSvg.right, glyphVisibleBoundsSvg.top),
  toScreen(glyphVisibleBoundsSvg.left, glyphVisibleBoundsSvg.bottom),
  toScreen(glyphVisibleBoundsSvg.right, glyphVisibleBoundsSvg.bottom),
];
document.getElementById("out").textContent = JSON.stringify({
  glyphInsideCircularContent: corners.every((corner) =>
    Math.hypot(corner.x - contentCenterX, corner.y - contentCenterY) <= contentRadius + 0.05,
  ),
  glyphVisibleBoundsSvg,
  photoObjectFit: getComputedStyle(document.getElementById("photo")).objectFit,
});
</script>
</body>
</html>`;

  return measureWithChrome<AvatarMeasurement>(html, "avatar");
}

function measureCreateButton(): CreateButtonMeasurement {
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${measurementHoverStylesheet()}
html, body { margin: 0; }
body { padding: 20px; }
</style>
</head>
<body>
<div class="issue-board-mode">
  <div></div>
  <div class="issue-board-mode__tools">
    <button id="base" class="issue-board-mode__create" type="button">Base</button>
    <button id="hover" class="issue-board-mode__create" data-measure-hover type="button">Hover</button>
    <button id="focus" class="issue-board-mode__create" type="button">Focus</button>
  </div>
</div>
<pre id="out"></pre>
<script>
const probe = document.createElement("span");
document.body.append(probe);
const tokenColor = (name) => {
  probe.style.color = "var(" + name + ")";
  return getComputedStyle(probe).color;
};
const accentColor = tokenColor("--color-accent");
const accentMutedColor = tokenColor("--color-accent-muted");
const appColor = tokenColor("--color-app");
const surfaceColor = tokenColor("--color-surface");
const textColor = tokenColor("--color-text");
const channels = (color) => color.match(/[\\d.]+/g).slice(0, 3).map(Number);
const luminance = (color) => {
  const [red, green, blue] = channels(color).map((value) => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};
const contrastRatio = (foreground, background) => {
  const foregroundLuminance = luminance(foreground);
  const backgroundLuminance = luminance(background);
  const lighter = Math.max(foregroundLuminance, backgroundLuminance);
  const darker = Math.min(foregroundLuminance, backgroundLuminance);
  return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
};
const measureState = (button) => {
  const style = getComputedStyle(button);
  const background = style.backgroundColor;
  const color = style.color;
  return {
    background,
    border: style.borderTopColor,
    color,
    contrastRatio: contrastRatio(color, background),
    shadow: style.boxShadow,
  };
};
const baseButton = document.getElementById("base");
const hoverButton = document.getElementById("hover");
const focusButton = document.getElementById("focus");
const base = measureState(baseButton);
const hover = measureState(hoverButton);
const measureOut = () => {
  focusButton.focus();
  const focus = measureState(focusButton);
  document.getElementById("out").textContent = JSON.stringify({
    accentColor,
    accentMutedColor,
    appColor,
    surfaceColor,
    textColor,
    base,
    hover,
    focusVisible: focusButton.matches(":focus-visible"),
    focus,
  });
};
// 等待一帧让无头 Chrome 完成窗口焦点激活后再测 :focus-visible。
requestAnimationFrame(measureOut);
</script>
</body>
</html>`;

  return measureWithChrome<CreateButtonMeasurement>(html, "create button");
}

function measureStatusRows(): StatusRowMeasurement {
  const shell = (id: string, withError: boolean) => `
    <main id="${id}" class="activity-surface activity-surface--issues">
      <header class="issue-surface-header issue-surface-header--activity">
        <div class="issue-board-tabs" role="tablist" aria-label="board tabs">
          <button class="issue-board-tab" role="tab" aria-selected="true" type="button">Issues</button>
        </div>
      </header>
      <div class="issue-board-mode">
        <div></div>
        <div class="issue-board-mode__tools">
          <button class="issue-board-mode__create" type="button">New Issue</button>
        </div>
      </div>
      ${withError ? '<p class="issues-status" role="status">Sync failed</p>' : ""}
      <section class="issues-kanban" aria-label="Issues kanban">
        <section class="issue-lane"><div class="issue-lane__header">Backlog</div></section>
      </section>
    </main>
  `;
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${stylesheet()}
html, body { width: 1200px; height: 800px; margin: 0; }
#without-error, #with-error { height: 390px; }
</style>
</head>
<body>
${shell("without-error", false)}
${shell("with-error", true)}
<pre id="out"></pre>
<script>
const inspect = (id) => {
  const surface = document.getElementById(id);
  const areas = getComputedStyle(surface).gridTemplateAreas;
  const rows = getComputedStyle(surface).gridTemplateRows.trim().split(/\\s+/);
  const status = surface.querySelector(".issues-status");
  const kanban = surface.querySelector(".issues-kanban");
  const statusRect = status ? status.getBoundingClientRect() : null;
  const kanbanRect = kanban.getBoundingClientRect();
  return {
    rowCount: rows.length,
    hasStatusArea: areas.includes("status"),
    statusHeight: statusRect ? statusRect.height : 0,
    contentBelowStatus: statusRect ? kanbanRect.top >= statusRect.bottom : true,
  };
};
document.getElementById("out").textContent = JSON.stringify({
  withoutError: inspect("without-error"),
  withError: inspect("with-error"),
});
</script>
</body>
</html>`;

  return measureWithChrome<StatusRowMeasurement>(html, "status rows");
}

function measureChangeRequestDetailSurface(
  width = 1200,
): ChangeRequestDetailSurfaceMeasurement {
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${stylesheet(true)}
html, body { width: ${String(width)}px; height: 800px; margin: 0; }
body { padding: 0; }
#surface { height: 390px; }
</style>
</head>
<body>
<main id="surface" class="activity-surface activity-surface--issues">
  <section id="issue" class="issue-page issue-page--readonly issue-page--fullscreen">
    <header id="issue-header" class="issue-surface-header issue-surface-header--fullscreen">
      <div class="issue-detail-heading">
        <button class="issues-button" type="button">Back</button>
        <h2 class="issue-surface-header__title">Issue title</h2>
      </div>
    </header>
    <div id="issue-body" class="issue-page__body issue-page__body--readonly-fullscreen">
      <div class="issue-page__content-shell issue-page__content-shell--readonly">
        <div id="issue-content">Issue content</div>
      </div>
    </div>
  </section>
  <section id="pr" class="issue-page issue-page--fullscreen change-request-detail">
    <header id="pr-header" class="issue-surface-header issue-surface-header--fullscreen">
      <div class="issue-detail-heading change-request-detail__heading">
        <button class="issues-button" type="button">Back</button>
        <h2 id="pr-title" class="issue-surface-header__title">PR title</h2>
      </div>
      <div id="pr-actions" class="issue-surface-header__actions">
        <button type="button">在 GitHub 打开</button>
      </div>
    </header>
    <div id="pr-body" class="issue-page__body issue-page__body--readonly-fullscreen">
      <div id="pr-content" class="issue-page__content-shell issue-page__content-shell--readonly change-request-detail__content">
        <div id="pr-first" class="change-request-detail__tabs">
          <button id="pr-tab" class="change-request-detail__tab" type="button">概览</button>
        </div>
        <section id="pr-description-panel" class="change-request-panel">
          <h3>描述</h3>
          <div id="pr-description-markdown" class="change-request-markdown">
            <h3 id="pr-markdown-h3">Markdown heading</h3>
            <p id="pr-description">Description body</p>
            <pre id="pr-markdown-pre">const longLine = "${"x".repeat(220)}";</pre>
          </div>
        </section>
        <section class="change-request-panel">
          <h3>关联 Issue</h3>
          <ul id="pr-linked-list" class="change-request-linked-issues">
            <li><button id="pr-linked-issue" class="change-request-linked-issue-link" type="button">#415 Issue</button></li>
          </ul>
          <div class="change-request-chip-row">
            <span id="pr-chip" class="change-request-chip">enhancement</span>
          </div>
        </section>
        <section id="pr-files-panel" class="change-request-panel">
          <ul id="pr-file-list" class="change-request-file-list">
            <li id="pr-long-file-row" class="change-request-file-row">
              <span id="pr-file" class="mono">src/features/issues/very/deeply/nested/directory/without/spaces/change-request-detail-extremely-long-filename.tsx</span>
              <span id="pr-file-stats" class="mono">+120 −45</span>
            </li>
            <li class="change-request-file-row">
              <span class="mono">src/app.ts</span>
              <span class="mono">+4 −1</span>
            </li>
          </ul>
        </section>
        <section id="pr-diff-panel" class="change-request-panel">
          <h3 id="pr-file-heading" class="mono">src/app.ts</h3>
          <pre id="pr-diff" class="change-request-diff">+${"x".repeat(220)}</pre>
        </section>
        <section class="change-request-panel">
          <ul id="pr-check-list" class="change-request-check-list">
            <li class="change-request-check-row">
              <div>
                <p id="pr-check">lint</p>
                <p id="pr-check-status" class="change-request-check-status change-request-check-status--passed">通过 · 12 秒</p>
              </div>
            </li>
            <li id="pr-last-check-row" class="change-request-check-row">
              <div>
                <p>test</p>
                <p class="change-request-check-status change-request-check-status--failed">失败 · 10 秒</p>
              </div>
            </li>
          </ul>
        </section>
        <section class="change-request-panel">
          <ul id="pr-discussion-list" class="change-request-discussion">
            <li id="pr-first-discussion-item" class="change-request-discussion__item">
              <p class="change-request-discussion__meta">
                <strong id="pr-discussion-meta">alice</strong>
                <span>review</span>
              </p>
              <p id="pr-discussion" class="change-request-discussion__body">Discussion body</p>
            </li>
            <li id="pr-last-discussion-item" class="change-request-discussion__item">
              <p class="change-request-discussion__meta">
                <strong>bob</strong>
                <span>comment</span>
              </p>
              <p class="change-request-discussion__body">Follow up</p>
            </li>
          </ul>
        </section>
      </div>
      <aside id="pr-side" class="issue-page__side issue-page__side--readonly">
        <section class="change-request-panel">
          <dl class="change-request-summary">
            <div>
              <dt id="pr-summary">合并状态</dt>
              <dd><span id="pr-state-chip" class="change-request-state-chip">打开</span></dd>
            </div>
            <div>
              <dt>分支</dt>
              <dd id="pr-branch" class="mono">feature → main</dd>
            </div>
          </dl>
        </section>
        <section class="change-request-panel">
          <p id="pr-merge-text">合并 Pull Request</p>
        </section>
      </aside>
    </div>
  </section>
  <section id="pr-loading" class="issue-page issue-page--fullscreen change-request-detail">
    <header class="issue-surface-header issue-surface-header--fullscreen">
      <div class="issue-detail-heading change-request-detail__heading">
        <h2 class="issue-surface-header__title">Loading</h2>
      </div>
    </header>
    <div id="pr-loading-body" class="issue-page__body issue-page__body--readonly-fullscreen">
      <div id="pr-loading-shell" class="issue-page__content-shell issue-page__content-shell--readonly change-request-detail__content change-request-detail__content--loading">
        <div class="change-request-detail__loading">
          <div class="change-request-detail__loading-box">Loading</div>
        </div>
      </div>
    </div>
  </section>
</main>
<pre id="out"></pre>
<script>
const surface = document.getElementById("surface");
const issueHeader = document.getElementById("issue-header");
const prHeader = document.getElementById("pr-header");
const issueBody = document.getElementById("issue-body");
const prBody = document.getElementById("pr-body");
const prFirst = document.getElementById("pr-first");
const round = (value) => Math.round(value * 10) / 10;
const probe = document.createElement("span");
document.body.append(probe);
const tokenColor = (name) => {
  probe.style.color = "var(" + name + ")";
  return getComputedStyle(probe).color;
};
const surfaceRect = surface.getBoundingClientRect();
const issueHeaderRect = issueHeader.getBoundingClientRect();
const prHeaderRect = prHeader.getBoundingClientRect();
const issueBodyRect = issueBody.getBoundingClientRect();
const prBodyRect = prBody.getBoundingClientRect();
const prHeaderStyle = getComputedStyle(prHeader);
const loadingBody = document.getElementById("pr-loading-body");
const loadingStyle = getComputedStyle(loadingBody);
const loadingShell = document.getElementById("pr-loading-shell");
const loadingShellStyle = getComputedStyle(loadingShell);
const columns = getComputedStyle(prBody).gridTemplateColumns.trim().split(/\\s+/).filter(Boolean);
const px = (id) => parseFloat(getComputedStyle(document.getElementById(id)).fontSize);
const readFonts = () => {
  const title = document.getElementById("pr-title");
  const titleStyle = getComputedStyle(title);
  return {
    tab: px("pr-tab"),
    description: px("pr-description"),
    markdownHeading: px("pr-markdown-h3"),
    summary: px("pr-summary"),
    linkedIssue: px("pr-linked-issue"),
    chip: px("pr-chip"),
    stateChip: px("pr-state-chip"),
    mergePanel: px("pr-merge-text"),
    file: px("pr-file"),
    fileHeading: px("pr-file-heading"),
    check: px("pr-check"),
    checkStatus: px("pr-check-status"),
    discussion: px("pr-discussion"),
    discussionMeta: px("pr-discussion-meta"),
    title: parseFloat(titleStyle.fontSize),
    titleWeight: titleStyle.fontWeight,
    titleLineHeight: parseFloat(titleStyle.lineHeight),
    diff: px("pr-diff"),
    branch: px("pr-branch"),
  };
};
const rootStyle = document.documentElement.style;
rootStyle.setProperty("--content-font-size", "18px");
const fontsAt18 = readFonts();
rootStyle.setProperty("--content-font-size", "14px");
const fontsAt14 = readFonts();
rootStyle.setProperty("--content-font-size", "20px");
const fontsAt20 = readFonts();
const prContentRect = document.getElementById("pr-content").getBoundingClientRect();
const filesPanelRect = document.getElementById("pr-files-panel").getBoundingClientRect();
const longFileRowRect = document.getElementById("pr-long-file-row").getBoundingClientRect();
const longFilePathRect = document.getElementById("pr-file").getBoundingClientRect();
const longFileStatsEl = document.getElementById("pr-file-stats");
const longFileStatsRect = longFileStatsEl.getBoundingClientRect();
const diffPanelRect = document.getElementById("pr-diff-panel").getBoundingClientRect();
const diffEl = document.getElementById("pr-diff");
const diffRect = diffEl.getBoundingClientRect();
const descriptionPanelEl = document.getElementById("pr-description-panel");
const markdownEl = document.getElementById("pr-description-markdown");
const markdownPreEl = document.getElementById("pr-markdown-pre");
const lastCheckRow = document.getElementById("pr-last-check-row");
const lastCheckStyle = getComputedStyle(lastCheckRow);
const firstDiscussionStyle = getComputedStyle(document.getElementById("pr-first-discussion-item"));
const lastDiscussionStyle = getComputedStyle(document.getElementById("pr-last-discussion-item"));
document.getElementById("out").textContent = JSON.stringify({
  parentRowCount: getComputedStyle(surface).gridTemplateRows.trim().split(/\\s+/).length,
  issueHeaderHeight: round(issueHeaderRect.height),
  prHeaderHeight: round(prHeaderRect.height),
  issueHeaderTop: round(issueHeaderRect.top - surfaceRect.top),
  prHeaderTop: round(prHeaderRect.top - surfaceRect.top),
  issueBodyTopGap: round(issueBodyRect.top - issueHeaderRect.bottom),
  prBodyTopGap: round(prBodyRect.top - prHeaderRect.bottom),
  prFirstContentGap: round(prFirst.getBoundingClientRect().top - prHeaderRect.bottom),
  prHeaderBackground: getComputedStyle(prHeader).backgroundColor,
  prPageBackground: getComputedStyle(document.getElementById("pr")).backgroundColor,
  prHeaderBorderBottomWidth: parseFloat(getComputedStyle(prHeader).borderBottomWidth),
  appColor: tokenColor("--color-app"),
  surfaceColor: tokenColor("--color-surface"),
  headerPaddingLeft: round(parseFloat(prHeaderStyle.paddingLeft)),
  headerPaddingRight: round(parseFloat(prHeaderStyle.paddingRight)),
  actionRightGap: round(prHeaderRect.right - document.getElementById("pr-actions").getBoundingClientRect().right),
  issueContentLeft: round(document.getElementById("issue-content").getBoundingClientRect().left - surfaceRect.left),
  prContentLeft: round(prFirst.getBoundingClientRect().left - surfaceRect.left),
  sideWidth: round(document.getElementById("pr-side").getBoundingClientRect().width),
  columnCount: columns.length,
  loadingPaddingLeft: round(parseFloat(loadingStyle.paddingLeft)),
  loadingPaddingRight: round(parseFloat(loadingStyle.paddingRight)),
  loadingShellLeft: round(loadingShell.getBoundingClientRect().left - surfaceRect.left),
  loadingShellMinHeight: round(parseFloat(loadingShellStyle.minHeight)),
  loadingShellAlignContent: loadingShellStyle.alignContent,
  viewportWidth: window.innerWidth,
  linkedIssueAlign: getComputedStyle(document.getElementById("pr-linked-issue")).textAlign,
  listStyles: [
    "pr-linked-list",
    "pr-file-list",
    "pr-check-list",
    "pr-discussion-list",
  ].map((id) => {
    const style = getComputedStyle(document.getElementById(id));
    return {
      listStyleType: style.listStyleType,
      paddingLeft: round(parseFloat(style.paddingLeft)),
    };
  }),
  longFileStatsHeight: round(longFileStatsRect.height),
  longFileStatsWhiteSpace: getComputedStyle(longFileStatsEl).whiteSpace,
  longFilePathDoesNotOverlapStats: longFilePathRect.right <= longFileStatsRect.left + 0.5,
  longFileRowContainedInPanel: longFileRowRect.right <= filesPanelRect.right + 0.5,
  diffContainedInContent:
    diffPanelRect.right <= prContentRect.right + 0.5 &&
    diffRect.right <= diffPanelRect.right + 0.5,
  diffScrollsLocally: diffEl.scrollWidth > diffEl.clientWidth,
  markdownPanelNoOverflow:
    descriptionPanelEl.scrollWidth <= descriptionPanelEl.clientWidth + 1,
  markdownNoOverflow: markdownEl.scrollWidth <= markdownEl.clientWidth + 1,
  markdownPreScrollsLocally:
    markdownPreEl.scrollWidth > markdownPreEl.clientWidth,
  lastCheckRowBorderBottom: round(parseFloat(lastCheckStyle.borderBottomWidth)),
  lastCheckRowPaddingBottom: round(parseFloat(lastCheckStyle.paddingBottom)),
  checkRowAlignItems: lastCheckStyle.alignItems,
  firstDiscussionBorderBottom: round(parseFloat(firstDiscussionStyle.borderBottomWidth)),
  lastDiscussionBorderBottom: round(parseFloat(lastDiscussionStyle.borderBottomWidth)),
  lastDiscussionPaddingBottom: round(parseFloat(lastDiscussionStyle.paddingBottom)),
  fontsAt18,
  fontsAt14,
  fontsAt20,
});
</script>
</body>
</html>`;

  return measureWithChrome<ChangeRequestDetailSurfaceMeasurement>(
    html,
    "change request detail surface",
    width,
  );
}

function measureChangeRequestShortContentLayout(): ChangeRequestShortContentMeasurement {
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${stylesheet(true)}
html, body { width: 1200px; height: 800px; margin: 0; }
body { padding: 0; }
#surface, #surface-loading { height: 800px; }
</style>
</head>
<body>
<main id="surface" class="activity-surface activity-surface--issues">
  <section class="issue-page issue-page--fullscreen change-request-detail">
    <header class="issue-surface-header issue-surface-header--fullscreen">
      <div class="issue-detail-heading change-request-detail__heading">
        <button class="issues-button" type="button">Back</button>
        <h2 class="issue-surface-header__title">PR title</h2>
      </div>
    </header>
    <div class="issue-page__body issue-page__body--readonly-fullscreen">
      <div class="issue-page__content-shell issue-page__content-shell--readonly change-request-detail__content">
        <div id="short-tabs" class="change-request-detail__tabs">
          <button id="short-tab" class="change-request-detail__tab" type="button">概览</button>
          <button class="change-request-detail__tab" type="button">变更</button>
        </div>
        <section class="change-request-panel">
          <h3 id="short-desc-heading">描述</h3>
          <div class="change-request-markdown"><p id="short-desc-body">Short description</p></div>
        </section>
      </div>
      <aside class="issue-page__side issue-page__side--readonly">
        <dl class="change-request-summary">
          <div>
            <dt>合并状态</dt>
            <dd>打开</dd>
          </div>
        </dl>
      </aside>
    </div>
  </section>
</main>
<main id="surface-loading" class="activity-surface activity-surface--issues">
  <section class="issue-page issue-page--fullscreen change-request-detail">
    <header class="issue-surface-header issue-surface-header--fullscreen">
      <div class="issue-detail-heading change-request-detail__heading">
        <h2 class="issue-surface-header__title">Loading</h2>
      </div>
    </header>
    <div id="short-loading-body" class="issue-page__body issue-page__body--readonly-fullscreen">
      <div class="issue-page__content-shell issue-page__content-shell--readonly change-request-detail__content change-request-detail__content--loading">
        <div class="change-request-detail__loading">
          <div id="short-loading-box" class="change-request-detail__loading-box">Loading</div>
        </div>
      </div>
    </div>
  </section>
</main>
<pre id="out"></pre>
<script>
const round = (value) => Math.round(value * 10) / 10;
const tabsRect = document.getElementById("short-tabs").getBoundingClientRect();
const tabRect = document.getElementById("short-tab").getBoundingClientRect();
const headingRect = document.getElementById("short-desc-heading").getBoundingClientRect();
const bodyRect = document.getElementById("short-desc-body").getBoundingClientRect();
const loadingBodyRect = document.getElementById("short-loading-body").getBoundingClientRect();
const loadingBoxRect = document.getElementById("short-loading-box").getBoundingClientRect();
const loadingBodyCenterY = loadingBodyRect.top + loadingBodyRect.height / 2;
const loadingBoxCenterY = loadingBoxRect.top + loadingBoxRect.height / 2;
document.getElementById("out").textContent = JSON.stringify({
  tabsHeight: round(tabsRect.height),
  tabHeight: round(tabRect.height),
  headingBodyGap: round(bodyRect.top - headingRect.bottom),
  loadingVerticalCenterDelta: round(Math.abs(loadingBoxCenterY - loadingBodyCenterY)),
});
</script>
</body>
</html>`;

  return measureWithChrome<ChangeRequestShortContentMeasurement>(
    html,
    "change request short content layout",
    1200,
  );
}

function measureChangeRequestListRows(): ChangeRequestListRowMeasurement {
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${stylesheet()}
html, body { width: 900px; height: 500px; margin: 0; }
#list { height: 400px; }
</style>
</head>
<body>
<section id="list" class="change-request-list">
  <article class="change-request-row">
    <button class="change-request-row__hit" type="button"></button>
    <div class="change-request-title">
      <div class="change-request-row__top">
        <div class="change-request-row__main">
          <span class="change-request-row__number">#1</span>
          <h3 id="first-title">First pull request</h3>
        </div>
        <div class="change-request-row__badges">
          <span class="change-request-badge change-request-badge--mono">feat/one → main</span>
          <span class="change-request-badge change-request-check change-request-check--success">3/4 passed</span>
          <span class="change-request-badge change-request-state-badge change-request-state-badge--open"><span class="change-request-state change-request-state--open"></span>OPEN</span>
          <span class="change-request-row__time">2 minutes ago</span>
        </div>
      </div>
      <p id="first-meta" class="change-request-meta">author</p>
    </div>
  </article>
  <article class="change-request-row">
    <button class="change-request-row__hit" type="button"></button>
    <div class="change-request-title">
      <div class="change-request-row__top">
        <div class="change-request-row__main">
          <span class="change-request-row__number">#2</span>
          <h3>Second pull request</h3>
        </div>
        <div class="change-request-row__badges">
          <span class="change-request-badge change-request-badge--mono">main → main</span>
          <span class="change-request-badge change-request-state-badge change-request-state-badge--draft"><span class="change-request-state change-request-state--draft"></span>DRAFT</span>
          <span class="change-request-row__time">3 minutes ago</span>
        </div>
      </div>
      <p class="change-request-meta">author</p>
    </div>
  </article>
</section>
<pre id="out"></pre>
<script>
const round = (value) => Math.round(value * 10) / 10;
const rows = [...document.querySelectorAll(".change-request-row")];
const rects = rows.map((row) => row.getBoundingClientRect());
document.getElementById("out").textContent = JSON.stringify({
  rowGap: round(rects[1].top - rects[0].bottom),
  titleMetaGap: round(
    document.getElementById("first-meta").getBoundingClientRect().top -
      document.getElementById("first-title").getBoundingClientRect().bottom,
  ),
  rows: rows.map((row) => {
    const style = getComputedStyle(row);
    return {
      paddingTop: round(parseFloat(style.paddingTop)),
      paddingBottom: round(parseFloat(style.paddingBottom)),
      borderTopWidth: round(parseFloat(style.borderTopWidth)),
      borderRightWidth: round(parseFloat(style.borderRightWidth)),
      borderBottomWidth: round(parseFloat(style.borderBottomWidth)),
      borderLeftWidth: round(parseFloat(style.borderLeftWidth)),
    };
  }),
});
</script>
</body>
</html>`;

  return measureWithChrome<ChangeRequestListRowMeasurement>(
    html,
    "change request list rows",
  );
}

interface PersistentTabSurfaceMeasurement {
  rowCount: number;
  headerHeight: number;
  headerTop: number;
  detailTop: number;
  detailBottom: number;
  surfaceBottom: number;
  detailHeaderTop: number;
  detailHeaderHeight: number;
}

interface PersistentTabsLayoutMeasurement {
  editableForm: PersistentTabSurfaceMeasurement;
  readonlyDetail: PersistentTabSurfaceMeasurement;
  prDetail: PersistentTabSurfaceMeasurement;
  hiddenHeaderForm: {
    rowCount: number;
    detailTop: number;
    surfaceTop: number;
    detailHeight: number;
    surfaceHeight: number;
  };
}

function measureWithChrome<T>(
  html: string,
  label: string,
  windowWidth = 1200,
): T {
  return runChromeMeasurement<T>({
    html,
    tempPrefix: "redwhisk-issues-layout-",
    fileName: "layout.html",
    windowSize: `${String(windowWidth)},800`,
    label,
  });
}

function measurePersistentTabsBelowHeader(): PersistentTabsLayoutMeasurement {
  const persistentHeader = (id: string) => `
    <header id="${id}" class="issue-surface-header issue-surface-header--activity">
      <div class="issue-board-tabs" role="tablist" aria-label="board tabs">
        <button class="issue-board-tab" role="tab" aria-selected="true" type="button">Issues</button>
        <button class="issue-board-tab" role="tab" aria-selected="false" type="button">Pull requests</button>
      </div>
    </header>
  `;
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${stylesheet(true)}
html, body { width: 1200px; height: 800px; margin: 0; }
body { padding: 0; }
.test-surface { height: 390px; }
</style>
</head>
<body>
<main id="surface-form" class="activity-surface activity-surface--issues activity-surface--issues-form test-surface">
  ${persistentHeader("header-form")}
  <form id="detail-form" class="issue-page issue-page--editable issue-page--fullscreen">
    <header id="detail-header-form" class="issue-surface-header issue-surface-header--fullscreen">
      <div class="issue-detail-heading"><h2 class="issue-surface-header__title">New Issue</h2></div>
    </header>
    <div class="issue-page__body issue-page__body--fullscreen"><div class="issue-page__content-shell">Form</div></div>
  </form>
</main>
<main id="surface-readonly" class="activity-surface activity-surface--issues test-surface">
  ${persistentHeader("header-readonly")}
  <section id="detail-readonly" class="issue-page issue-page--readonly issue-page--fullscreen">
    <header id="detail-header-readonly" class="issue-surface-header issue-surface-header--fullscreen">
      <div class="issue-detail-heading"><h2 class="issue-surface-header__title">Issue Detail</h2></div>
    </header>
    <div class="issue-page__body issue-page__body--readonly-fullscreen"><div class="issue-page__content-shell issue-page__content-shell--readonly">Detail</div></div>
  </section>
</main>
<main id="surface-pr" class="activity-surface activity-surface--issues test-surface">
  ${persistentHeader("header-pr")}
  <section id="detail-pr" class="issue-page issue-page--fullscreen change-request-detail">
    <header id="detail-header-pr" class="issue-surface-header issue-surface-header--fullscreen">
      <div class="issue-detail-heading change-request-detail__heading"><h2 class="issue-surface-header__title">PR Detail</h2></div>
    </header>
    <div class="issue-page__body issue-page__body--readonly-fullscreen"><div class="issue-page__content-shell issue-page__content-shell--readonly change-request-detail__content">PR</div></div>
  </section>
</main>
<main id="surface-hidden" class="activity-surface activity-surface--issues activity-surface--issues-form test-surface">
  <form id="detail-hidden" class="issue-page issue-page--editable issue-page--fullscreen">
    <header class="issue-surface-header issue-surface-header--fullscreen">
      <div class="issue-detail-heading"><h2 class="issue-surface-header__title">Hidden header</h2></div>
    </header>
    <div class="issue-page__body issue-page__body--fullscreen"><div class="issue-page__content-shell">Form</div></div>
  </form>
</main>
<pre id="out"></pre>
<script>
const round = (value) => Math.round(value * 10) / 10;
const inspectPersistent = (surfaceId, headerId, detailId, detailHeaderId) => {
  const surface = document.getElementById(surfaceId);
  const header = document.getElementById(headerId);
  const detail = document.getElementById(detailId);
  const detailHeader = document.getElementById(detailHeaderId);
  const surfaceRect = surface.getBoundingClientRect();
  const headerRect = header.getBoundingClientRect();
  const detailRect = detail.getBoundingClientRect();
  const detailHeaderRect = detailHeader.getBoundingClientRect();
  return {
    rowCount: getComputedStyle(surface).gridTemplateRows.trim().split(/\\s+/).length,
    headerHeight: round(headerRect.height),
    headerTop: round(headerRect.top - surfaceRect.top),
    detailTop: round(detailRect.top - headerRect.bottom),
    detailBottom: round(detailRect.bottom),
    surfaceBottom: round(surfaceRect.bottom),
    detailHeaderTop: round(detailHeaderRect.top - headerRect.bottom),
    detailHeaderHeight: round(detailHeaderRect.height),
  };
};
const hiddenSurface = document.getElementById("surface-hidden");
const hiddenDetail = document.getElementById("detail-hidden");
const hiddenSurfaceRect = hiddenSurface.getBoundingClientRect();
const hiddenDetailRect = hiddenDetail.getBoundingClientRect();
document.getElementById("out").textContent = JSON.stringify({
  editableForm: inspectPersistent("surface-form", "header-form", "detail-form", "detail-header-form"),
  readonlyDetail: inspectPersistent("surface-readonly", "header-readonly", "detail-readonly", "detail-header-readonly"),
  prDetail: inspectPersistent("surface-pr", "header-pr", "detail-pr", "detail-header-pr"),
  hiddenHeaderForm: {
    rowCount: getComputedStyle(hiddenSurface).gridTemplateRows.trim().split(/\\s+/).length,
    detailTop: round(hiddenDetailRect.top),
    surfaceTop: round(hiddenSurfaceRect.top),
    detailHeight: round(hiddenDetailRect.height),
    surfaceHeight: round(hiddenSurfaceRect.height),
  },
});
</script>
</body>
</html>`;

  return measureWithChrome<PersistentTabsLayoutMeasurement>(
    html,
    "persistent tabs below header",
  );
}

describe("Issues surface layout", { retry: 1 }, () => {
  it(
    "keeps compact vertical spacing around the create action in list mode",
    () => {
      const spacing = measureListSpacing();

      expect(spacing.topGap, "create button top gap").toBeGreaterThanOrEqual(9);
      expect(spacing.topGap, "create button top gap").toBeLessThanOrEqual(11);
      expect(
        spacing.bottomGap,
        "create button bottom gap",
      ).toBeGreaterThanOrEqual(15);
      expect(spacing.bottomGap, "create button bottom gap").toBeLessThanOrEqual(
        17,
      );
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "keeps compact vertical spacing around the create action in board mode",
    () => {
      const spacing = measureBoardSpacing();

      expect(spacing.topGap, "create button top gap").toBeGreaterThanOrEqual(6);
      expect(spacing.topGap, "create button top gap").toBeLessThanOrEqual(8);
      expect(
        spacing.bottomGap,
        "create button bottom gap",
      ).toBeGreaterThanOrEqual(9);
      expect(spacing.bottomGap, "create button bottom gap").toBeLessThanOrEqual(
        11,
      );
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "keeps the default avatar visible geometry centered inside the circular content area",
    () => {
      const avatar = measureAvatar();

      const { left, right, top, bottom } = avatar.glyphVisibleBoundsSvg;
      const centerX = (left + right) / 2;
      const centerY = (top + bottom) / 2;

      expect(avatar.glyphInsideCircularContent).toBe(true);
      expect(left).toBeGreaterThanOrEqual(0);
      expect(right).toBeLessThanOrEqual(16);
      expect(top).toBeGreaterThanOrEqual(0);
      expect(bottom).toBeLessThanOrEqual(16);
      expect(Math.hypot(centerX - 8, centerY - 8)).toBeLessThanOrEqual(0.5);
      expect(avatar.photoObjectFit).toBe("cover");
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "keeps accent tokens and WCAG contrast across create button states",
    () => {
      const button = measureCreateButton();

      expect(button.base.background).toBe(button.accentColor);
      expect(button.base.border).toBe(button.accentColor);
      expect(button.base.color).toBe(button.appColor);
      expect(button.base.contrastRatio).toBeGreaterThanOrEqual(4.5);
      expect(button.hover.background).not.toBe(button.base.background);
      expect(button.hover.background).toBe(button.accentMutedColor);
      expect(button.hover.border).toBe(button.accentColor);
      expect(button.hover.color).toBe(button.textColor);
      expect(button.hover.background).not.toBe(button.surfaceColor);
      expect(button.hover.contrastRatio).toBeGreaterThanOrEqual(4.5);
      expect(button.focusVisible).toBe(true);
      expect(button.focus.background).toBe(button.accentColor);
      expect(button.focus.border).toBe(button.accentColor);
      expect(button.focus.color).toBe(button.appColor);
      expect(button.focus.contrastRatio).toBeGreaterThanOrEqual(4.5);
      expect(button.focus.shadow).not.toBe("none");
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "reserves the status row only when a page error is visible",
    () => {
      const status = measureStatusRows();

      expect(status.withoutError.rowCount).toBe(3);
      expect(status.withoutError.hasStatusArea).toBe(false);
      expect(status.withError.rowCount).toBe(4);
      expect(status.withError.hasStatusArea).toBe(true);
      expect(status.withError.statusHeight).toBeGreaterThan(0);
      expect(status.withError.contentBelowStatus).toBe(true);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "aligns the change request detail surface with the issue detail surface",
    () => {
      const surface = measureChangeRequestDetailSurface();

      expect(surface.parentRowCount).toBe(1);
      expect(surface.prHeaderHeight).toBe(surface.issueHeaderHeight);
      expect(surface.prHeaderTop).toBe(surface.issueHeaderTop);
      expect(surface.prHeaderTop).toBe(0);
      expect(surface.prBodyTopGap).toBe(0);
      expect(surface.issueBodyTopGap).toBe(0);
      expect(surface.prFirstContentGap).toBeGreaterThan(0);
      expect(surface.prFirstContentGap).toBeLessThanOrEqual(22);
      expect(surface.prHeaderBackground).toBe(surface.surfaceColor);
      expect(surface.prPageBackground).toBe(surface.appColor);
      expect(surface.prHeaderBorderBottomWidth).toBe(1);
      expect(surface.headerPaddingLeft).toBe(10);
      expect(surface.headerPaddingRight).toBe(10);
      expect(surface.actionRightGap).toBe(10);
      expect(surface.prContentLeft).toBe(surface.issueContentLeft);
      expect(surface.prContentLeft).toBe(10);
      expect(surface.sideWidth).toBe(400);
      expect(surface.columnCount).toBe(2);
      expect(surface.loadingPaddingLeft).toBe(0);
      expect(surface.loadingPaddingRight).toBe(0);
      expect(surface.loadingShellLeft).not.toBe(120);
      expect(surface.loadingShellMinHeight).toBeGreaterThan(0);
      expect(surface.loadingShellAlignContent).toBe("stretch");
      expect(surface.fontsAt14.description).toBe(14);
      expect(surface.fontsAt18.description).toBe(18);
      expect(surface.fontsAt20.description).toBe(20);
      expect(surface.fontsAt14.discussion).toBe(14);
      expect(surface.fontsAt18.discussion).toBe(18);
      expect(surface.fontsAt20.discussion).toBe(20);
      expect(surface.fontsAt18.markdownHeading).toBeGreaterThan(14);
      expect(surface.fontsAt18.markdownHeading).toBeGreaterThan(
        surface.fontsAt14.markdownHeading,
      );
      expect(surface.fontsAt20.markdownHeading).toBeGreaterThan(
        surface.fontsAt18.markdownHeading,
      );

      for (const sample of [
        surface.fontsAt14,
        surface.fontsAt18,
        surface.fontsAt20,
      ]) {
        expect(sample.tab).toBe(13);
        expect(sample.summary).toBe(12);
        expect(sample.linkedIssue).toBe(13);
        expect(sample.chip).toBe(12);
        expect(sample.stateChip).toBe(12);
        expect(sample.mergePanel).toBe(13);
        expect(sample.file).toBe(12);
        expect(sample.fileHeading).toBe(12);
        expect(sample.check).toBe(13);
        expect(sample.checkStatus).toBe(12);
        expect(sample.discussionMeta).toBe(12);
        expect(sample.diff).toBe(12);
        expect(sample.branch).toBe(12);
      }
      expect(surface.fontsAt20.title).toBe(18);
      expect(surface.fontsAt20.titleWeight).toBe("650");
      expect(
        surface.fontsAt20.titleLineHeight / surface.fontsAt20.title,
      ).toBeCloseTo(1.25, 2);

      expect(surface.linkedIssueAlign).toBe("left");
      for (const list of surface.listStyles) {
        expect(list.listStyleType).toBe("none");
        expect(list.paddingLeft).toBe(0);
      }
      expect(surface.longFileStatsHeight).toBeLessThanOrEqual(24);
      expect(surface.longFileStatsWhiteSpace).toBe("nowrap");
      expect(surface.longFilePathDoesNotOverlapStats).toBe(true);
      expect(surface.longFileRowContainedInPanel).toBe(true);
      expect(surface.diffContainedInContent).toBe(true);
      expect(surface.diffScrollsLocally).toBe(true);
      expect(surface.markdownPanelNoOverflow).toBe(true);
      expect(surface.markdownNoOverflow).toBe(true);
      expect(surface.markdownPreScrollsLocally).toBe(true);
      expect(surface.lastCheckRowBorderBottom).toBe(0);
      expect(surface.lastCheckRowPaddingBottom).toBe(0);
      expect(surface.checkRowAlignItems).toBe("center");
      expect(surface.firstDiscussionBorderBottom).toBe(1);
      expect(surface.lastDiscussionBorderBottom).toBe(0);
      expect(surface.lastDiscussionPaddingBottom).toBe(0);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "keeps tabs compact and description spacing tight in an 800px viewport with short content",
    () => {
      const shortLayout = measureChangeRequestShortContentLayout();

      expect(shortLayout.tabsHeight).toBeLessThanOrEqual(44);
      expect(shortLayout.tabHeight).toBeLessThanOrEqual(44);
      expect(shortLayout.headingBodyGap).toBeLessThanOrEqual(24);
      expect(shortLayout.loadingVerticalCenterDelta).toBeLessThanOrEqual(2);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "stacks the change request detail into one column at 640px",
    () => {
      const surface = measureChangeRequestDetailSurface(640);

      expect(surface.viewportWidth).toBeLessThanOrEqual(640);
      expect(surface.columnCount).toBe(1);
      expect(surface.sideWidth).toBeGreaterThan(400);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "keeps change request rows spaced with symmetric padding and borders",
    () => {
      const list = measureChangeRequestListRows();

      expect(list.rowGap).toBeGreaterThanOrEqual(8);
      expect(list.titleMetaGap).toBeGreaterThanOrEqual(4);
      for (const row of list.rows) {
        expect(row.paddingTop).toBe(row.paddingBottom);
        expect(row.paddingTop).toBeGreaterThan(0);
        expect(row.borderTopWidth).toBe(1);
        expect(row.borderRightWidth).toBe(1);
        expect(row.borderBottomWidth).toBe(1);
        expect(row.borderLeftWidth).toBe(1);
      }
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "places editable form, readonly detail, and PR detail directly below the persistent IssueBoardHeader without overlapping tabs",
    () => {
      const measured = measurePersistentTabsBelowHeader();

      for (const view of [
        measured.editableForm,
        measured.readonlyDetail,
        measured.prDetail,
      ]) {
        expect(view.rowCount).toBe(2);
        expect(view.headerTop).toBe(0);
        expect(view.headerHeight).toBe(52);
        expect(view.detailTop).toBeGreaterThanOrEqual(0);
        expect(view.detailHeaderTop).toBeGreaterThanOrEqual(0);
        expect(view.detailHeaderHeight).toBe(52);
        expect(view.detailBottom).toBeLessThanOrEqual(view.surfaceBottom + 0.5);
      }

      expect(measured.hiddenHeaderForm.rowCount).toBe(1);
      expect(measured.hiddenHeaderForm.detailTop).toBe(
        measured.hiddenHeaderForm.surfaceTop,
      );
      expect(measured.hiddenHeaderForm.detailHeight).toBe(
        measured.hiddenHeaderForm.surfaceHeight,
      );
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
