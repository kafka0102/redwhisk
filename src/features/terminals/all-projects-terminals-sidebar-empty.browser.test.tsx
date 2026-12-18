import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { loadAppStylesheets } from "../../test/browser-stylesheets";
import {
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  runChromeMeasurement,
} from "../../test/chrome-measurement";
import { AllProjectsTerminalsSidebar } from "./all-projects-terminals-sidebar";

interface EmptySidebarMeasurement {
  childCount: number;
  titleText: string;
  hasHint: boolean;
  hasAction: boolean;
  hasParagraph: boolean;
  hasButtonInEmpty: boolean;
  paddingTop: string;
  offsetFromHeadBottom: number;
  titleCenterDeltaFromSidebarCenter: number;
}

function measureEmptyAllProjectsSidebar(): EmptySidebarMeasurement {
  const stylesheets = loadAppStylesheets(
    [
      "src/shared/styles/tokens.css",
      "src/shared/styles/workbench-shell.css",
      "src/shared/styles/terminals.css",
    ],
    { includeAppCss: true },
  );

  const sidebarMarkup = renderToStaticMarkup(
    <I18nProvider initialLocale="zh">
      <AllProjectsTerminalsSidebar
        activeConfigId={null}
        activeProjectId={null}
        groups={[]}
        onCreateTerminalInProject={() => undefined}
        onDeleteTerminal={() => undefined}
        onEditTerminal={() => undefined}
        onSelectTerminal={() => undefined}
      />
    </I18nProvider>,
  );

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${stylesheets}
html, body { width: 800px; height: 600px; margin: 0; }
</style>
</head>
<body>
<div class="project-terminals-all-shell" style="height: 600px;">${sidebarMarkup}</div>
<pre id="out"></pre>
<script>
const round = (value) => Math.round(value * 10) / 10;
const sidebar = document.querySelector(".project-terminals-all-sidebar");
const head = document.querySelector(".project-terminals-all-sidebar__head");
const empty = document.querySelector(".project-terminals-all-empty");
const title = document.querySelector(".project-terminals-all-empty__title");
const sidebarRect = sidebar.getBoundingClientRect();
const headRect = head.getBoundingClientRect();
const titleRect = title.getBoundingClientRect();

document.getElementById("out").textContent = JSON.stringify({
  childCount: empty.children.length,
  titleText: title.textContent?.trim() ?? "",
  hasHint: empty.querySelector(".project-terminals-all-empty__hint") !== null,
  hasAction: empty.querySelector(".project-terminals-all-empty__action") !== null,
  hasParagraph: empty.querySelector("p") !== null,
  hasButtonInEmpty: empty.querySelector("button") !== null,
  paddingTop: getComputedStyle(empty).paddingTop,
  offsetFromHeadBottom: round(titleRect.top - headRect.bottom),
  titleCenterDeltaFromSidebarCenter: round(
    Math.abs(
      (titleRect.left + titleRect.right) / 2 -
        (sidebarRect.left + sidebarRect.right) / 2,
    ),
  ),
});
</script>
</body>
</html>`;

  return runChromeMeasurement<EmptySidebarMeasurement>({
    html,
    tempPrefix: "redwhisk-all-terminals-empty-",
    windowSize: "800,600",
    label: "all projects terminals empty sidebar layout",
  });
}

describe("AllProjectsTerminalsSidebar empty layout", () => {
  it(
    "renders only the empty title shifted down 100px below the original 32px offset",
    () => {
      const measured = measureEmptyAllProjectsSidebar();

      expect(measured.childCount).toBe(1);
      expect(measured.titleText).toBe("当前无已激活终端");
      expect(measured.hasHint).toBe(false);
      expect(measured.hasAction).toBe(false);
      expect(measured.hasParagraph).toBe(false);
      expect(measured.hasButtonInEmpty).toBe(false);
      expect(measured.paddingTop).toBe("124px");
      expect(Math.round(measured.offsetFromHeadBottom)).toBe(132);
      expect(measured.titleCenterDeltaFromSidebarCenter).toBeLessThanOrEqual(1);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
