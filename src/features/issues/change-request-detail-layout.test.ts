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

  it("keeps the change request content area top-aligned and shrinkable", () => {
    expect(
      hasDeclaration(
        detailCss,
        ".change-request-detail__content",
        "align-content: start",
      ),
    ).toBe(true);
    expect(
      hasDeclaration(
        detailCss,
        ".change-request-detail__content",
        "min-height: 0",
      ),
    ).toBe(true);
    expect(
      hasDeclaration(
        detailCss,
        ".change-request-detail__content.change-request-detail__content--loading",
        "min-height: 100%",
      ),
    ).toBe(true);
    expect(
      hasDeclaration(
        detailCss,
        ".change-request-panel",
        "align-content: start",
      ),
    ).toBe(true);
    expect(
      hasDeclaration(detailCss, ".change-request-panel", "min-width: 0"),
    ).toBe(true);
    expect(detailView).toContain("change-request-detail__content--loading");
  });

  it("resets list bullets and padding across all four detail tabs", () => {
    for (const selector of [
      ".change-request-linked-issues",
      ".change-request-file-list",
      ".change-request-check-list",
      ".change-request-discussion",
    ]) {
      expect(
        hasDeclaration(detailCss, selector, "list-style: none"),
        `${selector} should remove default bullets`,
      ).toBe(true);
      expect(
        hasDeclaration(detailCss, selector, "padding: 0"),
        `${selector} should remove default padding`,
      ).toBe(true);
    }
  });

  it("sizes only markdown and discussion body text from the content font variable", () => {
    const allowedSelectors = new Set([
      ".change-request-markdown",
      ".change-request-discussion__body",
    ]);

    for (const selector of allowedSelectors) {
      expect(
        hasDeclaration(
          detailCss,
          selector,
          "font-size: var(--content-font-size)",
        ),
        `${selector} should use var(--content-font-size)`,
      ).toBe(true);
    }

    for (const match of detailCss.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
      const body = match[2] ?? "";
      if (!body.includes("var(--content-font-size)")) {
        continue;
      }
      const selectors = (match[1] ?? "")
        .split(",")
        .map((item) => item.trim().replace(/\s+/g, " "));
      for (const selector of selectors) {
        expect(
          allowedSelectors.has(selector),
          `${selector} must not use var(--content-font-size)`,
        ).toBe(true);
      }
    }

    for (const selector of [
      ".change-request-detail__tab",
      ".change-request-detail__stack",
      ".change-request-summary",
      ".change-request-chip",
      ".change-request-state-chip",
      ".change-request-check-row",
      ".change-request-check-status",
      ".change-request-discussion",
      ".change-request-discussion__meta",
      ".change-request-file-row .mono",
      ".change-request-detail .change-request-panel > h3.mono",
      "h3.mono",
      ".change-request-linked-issue-link",
    ]) {
      expect(
        blocksFor(detailCss, selector).some((body) =>
          body.includes("var(--content-font-size)"),
        ),
        `${selector} must not use var(--content-font-size)`,
      ).toBe(false);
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

  it("scopes panel h3 styles to direct children and keeps markdown/discussion shrinkable", () => {
    expect(blocksFor(detailCss, ".change-request-panel h3")).toHaveLength(0);

    for (const selector of [
      ".change-request-panel > h3",
      ".change-request-panel__header > h3",
    ]) {
      expect(
        hasDeclaration(detailCss, selector, "margin: 0"),
        `${selector} should reset margin`,
      ).toBe(true);
      expect(
        hasDeclaration(detailCss, selector, "font-size: 14px"),
        `${selector} should set panel heading font-size to 14px`,
      ).toBe(true);
    }

    expect(
      hasDeclaration(
        detailCss,
        ".change-request-detail .change-request-panel > h3.mono",
        "font-size: 12px",
      ),
    ).toBe(true);

    for (const selector of [
      ".change-request-markdown",
      ".change-request-discussion__body",
    ]) {
      expect(
        hasDeclaration(detailCss, selector, "min-width: 0"),
        `${selector} should include min-width: 0`,
      ).toBe(true);
    }
  });

  it("keeps the shared fullscreen body padding at 10%", () => {
    const body = blockFor(issueCss, ".issue-page__body--fullscreen");
    expect(body).toContain("padding: 22px 10% 18px");
  });
});
