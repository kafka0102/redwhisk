import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { loadAppStylesheets } from "../../test/browser-stylesheets";
import {
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  runChromeMeasurement,
} from "../../test/chrome-measurement";

interface TriggerBoxMeasurement {
  width: number;
  height: number;
  scrollWidth: number;
  clientWidth: number;
  labelScrollWidth: number;
  labelClientWidth: number;
  labelTextOverflow: string;
  labelWhiteSpace: string;
  chevronGap: number;
  backgroundColor: string;
  borderTopColor: string;
}

interface HeaderTriggerThemeMeasurement {
  allProjects: TriggerBoxMeasurement;
  shortProject: TriggerBoxMeasurement;
  longProject: TriggerBoxMeasurement;
  expanded: TriggerBoxMeasurement;
  popoverWidth: number;
}

function buildStylesheet(): string {
  const base = loadAppStylesheets(
    ["src/shared/styles/tokens.css", "src/shared/styles/workbench-shell.css"],
    { includeAppCss: true },
  );
  const singleWindowCss = readFileSync(
    resolve(process.cwd(), "src/app/single-window/single-window-workbench.css"),
    "utf8",
  );
  return `${base}\n${singleWindowCss}`;
}

function renderHeaderFixture(
  idPrefix: string,
  label: string,
  options: { withDot?: boolean; expanded?: boolean } = {},
): string {
  const dotMarkup = options.withDot
    ? '<span aria-hidden="true" class="sw-project-dot" style="background-color: #2563eb;"></span>'
    : "";
  const expandedAttr = options.expanded ? ' aria-expanded="true"' : "";

  return `
<header class="workbench__header sw-header">
  <div class="sw-header-brand" title="RedWhisk">
    <span class="sw-header-brand__logo"></span>
  </div>
  <button id="${idPrefix}-trigger" type="button" class="sw-project-trigger sw-project-trigger--header"${expandedAttr}>
    <span class="sw-project-trigger__main">
      ${dotMarkup}
      <span id="${idPrefix}-label" class="sw-project-trigger__label">${label}</span>
    </span>
    <svg id="${idPrefix}-chevron" aria-hidden="true" class="sw-project-trigger__chevron" width="13" height="13" viewBox="0 0 24 24"></svg>
  </button>
</header>`;
}

function measureHeaderTrigger(
  theme: "light" | "dark",
): HeaderTriggerThemeMeasurement {
  const html = `<!doctype html>
<html${theme === "dark" ? ' data-theme="dark"' : ""}>
<head>
<meta charset="utf-8" />
<style>
${buildStylesheet()}
html, body { width: 1200px; height: 480px; margin: 0; }
.test-stack { display: flex; flex-direction: column; gap: 12px; width: 1200px; }
</style>
</head>
<body>
<div class="test-stack">
  ${renderHeaderFixture("all", "所有项目")}
  ${renderHeaderFixture("short", "redwhisk", { withDot: true })}
  ${renderHeaderFixture(
    "long",
    "very-long-enterprise-workspace-project-repository-name-overflow-check",
    { withDot: true },
  )}
  ${renderHeaderFixture("expanded", "所有项目", { expanded: true })}
</div>
<div style="position: fixed; top: 48px; left: 112px;">
  <div id="header-popover" class="sw-popover sw-popover--header">
    <button type="button" class="sw-menu-item is-active">
      <span class="sw-menu-item__main">
        <span class="sw-menu-item__label">所有项目</span>
      </span>
    </button>
  </div>
</div>
<pre id="out" style="display:none"></pre>
<script>
const round = (v) => Math.round(v * 10) / 10;
const measureTrigger = (prefix) => {
  const trigger = document.getElementById(prefix + "-trigger");
  const label = document.getElementById(prefix + "-label");
  const chevron = document.getElementById(prefix + "-chevron");
  const triggerRect = trigger.getBoundingClientRect();
  const labelRect = label.getBoundingClientRect();
  const chevronRect = chevron.getBoundingClientRect();
  const triggerStyle = getComputedStyle(trigger);
  const labelStyle = getComputedStyle(label);
  return {
    width: round(triggerRect.width),
    height: round(triggerRect.height),
    scrollWidth: trigger.scrollWidth,
    clientWidth: trigger.clientWidth,
    labelScrollWidth: label.scrollWidth,
    labelClientWidth: label.clientWidth,
    labelTextOverflow: labelStyle.textOverflow,
    labelWhiteSpace: labelStyle.whiteSpace,
    chevronGap: round(chevronRect.left - labelRect.right),
    backgroundColor: triggerStyle.backgroundColor,
    borderTopColor: triggerStyle.borderTopColor,
  };
};

const headerPopover = document.getElementById("header-popover");

document.getElementById("out").textContent = JSON.stringify({
  allProjects: measureTrigger("all"),
  shortProject: measureTrigger("short"),
  longProject: measureTrigger("long"),
  expanded: measureTrigger("expanded"),
  popoverWidth: Math.round(headerPopover.getBoundingClientRect().width),
});
</script>
</body>
</html>`;

  return runChromeMeasurement<HeaderTriggerThemeMeasurement>({
    html,
    tempPrefix: "redwhisk-sw-header-trigger-",
    fileName: `header-trigger-${theme}.html`,
    windowSize: "1200,480",
    label: `single-window header trigger (${theme})`,
  });
}

describe("顶栏项目选择触发器无框自适应样式真实 Chrome 测量", () => {
  it(
    "Light 与 Dark 双主题下常态透明无框、展开态命中 --color-surface-muted、短名贴合收缩、超长名 240px 单行省略且下拉宽 284px",
    () => {
      const light = measureHeaderTrigger("light");
      const dark = measureHeaderTrigger("dark");

      for (const measured of [light, dark]) {
        for (const shortBox of [measured.allProjects, measured.shortProject]) {
          expect(shortBox.width).toBeLessThan(240);
          expect(shortBox.height).toBe(28);
          expect(shortBox.scrollWidth).toBeLessThanOrEqual(
            shortBox.clientWidth,
          );
          expect(shortBox.chevronGap).toBeGreaterThanOrEqual(0);
          expect(shortBox.chevronGap).toBeLessThanOrEqual(12);
          expect(shortBox.backgroundColor).toBe("rgba(0, 0, 0, 0)");
          expect(shortBox.borderTopColor).toBe("rgba(0, 0, 0, 0)");
        }

        expect(measured.longProject.width).toBe(240);
        expect(measured.longProject.height).toBe(28);
        expect(measured.longProject.scrollWidth).toBeLessThanOrEqual(
          measured.longProject.clientWidth,
        );
        expect(measured.longProject.labelScrollWidth).toBeGreaterThan(
          measured.longProject.labelClientWidth,
        );
        expect(measured.longProject.labelTextOverflow).toBe("ellipsis");
        expect(measured.longProject.labelWhiteSpace).toBe("nowrap");
        expect(measured.longProject.backgroundColor).toBe("rgba(0, 0, 0, 0)");
        expect(measured.longProject.borderTopColor).toBe("rgba(0, 0, 0, 0)");

        expect(measured.popoverWidth).toBe(284);
      }

      expect(light.expanded.backgroundColor).toBe("rgb(241, 242, 244)");
      expect(dark.expanded.backgroundColor).toBe("rgb(51, 51, 53)");
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
