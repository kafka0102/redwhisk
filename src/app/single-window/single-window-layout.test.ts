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
    const codeCss = readStyleFile("src/shared/styles/code-workspace.css");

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
      /\.sw-sidebar-chrome\s*\{[^}]*height:\s*36px[^}]*padding:\s*0\s+8px\s+0\s+78px[^}]*display:\s*flex[^}]*align-items:\s*center[^}]*justify-content:\s*flex-end[^}]*gap:\s*8px[^}]*flex-shrink:\s*0/s,
    );
    expect(swCss).toMatch(
      /\.sw-sidebar-brand\s*\{[^}]*display:\s*inline-flex[^}]*align-items:\s*center[^}]*gap:\s*7px[^}]*margin-right:\s*auto[^}]*min-width:\s*0[^}]*user-select:\s*none/s,
    );
    expect(swCss).toMatch(
      /\.sw-sidebar-brand__logo\s*\{[^}]*width:\s*18px[^}]*height:\s*18px[^}]*border-radius:\s*4px[^}]*object-fit:\s*cover[^}]*border:\s*1px\s+solid\s+var\(--color-border\)[^}]*background:\s*var\(--color-surface\)[^}]*flex-shrink:\s*0[^}]*display:\s*block/s,
    );
    expect(swCss).toMatch(
      /\.sw-sidebar-brand__name\s*\{[^}]*font-size:\s*13px[^}]*font-weight:\s*650[^}]*line-height:\s*1\.32[^}]*letter-spacing:\s*0[^}]*color:\s*var\(--color-text\)[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap[^}]*min-width:\s*0/s,
    );
    expect(swCss).toMatch(
      /\.sw-workbench--window-fullscreen\s+\.sw-sidebar-chrome\s*\{[^}]*padding-left:\s*12px/s,
    );
    expect(swCss).toMatch(
      /\.sw-workbench--sidebar-collapsed[\s\S]*padding-left:\s*112px/s,
    );
    expect(swCss).toMatch(
      /\.sw-workbench--window-fullscreen\s+\.sw-collapsed-expand-anchor\s*\{[^}]*left:\s*8px/s,
    );
    expect(swCss).toMatch(
      /\.sw-workbench--window-fullscreen\.sw-workbench--sidebar-collapsed[\s\S]*padding-left:\s*42px/s,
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
      /\.sw-anchor-guide__card\s*\{[^}]*max-width:\s*600px/s,
    );
    expect(swCss).toMatch(
      /\.sw-anchor-guide__item-name\s*\{[^}]*white-space:\s*nowrap[^}]*flex-shrink:\s*0/s,
    );
    expect(swCss).toMatch(
      /\.sw-anchor-guide__item-path\s*\{[^}]*min-width:\s*0[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis/s,
    );
  });

  it("keeps workspace topbar left-aligned with fixed-width project select and non-shrinking segmented tabs", () => {
    const swCss = readStyleFile(
      "src/app/single-window/single-window-workbench.css",
    );

    const barRuleMatch = swCss.match(/\.sw-workspace-bar\s*\{[^}]*\}/s);
    expect(barRuleMatch?.[0]).toBeTruthy();
    expect(barRuleMatch?.[0]).toMatch(/justify-content:\s*flex-start/);
    expect(barRuleMatch?.[0]).not.toMatch(/space-between/);

    expect(swCss).toMatch(
      /\.sw-workspace-project-select\s*\{[^}]*width:\s*var\(--sw-workspace-project-select-width,\s*230px\)/s,
    );
    expect(swCss).toMatch(
      /\.sw-workspace-project-select\s*\{[^}]*flex:\s*0\s+1\s+var\(--sw-workspace-project-select-width,\s*230px\)/s,
    );
    expect(swCss).toMatch(
      /\.sw-workspace-project-select\s*\{[^}]*max-width:\s*var\(--sw-workspace-project-select-width,\s*230px\)/s,
    );
    expect(swCss).toMatch(
      /\.sw-workspace-project-select-content\s*\{[^}]*width:\s*var\(--sw-workspace-project-select-width,\s*230px\)/s,
    );
    expect(swCss).toMatch(
      /\.sw-workspace-project-select-content\s*\{[^}]*max-width:\s*var\(--sw-workspace-project-select-width,\s*230px\)/s,
    );
    expect(swCss).toMatch(
      /\.sw-workspace-project-select-content\s+\[data-slot="select-item"\]\s*\{[^}]*min-width:\s*0/s,
    );
    expect(swCss).toMatch(
      /\.sw-workspace-project-select-content\s+\[data-slot="select-item"\]\s+\[data-slot="select-item-text"\]\s*\{[^}]*min-width:\s*0[^}]*flex-shrink:\s*1[^}]*overflow:\s*hidden/s,
    );
    expect(swCss).toMatch(
      /\.sw-workspace-project-select-content\s+\[data-slot="select-item"\]\s+\.truncate\s*\{[^}]*min-width:\s*0[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap/s,
    );
    expect(swCss).toMatch(
      /\.sw-workspace-segmented\s*\{[^}]*flex-shrink:\s*0/s,
    );
  });
});
