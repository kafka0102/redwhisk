import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { HtmlPrototypeCard } from "./html-prototype-card";
import { HTML_PREVIEW_HEIGHT_MESSAGE_TYPE } from "./html-prototype-utils";
import type { SessionFileLinks } from "./session-file-links";

vi.mock("../../../shared/workspace/workspace-commands", () => ({
  readProjectWorktreeFile: vi.fn(),
}));

vi.mock("../../../shared/workspace/open-html-in-browser", async () => {
  const actual = await vi.importActual<
    typeof import("../../../shared/workspace/open-html-in-browser")
  >("../../../shared/workspace/open-html-in-browser");
  return {
    ...actual,
    openHtmlInBrowser: vi.fn(),
  };
});

const { readProjectWorktreeFile } =
  await import("../../../shared/workspace/workspace-commands");
const readFileMock = vi.mocked(readProjectWorktreeFile);

const { openHtmlInBrowser } =
  await import("../../../shared/workspace/open-html-in-browser");
const openHtmlInBrowserMock = vi.mocked(openHtmlInBrowser);

const BASE_LINKS: SessionFileLinks = {
  projectId: 1,
  sessionId: 10,
  workspacePath: "/Users/tester/repo",
  homePath: "/Users/tester",
  openFilePath: () => {},
};

function makeWorkspaceContent(
  overrides: Partial<{
    content: string;
    isBinary: boolean;
    isTooLarge: boolean;
  }> = {},
) {
  return {
    filePath: "docs/prototype.html",
    language: "html",
    content: "<div>Workspace Proto</div>",
    modifiedAt: null,
    sizeBytes: 24,
    isBinary: false,
    isTooLarge: false,
    previewKind: null,
    previewBytesBase64: "",
    ...overrides,
  };
}

function extractFrameIdFromSrcDoc(srcDoc: string): string {
  const match = /var frameId = ("[^"]+");/.exec(srcDoc);
  expect(match).not.toBeNull();
  return JSON.parse(match![1]) as string;
}

beforeEach(() => {
  readFileMock.mockReset();
  openHtmlInBrowserMock.mockReset();
  openHtmlInBrowserMock.mockResolvedValue(true);
});

