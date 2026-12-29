import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { TeamCollabLiveStatusLine } from "./team-collab-live-status-line";

const TEAM_COLLAB_CSS_PATH = resolve(
  process.cwd(),
  "src/features/agents/workflow-run/team-collab/team-collab.css",
);

function extractBalancedBlock(css: string, headerStart: number): string {
  const openIndex = css.indexOf("{", headerStart);
  if (openIndex === -1) {
    throw new Error(`Missing opening brace after index ${headerStart}`);
  }
  let depth = 0;
  for (let i = openIndex; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        return css.slice(openIndex + 1, i);
      }
    }
  }
  throw new Error(`Unclosed CSS block starting at index ${headerStart}`);
}

function findRuleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(^|[}\\s])${escaped}\\s*\\{`, "m");
  const match = pattern.exec(css);
  if (!match) {
    throw new Error(`CSS rule not found for selector: ${selector}`);
  }
  return extractBalancedBlock(css, match.index + match[1].length);
}

function findAllReducedMotionBlocks(css: string): string[] {
  const blocks: string[] = [];
  const pattern = /@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(css)) !== null) {
    blocks.push(extractBalancedBlock(css, match.index));
  }
  return blocks;
}

function normalizeCss(value: string): string {
  return value
    .replace(/\s+/g, " ")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .trim();
}

describe("TeamCollabLiveStatusLine", () => {
  it("渲染 role=status、.tf-live-status、.tf-live-status__text 与精确文本，且不含任何 svg", () => {
    const { container } = render(
      <TeamCollabLiveStatusLine text="read_file: src/app.ts" />,
    );

    const status = screen.getByRole("status");
    expect(status.tagName).toBe("DIV");
    expect(status).toHaveClass("tf-live-status");

    const text = status.querySelector("p.tf-live-status__text");
    expect(text).not.toBeNull();
    expect(text).toHaveTextContent("read_file: src/app.ts");
    expect(text?.textContent).toBe("read_file: src/app.ts");
    expect(container.querySelector("svg")).toBeNull();
  });

  it("team-collab.css 定义琥珀左轨、Light/Dark shimmer token、keyframes、prefers-reduced-motion 降级且零硬编码 hex", () => {
    const css = readFileSync(TEAM_COLLAB_CSS_PATH, "utf8");

    const liveStatusRule = normalizeCss(findRuleBody(css, ".tf-live-status"));
    expect(liveStatusRule).toContain(
      "--tf-live-shimmer-base: color-mix(in srgb, var(--color-text) 65%, var(--color-text-muted));",
    );
    expect(liveStatusRule).toContain(
      "--tf-live-shimmer-peak: var(--color-text-subtle);",
    );
    expect(liveStatusRule).toContain(
      "border-left: 2px solid var(--color-lane-running-marker);",
    );
    expect(liveStatusRule).toContain("padding: 3px 0 3px 10px;");
    expect(liveStatusRule).not.toMatch(/\bbackground(?:-color)?\s*:/);

    const darkRule = normalizeCss(
      findRuleBody(css, ':root[data-theme="dark"] .tf-live-status'),
    );
    expect(darkRule).toContain(
      "--tf-live-shimmer-base: color-mix(in srgb, var(--color-text) 25%, var(--color-text-muted));",
    );
    expect(darkRule).toContain("--tf-live-shimmer-peak: var(--color-accent);");

    const textRule = normalizeCss(findRuleBody(css, ".tf-live-status__text"));
    expect(textRule).toContain("margin: 0;");
    expect(textRule).toContain("font-size: 12.5px;");
    expect(textRule).toContain("line-height: 1.55;");
    expect(textRule).toContain("word-break: break-word;");
    expect(textRule).toContain("color: transparent;");
    expect(textRule).toContain("-webkit-text-fill-color: transparent;");
    expect(textRule).toContain(
      "linear-gradient(90deg, var(--tf-live-shimmer-base) 0%, var(--tf-live-shimmer-base) 40%, var(--tf-live-shimmer-peak) 50%, var(--tf-live-shimmer-base) 60%, var(--tf-live-shimmer-base) 100%)",
    );
    expect(textRule).toContain("background-size: 300% 100%;");
    expect(textRule).toContain("background-position: 100% 0;");
    expect(textRule).toContain("-webkit-background-clip: text;");
    expect(textRule).toContain("background-clip: text;");
    expect(textRule).toContain(
      "animation: tfLiveTextShimmer 3s ease-in-out infinite;",
    );

    const keyframes = normalizeCss(
      findRuleBody(css, "@keyframes tfLiveTextShimmer"),
    );
    expect(keyframes).toMatch(
      /0%\s*\{\s*background-position:\s*100%\s+0;\s*\}/,
    );
    expect(keyframes).toMatch(
      /72%,\s*100%\s*\{\s*background-position:\s*0%\s+0;\s*\}/,
    );

    const reducedMotionRules = findAllReducedMotionBlocks(css).join("\n");
    const reducedTextRule = normalizeCss(
      findRuleBody(reducedMotionRules, ".tf-live-status__text"),
    );
    expect(reducedTextRule).toContain("animation: none;");
    expect(reducedTextRule).toContain("background-image: none;");
    expect(reducedTextRule).toContain("color: var(--tf-live-shimmer-base);");
    expect(reducedTextRule).toContain(
      "-webkit-text-fill-color: var(--tf-live-shimmer-base);",
    );
    expect(reducedTextRule).toContain("-webkit-background-clip: border-box;");
    expect(reducedTextRule).toContain("background-clip: border-box;");

    const newCssSlice = [
      liveStatusRule,
      darkRule,
      textRule,
      keyframes,
      reducedTextRule,
    ].join("\n");
    expect(newCssSlice).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);

    const feedNoticeRule = normalizeCss(findRuleBody(css, ".tf-feed-notice"));
    expect(feedNoticeRule).toContain("margin: 4px 0;");
    expect(feedNoticeRule).toContain("color: var(--color-text-subtle);");
    expect(feedNoticeRule).toContain("font-size: 12px;");
  });
});
