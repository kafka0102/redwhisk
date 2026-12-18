import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { loadAppStylesheets } from "../../test/browser-stylesheets";
import {
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  runChromeMeasurement,
} from "../../test/chrome-measurement";

interface CenterDelta {
  dx: number;
  dy: number;
  containerWidth: number;
  containerHeight: number;
  spinnerWidth: number;
  spinnerHeight: number;
}

interface CenteredLoadingLayoutMeasurement {
  kanban4: CenterDelta;
  kanban6: CenterDelta;
  globalBoardList: CenterDelta & { bodyHeight: number };
  swMainSuspense: CenterDelta;
  issuesSuspense: CenterDelta;
  codeMain: CenterDelta;
  multiDiffBody: CenterDelta;
  sessionIssuePanel: CenterDelta;
}

function measureCenteredLoadingLayouts(): CenteredLoadingLayoutMeasurement {
  const baseStyles = loadAppStylesheets(
    [
      "src/shared/styles/tokens.css",
      "src/shared/styles/workbench-shell.css",
      "src/shared/styles/issues-board.css",
      "src/shared/styles/session-tabs.css",
      "src/shared/styles/session-side-panel.css",
      "src/shared/styles/code-workspace.css",
    ],
    { includeAppCss: true },
  );
  const workbenchCss = readFileSync(
    resolve(process.cwd(), "src/app/single-window/single-window-workbench.css"),
    "utf8",
  );

  const spinnerSvg =
    '<svg aria-hidden="true" class="centered-loading__spinner" width="20" height="20" viewBox="0 0 24 24"></svg>';

  const buildLanes = (count: number) =>
    ["planning", "backlog", "running", "review", "blocked", "completed"]
      .slice(0, count)
      .map(
        (status) =>
          `<section class="issue-lane issue-lane--${status}"><div class="issue-lane__cards" role="list"></div></section>`,
      )
      .join("");

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${baseStyles}
${workbenchCss}
body { margin: 0; }
.case-box { width: 1000px; height: 600px; position: relative; }
.case-narrow { width: 320px; height: 480px; }
</style>
</head>
<body>
  <div class="case-box">
    <section id="kanban-4" class="issues-kanban" data-lane-count="4" style="--issue-lane-count: 4;">
      <div id="kanban-4-spinner" class="centered-loading centered-loading--overlay" role="status">${spinnerSvg}</div>
      ${buildLanes(4)}
    </section>
  </div>

  <div class="case-box">
    <section id="kanban-6" class="issues-kanban" data-lane-count="6" style="--issue-lane-count: 6;">
      <div id="kanban-6-spinner" class="centered-loading centered-loading--overlay" role="status">${spinnerSvg}</div>
      ${buildLanes(6)}
    </section>
  </div>

  <div class="case-box sw-global-issues-shell">
    <div id="global-list-body" class="sw-global-issues-body">
      <section id="global-list" class="issue-board-list">
        <div id="global-list-spinner" class="centered-loading centered-loading--overlay" role="status">${spinnerSvg}</div>
      </section>
    </div>
  </div>

  <div id="sw-main" class="case-box sw-main-content">
    <div id="sw-main-spinner" class="centered-loading activity-surface__loading" role="status">${spinnerSvg}</div>
  </div>

  <main id="issues-surface" class="case-box activity-surface activity-surface--issues">
    <header class="issue-surface-header issue-surface-header--activity"></header>
    <div id="issues-surface-spinner" class="centered-loading activity-surface__loading" role="status">${spinnerSvg}</div>
  </main>

  <section class="case-box code-workspace" style="--code-sidebar-width: 240px;">
    <aside class="code-workspace__sidebar"></aside>
    <div class="code-workspace__splitter"></div>
    <div id="code-main" class="code-workspace__main">
      <div id="code-main-spinner" class="centered-loading session-viewer-state" role="status">${spinnerSvg}</div>
    </div>
  </section>

  <div id="multi-diff-body" class="case-box multi-diff-panel__body">
    <div id="multi-diff-spinner" class="centered-loading session-viewer-state" role="status">${spinnerSvg}</div>
  </div>

  <div class="case-narrow">
    <div id="session-issue-panel" class="session-issue-panel session-issue-panel--loading">
      <div id="session-issue-spinner" class="centered-loading" role="status">${spinnerSvg}</div>
    </div>
  </div>

  <pre id="out"></pre>
  <script>
  const round = (v) => Math.round(v * 10) / 10;
  function measureCenter(containerId, spinnerWrapId) {
    const container = document.getElementById(containerId);
    const svg = document.getElementById(spinnerWrapId).querySelector(".centered-loading__spinner");
    const cRect = container.getBoundingClientRect();
    const sRect = svg.getBoundingClientRect();
    const cCenterX = cRect.left + cRect.width / 2;
    const cCenterY = cRect.top + cRect.height / 2;
    const sCenterX = sRect.left + sRect.width / 2;
    const sCenterY = sRect.top + sRect.height / 2;
    return {
      dx: round(Math.abs(sCenterX - cCenterX)),
      dy: round(Math.abs(sCenterY - cCenterY)),
      containerWidth: round(cRect.width),
      containerHeight: round(cRect.height),
      spinnerWidth: round(sRect.width),
      spinnerHeight: round(sRect.height),
    };
  }
  const globalListBodyRect = document.getElementById("global-list-body").getBoundingClientRect();
  const globalListMeasure = measureCenter("global-list", "global-list-spinner");
  document.getElementById("out").textContent = JSON.stringify({
    kanban4: measureCenter("kanban-4", "kanban-4-spinner"),
    kanban6: measureCenter("kanban-6", "kanban-6-spinner"),
    globalBoardList: {
      ...globalListMeasure,
      bodyHeight: round(globalListBodyRect.height),
    },
    swMainSuspense: measureCenter("sw-main", "sw-main-spinner"),
    issuesSuspense: measureCenter("issues-surface-spinner", "issues-surface-spinner"),
    codeMain: measureCenter("code-main", "code-main-spinner"),
    multiDiffBody: measureCenter("multi-diff-body", "multi-diff-spinner"),
    sessionIssuePanel: measureCenter("session-issue-panel", "session-issue-spinner"),
  });
  </script>
</body>
</html>`;

  return runChromeMeasurement<CenteredLoadingLayoutMeasurement>({
    html,
    tempPrefix: "redwhisk-centered-loading-",
    windowSize: "1200,900",
    label: "centered loading layouts",
  });
}

describe("centered-loading real browser layout", () => {
  it(
    "centers the loading spinner inside kanban, board list, suspense, code, multi-diff, and session issue containers",
    () => {
      const result = measureCenteredLoadingLayouts();

      for (const [key, item] of Object.entries(result)) {
        expect(item.containerWidth, `${key}.containerWidth`).toBeGreaterThan(0);
        expect(item.containerHeight, `${key}.containerHeight`).toBeGreaterThan(
          0,
        );
        expect(item.spinnerWidth, `${key}.spinnerWidth`).toBe(20);
        expect(item.spinnerHeight, `${key}.spinnerHeight`).toBe(20);
        expect(item.dx, `${key}.dx`).toBeLessThanOrEqual(2);
        expect(item.dy, `${key}.dy`).toBeLessThanOrEqual(2);
      }

      expect(result.globalBoardList.containerHeight).toBeGreaterThan(
        result.globalBoardList.bodyHeight - 25,
      );
      expect(result.issuesSuspense.containerHeight).toBeGreaterThan(450);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