describe("HtmlPrototypeCard", () => {
  it("renders inline html with default title when title prop is omitted and strict sandbox without allow-same-origin", () => {
    const { container } = render(
      <HtmlPrototypeCard
        source={{ kind: "inline", html: "<section>Inline</section>" }}
      />,
    );

    expect(screen.getByText("HTML prototype preview")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Open in browser" }),
    ).not.toBeInTheDocument();

    const iframe = container.querySelector("iframe");
    expect(iframe).not.toBeNull();
    expect(iframe).toHaveAttribute("sandbox", "allow-scripts allow-forms");
    expect(iframe?.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(iframe?.getAttribute("srcdoc")).toContain(
      "<section>Inline</section>",
    );
    expect(iframe).toHaveStyle({ height: "280px" });
  });

  it("renders custom inline title when provided", () => {
    render(
      <HtmlPrototypeCard
        source={{
          kind: "inline",
          html: "<p>Custom</p>",
          title: "custom-card.html",
        }}
      />,
    );

    expect(screen.getByText("custom-card.html")).toBeInTheDocument();
  });

  it("updates iframe height only when postMessage matches source, type, and frameId, and clamps to [120, 560]", () => {
    const { container } = render(
      <HtmlPrototypeCard
        source={{ kind: "inline", html: "<p>Resize</p>", title: "resize.html" }}
      />,
    );

    const iframe = container.querySelector("iframe") as HTMLIFrameElement;
    const frameId = extractFrameIdFromSrcDoc(
      iframe.getAttribute("srcdoc") ?? "",
    );
    const frameWindow = iframe.contentWindow;
    expect(frameWindow).not.toBeNull();

    // Wrong source should be ignored
    fireEvent(
      window,
      new MessageEvent("message", {
        source: window,
        data: {
          type: HTML_PREVIEW_HEIGHT_MESSAGE_TYPE,
          frameId,
          height: 400,
        },
      }),
    );
    expect(iframe).toHaveStyle({ height: "280px" });

    // Wrong type should be ignored
    fireEvent(
      window,
      new MessageEvent("message", {
        source: frameWindow,
        data: {
          type: "other-type",
          frameId,
          height: 400,
        },
      }),
    );
    expect(iframe).toHaveStyle({ height: "280px" });

    // Wrong frameId should be ignored
    fireEvent(
      window,
      new MessageEvent("message", {
        source: frameWindow,
        data: {
          type: HTML_PREVIEW_HEIGHT_MESSAGE_TYPE,
          frameId: "wrong-frame",
          height: 400,
        },
      }),
    );
    expect(iframe).toHaveStyle({ height: "280px" });

    // Non-numeric height should be ignored
    fireEvent(
      window,
      new MessageEvent("message", {
        source: frameWindow,
        data: {
          type: HTML_PREVIEW_HEIGHT_MESSAGE_TYPE,
          frameId,
          height: "400",
        },
      }),
    );
    expect(iframe).toHaveStyle({ height: "280px" });

    // Matching message updates and clamps max
    fireEvent(
      window,
      new MessageEvent("message", {
        source: frameWindow,
        data: {
          type: HTML_PREVIEW_HEIGHT_MESSAGE_TYPE,
          frameId,
          height: 999,
        },
      }),
    );
    expect(iframe).toHaveStyle({ height: "560px" });

    // Matching message clamps min
    fireEvent(
      window,
      new MessageEvent("message", {
        source: frameWindow,
        data: {
          type: HTML_PREVIEW_HEIGHT_MESSAGE_TYPE,
          frameId,
          height: 40,
        },
      }),
    );
    expect(iframe).toHaveStyle({ height: "120px" });
  });

  it("loads workspace file, displays basename, opens in browser, and shows error when open fails", async () => {
    readFileMock.mockResolvedValueOnce(makeWorkspaceContent());
    openHtmlInBrowserMock.mockResolvedValueOnce(false);
    const user = userEvent.setup();

    render(
      <HtmlPrototypeCard
        source={{
          kind: "workspace",
          filePath: "docs/nested/prototype.html",
          sessionFileLinks: BASE_LINKS,
        }}
      />,
    );

    expect(screen.getByText("prototype.html")).toBeInTheDocument();
    expect(screen.getByText("Loading HTML preview…")).toBeInTheDocument();

    await waitFor(() => {
      const iframe = document.querySelector("iframe");
      expect(iframe).not.toBeNull();
      expect(iframe?.getAttribute("srcdoc")).toContain(
        "<div>Workspace Proto</div>",
      );
    });

    const openBtn = screen.getByRole("button", { name: "Open in browser" });
    await user.click(openBtn);
    expect(openHtmlInBrowserMock).toHaveBeenCalledWith(
      "/Users/tester/repo",
      "docs/nested/prototype.html",
    );
    expect(
      await screen.findByText("Could not open this file in the browser."),
    ).toBeInTheDocument();
  });

  it("hides open-in-browser button when workspacePath is null", async () => {
    readFileMock.mockResolvedValueOnce(makeWorkspaceContent());

    render(
      <HtmlPrototypeCard
        source={{
          kind: "workspace",
          filePath: "docs/prototype.html",
          sessionFileLinks: { ...BASE_LINKS, workspacePath: null },
        }}
      />,
    );

    await waitFor(() => {
      expect(document.querySelector("iframe")).not.toBeNull();
    });
    expect(
      screen.queryByRole("button", { name: "Open in browser" }),
    ).not.toBeInTheDocument();
  });

  it("handles isTooLarge, isBinary, and request failure states for workspace files", async () => {
    readFileMock.mockResolvedValueOnce(
      makeWorkspaceContent({ isTooLarge: true }),
    );
    const { rerender } = render(
      <HtmlPrototypeCard
        source={{
          kind: "workspace",
          filePath: "docs/large.html",
          sessionFileLinks: BASE_LINKS,
        }}
      />,
    );

    expect(
      await screen.findByText(
        "HTML file is too large or binary to preview inline",
      ),
    ).toBeInTheDocument();
    expect(document.querySelector("iframe")).toBeNull();

    readFileMock.mockResolvedValueOnce(
      makeWorkspaceContent({ isBinary: true }),
    );
    rerender(
      <HtmlPrototypeCard
        source={{
          kind: "workspace",
          filePath: "docs/binary.html",
          sessionFileLinks: BASE_LINKS,
        }}
      />,
    );
    expect(
      await screen.findByText(
        "HTML file is too large or binary to preview inline",
      ),
    ).toBeInTheDocument();

    readFileMock.mockRejectedValueOnce(new Error("read error"));
    rerender(
      <HtmlPrototypeCard
        source={{
          kind: "workspace",
          filePath: "docs/broken.html",
          sessionFileLinks: BASE_LINKS,
        }}
      />,
    );
    expect(
      await screen.findByText("Failed to load HTML preview"),
    ).toBeInTheDocument();
  });

  it("opens fullscreen dialog with strict sandbox and closes on unmodified Escape, backdrop click, or close button", async () => {
    const user = userEvent.setup();
    render(
      <HtmlPrototypeCard
        source={{
          kind: "inline",
          html: "<p>Dialog Test</p>",
          title: "dialog.html",
        }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Fullscreen" }));

    const dialog = screen.getByRole("dialog", { name: "dialog.html" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const dialogIframe = dialog.querySelector("iframe");
    expect(dialogIframe).not.toBeNull();
    expect(dialogIframe).toHaveAttribute(
      "sandbox",
      "allow-scripts allow-forms",
    );
    expect(dialogIframe?.getAttribute("sandbox")).not.toContain(
      "allow-same-origin",
    );

    // Modified Escape should NOT close
    fireEvent.keyDown(window, { key: "Escape", shiftKey: true });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape", metaKey: true });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape", ctrlKey: true });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape", altKey: true });
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    // Unmodified Escape closes
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Reopen and verify clicking inside panel does NOT close, while backdrop click closes
    await user.click(screen.getByRole("button", { name: "Fullscreen" }));
    fireEvent.click(screen.getByRole("dialog", { name: "dialog.html" }));
    expect(
      screen.getByRole("dialog", { name: "dialog.html" }),
    ).toBeInTheDocument();

    const backdrop = document.querySelector(
      ".agents-message__html-dialog-backdrop",
    ) as HTMLElement;
    fireEvent.click(backdrop);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Reopen and close by close button
    await user.click(screen.getByRole("button", { name: "Fullscreen" }));
    await user.click(
      screen.getByRole("button", { name: "Close HTML preview" }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
