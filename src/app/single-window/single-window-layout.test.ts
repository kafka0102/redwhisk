import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function readStyleFile(relativePath: string): string {
  return readFileSync(resolve(process.cwd(), relativePath), "utf8");
}

describe("single-window CSS layout contracts", () => {
  it("keeps outer sidebar width at 230px, workspace inner sidebar at 320px, and preserves macOS traffic-light safe areas", () => {
    const swCss = readStyleFile(
      "src/app/single-window/single-window-workbench.css",
    );
    const shellCss = readStyleFile("src/shared/styles/workbench-shell.css");
    const codeCss = readStyleFile("src/shared/styles/code-workspace.css");

    expect(shellCss).toMatch(
      /\.activity-bar\s*\{[^}]*grid-column:\s*1[^}]*width:\s*48px/s,
    );
    expect(shellCss).toMatch(
      /\.activity-bar__divider\s*\{[^}]*height:\s*1px[^}]*background:\s*var\(--color-border\)/s,
    );
    expect(swCss).toMatch(
      /\.sw-sidebar\s*\{[^}]*var\(--sw-sidebar-width,\s*230px\)/s,
    );
    expect(swCss).toMatch(
      /\.sw-sidebar\s*\{[^}]*background:\s*var\(--color-surface\)/s,
    );
    expect(swCss).toMatch(
      /\.sw-session-item\s*\{[^}]*border-bottom:\s*1px\s+solid\s+var\(--color-border\)/s,
    );
    expect(swCss).toMatch(
      /\.sw-session-item\.is-active,\s*\.sw-session-item\.is-active:hover\s*\{[^}]*background:\s*var\(--color-accent-muted\)[^}]*box-shadow:\s*inset\s+2px\s+0\s+0\s+var\(--color-accent\)/s,
    );
    expect(swCss).toMatch(
      /:root\[data-theme="dark"\]\s+\.sw-session-item\.is-active,\s*:root\[data-theme="dark"\]\s+\.sw-session-item\.is-active:hover\s*\{[^}]*background:\s*#161719/s,
    );
    expect(swCss).toMatch(
      /\.sw-session-item\.is-active\s+\.sw-session-title\s*\{[^}]*color:\s*var\(--color-accent\)/s,
    );
    expect(swCss).toMatch(
      /\.workbench__header\.sw-header\s*\{[^}]*height:\s*40px[^}]*gap:\s*10px[^}]*padding:\s*4px\s+12px\s+4px\s+92px/s,
    );
    expect(swCss).toMatch(
      /\.sw-workbench--window-fullscreen\s+\.workbench__header\.sw-header\s*\{[^}]*padding-left:\s*12px/s,
    );
    expect(swCss).toMatch(
      /\.sw-header-brand__logo\s*\{[^}]*width:\s*20px[^}]*height:\s*20px[^}]*border-radius:\s*4px[^}]*object-fit:\s*cover[^}]*border:\s*1px\s+solid\s+var\(--color-border\)[^}]*background:\s*var\(--color-surface\)[^}]*flex-shrink:\s*0[^}]*display:\s*block/s,
    );
    expect(swCss).toMatch(
      /\.sw-sidebar-head\s*\{[^}]*height:\s*40px[^}]*padding:\s*0\s+8px[^}]*border-bottom:\s*1px\s+solid\s+var\(--color-border\)[^}]*gap:\s*6px/s,
    );
    expect(swCss).not.toMatch(
      /\.sw-status-filter|\.sw-status-select-trigger|\.sw-status-select-content|\.sw-status-select-item/,
    );
    expect(swCss).toMatch(
      /\.sw-status-tabs\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)[^}]*background:\s*#f7f8fa[^}]*border:\s*1px\s+solid\s+var\(--color-border\)/s,
    );
    expect(swCss).toMatch(
      /:root\[data-theme="dark"\]\s+\.sw-status-tabs\s*\{[^}]*background:\s*#222325[^}]*border-color:\s*#3c3f45/s,
    );
    expect(swCss).toMatch(
      /\.sw-status-tab\s*\{[^}]*border:\s*1px\s+solid\s+transparent/s,
    );
    expect(swCss).toMatch(
      /\.sw-status-tab\.is-active\s*\{[^}]*background:\s*#e4e7ee[^}]*box-shadow:\s*none/s,
    );
    expect(swCss).toMatch(
      /:root\[data-theme="dark"\]\s+\.sw-status-tab\.is-active\s*\{[^}]*background:\s*#141517[^}]*color:\s*#ffffff/s,
    );
    expect(swCss).not.toMatch(
      /\.sw-collapsed-expand-anchor|\.sw-workbench--sidebar-collapsed|\.sw-sidebar-container--collapsed/,
    );
    expect(swCss).toMatch(
      /\.sw-session-row-project\s*\{[^}]*display:\s*flex[^}]*align-items:\s*center[^}]*gap:\s*6px/s,
    );
    expect(swCss).toMatch(
      /\.sw-session-project-icon\s*\{[^}]*width:\s*15px[^}]*height:\s*15px[^}]*border-radius:\s*3\.5px/s,
    );
    expect(swCss).toMatch(
      /\.sw-session-project-monogram\s*\{[^}]*width:\s*15px[^}]*height:\s*15px[^}]*border-radius:\s*3\.5px[^}]*font-family:\s*var\(--font-mono\)[^}]*font-size:\s*8px[^}]*font-weight:\s*700[^}]*letter-spacing:\s*0/s,
    );
    expect(swCss).toMatch(
      /\.sw-session-project-monogram--single-glyph\s*\{[^}]*font-family:\s*var\(--font-sans\)[^}]*font-size:\s*9\.5px[^}]*letter-spacing:\s*0/s,
    );
    expect(swCss).toMatch(
      /\.sw-session-project-name\s*\{[^}]*font-size:\s*12px[^}]*font-weight:\s*500[^}]*color:\s*#3a3e45/s,
    );
    expect(swCss).toMatch(
      /:root\[data-theme="dark"\]\s+\.sw-session-project-name\s*\{[^}]*color:\s*#d6dae2/s,
    );
    expect(swCss).toMatch(
      /\.sw-session-row-title\s*\{[^}]*display:\s*flex[^}]*align-items:\s*center[^}]*gap:\s*6px/s,
    );
    expect(swCss).toMatch(
      /\.sw-session-dot-slot\s*\{[^}]*width:\s*15px[^}]*height:\s*15px[^}]*flex:\s*0\s+0\s+auto/s,
    );
    expect(swCss).toMatch(
      /\.sw-session-status-dot\s*\{[^}]*width:\s*6px[^}]*height:\s*6px/s,
    );
    expect(swCss).toMatch(
      /\.sw-session-title\s*\{[^}]*font-size:\s*12\.5px[^}]*font-weight:\s*600/s,
    );
    expect(swCss).toMatch(
      /\.sw-session-item\.is-active\s+\.sw-session-title\s*\{[^}]*font-weight:\s*650[^}]*color:\s*var\(--color-accent\)/s,
    );
    expect(swCss).toMatch(
      /\.sw-session-time\s*\{[^}]*margin-left:\s*auto[^}]*flex:\s*0\s+0\s+auto[^}]*font-size:\s*11px/s,
    );
    expect(swCss).not.toMatch(
      /\.sw-session-row-top|\.sw-session-row-output|\.sw-session-latest-output|\.sw-proj-chip|\.sw-session-running-spinner|@keyframes\s+sw-spin/,
    );
    expect(codeCss).toMatch(
      /\.code-workspace\s*\{[^}]*var\(--code-sidebar-width,\s*320px\)/s,
    );
    expect(codeCss).toMatch(/\.code-workspace__back-project\s*\{/s);
    expect(codeCss).toMatch(/\.code-workspace__branch-dot\s*\{/s);
    expect(swCss).toMatch(
      /\.sw-anchor-guide__card\s*\{[^}]*max-width:\s*600px[^}]*max-height:\s*100%/s,
    );
    expect(swCss).toMatch(
      /\.sw-anchor-guide__list\s*\{[^}]*min-height:\s*0[^}]*max-height:\s*434px/s,
    );
    expect(swCss).toMatch(
      /\.sw-anchor-guide__item\s*\{[^}]*height:\s*38px[^}]*flex-shrink:\s*0/s,
    );
    expect(swCss).toMatch(
      /\.sw-anchor-guide__item-name\s*\{[^}]*white-space:\s*nowrap[^}]*flex-shrink:\s*0/s,
    );
    expect(swCss).toMatch(
      /\.sw-anchor-guide__item-path\s*\{[^}]*min-width:\s*0[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis/s,
    );
  });

  it("keeps unified header controls with frameless adaptive project trigger and removes obsolete workspace topbar rules", () => {
    const swCss = readStyleFile(
      "src/app/single-window/single-window-workbench.css",
    );
    const shellCss = readStyleFile("src/shared/styles/workbench-shell.css");

    expect(swCss).toMatch(
      /\.sw-project-trigger--header\s*\{[^}]*width:\s*auto;[^}]*max-width:\s*min\(240px,\s*100%\);[^}]*height:\s*28px;[^}]*margin-left:\s*0;[^}]*justify-content:\s*flex-start;[^}]*gap:\s*6px;[^}]*padding:\s*0 7px;[^}]*border:\s*1px solid transparent;[^}]*background:\s*transparent;/s,
    );
    expect(swCss).toMatch(
      /\.sw-project-trigger--header\s+\.sw-project-trigger__main\s*\{[^}]*flex:\s*0 1 auto;/s,
    );
    expect(swCss).toMatch(
      /\.sw-project-trigger:hover,\s*\.sw-project-trigger\[aria-expanded="true"\]\s*\{[^}]*background:\s*var\(--color-surface-muted\);/s,
    );
    expect(swCss.indexOf(".sw-project-trigger--header")).toBeLessThan(
      swCss.indexOf(".sw-project-trigger:hover"),
    );
    expect(swCss).toMatch(/\.sw-popover--header\s*\{[^}]*width:\s*284px/s);
    expect(shellCss).toMatch(/\.update-prompt\s*\{[^}]*margin-left:\s*auto/s);
    expect(swCss).not.toMatch(
      /\.sw-sidebar-chrome|\.sw-sidebar-footer|\.sw-workspace-bar|\.sw-workspace-segmented/,
    );
  });

  it("aligns selected terminal card colors and left accent indicator with selected session cards across light and dark themes", () => {
    const terminalsCss = readStyleFile("src/shared/styles/terminals.css");

    expect(terminalsCss).not.toContain("#48494f");
    expect(terminalsCss).toMatch(
      /\.project-terminals-card-shell:hover\s+\.project-terminals-card,\s*\.project-terminals-card:hover\s*\{[^}]*background:\s*var\(--color-surface-muted\)/s,
    );
    expect(terminalsCss).toMatch(
      /\.project-terminals-card\[aria-pressed="true"\],\s*\.project-terminals-card\[aria-pressed="true"\]:hover,\s*\.project-terminals-card-shell:hover\s+\.project-terminals-card\[aria-pressed="true"\]\s*\{[^}]*background:\s*var\(--color-accent-muted\)[^}]*box-shadow:\s*inset\s+2px\s+0\s+0\s+var\(--color-accent\)/s,
    );
    expect(terminalsCss).toMatch(
      /:root\[data-theme="dark"\]\s+\.project-terminals-card\[aria-pressed="true"\],\s*:root\[data-theme="dark"\]\s+\.project-terminals-card\[aria-pressed="true"\]:hover,\s*:root\[data-theme="dark"\]\s+\.project-terminals-card-shell:hover\s+\.project-terminals-card\[aria-pressed="true"\]\s*\{[^}]*background:\s*#161719/s,
    );
    expect(terminalsCss).toMatch(
      /\.project-terminals-card\[aria-pressed="true"\]\s+\.project-terminals-card__name\s*\{[^}]*color:\s*var\(--color-accent\)/s,
    );
  });

  it("raises dark-theme session card time, meta, and separator contrast without altering light mode or global --color-text-subtle", () => {
    const swCss = readStyleFile(
      "src/app/single-window/single-window-workbench.css",
    );
    const tokensCss = readStyleFile("src/shared/styles/tokens.css");

    expect(tokensCss).toMatch(
      /:root\[data-theme="dark"\]\s*\{[^}]*--color-text-subtle:\s*#757b86;/s,
    );
    expect(swCss).not.toMatch(/--color-text-subtle\s*:/);

    expect(swCss).toMatch(
      /\.sw-session-time\s*\{[^}]*color:\s*var\(--color-text-subtle\)/s,
    );
    expect(swCss).toMatch(
      /\.sw-session-item\.is-active\s+\.sw-session-time\s*\{[^}]*color:\s*#767c86/s,
    );
    expect(swCss).toMatch(
      /\.sw-session-meta\s*\{[^}]*color:\s*var\(--color-text-subtle\)/s,
    );
    expect(swCss).toMatch(
      /\.sw-session-item\.is-active\s+\.sw-session-meta\s*\{[^}]*color:\s*#767c86/s,
    );
    expect(swCss).toMatch(
      /\.exec-item__sep\s*\{[^}]*color:\s*var\(--color-text-subtle\)/s,
    );

    expect(swCss).toMatch(
      /:root\[data-theme="dark"\]\s+\.sw-session-time\s*\{[^}]*color:\s*#a6adb9;/s,
    );
    expect(swCss).toMatch(
      /:root\[data-theme="dark"\]\s+\.sw-session-item\.is-active\s+\.sw-session-time\s*\{[^}]*color:\s*#b8bdc7;/s,
    );
    expect(swCss).toMatch(
      /:root\[data-theme="dark"\]\s+\.sw-session-meta\s*\{[^}]*color:\s*#a6adb9;/s,
    );
    expect(swCss).toMatch(
      /:root\[data-theme="dark"\]\s+\.sw-session-item\.is-active\s+\.sw-session-meta\s*\{[^}]*color:\s*#b8bdc7;/s,
    );
    expect(swCss).toMatch(
      /:root\[data-theme="dark"\]\s+\.exec-item__sep\s*\{[^}]*color:\s*#a6adb9;/s,
    );
    expect(swCss).toMatch(
      /:root\[data-theme="dark"\]\s+\.sw-session-item\.is-active\s+\.exec-item__sep\s*\{[^}]*color:\s*#b8bdc7;/s,
    );
  });
});
