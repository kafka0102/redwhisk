import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import { loadAppStylesheets } from "../../../test/browser-stylesheets";
import {
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  runChromeMeasurement,
} from "../../../test/chrome-measurement";
import type { RankedAgentSkill } from "./composer-trigger";
import { ComposerTriggerMenu } from "./composer-trigger-menu";

interface TriggerMenuMeasurement {
  sessionLayout: {
    composerWidth: number;
    menuWidth: number;
    menuLeft: number;
    menuRight: number;
    composerLeft: number;
    composerRight: number;
    menuBottom: number;
    textareaTop: number;
    menuTop: number;
    menuScrollWidth: number;
    menuClientWidth: number;
    longDescScrollWidth: number;
    longDescClientWidth: number;
    longDescHeight: number;
    longDescWhiteSpace: string;
    longDescTextOverflow: string;
    longDescOverflowX: string;
    refreshVisible: boolean;
    refreshLeft: number;
    refreshRight: number;
    titleRight: number;
    headerRight: number;
    refreshDisplay: string;
  };
  draftEmptyLayout: {
    centerTop: number;
    menuTop: number;
    menuBottom: number;
    composerTop: number;
    menuWidth: number;
    composerWidth: number;
    refreshVisible: boolean;
    refreshRight: number;
    headerRight: number;
    emptyVisible: boolean;
  };
}

function makeSkill(
  name: string,
  description: string,
  overridesGlobal = false,
): RankedAgentSkill {
  return {
    name,
    path: `/repo/.agents/skills/${name}/SKILL.md`,
    agentType: "codex",
    scope: "project",
    projectId: 1,
    sourceRoot: "/repo/.agents/skills",
    description,
    userInvocable: true,
    disableModelInvocation: false,
    overridesGlobal,
    score: 0,
  };
}

