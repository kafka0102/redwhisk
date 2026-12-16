import { renderToStaticMarkup } from "react-dom/server";
import { Plus } from "lucide-react";
import { describe, expect, it } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { loadAppStylesheets } from "../../test/browser-stylesheets";
import {
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  runChromeMeasurement,
} from "../../test/chrome-measurement";
import { IssueBoardHeader } from "./issue-board-header";

interface ElementBoxMeasurement {
  width: number;
  height: number;
  top: number;
  bottom: number;
}

interface HeaderToolbarMeasurement {
  search: ElementBoxMeasurement;
  viewToggle: ElementBoxMeasurement;
  viewButtons: ElementBoxMeasurement[];
  create: ElementBoxMeasurement;
  pr: ElementBoxMeasurement;
}

function measureHeaderToolbar(): HeaderToolbarMeasurement {
  const stylesheets = loadAppStylesheets(
    ["src/shared/styles/tokens.css", "src/shared/styles/issues-board.css"],
    { includeAppCss: true },
  );

  const headerMarkup = renderToStaticMarkup(
    <I18nProvider initialLocale="zh">
      <IssueBoardHeader
        boardView="board"
        createAction={
          <button className="issue-board-mode__create" type="button">
            <Plus aria-hidden="true" size={14} strokeWidth={2} />
            <span>新建 Issue</span>
          </button>
        }
        issueCount={12}
        pane="issues"
        searchQuery=""
        showPaneTabs
        onBoardViewChange={() => undefined}
        onPaneChange={() => undefined}
        onSearchQueryChange={() => undefined}
      />
    </I18nProvider>,
  );

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${stylesheets}
html, body { width: 1200px; height: 400px; margin: 0; }
</style>
</head>
<body>
${headerMarkup}
<pre id="out"></pre>
<script>
const round = (value) => Math.round(value * 10) / 10;
const measureBox = (el) => {
  const rect = el.getBoundingClientRect();
  return {
    width: round(rect.width),
    height: round(rect.height),
    top: round(rect.top),
    bottom: round(rect.bottom),
  };
};

document.getElementById("out").textContent = JSON.stringify({
  search: measureBox(document.querySelector(".issue-board-mode__search")),
  viewToggle: measureBox(document.querySelector(".issue-board-header__view-toggle")),
  viewButtons: Array.from(document.querySelectorAll(".issue-board-mode__view")).map(measureBox),
  create: measureBox(document.querySelector(".issue-board-mode__create")),
  pr: measureBox(document.querySelector(".issue-board-pr-btn")),
});
</script>
</body>
</html>`;

  return runChromeMeasurement<HeaderToolbarMeasurement>({
    html,
    tempPrefix: "redwhisk-issue-header-layout-",
    windowSize: "1200,400",
    label: "issue board header toolbar heights",
  });
}

describe("IssueBoardHeader toolbar layout", () => {
  it(
    "aligns the view toggle group height and vertical edges with search, create, and PR buttons",
    () => {
      const measured = measureHeaderToolbar();

      expect(measured.viewToggle.height).toBe(28);
      expect(measured.viewToggle.height).toBe(measured.search.height);
      expect(measured.viewToggle.height).toBe(measured.create.height);
      expect(measured.viewToggle.height).toBe(measured.pr.height);

      expect(
        Math.abs(measured.viewToggle.top - measured.search.top),
      ).toBeLessThanOrEqual(0.5);
      expect(
        Math.abs(measured.viewToggle.bottom - measured.search.bottom),
      ).toBeLessThanOrEqual(0.5);
      expect(
        Math.abs(measured.viewToggle.top - measured.create.top),
      ).toBeLessThanOrEqual(0.5);
      expect(
        Math.abs(measured.viewToggle.bottom - measured.create.bottom),
      ).toBeLessThanOrEqual(0.5);

      expect(measured.viewButtons).toHaveLength(2);
      for (const button of measured.viewButtons) {
        expect(button.width).toBe(22);
        expect(button.height).toBe(22);
        expect(button.top).toBeGreaterThanOrEqual(
          measured.viewToggle.top + 2.5,
        );
        expect(button.bottom).toBeLessThanOrEqual(
          measured.viewToggle.bottom - 2.5,
        );
      }
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
