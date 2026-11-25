import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();

function source(path: string): string {
  return readFileSync(resolve(root, path), "utf8");
}

function blocksFor(css: string, selector: string): string[] {
  const bodies: string[] = [];
  for (const match of css.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
    const selectors = match[1]
      .split(",")
      .map((item) => item.trim().replace(/\s+/g, " "));
    if (selectors.includes(selector)) {
      bodies.push(match[2] ?? "");
    }
  }
  return bodies;
}

function blockFor(css: string, selector: string): string {
  const bodies = blocksFor(css, selector);
  expect(bodies.length, `missing rule ${selector}`).toBeGreaterThan(0);
  return bodies[0] ?? "";
}

function hasDeclaration(
  css: string,
  selector: string,
  declaration: string,
): boolean {
  return blocksFor(css, selector).some((body) => body.includes(declaration));
}

describe("change request detail layout contract", () => {
  const detailCss = source("src/shared/styles/change-request-detail.css");
  const boardCss = source("src/shared/styles/issues-board.css");
  const issueCss = source("src/shared/styles/issue-detail.css");
  const detailView = source("src/features/issues/change-request-detail.tsx");

  it("keeps the shared fullscreen header at 10% and pins the change request header to 10px", () => {
    const shared = blockFor(boardCss, ".issue-surface-header--fullscreen");
    expect(shared).toContain("padding: 0 10%");
    expect(shared).not.toContain("padding: 0 10px");

    const specific = blockFor(
      `${boardCss}\n${detailCss}`,
      ".change-request-detail .issue-surface-header--fullscreen",
    );
    expect(specific).toContain("padding: 0 10px");
    expect(specific).not.toContain("10%");
  });

  it("uses the session side panel width instead of a 280px change request column", () => {
    expect(detailCss).not.toMatch(/grid-template-columns:[^;]*280px/);
    expect(detailView).toContain("issue-page__body--readonly-fullscreen");
    expect(detailView).toContain("issue-page__side--readonly");
    expect(detailView).not.toContain("issue-page__body--fullscreen");

    const side = blockFor(issueCss, ".issue-page__body--readonly-fullscreen");
    expect(side).toContain(
      "minmax(0, 1fr) var(--session-side-panel-width, 400px)",
    );
    expect(side).not.toContain("280px");
  });

  it("sizes readable change request text from the content font variable", () => {
    for (const selector of [
      ".change-request-detail__tab",
      ".change-request-markdown",
      ".change-request-summary",
      ".change-request-check-row",
      ".change-request-discussion",
      ".change-request-file-row .mono",
      ".change-request-detail .change-request-panel > h3.mono",
    ]) {
      expect(
        hasDeclaration(
          detailCss,
          selector,
          "font-size: var(--content-font-size)",
        ),
      ).toBe(true);
    }
  });

  it("keeps the page title at 18px and diff or mono text at 12px", () => {
    const title = blockFor(
      detailCss,
      ".change-request-detail .change-request-detail__heading h2",
    );
    expect(title).toContain("font-size: 18px");
    expect(title).not.toContain("var(--content-font-size)");

    expect(blockFor(detailCss, ".change-request-diff")).toContain(
      "font-size: 12px",
    );
    const mono = blockFor(detailCss, ".mono");
    expect(mono).toContain("font-size: 12px");
    expect(mono).not.toContain("var(--content-font-size)");
  });

  it("keeps the shared fullscreen body padding at 10%", () => {
    const body = blockFor(issueCss, ".issue-page__body--fullscreen");
    expect(body).toContain("padding: 22px 10% 18px");
  });
});
