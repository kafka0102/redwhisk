import { describe, expect, it } from "vitest";

import { loadAppStylesheets } from "../../test/browser-stylesheets";
import {
  CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  runChromeMeasurement,
} from "../../test/chrome-measurement";

interface RunButtonThemeMeasurement {
  surfaceMuted: string;
  accent: string;
  accentMuted: string;
  border: string;
  borderStrong: string;
  text: string;
  cardRun: {
    backgroundColor: string;
    borderTopColor: string;
    color: string;
  };
  cardRunHover: {
    backgroundColor: string;
    borderTopColor: string;
    color: string;
  };
  listRun: {
    backgroundColor: string;
    borderTopColor: string;
    color: string;
  };
  listRunHover: {
    backgroundColor: string;
    borderTopColor: string;
    color: string;
  };
}

interface SidebarThemeMeasurement {
  accentMuted: string;
  settingsMenuLeft: number;
  settingsMenuWidth: number;
  settingsMenuBottom: number;
  settingsSplitterBottom: number;
  settingsSurfaceBottom: number;
  settingsItemLeft: number;
  settingsItemRight: number;
  settingsItemWidth: number;
  settingsItemBorderRadius: string;
  settingsItemBoxShadow: string;
  settingsItemBg: string;
  studioMenuLeft: number;
  studioMenuWidth: number;
  studioMenuBottom: number;
  studioSplitterBottom: number;
  studioSurfaceBottom: number;
  studioItemLeft: number;
  studioItemRight: number;
  studioItemWidth: number;
  studioItemBorderRadius: string;
  studioItemBoxShadow: string;
  studioItemBg: string;
}

interface CreateButtonSizeMeasurement {
  height: number;
  borderRadius: string;
  fontSize: string;
}

interface UiPolish523Measurement {
  run: RunButtonThemeMeasurement;
  sidebar: SidebarThemeMeasurement;
  createButton: CreateButtonSizeMeasurement;
}

function buildStylesheet(): string {
  const css = loadAppStylesheets(
    [
      "src/shared/styles/tokens.css",
      "src/shared/styles/workbench-shell.css",
      "src/shared/styles/settings.css",
      "src/shared/styles/studio.css",
      "src/shared/styles/issues-board.css",
    ],
    { includeAppCss: true },
  );
  return css
    .replace(
      /\.issue-card__foot \.issue-card__run:hover/g,
      ".issue-card__foot .issue-card__run[data-measure-hover]",
    )
    .replace(
      /\.issue-list-row__run:hover/g,
      ".issue-list-row__run[data-measure-hover]",
    );
}