function measureTriggerMenus(): TriggerMenuMeasurement {
  const appCss = loadAppStylesheets(
    [
      "src/shared/styles/tokens.css",
      "src/shared/styles/message-stream.css",
      "src/shared/styles/composer.css",
    ],
    { includeAppCss: true },
  );
  const draftCss = readFileSync(
    resolve(
      process.cwd(),
      "src/features/agents/single-window/single-window-draft.css",
    ),
    "utf8",
  );

  const longDesc =
    "Detailed workflow instructions covering architecture discovery, red-green-refactor cycle, and verification gates without expanding menu width horizontally.";

  const populatedMenuHtml = renderToStaticMarkup(
    <I18nProvider initialLocale="zh">
      <ComposerTriggerMenu
        open
        kind="skill"
        skills={[
          makeSkill("tdd", longDesc, true),
          makeSkill("short", "Short description"),
        ]}
        commands={[]}
        totalSkillsCount={2}
        highlightedIndex={0}
        onHighlightIndex={() => {}}
        onSelectSkill={() => {}}
        onSelectCommand={() => {}}
        onRefreshSkills={() => {}}
      />
    </I18nProvider>,
  );

  const emptyDraftMenuHtml = renderToStaticMarkup(
    <I18nProvider initialLocale="zh">
      <ComposerTriggerMenu
        open
        kind="skill"
        skills={[]}
        commands={[]}
        totalSkillsCount={0}
        highlightedIndex={0}
        onHighlightIndex={() => {}}
        onSelectSkill={() => {}}
        onSelectCommand={() => {}}
        onRefreshSkills={() => {}}
      />
    </I18nProvider>,
  );

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${appCss}
${draftCss}
body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, sans-serif; }
.host-session { width: 420px; height: 520px; margin: 16px; border: 1px solid #ccc; }
.host-draft { width: 420px; height: 520px; margin: 16px; border: 1px solid #ccc; }
</style>
</head>
<body>
<div class="host-session">
  <div class="agents-session-view">
    <div class="agents-message-stream"><div class="agents-message-stream__scroll"></div></div>
    <div class="agents-session-view__permissions"></div>
    <form class="agents-composer" id="session-composer">${populatedMenuHtml}<textarea class="agents-composer__textarea" rows="3"></textarea></form>
  </div>
</div>
<div class="host-draft">
  <section class="single-window-draft">
    <header class="single-window-draft__topbar"></header>
    <div class="single-window-draft__center" id="draft-center">
      <div class="single-window-draft__empty"></div>
      <form class="agents-composer" id="draft-composer">${emptyDraftMenuHtml}<textarea class="agents-composer__textarea" rows="3"></textarea></form>
    </div>
  </section>
</div>
<pre id="out"></pre>
<script>
const sessionComposer = document.getElementById("session-composer");
const sessionMenu = sessionComposer.querySelector(".agents-composer__trigger-menu");
const sessionTextarea = sessionComposer.querySelector(".agents-composer__textarea");
const sessionHeader = sessionMenu.querySelector(".agents-composer__trigger-header");
const sessionTitle = sessionMenu.querySelector(".agents-composer__trigger-title");
const sessionRefresh = sessionMenu.querySelector(".agents-composer__trigger-refresh");
const longDescEl = sessionMenu.querySelector(".agents-composer__trigger-item-desc");

const composerRect = sessionComposer.getBoundingClientRect();
const menuRect = sessionMenu.getBoundingClientRect();
const textareaRect = sessionTextarea.getBoundingClientRect();
const headerRect = sessionHeader.getBoundingClientRect();
const titleRect = sessionTitle.getBoundingClientRect();
const refreshRect = sessionRefresh.getBoundingClientRect();
const descRect = longDescEl.getBoundingClientRect();
const descStyle = getComputedStyle(longDescEl);
const refreshStyle = getComputedStyle(sessionRefresh);

const draftCenter = document.getElementById("draft-center");
const draftComposer = document.getElementById("draft-composer");
const draftMenu = draftComposer.querySelector(".agents-composer__trigger-menu");
const draftHeader = draftMenu.querySelector(".agents-composer__trigger-header");
const draftRefresh = draftMenu.querySelector(".agents-composer__trigger-refresh");
const draftEmpty = draftMenu.querySelector(".agents-composer__trigger-empty");

const centerRect = draftCenter.getBoundingClientRect();
const draftComposerRect = draftComposer.getBoundingClientRect();
const draftMenuRect = draftMenu.getBoundingClientRect();
const draftHeaderRect = draftHeader.getBoundingClientRect();
const draftRefreshRect = draftRefresh.getBoundingClientRect();
const draftEmptyRect = draftEmpty.getBoundingClientRect();

document.getElementById("out").textContent = JSON.stringify({
  sessionLayout: {
    composerWidth: composerRect.width,
    menuWidth: menuRect.width,
    menuLeft: menuRect.left,
    menuRight: menuRect.right,
    composerLeft: composerRect.left,
    composerRight: composerRect.right,
    menuBottom: menuRect.bottom,
    textareaTop: textareaRect.top,
    menuTop: menuRect.top,
    menuScrollWidth: sessionMenu.scrollWidth,
    menuClientWidth: sessionMenu.clientWidth,
    longDescScrollWidth: longDescEl.scrollWidth,
    longDescClientWidth: longDescEl.clientWidth,
    longDescHeight: descRect.height,
    longDescWhiteSpace: descStyle.whiteSpace,
    longDescTextOverflow: descStyle.textOverflow,
    longDescOverflowX: descStyle.overflowX,
    refreshVisible: refreshRect.width > 0 && refreshRect.height > 0,
    refreshLeft: refreshRect.left,
    refreshRight: refreshRect.right,
    titleRight: titleRect.right,
    headerRight: headerRect.right,
    refreshDisplay: refreshStyle.display,
  },
  draftEmptyLayout: {
    centerTop: centerRect.top,
    menuTop: draftMenuRect.top,
    menuBottom: draftMenuRect.bottom,
    composerTop: draftComposerRect.top,
    menuWidth: draftMenuRect.width,
    composerWidth: draftComposerRect.width,
    refreshVisible: draftRefreshRect.width > 0 && draftRefreshRect.height > 0,
    refreshRight: draftRefreshRect.right,
    headerRight: draftHeaderRect.right,
    emptyVisible: draftEmptyRect.width > 0 && draftEmptyRect.height > 0,
  },
});
</script>
</body>
</html>`;

  return runChromeMeasurement<TriggerMenuMeasurement>({
    html,
    tempPrefix: "redwhisk-trigger-menu-",
    fileName: "trigger-menu.html",
    windowSize: "1000,1200",
    label: "trigger-menu",
  });
}

interface SkillRowMeasurement {
  menuScrollWidth: number;
  menuClientWidth: number;
  nameScrollWidth: number;
  nameClientWidth: number;
  descScrollWidth: number;
  descClientWidth: number;
  badgeVisible: boolean;
}

const LONG_SKILL_DESCRIPTION =
  "Detailed workflow instructions covering architecture discovery, red-green-refactor cycle, and verification gates without expanding menu width horizontally.";

function measureSkillRowCases(
  cases: ReadonlyArray<{
    id: string;
    containerWidth: number;
    name: string;
    description: string;
    overridesGlobal: boolean;
  }>,
): Record<string, SkillRowMeasurement> {
  const appCss = loadAppStylesheets(
    [
      "src/shared/styles/tokens.css",
      "src/shared/styles/message-stream.css",
      "src/shared/styles/composer.css",
    ],
    { includeAppCss: true },
  );

  const hostsHtml = cases
    .map((item) => {
      const menuHtml = renderToStaticMarkup(
        <I18nProvider initialLocale="zh">
          <ComposerTriggerMenu
            open
            kind="skill"
            skills={[
              makeSkill(item.name, item.description, item.overridesGlobal),
            ]}
            commands={[]}
            totalSkillsCount={1}
            highlightedIndex={0}
            onHighlightIndex={() => {}}
            onSelectSkill={() => {}}
            onSelectCommand={() => {}}
            onRefreshSkills={() => {}}
          />
        </I18nProvider>,
      );
      return `<div class="host-case" id="${item.id}" style="width: ${item.containerWidth}px; height: 320px; margin: 16px; border: 1px solid #ccc;">
  <div class="agents-session-view">
    <div class="agents-message-stream"><div class="agents-message-stream__scroll"></div></div>
    <div class="agents-session-view__permissions"></div>
    <form class="agents-composer">${menuHtml}<textarea class="agents-composer__textarea" rows="3"></textarea></form>
  </div>
</div>`;
    })
    .join("\n");

  const caseIdsJson = JSON.stringify(cases.map((item) => item.id));
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${appCss}
body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, sans-serif; }
</style>
</head>
<body>
${hostsHtml}
<pre id="out"></pre>
<script>
const ids = ${caseIdsJson};
const result = {};
for (const id of ids) {
  const host = document.getElementById(id);
  const menu = host.querySelector(".agents-composer__trigger-menu");
  const nameEl = menu.querySelector(".agents-composer__trigger-item-name");
  const descEl = menu.querySelector(".agents-composer__trigger-item-desc");
  const badgeEl = menu.querySelector(".agents-composer__trigger-badge--override");
  const badgeRect = badgeEl ? badgeEl.getBoundingClientRect() : null;
  result[id] = {
    menuScrollWidth: menu.scrollWidth,
    menuClientWidth: menu.clientWidth,
    nameScrollWidth: nameEl.scrollWidth,
    nameClientWidth: nameEl.clientWidth,
    descScrollWidth: descEl.scrollWidth,
    descClientWidth: descEl.clientWidth,
    badgeVisible: badgeRect !== null && badgeRect.width > 0 && badgeRect.height > 0,
  };
}
document.getElementById("out").textContent = JSON.stringify(result);
</script>
</body>
</html>`;

  return runChromeMeasurement<Record<string, SkillRowMeasurement>>({
    html,
    tempPrefix: "redwhisk-trigger-menu-skill-name-",
    fileName: "trigger-menu-skill-name.html",
    windowSize: "1000,1400",
    label: "trigger-menu-skill-name",
  });
}

describe("ComposerTriggerMenu 真实浏览器布局测量", { retry: 1 }, () => {
  it(
    "悬浮菜单严格位于输入框上方且不超宽，超长描述单行省略，右侧刷新按钮对齐且空态可见",
    () => {
      const measured = measureTriggerMenus();

      // 1. 宽度严格不超过 .agents-composer 且左右边界对齐，无横向溢出
      expect(measured.sessionLayout.menuWidth).toBeLessThanOrEqual(
        measured.sessionLayout.composerWidth + 0.5,
      );
      expect(measured.sessionLayout.menuLeft).toBeGreaterThanOrEqual(
        measured.sessionLayout.composerLeft - 0.5,
      );
      expect(measured.sessionLayout.menuRight).toBeLessThanOrEqual(
        measured.sessionLayout.composerRight + 0.5,
      );
      expect(measured.sessionLayout.menuScrollWidth).toBeLessThanOrEqual(
        measured.sessionLayout.menuClientWidth,
      );

      // 2. 位于输入框正上方且上边缘未越出视口，不遮挡输入框
      expect(measured.sessionLayout.menuBottom).toBeLessThan(
        measured.sessionLayout.textareaTop,
      );
      expect(measured.sessionLayout.menuTop).toBeGreaterThanOrEqual(0);

      // 3. 超长描述单行省略截断且不撑宽
      expect(measured.sessionLayout.longDescScrollWidth).toBeGreaterThan(
        measured.sessionLayout.longDescClientWidth,
      );
      expect(measured.sessionLayout.longDescHeight).toBeLessThan(28);
      expect(measured.sessionLayout.longDescWhiteSpace).toBe("nowrap");
      expect(measured.sessionLayout.longDescTextOverflow).toBe("ellipsis");
      expect(measured.sessionLayout.longDescOverflowX).toBe("hidden");

      // 4. 刷新按钮位于标题栏最右侧且保持 flex 块化显示
      expect(measured.sessionLayout.refreshVisible).toBe(true);
      expect(measured.sessionLayout.refreshLeft).toBeGreaterThan(
        measured.sessionLayout.titleRight,
      );
      expect(
        measured.sessionLayout.headerRight -
          measured.sessionLayout.refreshRight,
      ).toBeLessThanOrEqual(14);
      expect(measured.sessionLayout.refreshDisplay).toBe("flex");

      // 5. Draft 容器空态下不被裁切且刷新按钮与空态文案均可见
      expect(measured.draftEmptyLayout.menuTop).toBeGreaterThanOrEqual(
        measured.draftEmptyLayout.centerTop,
      );
      expect(measured.draftEmptyLayout.menuBottom).toBeLessThan(
        measured.draftEmptyLayout.composerTop,
      );
      expect(measured.draftEmptyLayout.menuWidth).toBeLessThanOrEqual(
        measured.draftEmptyLayout.composerWidth + 0.5,
      );
      expect(measured.draftEmptyLayout.refreshVisible).toBe(true);
      expect(measured.draftEmptyLayout.emptyVisible).toBe(true);
      expect(
        measured.draftEmptyLayout.headerRight -
          measured.draftEmptyLayout.refreshRight,
      ).toBeLessThanOrEqual(14);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "B1: 420px 与 640px 容器下 Skill 名称完整显示，描述占剩余空间单行省略且菜单零横向溢出",
    () => {
      const measured = measureSkillRowCases([
        {
          id: "b1-420",
          containerWidth: 420,
          name: "ebook-chapter-split",
          description: LONG_SKILL_DESCRIPTION,
          overridesGlobal: true,
        },
        {
          id: "b1-640",
          containerWidth: 640,
          name: "ebook-chapter-split",
          description: LONG_SKILL_DESCRIPTION,
          overridesGlobal: true,
        },
      ]);

      for (const id of ["b1-420", "b1-640"] as const) {
        const row = measured[id];
        expect(row).toBeDefined();
        expect(row.badgeVisible).toBe(true);
        expect(row.nameScrollWidth).toBeLessThanOrEqual(row.nameClientWidth);
        expect(row.descClientWidth).toBeGreaterThan(0);
        expect(row.descScrollWidth).toBeGreaterThan(row.descClientWidth);
        expect(row.menuScrollWidth).toBeLessThanOrEqual(row.menuClientWidth);
      }
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "B2: 420px 容器下 64 字符超长 Skill 名称优雅省略且菜单零横向溢出",
    () => {
      const longSkillName =
        "ebook-chapter-split-and-cross-reference-normalizer-v2-extra-long";
      expect(longSkillName).toHaveLength(64);

      const measured = measureSkillRowCases([
        {
          id: "b2-420",
          containerWidth: 420,
          name: longSkillName,
          description: LONG_SKILL_DESCRIPTION,
          overridesGlobal: true,
        },
      ]);

      const row = measured["b2-420"];
      expect(row).toBeDefined();
      expect(row.badgeVisible).toBe(true);
      expect(row.menuScrollWidth).toBeLessThanOrEqual(row.menuClientWidth);
      expect(row.nameScrollWidth).toBeGreaterThan(row.nameClientWidth);
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
