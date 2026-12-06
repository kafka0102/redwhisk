import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { loadAppStylesheets } from "../../test/browser-stylesheets";

const MEASUREMENT_TIMEOUT_MS = 20_000;

interface SingleWindowLayoutMeasurement {
  expanded: {
    sidebarWidth: number;
    collapseBtnLeft: number;
    projectTriggerTop: number;
    projectTriggerLeft: number;
    cardClientWidth: number;
    cardScrollWidth: number;
    innerSidebarWidth: number;
  };
  collapsed: {
    sidebarWidth: number;
    expandBtnLeft: number;
    expandBtnRight: number;
    workspacePillLeft: number;
  };
}

function chromeBinary(): string {
  const fromEnv = process.env.CHROME_PATH;
  if (fromEnv !== undefined && fromEnv !== "" && existsSync(fromEnv)) {
    return fromEnv;
  }
  const candidates = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (found === undefined) {
    throw new Error(
      "Chrome not found. Set CHROME_PATH to measure single-window layout.",
    );
  }
  return found;
}

function stylesheet(): string {
  const base = loadAppStylesheets(
    [
      "src/shared/styles/tokens.css",
      "src/shared/styles/workbench-shell.css",
      "src/shared/styles/code-workspace.css",
    ],
    { includeAppCss: true },
  );
  const singleWindowCss = readFileSync(
    resolve(process.cwd(), "src/app/single-window/single-window-workbench.css"),
    "utf8",
  );
  return `${base}\n${singleWindowCss}`;
}

