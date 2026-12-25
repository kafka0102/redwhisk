import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { HtmlPrototypeCard } from "./html-prototype-card";
import {
  createInlineHtmlCardKey,
  HTML_PREVIEW_HEIGHT_MESSAGE_TYPE,
} from "./html-prototype-utils";
import { MessageStreamActiveContext } from "./message-stream-active-context";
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

const BASE_LINKS: SessionFileLinks = {
  projectId: 1,
  sessionId: 10,
  workspacePath: "/Users/tester/repo",
  homePath: "/Users/tester",
  openFilePath: () => {},
};

function makeWorkspaceContent(content: string) {
  return {
    filePath: "docs/prototype.html",
    language: "html",
    content,
    modifiedAt: null,
    sizeBytes: content.length,
    isBinary: false,
    isTooLarge: false,
    previewKind: null,
    previewBytesBase64: "",
  };
}

function extractFrameIdFromSrcDoc(srcDoc: string): string {
  const match = /var frameId = ("[^"]+");/.exec(srcDoc);
  expect(match).not.toBeNull();
  return JSON.parse(match![1]) as string;
}

describe("createInlineHtmlCardKey", () => {
  it("返回确定性的短键并区分同长度不同内容", () => {
    const longHtml = `<section>${"a".repeat(50_000)}</section>`;
    const key1 = createInlineHtmlCardKey(longHtml);
    const key2 = createInlineHtmlCardKey(longHtml);

    expect(key1).toBe(key2);
    expect(key1).toMatch(/^inline:50019:[0-9a-f]{8}:[0-9a-f]{8}$/);
    expect(key1.length).toBeLessThan(40);

    expect(createInlineHtmlCardKey("<div>alpha</div>")).not.toBe(
      createInlineHtmlCardKey("<div>bravo</div>"),
    );
  });
});