function measureUiPolish523(theme: "light" | "dark"): UiPolish523Measurement {
  const html = `<!doctype html>
<html${theme === "dark" ? ' data-theme="dark"' : ""}>
<head>
<meta charset="utf-8" />
<style>
${buildStylesheet()}
html, body { width: 1200px; height: 760px; margin: 0; }
.host-shell {
  width: 900px;
  height: 520px;
  display: grid;
  grid-template-rows: minmax(0, 1fr);
}
.short-body {
  height: 40px;
}
</style>
</head>
<body>
<div id="board-probe">
  <div class="issue-card__foot">
    <button id="card-run" class="issue-card__run" type="button">启动</button>
    <button id="card-run-hover" class="issue-card__run" data-measure-hover type="button">启动</button>
  </div>
  <div class="issue-list-row">
    <button id="list-run" class="issue-list-row__run" type="button">启动</button>
    <button id="list-run-hover" class="issue-list-row__run" data-measure-hover type="button">启动</button>
  </div>
  <button id="create-btn" class="issue-board-mode__create" type="button">新建 Issue</button>
</div>

<div id="settings-host" class="host-shell">
  <main id="settings-surface" class="activity-surface activity-surface--settings">
    <div class="settings-layout">
      <nav id="settings-menu" class="settings-menu" aria-label="设置">
        <button id="settings-item" class="settings-menu__item" type="button" aria-pressed="true">
          <span>通用设置</span>
        </button>
      </nav>
      <div id="settings-splitter" class="settings-splitter" role="separator"></div>
      <div class="settings-content-pane">
        <div class="settings-content">
          <div class="short-body">短内容</div>
        </div>
      </div>
    </div>
  </main>
</div>

<div id="studio-host" class="host-shell">
  <main id="studio-surface" class="activity-surface activity-surface--studio">
    <div class="studio-layout">
      <nav id="studio-menu" class="studio-menu" aria-label="工作室">
        <button id="studio-item" class="studio-menu__item" type="button" aria-pressed="true">
          <span>智能体</span>
        </button>
      </nav>
      <div id="studio-splitter" class="studio-splitter" role="separator"></div>
      <div class="studio-content-pane">
        <div class="studio-content">
          <div class="short-body">短内容</div>
        </div>
      </div>
    </div>
  </main>
</div>

<pre id="out"></pre>
<script>
const probe = document.createElement("span");
document.body.append(probe);
const tokenColor = (name) => {
  probe.style.color = "var(" + name + ")";
  return getComputedStyle(probe).color;
};
const btnStyle = (id) => {
  const s = getComputedStyle(document.getElementById(id));
  return {
    backgroundColor: s.backgroundColor,
    borderTopColor: s.borderTopColor,
    color: s.color,
  };
};
const measureRun = () => ({
  surfaceMuted: tokenColor("--color-surface-muted"),
  accent: tokenColor("--color-accent"),
  accentMuted: tokenColor("--color-accent-muted"),
  border: tokenColor("--color-border"),
  borderStrong: tokenColor("--color-border-strong"),
  text: tokenColor("--color-text"),
  cardRun: btnStyle("card-run"),
  cardRunHover: btnStyle("card-run-hover"),
  listRun: btnStyle("list-run"),
  listRunHover: btnStyle("list-run-hover"),
});
const round = (v) => Math.round(v * 10) / 10;
const measureSidebar = () => {
  const settingsSurface = document.getElementById("settings-surface").getBoundingClientRect();
  const settingsMenu = document.getElementById("settings-menu").getBoundingClientRect();
  const settingsSplitter = document.getElementById("settings-splitter").getBoundingClientRect();
  const settingsItemEl = document.getElementById("settings-item");
  const settingsItemRect = settingsItemEl.getBoundingClientRect();
  const settingsItemStyle = getComputedStyle(settingsItemEl);

  const studioSurface = document.getElementById("studio-surface").getBoundingClientRect();
  const studioMenu = document.getElementById("studio-menu").getBoundingClientRect();
  const studioSplitter = document.getElementById("studio-splitter").getBoundingClientRect();
  const studioItemEl = document.getElementById("studio-item");
  const studioItemRect = studioItemEl.getBoundingClientRect();
  const studioItemStyle = getComputedStyle(studioItemEl);

  return {
    accentMuted: tokenColor("--color-accent-muted"),
    settingsMenuLeft: round(settingsMenu.left),
    settingsMenuWidth: round(settingsMenu.width),
    settingsMenuBottom: round(settingsMenu.bottom),
    settingsSplitterBottom: round(settingsSplitter.bottom),
    settingsSurfaceBottom: round(settingsSurface.bottom),
    settingsItemLeft: round(settingsItemRect.left),
    settingsItemRight: round(settingsItemRect.right),
    settingsItemWidth: round(settingsItemRect.width),
    settingsItemBorderRadius: settingsItemStyle.borderRadius,
    settingsItemBoxShadow: settingsItemStyle.boxShadow,
    settingsItemBg: settingsItemStyle.backgroundColor,
    studioMenuLeft: round(studioMenu.left),
    studioMenuWidth: round(studioMenu.width),
    studioMenuBottom: round(studioMenu.bottom),
    studioSplitterBottom: round(studioSplitter.bottom),
    studioSurfaceBottom: round(studioSurface.bottom),
    studioItemLeft: round(studioItemRect.left),
    studioItemRight: round(studioItemRect.right),
    studioItemWidth: round(studioItemRect.width),
    studioItemBorderRadius: studioItemStyle.borderRadius,
    studioItemBoxShadow: studioItemStyle.boxShadow,
    studioItemBg: studioItemStyle.backgroundColor,
  };
};

const createBtnStyle = getComputedStyle(document.getElementById("create-btn"));
const createBtnRect = document.getElementById("create-btn").getBoundingClientRect();

const run = measureRun();
const sidebar = measureSidebar();

document.getElementById("out").textContent = JSON.stringify({
  run,
  sidebar,
  createButton: {
    height: round(createBtnRect.height),
    borderRadius: createBtnStyle.borderRadius,
    fontSize: createBtnStyle.fontSize,
  },
});
</script>
</body>
</html>`;

  return runChromeMeasurement<UiPolish523Measurement>({
    html,
    tempPrefix: "redwhisk-ui-polish-523-",
    fileName: `ui-polish-523-${theme}.html`,
    windowSize: "1200,760",
    label: `ui polish 523 (${theme})`,
  });
}

