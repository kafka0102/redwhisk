import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function readStyleFile(relativePath: string): string {
  return readFileSync(resolve(process.cwd(), relativePath), "utf8");
}

describe("single-window CSS layout contracts", () => {
  it("keeps sidebar width unified at 230px and preserves macOS traffic-light safe areas", () => {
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
      /\.sw-sidebar-chrome\s*\{[^}]*padding:\s*0\s+8px\s+0\s+78px/s,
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
      /\.sw-session-row-output\s*\{[^}]*grid-template-columns:\s*10px\s+minmax\(0,\s*1fr\)/s,
    );
    expect(codeCss).toMatch(
      /\.code-workspace\s*\{[^}]*var\(--code-sidebar-width,\s*230px\)/s,
    );
  });
});
