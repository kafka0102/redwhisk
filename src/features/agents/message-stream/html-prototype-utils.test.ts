import { describe, expect, it } from "vitest";
import {
  buildSandboxedHtmlSrcDoc,
  clampHtmlPreviewHeight,
  extractMarkdownHtmlFilePaths,
  HTML_PREVIEW_IFRAME_SANDBOX,
  isHtmlPreviewFenceLanguage,
} from "./html-prototype-utils";

import type { SessionFileLinks } from "./session-file-links";

const SESSION_LINKS: SessionFileLinks = {
  projectId: 1,
  sessionId: 10,
  workspacePath: "/repo/app",
  homePath: "/Users/tester",
  openFilePath: () => {},
};

describe("html-prototype-utils", () => {
  it("exports sandbox constant without allow-same-origin", () => {
    expect(HTML_PREVIEW_IFRAME_SANDBOX).toBe("allow-scripts allow-forms");
    expect(HTML_PREVIEW_IFRAME_SANDBOX).not.toContain("allow-same-origin");
  });

  it("extracts deduplicated workspace-relative html/htm paths from links and inline code while excluding fenced blocks", () => {
    const markdown = [
      "See [Prototype](docs/demo.html) and `docs/other.HTM`.",
      "Duplicate [Again](./docs/demo.html#section) and [Nested](/repo/app/nested/view.html:12).",
      "Ignore image ![Shot](assets/shot.html), external [Ext](https://example.com/a.html), and `/repo/app/abs-inline.html`.",
      "Non-html [Readme](README.md) and `src/app.ts`.",
      "```markdown",
      "Ignore [Fenced](ignored/fenced.html) and `ignored/inline.html`",
      "```",
    ].join("\n");

    expect(extractMarkdownHtmlFilePaths(markdown, SESSION_LINKS)).toEqual([
      "docs/demo.html",
      "docs/other.HTM",
      "nested/view.html",
    ]);
    expect(extractMarkdownHtmlFilePaths(markdown, undefined)).toEqual([]);
  });

  it("matches only language-html-preview and never language-html", () => {
    expect(isHtmlPreviewFenceLanguage("language-html-preview")).toBe(true);
    expect(isHtmlPreviewFenceLanguage("hljs language-html-preview")).toBe(true);
    expect(isHtmlPreviewFenceLanguage("language-html")).toBe(false);
    expect(isHtmlPreviewFenceLanguage(undefined)).toBe(false);
  });

  it("clamps preview height to [120, 560] and defaults invalid/non-positive to 280", () => {
    expect(clampHtmlPreviewHeight(Number.NaN)).toBe(280);
    expect(clampHtmlPreviewHeight(0)).toBe(280);
    expect(clampHtmlPreviewHeight(-40)).toBe(280);
    expect(clampHtmlPreviewHeight(60)).toBe(120);
    expect(clampHtmlPreviewHeight(320)).toBe(320);
    expect(clampHtmlPreviewHeight(900)).toBe(560);
  });

  it("builds sandboxed srcdoc with theme attribute and height ResizeObserver script", () => {
    const fragmentDoc = buildSandboxedHtmlSrcDoc({
      html: "<main>Hello</main>",
      theme: "dark",
      frameId: "frame-1",
    });

    expect(fragmentDoc).toContain('data-theme="dark"');
    expect(fragmentDoc).toContain(':where(:root[data-theme="dark"]),');
    expect(fragmentDoc).toContain(':where(:root[data-theme="dark"] body)');
    expect(fragmentDoc).not.toContain(':where(:root[data-theme="dark"] html)');
    expect(fragmentDoc).toContain("redwhisk-html-preview-height");
    expect(fragmentDoc).toContain("ResizeObserver");
    expect(fragmentDoc).toContain('"frame-1"');
    expect(fragmentDoc).toContain("<main>Hello</main>");

    const fullDoc = buildSandboxedHtmlSrcDoc({
      html: "<!doctype html><html><head><title>Test</title></head><body><p>Body</p></body></html>",
      theme: "light",
      frameId: "frame-</script>",
    });

    expect(fullDoc).toContain('data-theme="light"');
    expect(fullDoc).toContain("<title>Test</title>");
    expect(fullDoc).not.toContain('"frame-</script>"');

    const noHeadDoc = buildSandboxedHtmlSrcDoc({
      html: "<html><body><p>NoHead</p></body></html>",
      theme: "dark",
      frameId: "frame-nohead",
    });
    expect(noHeadDoc).toContain('data-theme="dark"');
    expect(noHeadDoc).toContain("<head>");
    expect(noHeadDoc).toContain("<p>NoHead</p>");

    const dollarFrameIdDoc = buildSandboxedHtmlSrcDoc({
      html: "<!doctype html><html><head><title>Dollar</title></head><body></body></html>",
      theme: "light",
      frameId: "frame-$&-$$-$1",
    });
    expect(dollarFrameIdDoc).toContain('"frame-$&-$$-$1"');
  });
});
