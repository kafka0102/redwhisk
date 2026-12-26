import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AgentMarkdown } from "./agent-markdown";
import { rehypeSplitBareAutolinkAtCjkFullStop } from "./rehype-split-bare-autolink";
import { clearSessionImagePreviewCacheForTests } from "./use-session-image-preview";
import { clearWorkspaceFileExistenceCacheForTest } from "./use-workspace-file-existence";

vi.mock("../../../shared/workspace/workspace-commands", () => ({
  statProjectWorktreeFile: vi.fn(() => Promise.reject(new Error("not found"))),
  statProjectWorktreeFiles: vi.fn(
    async ({ filePaths }: { filePaths: string[] }) => ({
      entries: filePaths.map((filePath) => ({ filePath, exists: false })),
    }),
  ),
  readSessionImagePreview: vi.fn(() => Promise.reject(new Error("not found"))),
  readProjectWorktreeFile: vi.fn(() => Promise.reject(new Error("not found"))),
}));

vi.mock("../../../shared/commands/copy-text-to-clipboard", () => ({
  copyTextToClipboard: vi.fn(async () => true),
}));

vi.mock("../../../shared/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

const hljsCore = (await import("highlight.js/lib/core")).default;

beforeEach(() => {
  clearWorkspaceFileExistenceCacheForTest();
  clearSessionImagePreviewCacheForTests();
});

describe("AgentMarkdown 流式稳定性与裸链接插件", () => {
  it("流式增量追加文本时，已闭合代码块 DOM 节点不重挂载且 hljs.highlight 不重复调用", () => {
    const highlightSpy = vi.spyOn(hljsCore, "highlight");
    const chunk1 = "```ts\nconst answer = 42;\n```\n\n第一段";
    const chunk2 = `${chunk1}\n\n第二段增量文本`;

    const { container, rerender } = render(
      <AgentMarkdown>{chunk1}</AgentMarkdown>,
    );

    const firstShell = container.querySelector(
      ".agents-message__code-block-shell",
    );
    expect(firstShell).not.toBeNull();
    expect(highlightSpy).toHaveBeenCalledTimes(1);

    rerender(<AgentMarkdown>{chunk2}</AgentMarkdown>);

    const afterShell = container.querySelector(
      ".agents-message__code-block-shell",
    );
    expect(afterShell).toBe(firstShell);
    expect(highlightSpy).toHaveBeenCalledTimes(1);

    highlightSpy.mockRestore();
  });

  it("AgentMarkdown 中裸链接紧接中文句号切分，显式 Markdown 链接不切分", () => {
    const bareText = "详见 https://example.com/a。说明";
    const { container, rerender } = render(
      <AgentMarkdown>{bareText}</AgentMarkdown>,
    );

    const bareLinks = container.querySelectorAll("a");
    expect(bareLinks).toHaveLength(1);
    expect(bareLinks[0]).toHaveAttribute("href", "https://example.com/a");
    expect(bareLinks[0]).toHaveTextContent(/^https:\/\/example\.com\/a$/);
    expect(container.textContent).toBe(bareText);

    rerender(
      <AgentMarkdown>
        {"[https://example.com。](https://example.com)"}
      </AgentMarkdown>,
    );

    const explicitLink = screen.getByRole("link", {
      name: "https://example.com。",
    });
    expect(explicitLink).toHaveAttribute("href", "https://example.com");

    // 空 href 回落为纯文本 span
    rerender(<AgentMarkdown>{"[空链接]()"}</AgentMarkdown>);
    expect(screen.getByText("空链接").tagName).toBe("SPAN");
  });

  it("rehypeSplitBareAutolinkAtCjkFullStop 仅在源码位置匹配且为裸链接时切分", () => {
    type HastNode = {
      type: string;
      tagName?: string;
      value?: string;
      properties?: Record<string, unknown>;
      position?: {
        start: { offset?: number };
        end: { offset?: number };
      };
      children?: HastNode[];
    };

    const runPlugin = (tree: HastNode, source: unknown) => {
      const transform = rehypeSplitBareAutolinkAtCjkFullStop();
      transform(tree, { value: source });
      return tree;
    };

    // 正例：https:// 与 www. 裸链接紧跟中文句号
    const httpsSource = "前文 https://example.com/a。说明";
    const httpsTree: HastNode = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "p",
          children: [
            { type: "text", value: "前文 " },
            {
              type: "element",
              tagName: "a",
              properties: { href: "https://example.com/a。说明" },
              position: { start: { offset: 3 }, end: { offset: 29 } },
              children: [
                { type: "text", value: "https://example.com/a。说明" },
              ],
            },
          ],
        },
      ],
    };
    runPlugin(httpsTree, httpsSource);
    const paragraph = httpsTree.children?.[0];
    expect(paragraph?.children).toHaveLength(3);
    expect(paragraph?.children?.[1]?.properties?.href).toBe(
      "https://example.com/a",
    );
    expect(paragraph?.children?.[1]?.children?.[0]?.value).toBe(
      "https://example.com/a",
    );
    expect(paragraph?.children?.[2]).toEqual({
      type: "text",
      value: "。说明",
    });

    const wwwSource = "www.example.com/path。后续";
    const wwwTree: HastNode = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "a",
          properties: { href: "http://www.example.com/path。后续" },
          position: { start: { offset: 0 }, end: { offset: 23 } },
          children: [{ type: "text", value: "www.example.com/path。后续" }],
        },
      ],
    };
    runPlugin(wwwTree, wwwSource);
    expect(wwwTree.children).toHaveLength(2);
    expect(wwwTree.children?.[0]?.properties?.href).toBe(
      "http://www.example.com/path",
    );
    expect(wwwTree.children?.[1]).toEqual({ type: "text", value: "。后续" });

    // 反例 1：显式 Markdown 链接（源码区间不等于文本）不切分
    const explicitSource = "[https://example.com。](https://example.com)";
    const explicitTree: HastNode = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "a",
          properties: { href: "https://example.com" },
          position: {
            start: { offset: 0 },
            end: { offset: explicitSource.length },
          },
          children: [{ type: "text", value: "https://example.com。" }],
        },
      ],
    };
    runPlugin(explicitTree, explicitSource);
    expect(explicitTree.children).toHaveLength(1);
    expect(explicitTree.children?.[0]?.children?.[0]?.value).toBe(
      "https://example.com。",
    );

    // 反例 2：无 position 不切分
    const noPosTree: HastNode = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "a",
          properties: { href: "https://example.com/a。说明" },
          children: [{ type: "text", value: "https://example.com/a。说明" }],
        },
      ],
    };
    runPlugin(noPosTree, "https://example.com/a。说明");
    expect(noPosTree.children).toHaveLength(1);
    expect(noPosTree.children?.[0]?.properties?.href).toBe(
      "https://example.com/a。说明",
    );

    // 反例 3：非裸链接协议前缀不切分
    const nonBareSource = "mailto:a@b.com。说明";
    const nonBareTree: HastNode = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "a",
          properties: { href: "mailto:a@b.com。说明" },
          position: {
            start: { offset: 0 },
            end: { offset: nonBareSource.length },
          },
          children: [{ type: "text", value: "mailto:a@b.com。说明" }],
        },
      ],
    };
    runPlugin(nonBareTree, nonBareSource);
    expect(nonBareTree.children).toHaveLength(1);
    expect(nonBareTree.children?.[0]?.properties?.href).toBe(
      "mailto:a@b.com。说明",
    );

    // 反例 4：无中文句号的裸链接、非纯文本子节点及空源码不切分
    const noStopSource = "https://example.com/plain";
    const noStopTree: HastNode = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "a",
          properties: { href: noStopSource },
          position: {
            start: { offset: 0 },
            end: { offset: noStopSource.length },
          },
          children: [{ type: "text", value: noStopSource }],
        },
        {
          type: "element",
          tagName: "a",
          properties: { href: "https://example.com" },
          children: [{ type: "element", tagName: "code", children: [] }],
        },
      ],
    };
    runPlugin(noStopTree, noStopSource);
    expect(noStopTree.children).toHaveLength(2);
    expect(noStopTree.children?.[0]?.properties?.href).toBe(noStopSource);

    const emptyTree: HastNode = { type: "root", children: [] };
    runPlugin(emptyTree, "");
    runPlugin(emptyTree, undefined);
    expect(emptyTree.children).toEqual([]);

    // 非字符串 text.value 与 Buffer/非字符串 file.value
    const nonStringTextTree: HastNode = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "a",
          properties: { href: "https://example.com" },
          children: [{ type: "text" }],
        },
      ],
    };
    runPlugin(nonStringTextTree, {
      toString: () => "https://example.com/a。说明",
    });
    expect(nonStringTextTree.children).toHaveLength(1);
  });
});
