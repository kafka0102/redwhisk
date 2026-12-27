import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import { loadAppStylesheets } from "../../../test/browser-stylesheets";
import {
  buildChromeReactAssets,
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  CHROME_REACT_BUILD_TIMEOUT_MS,
  runChromeReactMeasurement,
  type ChromeReactAssets,
} from "../../../test/chrome-react-harness";

const ROOT = process.cwd();

function src(path: string): string {
  return JSON.stringify(resolve(ROOT, "src", path));
}

const HARNESS_SOURCE = `
import { createRoot } from "react-dom/client";
import ${src("app/app.css")};
import { Button } from ${src("components/ui/button")};

const out = document.getElementById("out");
const round = (value) => Math.round(value * 10) / 10;

function measureButton(el) {
  const rect = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  const range = document.createRange();
  range.selectNodeContents(el);
  const textRect = range.getBoundingClientRect();
  const borderTop = parseFloat(style.borderTopWidth) || 0;
  const borderBottom = parseFloat(style.borderBottomWidth) || 0;
  const innerTop = rect.top + borderTop;
  const innerBottom = rect.bottom - borderBottom;

  return {
    width: round(rect.width),
    height: round(rect.height),
    fontSize: round(parseFloat(style.fontSize) || 0),
    lineHeight: round(parseFloat(style.lineHeight) || 0),
    paddingTop: round(parseFloat(style.paddingTop) || 0),
    paddingBottom: round(parseFloat(style.paddingBottom) || 0),
    borderTop: round(borderTop),
    borderBottom: round(borderBottom),
    textGapTop: round(textRect.top - innerTop),
    textGapBottom: round(innerBottom - textRect.bottom),
  };
}

const host = document.getElementById("root");
const root = createRoot(host);
root.render(
  <div style={{ width: 320 }} className="session-issue-panel">
    <Button id="baseline" size="sm" type="button" variant="default">
      转为工作流并建 Issue
    </Button>
    <Button
      id="promote"
      className="session-issue-panel__promote-button"
      size="sm"
      type="button"
      variant="default"
    >
      转为工作流并建 Issue
    </Button>
  </div>,
);

requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    const baseline = document.getElementById("baseline");
    const promote = document.getElementById("promote");
    out.textContent = JSON.stringify({
      baseline: measureButton(baseline),
      promote: measureButton(promote),
    });
  });
});
`;

interface ButtonMetrics {
  width: number;
  height: number;
  fontSize: number;
  lineHeight: number;
  paddingTop: number;
  paddingBottom: number;
  borderTop: number;
  borderBottom: number;
  textGapTop: number;
  textGapBottom: number;
}

interface PromoteButtonMeasurement {
  baseline: ButtonMetrics;
  promote: ButtonMetrics;
}

describe("session promote button layout", () => {
  let assets: ChromeReactAssets;

  beforeAll(async () => {
    assets = await buildChromeReactAssets({
      entrySource: HARNESS_SOURCE,
    });
  }, CHROME_REACT_BUILD_TIMEOUT_MS);

  it(
    "keeps font size unchanged and adds 4px vertical padding above and below text",
    async () => {
      const extraCss = loadAppStylesheets([
        "src/shared/styles/session-side-panel.css",
      ]);

      const { baseline, promote } =
        await runChromeReactMeasurement<PromoteButtonMeasurement>({
          assets,
          extraCss,
          tempPrefix: "redwhisk-promote-button-",
          windowSize: "480,320",
        });

      const details = JSON.stringify({ baseline, promote });
      const topDelta = promote.textGapTop - baseline.textGapTop;
      const bottomDelta = promote.textGapBottom - baseline.textGapBottom;
      expect(promote.fontSize, details).toBe(baseline.fontSize);
      expect(promote.height - baseline.height, details).toBeGreaterThanOrEqual(
        7.5,
      );
      expect(promote.height - baseline.height, details).toBeLessThanOrEqual(
        8.5,
      );
      expect(topDelta, details).toBeGreaterThanOrEqual(3.5);
      expect(bottomDelta, details).toBeGreaterThanOrEqual(3.5);
      expect(Math.abs(topDelta - bottomDelta), details).toBeLessThanOrEqual(1);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
