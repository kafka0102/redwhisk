import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import type { IssueAttachmentRecord } from "../issue-commands";
import type { IssueAttachmentDraft } from "../issue-form/issue-description-editor";
import { IssueDescriptionMarkdown } from "./issue-detail-description";

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: vi.fn((path: string) => `asset://${path}`),
}));

function makeImageAttachment(
  overrides: Partial<IssueAttachmentRecord> = {},
): IssueAttachmentRecord {
  return {
    id: 1,
    issueId: 42,
    displayName: "diagram.png",
    storedName: "diagram.png",
    relativePath: "attachments/diagram.png",
    absolutePath: "/tmp/diagram.png",
    mimeType: "image/png",
    fileSize: 1024,
    kind: "image",
    isPreviewable: true,
    createdAt: 1_700_000_000_000,
    ...overrides,
  };
}

function makeFileAttachment(
  overrides: Partial<IssueAttachmentRecord> = {},
): IssueAttachmentRecord {
  return {
    id: 2,
    issueId: 42,
    displayName: "spec.pdf",
    storedName: "spec.pdf",
    relativePath: "attachments/spec.pdf",
    absolutePath: "/tmp/spec.pdf",
    mimeType: "application/pdf",
    fileSize: 2048,
    kind: "pdf",
    isPreviewable: true,
    createdAt: 1_700_000_000_000,
    ...overrides,
  };
}

function makeDraftAttachment(
  overrides: Partial<IssueAttachmentDraft> = {},
): IssueAttachmentDraft {
  return {
    token: "tmp-1",
    displayName: "draft.png",
    sourcePath: "/tmp/draft.png",
    mimeType: "image/png",
    kind: "image",
    isPreviewable: true,
    absolutePath: "/tmp/draft.png",
    ...overrides,
  };
}

function renderDescription(
  description: string,
  attachments: Array<IssueAttachmentRecord | IssueAttachmentDraft> = [],
  handlers: {
    onPreviewAttachment?: (
      attachment: IssueAttachmentRecord | IssueAttachmentDraft,
    ) => void;
    onDownloadAttachment?: (
      attachment: IssueAttachmentRecord | IssueAttachmentDraft,
    ) => void;
  } = {},
) {
  return render(
    <I18nProvider fixedLocale="en">
      <IssueDescriptionMarkdown
        description={description}
        attachments={attachments}
        onPreviewAttachment={handlers.onPreviewAttachment ?? vi.fn()}
        onDownloadAttachment={handlers.onDownloadAttachment ?? vi.fn()}
      />
    </I18nProvider>,
  );
}