function measureSingleWindowLayout(): SingleWindowLayoutMeasurement {
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>${stylesheet()}</style>
</head>
<body>
<div id="root">
  <div id="wb" class="sw-workbench">
    <div id="sb-container" class="sw-sidebar-container">
      <aside id="sb" class="sw-sidebar">
        <div class="sw-sidebar-chrome">
          <button id="collapse-btn" type="button" class="sw-icon-btn">C</button>
        </div>
        <div class="sw-sidebar-head">
          <button id="proj-trigger" type="button" class="sw-project-trigger">
            <span class="sw-project-trigger__label">All</span>
          </button>
          <button type="button" class="sw-icon-btn">+</button>
        </div>
        <div class="sw-session-list">
          <button id="session-card" type="button" class="sw-session-item">
            <span class="sw-session-row-top">
              <span class="sw-session-title">超长会话标题测试验证窄侧栏下的单行省略与防溢出效果</span>
              <span class="sw-session-time">4 分钟前</span>
            </span>
            <span class="sw-session-row-output">
              <span class="sw-session-status-dot sw-session-status-dot--running"></span>
              <span class="sw-session-latest-output">Running pnpm test -- --run single-window-sidebar.test.tsx with very long arguments</span>
            </span>
            <span class="sw-session-meta">
              <span class="sw-session-agent-logo"></span>
              <span class="sw-proj-chip"><span class="sw-proj-chip__name">very-long-enterprise-repository-name</span></span>
            </span>
          </button>
        </div>
      </aside>
    </div>
    <main class="sw-main">
      <div id="expand-anchor" class="sw-collapsed-expand-anchor" style="display:none">
        <button id="expand-btn" type="button" class="sw-icon-btn">E</button>
      </div>
      <div class="sw-main-content">
        <section class="sw-workspace-shell">
          <header class="sw-workspace-bar">
            <button id="ws-pill" type="button" class="sw-workspace-project-select">redwhisk</button>
          </header>
          <div class="sw-workspace-body">
            <section class="code-workspace">
              <aside id="inner-sb" class="code-workspace__sidebar">inner</aside>
              <div class="code-workspace__splitter"></div>
              <main class="code-workspace__main">main</main>
            </section>
          </div>
        </section>
      </div>
    </main>
  </div>
</div>
<pre id="out" style="display:none"></pre>
<script>
const wb = document.getElementById("wb");
const sbContainer = document.getElementById("sb-container");
const sb = document.getElementById("sb");
const collapseBtn = document.getElementById("collapse-btn");
const projTrigger = document.getElementById("proj-trigger");
const card = document.getElementById("session-card");
const innerSb = document.getElementById("inner-sb");
const expandAnchor = document.getElementById("expand-anchor");
const expandBtn = document.getElementById("expand-btn");
const wsPill = document.getElementById("ws-pill");

const expanded = {
  sidebarWidth: Math.round(sb.getBoundingClientRect().width),
  collapseBtnLeft: Math.round(collapseBtn.getBoundingClientRect().left),
  projectTriggerTop: Math.round(projTrigger.getBoundingClientRect().top),
  projectTriggerLeft: Math.round(projTrigger.getBoundingClientRect().left),
  cardClientWidth: card.clientWidth,
  cardScrollWidth: card.scrollWidth,
  innerSidebarWidth: Math.round(innerSb.getBoundingClientRect().width),
};

wb.classList.add("sw-workbench--sidebar-collapsed");
sbContainer.classList.add("sw-sidebar-container--collapsed");
sbContainer.setAttribute("hidden", "");
expandAnchor.style.display = "flex";

const collapsed = {
  sidebarWidth: Math.round(sb.getBoundingClientRect().width),
  expandBtnLeft: Math.round(expandBtn.getBoundingClientRect().left),
  expandBtnRight: Math.round(expandBtn.getBoundingClientRect().right),
  workspacePillLeft: Math.round(wsPill.getBoundingClientRect().left),
};

document.getElementById("out").textContent = JSON.stringify({ expanded, collapsed });
</script>
</body>
</html>`;

  const directory = mkdtempSync(join(tmpdir(), "redwhisk-sw-layout-"));
  const filePath = join(directory, "layout.html");
  try {
    writeFileSync(filePath, html);
    const result = spawnSync(
      chromeBinary(),
      [
        "--headless",
        "--disable-gpu",
        "--window-size=1200,780",
        "--virtual-time-budget=3000",
        "--dump-dom",
        filePath,
      ],
      {
        encoding: "utf8",
        timeout: MEASUREMENT_TIMEOUT_MS,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    if (result.error) {
      throw new Error(result.error.message);
    }
    if (result.status !== 0) {
      throw new Error(`Chrome exited ${result.status}: ${result.stderr ?? ""}`);
    }
    const match = (result.stdout ?? "").match(
      /<pre id="out"[^>]*>([\s\S]*?)<\/pre>/,
    );
    if (match?.[1] === undefined || match[1] === "") {
      throw new Error(
        `Chrome did not return single-window measurements\n${result.stderr ?? ""}`,
      );
    }
    return JSON.parse(match[1]) as SingleWindowLayoutMeasurement;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("single-window browser layout geometry", () => {
  it(
    "keeps 230px sidebars, traffic-light safe areas, and card truncation overflow-free",
    () => {
      const measured = measureSingleWindowLayout();

      expect(measured.expanded.sidebarWidth).toBe(230);
      expect(measured.expanded.innerSidebarWidth).toBe(230);
      expect(measured.expanded.collapseBtnLeft).toBeGreaterThanOrEqual(78);
      expect(measured.expanded.projectTriggerTop).toBeGreaterThanOrEqual(36);
      expect(measured.expanded.cardScrollWidth).toBeLessThanOrEqual(
        measured.expanded.cardClientWidth,
      );

      expect(measured.collapsed.sidebarWidth).toBe(0);
      expect(measured.collapsed.expandBtnLeft).toBeGreaterThanOrEqual(78);
      expect(measured.collapsed.workspacePillLeft).toBeGreaterThanOrEqual(
        measured.collapsed.expandBtnRight,
      );
      expect(measured.collapsed.workspacePillLeft).toBeGreaterThanOrEqual(112);
    },
    MEASUREMENT_TIMEOUT_MS,
  );
});
