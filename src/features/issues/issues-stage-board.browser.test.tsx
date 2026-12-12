import { describe, expect, it } from "vitest";

import { loadAppStylesheets } from "../../test/browser-stylesheets";
import {
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  runChromeMeasurement,
} from "../../test/chrome-measurement";

interface KanbanColumnsMeasurement {
  laneCountAttr: string | null;
  clientWidth: number;
  scrollWidth: number;
  overflowX: string;
  laneWidths: number[];
}

function measureKanbanColumns(
  laneCount: number,
  viewportWidth = 1200,
): KanbanColumnsMeasurement {
  const stylesheets = loadAppStylesheets([
    "src/shared/styles/tokens.css",
    "src/shared/styles/issues-board.css",
    "src/shared/styles/global-responsive.css",
  ]);
  const statuses = [
    "planning",
    "backlog",
    "running",
    "review",
    "blocked",
    "completed",
    "cancelled",
  ].slice(0, laneCount);
  const lanesHtml = statuses
    .map(
      (status) => `
      <section class="issue-lane issue-lane--${status}">
        <div class="issue-lane__header">
          <div class="issue-lane__title-row">
            <span class="issue-lane__status-dot"></span>
            <h3>${status}</h3>
            <span class="issue-lane__count">0</span>
          </div>
        </div>
        <div class="issue-lane__cards" role="list"></div>
      </section>`,
    )
    .join("");

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${stylesheets}
html, body { width: ${String(viewportWidth)}px; height: 600px; margin: 0; }
#wrap { width: 100%; height: 100%; }
</style>
</head>
<body>
<div id="wrap">
  <section
    id="kanban"
    class="issues-kanban"
    data-lane-count="${String(laneCount)}"
    style="--issue-lane-count: ${String(laneCount)};"
  >
    ${lanesHtml}
  </section>
</div>
<pre id="out"></pre>
<script>
const kanban = document.getElementById("kanban");
const style = getComputedStyle(kanban);
const lanes = Array.from(kanban.querySelectorAll(".issue-lane"));
document.getElementById("out").textContent = JSON.stringify({
  laneCountAttr: kanban.getAttribute("data-lane-count"),
  clientWidth: kanban.clientWidth,
  scrollWidth: kanban.scrollWidth,
  overflowX: style.overflowX,
  laneWidths: lanes.map((lane) => Math.round(lane.getBoundingClientRect().width)),
});
</script>
</body>
</html>`;

  return runChromeMeasurement<KanbanColumnsMeasurement>({
    html,
    tempPrefix: "redwhisk-kanban-layout-",
    windowSize: `${String(viewportWidth)},800`,
    label: `kanban ${String(laneCount)} lanes @ ${String(viewportWidth)}px`,
  });
}

describe("issues-stage-board browser layout", () => {
  it(
    "keeps 4-column kanban fitted without horizontal scroll while 7-column kanban scrolls horizontally with >=215px lanes",
    () => {
      const fourCol = measureKanbanColumns(4, 1200);
      expect(fourCol.laneWidths).toHaveLength(4);
      expect(fourCol.scrollWidth).toBeLessThanOrEqual(fourCol.clientWidth);
      expect(fourCol.overflowX).toBe("hidden");

      const sevenCol = measureKanbanColumns(7, 1200);
      expect(sevenCol.laneWidths).toHaveLength(7);
      expect(sevenCol.overflowX).toBe("auto");
      expect(sevenCol.scrollWidth).toBeGreaterThan(sevenCol.clientWidth);
      for (const width of sevenCol.laneWidths) {
        expect(width).toBeGreaterThanOrEqual(215);
      }

      const narrowSixCol = measureKanbanColumns(6, 560);
      expect(narrowSixCol.laneWidths).toHaveLength(6);
      expect(narrowSixCol.overflowX).toBe("auto");
      for (const width of narrowSixCol.laneWidths) {
        expect(width).toBeGreaterThanOrEqual(200);
      }
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
