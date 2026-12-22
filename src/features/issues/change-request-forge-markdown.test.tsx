import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import type { ChangeRequestDetail } from "./change-request-commands";
import { ChangeRequestDetailDiscussion } from "./change-request-detail-discussion";
import { ChangeRequestDetailOverview } from "./change-request-detail-overview";

function makeDetail(
  overrides: Partial<ChangeRequestDetail> = {},
): ChangeRequestDetail {
  return {
    id: 1,
    provider: "github",
    number: 132,
    title: "Forge markdown",
    url: "https://github.com/acme/redwhisk/pull/132",
    state: "open",
    body: "",
    authorLogin: "lin",
    sourceBranch: "feat/markdown",
    targetBranch: "main",
    commitCount: 1,
    additions: 10,
    deletions: 2,
    labels: [],
    reviewers: [],
    mergeable: "mergeable",
    mergeStateStatus: "CLEAN",
    reviewDecision: "APPROVED",
    blockingReasons: [],
    mergeMethod: "squash",
    mergeCommitSha: null,
    detailStatus: "fresh",
    detailError: null,
    files: [],
    checks: [],
    reviews: [],
    comments: [],
    linkedIssues: [],
    readySupported: false,
    reviewSupported: false,
    supportedMergeMethods: ["squash"],
    sourceBranchDeleted: null,
    ...overrides,
  };
}

describe("ChangeRequestDetailOverview ForgeMarkdown integration", () => {
  it("renders HTML comments hidden, links, and details disclosure blocks in detail.body", () => {
    const body = [
      '<!-- pr-template --> <p><a href="https://example.com/pr">设计文档</a> <a href="#top">顶部</a></p>',
      "<details><summary>变更说明</summary>补充详情<br><u>重点</u></details>",
    ].join("\n\n");

    const { container } = render(
      <I18nProvider fixedLocale="en">
        <ChangeRequestDetailOverview detail={makeDetail({ body })} />
      </I18nProvider>,
    );

    expect(
      container.querySelector(".change-request-markdown .forge-markdown"),
    ).not.toBeNull();
    expect(container.textContent).not.toContain("pr-template");
    expect(container.textContent).not.toContain("<!--");
    expect(container.textContent).not.toContain("<p>");

    const extLink = screen.getByRole("link", { name: "设计文档" });
    expect(extLink).toHaveAttribute("href", "https://example.com/pr");
    expect(extLink).toHaveAttribute("target", "_blank");
    expect(extLink).toHaveAttribute("rel", "noreferrer");

    const anchorLink = screen.getByRole("link", { name: "顶部" });
    expect(anchorLink).toHaveAttribute("href", "#top");
    expect(anchorLink).not.toHaveAttribute("target");

    expect(container.querySelector("details")).not.toBeNull();
    expect(container.querySelector("summary")).toHaveTextContent("变更说明");
    expect(container.querySelector("u")).toHaveTextContent("重点");
  });

  it("strips dangerous HTML tags, event handlers, and javascript: links in detail.body", () => {
    const body = [
      "<script>alert(1)</script>",
      "<style>body{display:none}</style>",
      '<iframe src="https://evil.test"></iframe>',
      '<img src="https://example.com/x.png" onerror="alert(1)" alt="safe">',
      '<a href="javascript:alert(1)">恶意</a>',
    ].join("\n");

    const { container } = render(
      <I18nProvider fixedLocale="en">
        <ChangeRequestDetailOverview detail={makeDetail({ body })} />
      </I18nProvider>,
    );

    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("style")).toBeNull();
    expect(container.querySelector("iframe")).toBeNull();
    const img = screen.getByRole("img", { name: "safe" });
    expect(img).not.toHaveAttribute("onerror");
    expect(container.querySelector("a")).toBeNull();
    expect(screen.getByText("恶意").tagName).toBe("SPAN");
  });
});

describe("ChangeRequestDetailDiscussion ForgeMarkdown integration", () => {
  it("renders discussion item.body inside a div wrapper with ForgeMarkdown", () => {
    const commentBody = [
      '<!-- bot-note --> <p><a href="https://example.com/review">审查记录</a></p>',
      "<details><summary>细节</summary>内容<br><mark>注意</mark></details>",
    ].join("\n\n");

    const { container } = render(
      <I18nProvider fixedLocale="en">
        <ChangeRequestDetailDiscussion
          detail={makeDetail({
            comments: [
              {
                author: "lin",
                kind: "comment",
                body: commentBody,
                createdAt: 1_700_000_000_000,
                state: null,
              },
              {
                author: "bot",
                kind: "review",
                body: "",
                createdAt: 1_700_000_001_000,
                state: "APPROVED",
              },
            ],
          })}
        />
      </I18nProvider>,
    );

    const bodies = container.querySelectorAll(
      ".change-request-discussion__body",
    );
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.tagName).toBe("DIV");
    expect(bodies[0]?.querySelector(".forge-markdown")).not.toBeNull();
    expect(bodies[0]?.textContent).not.toContain("bot-note");
    expect(bodies[0]?.textContent).not.toContain("<!--");

    const link = screen.getByRole("link", { name: "审查记录" });
    expect(link).toHaveAttribute("href", "https://example.com/review");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noreferrer");

    expect(container.querySelector("details")).not.toBeNull();
    expect(container.querySelector("summary")).toHaveTextContent("细节");
    expect(container.querySelector("mark")).toHaveTextContent("注意");
  });

  it("strips dangerous HTML tags, event handlers, and javascript: links in discussion body", () => {
    const body = [
      "<script>alert(1)</script>",
      '<img src="https://example.com/x.png" onerror="alert(1)" alt="safe">',
      '<a href="javascript:alert(1)">恶意</a>',
    ].join("\n");

    const { container } = render(
      <I18nProvider fixedLocale="en">
        <ChangeRequestDetailDiscussion
          detail={makeDetail({
            comments: [
              {
                author: "maya",
                kind: "comment",
                body,
                createdAt: 1_700_000_000_000,
                state: null,
              },
            ],
          })}
        />
      </I18nProvider>,
    );

    expect(container.querySelector("script")).toBeNull();
    const img = screen.getByRole("img", { name: "safe" });
    expect(img).not.toHaveAttribute("onerror");
    expect(container.querySelector("a")).toBeNull();
    expect(screen.getByText("恶意").tagName).toBe("SPAN");
  });
});
