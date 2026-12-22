import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ForgeMarkdown } from "./forge-markdown";

describe("ForgeMarkdown", () => {
  it("renders Linear HTML linkback comment as a safe external link and hides HTML comments", () => {
    const markdown =
      '<!-- linear-linkback --> <p><a href="https://linear.app/kafka1989/issue/KAF-52/治理已上架古典电子书抽取异常分级重抽清单并推进未上架-278-本筛选与候选上架">KAF-52</a></p>';

    const { container } = render(<ForgeMarkdown>{markdown}</ForgeMarkdown>);

    const link = screen.getByRole("link", { name: "KAF-52" });
    expect(link).toHaveAttribute(
      "href",
      "https://linear.app/kafka1989/issue/KAF-52/治理已上架古典电子书抽取异常分级重抽清单并推进未上架-278-本筛选与候选上架",
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noreferrer");
    expect(container.textContent).not.toContain("linear-linkback");
    expect(container.textContent).not.toContain("<!--");
    expect(container.textContent).not.toContain("<p>");
    expect(container.textContent).not.toContain("</a>");
    expect(container.firstElementChild).toHaveClass("forge-markdown");
  });

  it("renders safe inline and disclosure HTML tags supported on GitHub/GitLab", () => {
    const markdown =
      "<details><summary>展开</summary>第一行<br><kbd>Cmd</kbd> v2<sup>1</sup> H<sub>2</sub>O <u>下划线</u> <mark>高亮</mark> <del>删除</del></details>";

    const { container } = render(<ForgeMarkdown>{markdown}</ForgeMarkdown>);

    const details = container.querySelector("details");
    const summary = container.querySelector("summary");
    expect(details).not.toBeNull();
    expect(summary).toHaveTextContent("展开");
    expect(container.querySelector("br")).not.toBeNull();
    expect(container.querySelector("kbd")).toHaveTextContent("Cmd");
    expect(container.querySelector("sup")).toHaveTextContent("1");
    expect(container.querySelector("sub")).toHaveTextContent("2");
    expect(container.querySelector("u")).toHaveTextContent("下划线");
    expect(container.querySelector("mark")).toHaveTextContent("高亮");
    expect(container.querySelector("del")).toHaveTextContent("删除");
  });

  it("renders HTML images with safe attributes and GFM tables via shared table layout", () => {
    const markdown = [
      '<img src="https://example.com/a.png" alt="demo" width="200">',
      "",
      "| 列一 | 列二 |",
      "| :--- | ---: |",
      "| 内容 | 42 |",
    ].join("\n");

    const { container } = render(<ForgeMarkdown>{markdown}</ForgeMarkdown>);

    const img = screen.getByRole("img", { name: "demo" });
    expect(img).toHaveAttribute("src", "https://example.com/a.png");
    expect(img).toHaveAttribute("width", "200");
    expect(
      container.querySelector(".agents-message__table-scroll"),
    ).not.toBeNull();
    const cells = container.querySelectorAll("th, td");
    expect(cells).toHaveLength(4);
    expect(cells[1]).toHaveStyle({ textAlign: "right" });
  });

  it("keeps anchor links in-page without target=_blank and opens mailto links externally", () => {
    const markdown =
      '<a href="#sec">跳锚点</a> <a href="mailto:a@b.com">发邮件</a>';

    render(<ForgeMarkdown>{markdown}</ForgeMarkdown>);

    const anchor = screen.getByRole("link", { name: "跳锚点" });
    expect(anchor).toHaveAttribute("href", "#sec");
    expect(anchor).not.toHaveAttribute("target");
    expect(anchor).not.toHaveAttribute("rel");

    const mailto = screen.getByRole("link", { name: "发邮件" });
    expect(mailto).toHaveAttribute("href", "mailto:a@b.com");
    expect(mailto).toHaveAttribute("target", "_blank");
    expect(mailto).toHaveAttribute("rel", "noreferrer");
  });

  it("downgrades javascript: links and href-less anchors to span without href", () => {
    const markdown = '<a href="javascript:alert(1)">恶意</a> <a>无链</a>';

    const { container } = render(<ForgeMarkdown>{markdown}</ForgeMarkdown>);

    expect(container.querySelector("a")).toBeNull();
    const spans = Array.from(container.querySelectorAll("span")).map((el) => ({
      text: el.textContent,
      hasHref: el.hasAttribute("href"),
    }));
    expect(spans).toContainEqual({ text: "恶意", hasHref: false });
    expect(spans).toContainEqual({ text: "无链", hasHref: false });
  });

  it("strips dangerous tags and event handler attributes while keeping safe content", () => {
    const markdown =
      '<script>alert(1)</script><style>body{display:none}</style><iframe src="https://evil.test"></iframe><img src="https://example.com/x.png" onerror="alert(1)" alt="safe">';

    const { container } = render(<ForgeMarkdown>{markdown}</ForgeMarkdown>);

    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("style")).toBeNull();
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.textContent).not.toContain("alert(1)");
    expect(container.textContent).not.toContain("display:none");
    const img = screen.getByRole("img", { name: "safe" });
    expect(img).toHaveAttribute("src", "https://example.com/x.png");
    expect(img).not.toHaveAttribute("onerror");
  });

  it("uses only forge-markdown when className is omitted and appends className when provided", () => {
    const { container, rerender } = render(
      <ForgeMarkdown>hello</ForgeMarkdown>,
    );
    expect(container.firstElementChild?.className).toBe("forge-markdown");

    rerender(<ForgeMarkdown className="custom-markdown">hello</ForgeMarkdown>);
    expect(container.firstElementChild?.className).toBe(
      "forge-markdown custom-markdown",
    );
  });

  it("uses default link and table rendering when components is omitted and lets callers override img", () => {
    const markdown =
      "![alt](https://example.com/pic.png) [link](https://example.com)";
    const { rerender } = render(<ForgeMarkdown>{markdown}</ForgeMarkdown>);
    expect(screen.getByRole("img", { name: "alt" })).toHaveAttribute(
      "src",
      "https://example.com/pic.png",
    );
    expect(screen.getByRole("link", { name: "link" })).toHaveAttribute(
      "target",
      "_blank",
    );

    rerender(
      <ForgeMarkdown
        components={{
          img: ({ alt, src }) => (
            <span data-testid="custom-img" data-src={src}>
              {alt}
            </span>
          ),
        }}
      >
        {markdown}
      </ForgeMarkdown>,
    );
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByTestId("custom-img")).toHaveAttribute(
      "data-src",
      "https://example.com/pic.png",
    );
    expect(screen.getByTestId("custom-img")).toHaveTextContent("alt");
    // 未被覆写的默认 a 渲染器仍保持生效
    expect(screen.getByRole("link", { name: "link" })).toHaveAttribute(
      "target",
      "_blank",
    );
  });
});
