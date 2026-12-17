import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const WORKBENCH_STYLESHEETS = [
  "third-party-overrides.css",
  "workbench-shell.css",
  "settings.css",
  "studio.css",
  "issues-board.css",
  "change-request-detail.css",
  "issue-detail.css",
  "agents-sidebar.css",
  "terminals.css",
  "session-shell.css",
  "session-tabs.css",
  "session-side-panel.css",
  "code-workspace.css",
  "design-system-json.css",
  "message-stream.css",
  "composer.css",
  "utilities.css",
  "global-responsive.css",
] as const;

interface LoadedSurfaceTestHarness {
  App: typeof import("./app").App;
  cleanup: typeof import("@testing-library/react").cleanup;
  getSessionMonitorModuleEvaluations: () => number;
  getWorkbenchModuleEvaluations: () => number;
  render: typeof import("@testing-library/react").render;
  screen: typeof import("@testing-library/react").screen;
}

async function loadSurfaceTestHarness(): Promise<LoadedSurfaceTestHarness> {
  vi.resetModules();

  let workbenchModuleEvaluations = 0;
  let sessionMonitorModuleEvaluations = 0;

  vi.doMock("./single-window/single-window-workbench-app", () => {
    workbenchModuleEvaluations += 1;
    return {
      SingleWindowWorkbenchApp: () => (
        <div data-testid="mock-single-window-workbench" />
      ),
    };
  });

  vi.doMock(
    "../features/agents/session-notifications/session-monitor-surface",
    () => {
      sessionMonitorModuleEvaluations += 1;
      return {
        SessionMonitorSurface: ({
          ownerWindowLabel,
        }: {
          ownerWindowLabel: string;
        }) => (
          <div
            data-owner-window-label={ownerWindowLabel}
            data-testid="mock-session-monitor-surface"
          />
        ),
      };
    },
  );

  const testingLibrary = await import("@testing-library/react");
  const appModule = await import("./app");

  return {
    App: appModule.App,
    cleanup: testingLibrary.cleanup,
    getSessionMonitorModuleEvaluations: () => sessionMonitorModuleEvaluations,
    getWorkbenchModuleEvaluations: () => workbenchModuleEvaluations,
    render: testingLibrary.render,
    screen: testingLibrary.screen,
  };
}

function extractHeadInlineScripts(html: string): string[] {
  const headMatch = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i);
  if (!headMatch) {
    return [];
  }
  const scripts: string[] = [];
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  for (const match of headMatch[1].matchAll(scriptRe)) {
    const attrs = match[1] ?? "";
    const body = match[2] ?? "";
    if (!/\bsrc\s*=/.test(attrs) && body.trim().length > 0) {
      scripts.push(body);
    }
  }
  return scripts;
}

function runHeadInlineScripts(): void {
  const html = readFileSync(resolve(process.cwd(), "index.html"), "utf8");
  const scripts = extractHeadInlineScripts(html);
  expect(scripts.length).toBeGreaterThan(0);

  if (typeof window.matchMedia !== "function") {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  }

  for (const script of scripts) {
    new Function(script)();
  }
}

