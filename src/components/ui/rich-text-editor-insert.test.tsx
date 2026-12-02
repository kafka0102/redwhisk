import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  RichTextEditor,
  type RichTextAttachment,
  type RichTextEditorLabels,
} from "./rich-text-editor";

const labels: RichTextEditorLabels = {
  attachFile: "Add attachment",
  bold: "Bold",
  clearFormatting: "Clear formatting",
  codeBlock: "Code block",
  quote: "Quote",
  heading: "Heading",
  image: "Insert image",
  normalText: "Normal text",
  headingOne: "Heading 1",
  headingTwo: "Heading 2",
  orderedList: "Ordered list",
  previewAttachment: (displayName) => `Preview ${displayName}`,
  downloadAttachment: (displayName) => `Download ${displayName}`,
  removeAttachment: (displayName) => `Remove ${displayName}`,
  unorderedList: "Unordered list",
};

describe("RichTextEditor image embed", () => {
  const originalGetBoundingClientRect = Range.prototype.getBoundingClientRect;

  beforeEach(() => {
    cleanup();
    document.body.innerHTML = "";
    Range.prototype.getBoundingClientRect = () =>
      ({
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        bottom: 0,
        right: 0,
        width: 0,
        height: 0,
        toJSON() {
          return {};
        },
      }) as DOMRect;
  });

  afterEach(() => {
    Range.prototype.getBoundingClientRect = originalGetBoundingClientRect;
  });

  it("preserves asset:// image source after upload instead of sanitizing it to //:0", async () => {
    const imageSrc =
      "asset://localhost/%2FUsers%2Fme%2F.redwhisk%2Fscreenshot.png";
    const imageAttachment: RichTextAttachment = {
      token: "img-asset",
      displayName: "screenshot.png",
      kind: "image",
      markdownToken: "{{issue-attachment-temp:img-asset}}",
      isPreviewable: true,
      imageSrc,
    };
    const onUploadImage = vi.fn().mockResolvedValue(imageAttachment);

    const { container } = render(
      <RichTextEditor
        ariaLabel="Description"
        labels={labels}
        placeholder="Describe"
        value=""
        onChange={vi.fn()}
        onUploadImage={onUploadImage}
      />,
    );

    await waitFor(() => {
      expect(container.querySelector(".ql-editor")).toBeTruthy();
    });

    await act(async () => {
      screen.getByRole("button", { name: "Insert image" }).click();
      await vi.waitFor(() => expect(onUploadImage).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    const img = container.querySelector<HTMLImageElement>(".ql-editor img");
    expect(img).not.toBeNull();
    // Quill 内置 image blot 会把 asset:// 清洗成 //:0；自定义 blot 必须保留原 src。
    expect(img?.getAttribute("src")).toBe(imageSrc);
  });

  it("strips pasted HTML inline styles and renders inline code inside .ql-snow surface", async () => {
    const handleChange = vi.fn();
    const { container } = render(
      <RichTextEditor
        ariaLabel="Description"
        labels={labels}
        placeholder="Describe"
        value=""
        onChange={handleChange}
      />,
    );

    await waitFor(() => {
      expect(container.querySelector(".ql-editor")).toBeTruthy();
    });

    const surface = container.querySelector(".rich-text-editor__surface");
    const editor = container.querySelector(".ql-editor");
    expect(surface).toHaveClass("ql-container", "ql-snow");
    expect(editor).not.toBeNull();

    const pasteEvent = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, "clipboardData", {
      value: {
        getData: (type: string) => {
          if (type === "text/plain") {
            return "前缀 `inline_code` 后缀";
          }
          if (type === "text/html") {
            return '<p>前缀 <code style="background-color:#ffffff;color:#000000">inline_code</code> 后缀</p>';
          }
          return "";
        },
      },
      configurable: true,
    });

    await act(async () => {
      editor?.dispatchEvent(pasteEvent);
    });

    expect(pasteEvent.defaultPrevented).toBe(true);
    const code = container.querySelector(
      ".rich-text-editor__surface.ql-snow .ql-editor code",
    );
    expect(code).not.toBeNull();
    expect(code?.textContent).toBe("inline_code");
    expect(code).not.toHaveAttribute("style");
  });
});