describe("Issue #523 UI 细节调整真实浏览器实测（浅色 & 深色）", () => {
  it(
    "卡片与列表行启动按钮在浅色/深色下使用柔和灰底描边而非主题色",
    () => {
      const light = measureUiPolish523("light");
      const dark = measureUiPolish523("dark");
      for (const theme of [light.run, dark.run]) {
        expect(theme.cardRun.backgroundColor).toBe(theme.surfaceMuted);
        expect(theme.cardRun.backgroundColor).not.toBe(theme.accent);
        expect(theme.cardRun.borderTopColor).toBe(theme.border);
        expect(theme.cardRun.color).toBe(theme.text);

        expect(theme.cardRunHover.backgroundColor).toBe(theme.accentMuted);
        expect(theme.cardRunHover.borderTopColor).toBe(theme.borderStrong);

        expect(theme.listRun.backgroundColor).toBe(theme.surfaceMuted);
        expect(theme.listRun.borderTopColor).toBe(theme.border);
        expect(theme.listRun.color).toBe(theme.text);

        expect(theme.listRunHover.backgroundColor).toBe(theme.accentMuted);
        expect(theme.listRunHover.borderTopColor).toBe(theme.borderStrong);
      }
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "设置页与工作室左侧菜单宽度一致（230px）、选中背景铺满全宽且分割线直达底部",
    () => {
      const light = measureUiPolish523("light");
      const dark = measureUiPolish523("dark");
      for (const sb of [light.sidebar, dark.sidebar]) {
        expect(sb.studioMenuLeft).toBe(sb.settingsMenuLeft);
        expect(sb.studioMenuWidth).toBe(230);
        expect(sb.settingsMenuWidth).toBe(230);

        // 右侧内容仅 40px 时，菜单和分割线仍延展至容器底部（520px）
        expect(
          Math.abs(sb.studioMenuBottom - sb.studioSurfaceBottom),
        ).toBeLessThanOrEqual(1);
        expect(
          Math.abs(sb.studioSplitterBottom - sb.studioSurfaceBottom),
        ).toBeLessThanOrEqual(1);
        expect(
          Math.abs(sb.settingsMenuBottom - sb.settingsSurfaceBottom),
        ).toBeLessThanOrEqual(1);
        expect(
          Math.abs(sb.settingsSplitterBottom - sb.settingsSurfaceBottom),
        ).toBeLessThanOrEqual(1);

        // 选中项宽度严格等于菜单净宽（230 - 1px border-right = 229px），左右 0 留白、无圆角
        expect(sb.settingsItemLeft).toBe(sb.settingsMenuLeft);
        expect(sb.settingsItemWidth).toBe(229);
        expect(sb.settingsItemBorderRadius).toBe("0px");
        expect(sb.settingsItemBg).toBe(sb.accentMuted);
        expect(sb.settingsItemBoxShadow).not.toBe("none");

        expect(sb.studioItemLeft).toBe(sb.studioMenuLeft);
        expect(sb.studioItemWidth).toBe(229);
        expect(sb.studioItemBorderRadius).toBe("0px");
        expect(sb.studioItemBg).toBe(sb.accentMuted);
        expect(sb.studioItemBoxShadow).not.toBe("none");
      }
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );

  it(
    "新建 Issue 按钮高度与圆角符合设计规范（28px / 3px）",
    () => {
      const m = measureUiPolish523("light");
      expect(m.createButton.height).toBe(28);
      expect(m.createButton.borderRadius).toBe("3px");
    },
    CHROME_MEASUREMENT_TEST_TIMEOUT_MS,
  );
});
