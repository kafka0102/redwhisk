import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { loadAppStylesheets } from "../../test/browser-stylesheets";
import {
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  runChromeMeasurement,
} from "../../test/chrome-measurement";

interface GuideScenarioMeasurement {
  guideTop: number;
  guideBottom: number;
  cardTop: number;
  cardBottom: number;
  titleTop: number;
  titleBottom: number;
  titleHeight: number;
  listTop: number;
  listBottom: number;
  listClientHeight: number;
  listScrollHeight: number;
  itemHeights: number[];
  itemTops: number[];
  itemBottoms: number[];
  addButtonTop: number;
  addButtonBottom: number;
  addButtonHeight: number;
}

interface ProjectGuideHeightMeasurement {
  tenProjectsDefault: GuideScenarioMeasurement;
  twelveProjectsDefault: GuideScenarioMeasurement;
  twelveProjectsMinWindow: GuideScenarioMeasurement;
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

function renderProjectItems(count: number): string {
  const names = [
    "narrow-gate",
    "itsm-risk",
    "seida",
    "eos-ontology-work",
    "eos-index",
    "rumengling",
    "redwhisk",
    "中文项目名称验证",
    "acme-platform",
    "apollo-gateway",
    "nova-scheduler",
    "atlas-console",
  ];
  return Array.from({ length: count }, (_, index) => {
    const name = names[index] ?? `project-${index + 1}`;
    return `<button type="button" class="sw-anchor-guide__item">
      <span aria-hidden="true" class="sw-project-dot" style="background-color:#2563eb"></span>
      <span class="sw-anchor-guide__item-text">
        <span class="sw-anchor-guide__item-name">${name}</span>
        <span class="sw-anchor-guide__item-path">/Users/developer/workspace/org/${name}</span>
      </span>
    </button>`;
  }).join("\n");
}

function renderGuideHost(
  id: string,
  width: number,
  height: number,
  itemCount: number,
): string {
  return `<div id="${id}" style="width:${width}px;height:${height}px;display:flex;overflow:hidden">
    <section class="sw-anchor-guide" aria-label="选择项目以查看代码">
      <div class="sw-anchor-guide__card">
        <h2 class="sw-anchor-guide__title">选择项目以查看代码</h2>
        <div class="sw-anchor-guide__list">
          ${renderProjectItems(itemCount)}
        </div>
        <div>
          <button type="button" class="sw-test-add-btn">+ 添加项目...</button>
        </div>
      </div>
    </section>
  </div>`;
}

function measureProjectGuideHeights(): ProjectGuideHeightMeasurement {
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${buildStylesheet()}
body { margin: 0; overflow: auto; }
.sw-test-add-btn {
  height: 28px;
  display: inline-flex;
  align-items: center;
  padding: 0 10px;
  font-size: 0.8rem;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-surface);
  color: var(--color-text);
}
</style>
</head>
<body>
${renderGuideHost("host-10-default", 1200, 740, 10)}
${renderGuideHost("host-12-default", 1200, 740, 12)}
${renderGuideHost("host-12-min", 840, 520, 12)}
<pre id="out" style="display:none"></pre>
<script>
function measureHost(hostId) {
  const host = document.getElementById(hostId);
  const guide = host.querySelector(".sw-anchor-guide");
  const card = host.querySelector(".sw-anchor-guide__card");
  const title = host.querySelector(".sw-anchor-guide__title");
  const list = host.querySelector(".sw-anchor-guide__list");
  const items = Array.from(host.querySelectorAll(".sw-anchor-guide__item"));
  const addButton = host.querySelector(".sw-test-add-btn");

  const guideRect = guide.getBoundingClientRect();
  const cardRect = card.getBoundingClientRect();
  const titleRect = title.getBoundingClientRect();
  const listRect = list.getBoundingClientRect();
  const addRect = addButton.getBoundingClientRect();
  const itemRects = items.map((el) => el.getBoundingClientRect());

  return {
    guideTop: guideRect.top,
    guideBottom: guideRect.bottom,
    cardTop: cardRect.top,
    cardBottom: cardRect.bottom,
    titleTop: titleRect.top,
    titleBottom: titleRect.bottom,
    titleHeight: Math.round(titleRect.height),
    listTop: listRect.top,
    listBottom: listRect.bottom,
    listClientHeight: list.clientHeight,
    listScrollHeight: list.scrollHeight,
    itemHeights: itemRects.map((rect) => Math.round(rect.height)),
    itemTops: itemRects.map((rect) => rect.top),
    itemBottoms: itemRects.map((rect) => rect.bottom),
    addButtonTop: addRect.top,
    addButtonBottom: addRect.bottom,
    addButtonHeight: Math.round(addRect.height),
  };
}

document.getElementById("out").textContent = JSON.stringify({
  tenProjectsDefault: measureHost("host-10-default"),
  twelveProjectsDefault: measureHost("host-12-default"),
  twelveProjectsMinWindow: measureHost("host-12-min"),
});
</script>
</body>
</html>`;

  return runChromeMeasurement<ProjectGuideHeightMeasurement>({
    html,
    tempPrefix: "redwhisk-sw-guide-height-",
    fileName: "guide-height.html",
    windowSize: "1200,780",
    label: "project-guide-height",
  });
}

describe("SingleWindowProjectGuide 10-project list height layout", () => {
  it(
    "displays 10 items without scroll at default window height, scrolls past 10 items, and prevents card overflow at minimum window height",
    () => {
      const measured = measureProjectGuideHeights();

      // 1) 默认窗口内容高度（740px）+ 10 个项目：完整展示 10 项且无需滚动
      const ten = measured.tenProjectsDefault;
      expect(ten.listClientHeight).toBe(434);
      expect(ten.listScrollHeight).toBeLessThanOrEqual(ten.listClientHeight);
      expect(ten.itemHeights).toHaveLength(10);
      for (const h of ten.itemHeights) {
        expect(h).toBe(38);
      }
      expect(ten.itemTops[0]).toBeGreaterThanOrEqual(ten.listTop - 0.5);
      expect(ten.itemBottoms[9]).toBeLessThanOrEqual(ten.listBottom + 0.5);
      expect(ten.cardTop).toBeGreaterThanOrEqual(ten.guideTop);
      expect(ten.cardBottom).toBeLessThanOrEqual(ten.guideBottom);

      // 2) 默认窗口内容高度（740px）+ 12 个项目：恰好展示前 10 项，第 11 项起始于列表视口之下
      const twelve = measured.twelveProjectsDefault;
      expect(twelve.listClientHeight).toBe(434);
      expect(twelve.listScrollHeight).toBeGreaterThan(twelve.listClientHeight);
      expect(twelve.itemTops[0]).toBeGreaterThanOrEqual(twelve.listTop - 0.5);
      expect(twelve.itemBottoms[9]).toBeLessThanOrEqual(
        twelve.listBottom + 0.5,
      );
      expect(twelve.itemTops[10]).toBeGreaterThanOrEqual(
        twelve.listBottom - 0.5,
      );

      // 3) 最小窗口内容高度（520px）+ 12 个项目：卡片自适应收窄列表，标题与添加项目按钮不溢出、列表项不被压扁
      const minWin = measured.twelveProjectsMinWindow;
      expect(minWin.cardTop).toBeGreaterThanOrEqual(minWin.guideTop);
      expect(minWin.cardBottom).toBeLessThanOrEqual(minWin.guideBottom);
      expect(minWin.titleTop).toBeGreaterThanOrEqual(minWin.cardTop);
      expect(minWin.titleBottom).toBeLessThanOrEqual(minWin.cardBottom);
      expect(minWin.titleHeight).toBeGreaterThan(0);
      expect(minWin.addButtonTop).toBeGreaterThanOrEqual(minWin.cardTop);
      expect(minWin.addButtonBottom).toBeLessThanOrEqual(minWin.cardBottom);
      expect(minWin.addButtonHeight).toBe(28);
      expect(minWin.listClientHeight).toBeLessThan(434);
      expect(minWin.listScrollHeight).toBeGreaterThan(minWin.listClientHeight);
      for (const h of minWin.itemHeights) {
        expect(h).toBe(38);
      }
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
