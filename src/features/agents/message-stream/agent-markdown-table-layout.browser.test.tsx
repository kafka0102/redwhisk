import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { loadAppStylesheets } from "../../../test/browser-stylesheets";
import { runChromeMeasurement } from "../../../test/chrome-measurement";
import { AgentMarkdown } from "./agent-markdown";

const SHORT_TABLE = `| 环节 | 结果 |
| --- | --- |
| 索引 | 短 |`;

const LONG_TOKEN = "a".repeat(80);
const CHROME_MEASUREMENT_TIMEOUT_MS = 20_000;

function measureTables(): {
  short: { lines: number; contentCh: number }[];
  long: { lines: number; contentCh: number };
} {
  const css = loadAppStylesheets(["src/shared/styles/message-stream.css"]);
  const shortHtml = renderToStaticMarkup(
    <AgentMarkdown>{SHORT_TABLE}</AgentMarkdown>,
  );
  const longHtml = renderToStaticMarkup(
    <AgentMarkdown>{`| x |\n| --- |\n| ${LONG_TOKEN} |`}</AgentMarkdown>,
  );
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${css}
body { margin: 0; }
.measure-root { width: 900px; word-break: break-word; font: 16px/1.5 sans-serif; }
</style>
</head>
<body>
<div class="measure-root">
  <div id="short">${shortHtml}</div>
  <div id="long">${longHtml}</div>
</div>
<pre id="out"></pre>
<script>
function measure(el) {
  const style = getComputedStyle(el);
  const pad = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
  const range = document.createRange();
  range.selectNodeContents(el);
  const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
  const probe = document.createElement("span");
  probe.textContent = "0";
  el.appendChild(probe);
  const ch = probe.getBoundingClientRect().width || 1;
  probe.remove();
  return {
    lines: rects.length,
    contentCh: (el.clientWidth - pad) / ch,
  };
}
const short = [...document.querySelectorAll("#short th, #short td")].map(measure);
const longCell = document.querySelector("#long td");
document.getElementById("out").textContent = JSON.stringify({
  short,
  long: measure(longCell),
});
</script>
</body>
</html>`;

  return runChromeMeasurement<{
    short: { lines: number; contentCh: number }[];
    long: { lines: number; contentCh: number };
  }>({
    html,
    tempPrefix: "redwhisk-table-",
    fileName: "table.html",
    timeoutMs: CHROME_MEASUREMENT_TIMEOUT_MS,
    label: "table",
  });
}

describe("助手消息表格的真实列宽", { retry: 1 }, () => {
  it(
    "短列保持一行，超长标识符在封顶宽度内换行",
    () => {
      const measured = measureTables();

      expect(measured.short).toHaveLength(4);
      for (const cell of measured.short) {
        expect(cell.lines).toBe(1);
        expect(cell.contentCh).toBeGreaterThan(3);
        expect(cell.contentCh).toBeLessThan(8);
      }
      expect(measured.long.lines).toBeGreaterThan(1);
      expect(measured.long.contentCh).toBeGreaterThan(68);
      expect(measured.long.contentCh).toBeLessThan(76);
    },
    CHROME_MEASUREMENT_TIMEOUT_MS,
  );
});