describe("IssueDescriptionMarkdown", () => {
  it("renders HTML comments hidden, links, and details disclosure blocks via ForgeMarkdown", () => {
    const description = [
      '<!-- linear-linkback --> <p><a href="https://example.com/doc">外部文档</a> <a href="#sec">跳锚点</a></p>',
      "<details><summary>展开</summary>第一行<br><u>下划线</u> <mark>高亮</mark></details>",
    ].join("\n\n");

    const { container } = renderDescription(description);

    expect(container.querySelector(".forge-markdown")).not.toBeNull();
    expect(container.textContent).not.toContain("linear-linkback");
    expect(container.textContent).not.toContain("<!--");
    expect(container.textContent).not.toContain("<p>");

    const externalLink = screen.getByRole("link", { name: "外部文档" });
    expect(externalLink).toHaveAttribute("href", "https://example.com/doc");
    expect(externalLink).toHaveAttribute("target", "_blank");
    expect(externalLink).toHaveAttribute("rel", "noreferrer");

    const anchorLink = screen.getByRole("link", { name: "跳锚点" });
    expect(anchorLink).toHaveAttribute("href", "#sec");
    expect(anchorLink).not.toHaveAttribute("target");

    expect(container.querySelector("details")).not.toBeNull();
    expect(container.querySelector("summary")).toHaveTextContent("展开");
    expect(container.querySelector("u")).toHaveTextContent("下划线");
    expect(container.querySelector("mark")).toHaveTextContent("高亮");
  });

  it("strips dangerous HTML tags, event handlers, and javascript: links", () => {
    const description = [
      "<script>alert(1)</script>",
      "<style>body{display:none}</style>",
      '<iframe src="https://evil.test"></iframe>',
      '<img src="https://example.com/safe.png" onerror="alert(1)" alt="safe">',
      '<a href="javascript:alert(1)">恶意</a>',
    ].join("\n");

    const { container } = renderDescription(description);

    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("style")).toBeNull();
    expect(container.querySelector("iframe")).toBeNull();
    const img = screen.getByRole("img", { name: "safe" });
    expect(img).toHaveAttribute("src", "https://example.com/safe.png");
    expect(img).not.toHaveAttribute("onerror");
    expect(container.querySelector("a")).toBeNull();
    const badLinkFallback = screen.getByText("恶意");
    expect(badLinkFallback.tagName).toBe("SPAN");
    expect(badLinkFallback).not.toHaveAttribute("href");
  });

  it("renders inline issue attachment tokens and temp draft tokens as asset URLs", () => {
    const image = makeImageAttachment();
    const draft = makeDraftAttachment();
    const description =
      '前文 ![架构图]({{issue-attachment:1}}) 中间 ![草图]({{issue-attachment-temp:tmp-1}}) <img src="https://redwhisk-attachment.invalid/%7B%7Bissue-attachment%3A1%7D%7D"> 后文';

    const { container } = renderDescription(description, [image, draft]);

    expect(container.querySelector(".forge-markdown")).not.toBeNull();
    const diagram = screen.getByRole("img", { name: "架构图" });
    expect(diagram).toHaveAttribute("src", "asset:///tmp/diagram.png");
    const draftImg = screen.getByRole("img", { name: "草图" });
    expect(draftImg).toHaveAttribute("src", "asset:///tmp/draft.png");
    const fallbackNamed = screen.getByRole("img", { name: "diagram.png" });
    expect(fallbackNamed).toHaveAttribute("src", "asset:///tmp/diagram.png");
  });

  it("falls back to alt text for unresolved, non-image, or pathless inline attachment tokens", () => {
    const file = makeFileAttachment();
    const nullPathDraft = makeDraftAttachment({
      token: "tmp-null-path",
      absolutePath: null,
    });
    const noPropDraft = makeDraftAttachment({ token: "tmp-no-prop" });
    delete noPropDraft.absolutePath;
    const description =
      '段落 ![缺失图]({{issue-attachment:999}}) ![文档图]({{issue-attachment:2}}) ![空路径]({{issue-attachment-temp:tmp-null-path}}) ![缺字段]({{issue-attachment-temp:tmp-no-prop}}) <img src="https://redwhisk-attachment.invalid/%7B%7Bissue-attachment%3A999%7D%7D">';

    const { container } = renderDescription(description, [
      file,
      nullPathDraft,
      noPropDraft,
    ]);

    expect(container.querySelectorAll("img")).toHaveLength(0);
    expect(screen.getByText("缺失图").tagName).toBe("SPAN");
    expect(screen.getByText("文档图").tagName).toBe("SPAN");
    expect(screen.getByText("空路径").tagName).toBe("SPAN");
    expect(screen.getByText("缺字段").tagName).toBe("SPAN");
    expect(
      Array.from(container.querySelectorAll("span")).some(
        (el) => el.textContent === "",
      ),
    ).toBe(true);
  });

  it("falls back to alt text without throwing on malformed percent-encoded attachment tokens", () => {
    const description = [
      '<img src="https://redwhisk-attachment.invalid/%" alt="bad">',
      '<img src="https://redwhisk-attachment.invalid/%E0%A4%A" alt="truncated">',
      '<img src="https://redwhisk-attachment.invalid/%">',
    ].join("\n");

    const { container } = renderDescription(description);

    expect(container.querySelectorAll("img")).toHaveLength(0);
    const badFallback = screen.getByText("bad");
    expect(badFallback.tagName).toBe("SPAN");
    const truncatedFallback = screen.getByText("truncated");
    expect(truncatedFallback.tagName).toBe("SPAN");
    expect(
      Array.from(container.querySelectorAll("span")).some(
        (el) => el.textContent === "",
      ),
    ).toBe(true);
  });

  it("does not rewrite attachment token strings outside markdown image syntax", () => {
    const image = makeImageAttachment();
    const description = "占位符说明：`{{issue-attachment:1}}` 应原样保留";

    const { container } = renderDescription(description, [image]);

    expect(container.textContent).toContain("{{issue-attachment:1}}");
    expect(container.textContent).not.toContain("redwhisk-attachment.invalid");
    expect(container.querySelector("img")).toBeNull();
  });

  it("keeps ordinary external images and degrades empty or missing src images to span", () => {
    const description = [
      "![外链图](https://example.com/pic.png)",
      '<img src="https://example.com/no-alt.png">',
      '<img src="" alt="空源图">',
      '<img src="">',
      '<img alt="无源图">',
    ].join("\n\n");

    const { container } = renderDescription(description);

    const extImg = screen.getByRole("img", { name: "外链图" });
    expect(extImg).toHaveAttribute("src", "https://example.com/pic.png");
    const imgs = container.querySelectorAll("img");
    expect(imgs).toHaveLength(2);
    expect(imgs[1]).toHaveAttribute("src", "https://example.com/no-alt.png");
    expect(imgs[1]).toHaveAttribute("alt", "");
    expect(screen.getByText("空源图").tagName).toBe("SPAN");
    expect(screen.getByText("无源图").tagName).toBe("SPAN");
    expect(
      Array.from(container.querySelectorAll("span")).some(
        (el) => el.textContent === "",
      ),
    ).toBe(true);
  });

  it("preserves standalone image, standalone file, and unreferenced non-image attachments", () => {
    const image = makeImageAttachment();
    const referencedFile = makeFileAttachment();
    const unreferencedFile = makeFileAttachment({
      id: 3,
      displayName: "notes.bin",
      kind: "generic",
      isPreviewable: false,
    });
    const unreferencedImage = makeImageAttachment({
      id: 4,
      displayName: "unused.png",
    });
    const onPreviewAttachment = vi.fn();
    const onDownloadAttachment = vi.fn();
    const description = [
      "说明正文",
      "![diagram.png]({{issue-attachment:1}})",
      "{{issue-attachment:2}}",
    ].join("\n");

    const { container } = renderDescription(
      description,
      [image, referencedFile, unreferencedFile, unreferencedImage],
      { onPreviewAttachment, onDownloadAttachment },
    );

    const standaloneImg = container.querySelector(
      "img.issue-description-attachment__image",
    );
    expect(standaloneImg).toHaveAttribute("src", "asset:///tmp/diagram.png");
    expect(screen.getByText("spec.pdf")).toBeInTheDocument();
    expect(screen.getByText("notes.bin")).toBeInTheDocument();
    expect(screen.queryByText("unused.png")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Preview spec.pdf" }));
    expect(onPreviewAttachment).toHaveBeenCalledWith(referencedFile);

    fireEvent.click(screen.getByRole("button", { name: "Download spec.pdf" }));
    expect(onDownloadAttachment).toHaveBeenCalledWith(referencedFile);

    expect(
      screen.queryByRole("button", { name: "Preview notes.bin" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Download notes.bin" }));
    expect(onDownloadAttachment).toHaveBeenCalledWith(unreferencedFile);
  });
});