describe("App 双窗口 Surface 懒加载与 CSS/首帧透明隔离", () => {
  let activeCleanup: (() => void) | null = null;

  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    document.documentElement.classList.remove("session-monitor-window");
    document.body.classList.remove("session-monitor-window");
  });

  afterEach(() => {
    activeCleanup?.();
    activeCleanup = null;
    vi.doUnmock("./single-window/single-window-workbench-app");
    vi.doUnmock(
      "../features/agents/session-notifications/session-monitor-surface",
    );
    window.history.replaceState(null, "", "/");
    document.documentElement.classList.remove("session-monitor-window");
    document.body.classList.remove("session-monitor-window");
  });

  it("默认 project surface (/) 仅懒加载 single-window-workbench-app 且不挂 session-monitor-window", async () => {
    window.history.replaceState(null, "", "/");
    const harness = await loadSurfaceTestHarness();
    activeCleanup = harness.cleanup;

    expect(harness.getWorkbenchModuleEvaluations()).toBe(0);
    expect(harness.getSessionMonitorModuleEvaluations()).toBe(0);

    harness.render(<harness.App />);

    expect(
      await harness.screen.findByTestId("mock-single-window-workbench"),
    ).toBeInTheDocument();
    expect(harness.getWorkbenchModuleEvaluations()).toBe(1);
    expect(harness.getSessionMonitorModuleEvaluations()).toBe(0);
    expect(document.documentElement).not.toHaveClass("session-monitor-window");
    expect(document.body).not.toHaveClass("session-monitor-window");
  });

  it("session-monitor surface (/?surface=session-monitor&ownerWindowLabel=main) 仅懒加载 session-monitor-surface，首帧同步挂透明类且卸载后清除", async () => {
    window.history.replaceState(
      null,
      "",
      "/?surface=session-monitor&ownerWindowLabel=main",
    );
    const harness = await loadSurfaceTestHarness();
    activeCleanup = harness.cleanup;

    expect(harness.getWorkbenchModuleEvaluations()).toBe(0);
    expect(harness.getSessionMonitorModuleEvaluations()).toBe(0);

    const view = harness.render(<harness.App />);

    expect(document.documentElement).toHaveClass("session-monitor-window");
    expect(document.body).toHaveClass("session-monitor-window");

    const surfaceEl = await harness.screen.findByTestId(
      "mock-session-monitor-surface",
    );
    expect(surfaceEl).toHaveAttribute("data-owner-window-label", "main");
    expect(harness.getSessionMonitorModuleEvaluations()).toBe(1);
    expect(harness.getWorkbenchModuleEvaluations()).toBe(0);

    view.unmount();

    expect(document.documentElement).not.toHaveClass("session-monitor-window");
    expect(document.body).not.toHaveClass("session-monitor-window");
  });

  it.each([
    "/?surface=session-monitor",
    "/?surface=session-monitor&ownerWindowLabel=%20",
    "/?ownerWindowLabel=main",
    "/?surface=project&ownerWindowLabel=main",
  ])(
    "非 session-monitor 或缺少有效 ownerWindowLabel (%s) 回落到 SingleWindowWorkbenchApp 且不加载 session-monitor-surface",
    async (url) => {
      window.history.replaceState(null, "", url);
      const harness = await loadSurfaceTestHarness();
      activeCleanup = harness.cleanup;

      harness.render(<harness.App />);

      expect(
        await harness.screen.findByTestId("mock-single-window-workbench"),
      ).toBeInTheDocument();
      expect(harness.getWorkbenchModuleEvaluations()).toBe(1);
      expect(harness.getSessionMonitorModuleEvaluations()).toBe(0);
      expect(document.documentElement).not.toHaveClass(
        "session-monitor-window",
      );
      expect(document.body).not.toHaveClass("session-monitor-window");
    },
  );

  it("index.html 启动内联脚本按 URL 同步为 :root 挂载或跳过 session-monitor-window", () => {
    window.history.replaceState(
      null,
      "",
      "/?surface=session-monitor&ownerWindowLabel=main",
    );
    runHeadInlineScripts();
    expect(document.documentElement).toHaveClass("session-monitor-window");

    for (const url of [
      "/",
      "/?surface=session-monitor",
      "/?surface=session-monitor&ownerWindowLabel=%20",
      "/?ownerWindowLabel=main",
      "/?surface=project&ownerWindowLabel=main",
    ]) {
      document.documentElement.classList.remove("session-monitor-window");
      window.history.replaceState(null, "", url);
      runHeadInlineScripts();
      expect(
        document.documentElement.classList.contains("session-monitor-window"),
        url,
      ).toBe(false);
    }
  });

  it("app.css 仅保留共享底座与透明规则，18 份工作台样式与监控样式各自隔离", () => {
    const rootDir = process.cwd();
    const appCss = readFileSync(resolve(rootDir, "src/app/app.css"), "utf8");
    const workbenchStylesPath = resolve(
      rootDir,
      "src/app/single-window/single-window-workbench-styles.css",
    );
    const sessionMonitorCssPath = resolve(
      rootDir,
      "src/features/agents/session-notifications/session-monitor-surface.css",
    );
    const workbenchShellCss = readFileSync(
      resolve(rootDir, "src/shared/styles/workbench-shell.css"),
      "utf8",
    );

    expect(appCss).toContain('@import "tailwindcss";');
    expect(appCss).toContain('@import "../shared/styles/tokens.css";');
    expect(appCss).toContain(":root.session-monitor-window");
    expect(appCss).toContain(':root[data-theme="dark"].session-monitor-window');
    expect(appCss).toContain(":root.session-monitor-window body");
    expect(appCss).toContain("body.session-monitor-window");

    const transparentRuleMatch = appCss.match(
      /([^{}]+)\{\s*background:\s*transparent;\s*\}/,
    );
    expect(transparentRuleMatch).not.toBeNull();
    const transparentSelectors = transparentRuleMatch![1]
      .split(",")
      .map((selector) => selector.trim())
      .filter(Boolean);
    expect(transparentSelectors).toEqual([
      ":root.session-monitor-window",
      ':root[data-theme="dark"].session-monitor-window',
      ":root.session-monitor-window body",
      "body.session-monitor-window",
    ]);

    const bodyBgIndex = appCss.indexOf("background: var(--color-app);");
    expect(bodyBgIndex).toBeGreaterThan(-1);
    expect(transparentRuleMatch!.index ?? -1).toBeGreaterThan(bodyBgIndex);

    const styleEl = document.createElement("style");
    styleEl.textContent = appCss
      .replace(/^\s*@(import|source)\s+[^;]+;\s*$/gm, "")
      .replace(/var\(--color-app\)/g, "rgb(245, 245, 247)");
    document.head.appendChild(styleEl);
    try {
      expect(getComputedStyle(document.body).backgroundColor).toBe(
        "rgb(245, 245, 247)",
      );

      document.documentElement.classList.add("session-monitor-window");
      expect(document.body.matches(":root.session-monitor-window body")).toBe(
        true,
      );
      expect(getComputedStyle(document.body).backgroundColor).toBe(
        "rgba(0, 0, 0, 0)",
      );

      document.documentElement.dataset.theme = "dark";
      expect(getComputedStyle(document.body).backgroundColor).toBe(
        "rgba(0, 0, 0, 0)",
      );
    } finally {
      styleEl.remove();
      document.documentElement.classList.remove("session-monitor-window");
      delete document.documentElement.dataset.theme;
    }

    for (const stylesheet of WORKBENCH_STYLESHEETS) {
      expect(appCss).not.toContain(`shared/styles/${stylesheet}`);
    }

    expect(existsSync(workbenchStylesPath)).toBe(true);
    const workbenchStylesCss = readFileSync(workbenchStylesPath, "utf8");
    const importedWorkbenchFiles = Array.from(
      workbenchStylesCss.matchAll(
        /^\s*@import\s+["']\.\.\/\.\.\/shared\/styles\/([^"']+\.css)["']\s*;\s*$/gm,
      ),
      (match) => match[1],
    );
    expect(importedWorkbenchFiles).toEqual([...WORKBENCH_STYLESHEETS]);

    expect(existsSync(sessionMonitorCssPath)).toBe(true);
    const sessionMonitorCss = readFileSync(sessionMonitorCssPath, "utf8");
    expect(sessionMonitorCss).toContain(".agent-session-monitor");
    expect(sessionMonitorCss).toContain(".session-monitor-surface");

    expect(workbenchShellCss).not.toContain(".agent-session-monitor");
    expect(workbenchShellCss).not.toContain(".session-monitor-surface");
    expect(workbenchShellCss).toContain(".global-preference-row");
  });
});