describe("HtmlPrototypeCard isActive 后台卸载与恢复", () => {
  beforeEach(() => {
    readFileMock.mockReset();
  });

  it("isActive=false 时卸载内联 iframe 并保留已测量高度占位，切回后恢复", () => {
    const { container, rerender } = render(
      <MessageStreamActiveContext.Provider value={true}>
        <HtmlPrototypeCard
          source={{
            kind: "inline",
            html: "<section>Inline Active</section>",
            title: "inline.html",
          }}
        />
      </MessageStreamActiveContext.Provider>,
    );

    const iframe = container.querySelector("iframe") as HTMLIFrameElement;
    expect(iframe).not.toBeNull();
    const frameId = extractFrameIdFromSrcDoc(
      iframe.getAttribute("srcdoc") ?? "",
    );

    fireEvent(
      window,
      new MessageEvent("message", {
        source: iframe.contentWindow,
        data: {
          type: HTML_PREVIEW_HEIGHT_MESSAGE_TYPE,
          frameId,
          height: 420,
        },
      }),
    );
    expect(iframe).toHaveStyle({ height: "420px" });

    rerender(
      <MessageStreamActiveContext.Provider value={false}>
        <HtmlPrototypeCard
          source={{
            kind: "inline",
            html: "<section>Inline Active</section>",
            title: "inline.html",
          }}
        />
      </MessageStreamActiveContext.Provider>,
    );

    expect(container.querySelector("iframe")).toBeNull();
    const placeholder = screen.getByTestId("html-prototype-card-placeholder");
    expect(placeholder).toHaveClass("agents-message__html-card-placeholder");
    expect(placeholder).toHaveAttribute("aria-hidden", "true");
    expect(placeholder).toHaveStyle({ height: "420px" });
    expect(screen.getByRole("button", { name: "Fullscreen" })).toBeDisabled();

    rerender(
      <MessageStreamActiveContext.Provider value={true}>
        <HtmlPrototypeCard
          source={{
            kind: "inline",
            html: "<section>Inline Active</section>",
            title: "inline.html",
          }}
        />
      </MessageStreamActiveContext.Provider>,
    );

    expect(
      screen.queryByTestId("html-prototype-card-placeholder"),
    ).not.toBeInTheDocument();
    const restoredIframe = container.querySelector("iframe");
    expect(restoredIframe).not.toBeNull();
    expect(restoredIframe).toHaveStyle({ height: "420px" });
    expect(restoredIframe?.getAttribute("srcdoc")).toContain(
      "<section>Inline Active</section>",
    );
  });

  it("isActive=false 注销 window.message 监听，切回后重新注册并响应新高度", () => {
    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");

    try {
      const { container, rerender } = render(
        <MessageStreamActiveContext.Provider value={true}>
          <HtmlPrototypeCard
            source={{
              kind: "inline",
              html: "<p>Listener</p>",
              title: "listener.html",
            }}
          />
        </MessageStreamActiveContext.Provider>,
      );

      const messageAddsInitial = addSpy.mock.calls.filter(
        ([type]) => type === "message",
      ).length;
      expect(messageAddsInitial).toBe(1);

      rerender(
        <MessageStreamActiveContext.Provider value={false}>
          <HtmlPrototypeCard
            source={{
              kind: "inline",
              html: "<p>Listener</p>",
              title: "listener.html",
            }}
          />
        </MessageStreamActiveContext.Provider>,
      );

      const messageRemoves = removeSpy.mock.calls.filter(
        ([type]) => type === "message",
      ).length;
      expect(messageRemoves).toBe(1);

      rerender(
        <MessageStreamActiveContext.Provider value={true}>
          <HtmlPrototypeCard
            source={{
              kind: "inline",
              html: "<p>Listener</p>",
              title: "listener.html",
            }}
          />
        </MessageStreamActiveContext.Provider>,
      );

      const messageAddsAfterRestore = addSpy.mock.calls.filter(
        ([type]) => type === "message",
      ).length;
      expect(messageAddsAfterRestore).toBe(2);

      const restoredIframe = container.querySelector(
        "iframe",
      ) as HTMLIFrameElement;
      const frameId = extractFrameIdFromSrcDoc(
        restoredIframe.getAttribute("srcdoc") ?? "",
      );
      fireEvent(
        window,
        new MessageEvent("message", {
          source: restoredIframe.contentWindow,
          data: {
            type: HTML_PREVIEW_HEIGHT_MESSAGE_TYPE,
            frameId,
            height: 360,
          },
        }),
      );
      expect(restoredIframe).toHaveStyle({ height: "360px" });
    } finally {
      addSpy.mockRestore();
      removeSpy.mockRestore();
    }
  });

  it("isActive=false 阻断后台工作区读取；切回同 requestKey 不重拉，变更 requestKey 后重新拉取", async () => {
    readFileMock.mockResolvedValueOnce(
      makeWorkspaceContent("<div>First Proto</div>"),
    );

    const { rerender } = render(
      <MessageStreamActiveContext.Provider value={false}>
        <HtmlPrototypeCard
          source={{
            kind: "workspace",
            filePath: "docs/proto-a.html",
            sessionFileLinks: BASE_LINKS,
          }}
        />
      </MessageStreamActiveContext.Provider>,
    );

    expect(readFileMock).not.toHaveBeenCalled();

    rerender(
      <MessageStreamActiveContext.Provider value={true}>
        <HtmlPrototypeCard
          source={{
            kind: "workspace",
            filePath: "docs/proto-a.html",
            sessionFileLinks: BASE_LINKS,
          }}
        />
      </MessageStreamActiveContext.Provider>,
    );

    expect(readFileMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Fullscreen" })).toBeDisabled();

    await waitFor(() => {
      const iframe = document.querySelector("iframe");
      expect(iframe?.getAttribute("srcdoc")).toContain(
        "<div>First Proto</div>",
      );
    });

    rerender(
      <MessageStreamActiveContext.Provider value={false}>
        <HtmlPrototypeCard
          source={{
            kind: "workspace",
            filePath: "docs/proto-a.html",
            sessionFileLinks: BASE_LINKS,
          }}
        />
      </MessageStreamActiveContext.Provider>,
    );
    expect(document.querySelector("iframe")).toBeNull();
    expect(
      screen.getByTestId("html-prototype-card-placeholder"),
    ).toBeInTheDocument();

    rerender(
      <MessageStreamActiveContext.Provider value={true}>
        <HtmlPrototypeCard
          source={{
            kind: "workspace",
            filePath: "docs/proto-a.html",
            sessionFileLinks: BASE_LINKS,
          }}
        />
      </MessageStreamActiveContext.Provider>,
    );
    expect(readFileMock).toHaveBeenCalledTimes(1);
    expect(document.querySelector("iframe")?.getAttribute("srcdoc")).toContain(
      "<div>First Proto</div>",
    );

    // 切离后更换 filePath 不应立即发 IPC；激活后再拉取新文件
    rerender(
      <MessageStreamActiveContext.Provider value={false}>
        <HtmlPrototypeCard
          source={{
            kind: "workspace",
            filePath: "docs/proto-b.html",
            sessionFileLinks: BASE_LINKS,
          }}
        />
      </MessageStreamActiveContext.Provider>,
    );
    expect(readFileMock).toHaveBeenCalledTimes(1);

    readFileMock.mockResolvedValueOnce(
      makeWorkspaceContent("<div>Second Proto</div>"),
    );
    rerender(
      <MessageStreamActiveContext.Provider value={true}>
        <HtmlPrototypeCard
          source={{
            kind: "workspace",
            filePath: "docs/proto-b.html",
            sessionFileLinks: BASE_LINKS,
          }}
        />
      </MessageStreamActiveContext.Provider>,
    );
    await waitFor(() => {
      expect(
        document.querySelector("iframe")?.getAttribute("srcdoc"),
      ).toContain("<div>Second Proto</div>");
    });
    expect(readFileMock).toHaveBeenCalledTimes(2);
  });

  it("isActive=false 隐藏全屏弹窗，切回后恢复显示", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <MessageStreamActiveContext.Provider value={true}>
        <HtmlPrototypeCard
          source={{
            kind: "inline",
            html: "<p>Dialog Active</p>",
            title: "dialog-active.html",
          }}
        />
      </MessageStreamActiveContext.Provider>,
    );

    await user.click(screen.getByRole("button", { name: "Fullscreen" }));
    expect(
      screen.getByRole("dialog", { name: "dialog-active.html" }),
    ).toBeInTheDocument();

    rerender(
      <MessageStreamActiveContext.Provider value={false}>
        <HtmlPrototypeCard
          source={{
            kind: "inline",
            html: "<p>Dialog Active</p>",
            title: "dialog-active.html",
          }}
        />
      </MessageStreamActiveContext.Provider>,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.querySelector("iframe")).toBeNull();

    rerender(
      <MessageStreamActiveContext.Provider value={true}>
        <HtmlPrototypeCard
          source={{
            kind: "inline",
            html: "<p>Dialog Active</p>",
            title: "dialog-active.html",
          }}
        />
      </MessageStreamActiveContext.Provider>,
    );
    expect(
      screen.getByRole("dialog", { name: "dialog-active.html" }),
    ).toBeInTheDocument();
  });

  it("全屏打开后切到未加载完成的工作区文件（loadedHtml 为 null）时不渲染弹窗", async () => {
    const user = userEvent.setup();
    readFileMock.mockResolvedValueOnce(
      makeWorkspaceContent("<div>Loaded Proto</div>"),
    );
    const { rerender } = render(
      <MessageStreamActiveContext.Provider value={true}>
        <HtmlPrototypeCard
          source={{
            kind: "workspace",
            filePath: "docs/loaded.html",
            sessionFileLinks: BASE_LINKS,
          }}
        />
      </MessageStreamActiveContext.Provider>,
    );

    await waitFor(() => {
      expect(document.querySelector("iframe")).not.toBeNull();
    });
    await user.click(screen.getByRole("button", { name: "Fullscreen" }));
    expect(
      screen.getByRole("dialog", { name: "loaded.html" }),
    ).toBeInTheDocument();

    readFileMock.mockReturnValueOnce(new Promise(() => {}));
    rerender(
      <MessageStreamActiveContext.Provider value={true}>
        <HtmlPrototypeCard
          source={{
            kind: "workspace",
            filePath: "docs/pending.html",
            sessionFileLinks: BASE_LINKS,
          }}
        />
      </MessageStreamActiveContext.Provider>,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
