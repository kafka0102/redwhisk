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

const MEASUREMENT_TIMEOUT_MS = 20_000;

interface ScrollLockMeasurement {
  barTop: number;
  documentScrollTop: number;
  shellScrollTop: number;
  streamScrollTop: number;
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
      "Chrome not found. Set CHROME_PATH to measure document scroll.",
    );
  }
  return found;
}

function stylesheet(): string {
  return [
    "src/app/app.css",
    "src/shared/styles/tokens.css",
    "src/shared/styles/workbench-shell.css",
    "src/shared/styles/agents-sidebar.css",
    "src/shared/styles/session-shell.css",
    "src/shared/styles/session-tabs.css",
    "src/shared/styles/message-stream.css",
    "src/shared/styles/global-responsive.css",
  ]
    .map((file) => readFileSync(resolve(process.cwd(), file), "utf8"))
    .join("\n")
    .replace(/@import[^;]+;/g, "")
    .replace(/@source[^;]+;/g, "");
}

function measureScrollLock(): ScrollLockMeasurement {
  const paragraphs = Array.from(
    { length: 80 },
    (_, index) => `<p>第${index}段 框选复制时向下拖动。</p>`,
  ).join("");
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>${stylesheet()}</style>
</head>
<body>
<div id="root">
  <div class="app-shell">
    <header class="workbench__header" id="project-bar">分析 book</header>
    <div class="workbench__content">
      <main class="activity-surface activity-surface--agents">
        <aside class="agents-sidebar">
          <div class="agents-sidebar__header"><h2>会话</h2></div>
          <div class="agents-sidebar__body"><div class="agents-session-list"></div></div>
        </aside>
        <section class="agents-workspace">
          <div class="agents-terminal-pane">
            <div class="agents-session-toolbar"><h3>session</h3></div>
            <div class="agents-session-main-stack">
              <div class="agents-terminal-host session-workspace-host">
                <div class="session-workspace-tabs">
                  <div class="session-workspace-tabs__list"></div>
                  <div class="session-workspace-tabs__content">
                    <div class="session-workspace-tabs__pane">
                      <div class="agents-session-view">
                        <div class="agents-message-stream">
                          <div class="agents-message-stream__scroll" id="stream">${paragraphs}</div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  </div>
  <div id="escaped" style="height:900px">escaped</div>
</div>
<pre id="out" style="display:none"></pre>
<script>
const html = document.documentElement;
const shell = document.querySelector(".app-shell");
const stream = document.getElementById("stream");
html.scrollTop = 480;
shell.scrollTop = 480;
stream.scrollTop = 480;
document.getElementById("out").textContent = JSON.stringify({
  barTop: document.getElementById("project-bar").getBoundingClientRect().top,
  documentScrollTop: html.scrollTop,
  shellScrollTop: shell.scrollTop,
  streamScrollTop: stream.scrollTop,
});
</script>
</body>
</html>`;

  const directory = mkdtempSync(join(tmpdir(), "redwhisk-scroll-lock-"));
  const filePath = join(directory, "scroll.html");
  try {
    writeFileSync(filePath, html);
    const result = spawnSync(
      chromeBinary(),
      [
        "--headless",
        "--disable-gpu",
        "--window-size=1200,800",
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
        `Chrome did not return scroll lock measurements\n${result.stderr ?? ""}`,
      );
    }
    return JSON.parse(match[1]) as ScrollLockMeasurement;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("document scroll lock", () => {
  it(
    "keeps the project bar in view when overflow tries to scroll the window",
    () => {
      const measured = measureScrollLock();

      expect(measured.documentScrollTop).toBe(0);
      expect(measured.shellScrollTop).toBe(0);
      expect(measured.barTop).toBe(0);
      expect(measured.streamScrollTop).toBeGreaterThan(0);
    },
    MEASUREMENT_TIMEOUT_MS,
  );
});
