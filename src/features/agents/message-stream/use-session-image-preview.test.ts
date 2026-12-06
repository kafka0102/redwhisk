import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionFileLinks } from "./session-file-links";
import {
  classifyImageSource,
  clearSessionImagePreviewCacheForTests,
  extractUserMessageImageAttachments,
  useSessionImagePreview,
} from "./use-session-image-preview";

vi.mock("../../../shared/workspace/workspace-commands", () => ({
  readSessionImagePreview: vi.fn(),
}));

const { readSessionImagePreview } =
  await import("../../../shared/workspace/workspace-commands");
const readSessionImagePreviewMock = vi.mocked(readSessionImagePreview);

const SESSION_LINKS: SessionFileLinks = {
  projectId: 1,
  sessionId: 123,
  workspacePath: "/Users/dev/repo",
  homePath: "/Users/dev",
  openFilePath: () => {},
};

beforeEach(() => {
  clearSessionImagePreviewCacheForTests();
  readSessionImagePreviewMock.mockReset();
});

describe("classifyImageSource", () => {
  it("classifies workspace relative image path", () => {
    expect(classifyImageSource("assets/diagram.png", SESSION_LINKS)).toEqual({
      kind: "workspace",
      path: "assets/diagram.png",
      displayName: "diagram.png",
    });
  });

  it("classifies workspace absolute image path and strips line suffix", () => {
    expect(
      classifyImageSource("/Users/dev/repo/docs/shot.webp#L12", SESSION_LINKS),
    ).toEqual({
      kind: "workspace",
      path: "docs/shot.webp",
      displayName: "shot.webp",
    });
  });

  it("classifies current session agent-attachments image path across POSIX, Windows, and file URLs", () => {
    expect(
      classifyImageSource(
        "/data/app/agent-attachments/123/clip.png",
        SESSION_LINKS,
      ),
    ).toEqual({
      kind: "session-attachment",
      path: "/data/app/agent-attachments/123/clip.png",
      displayName: "clip.png",
    });

    expect(
      classifyImageSource(
        "C:\\Users\\dev\\AppData\\agent-attachments\\123\\win.jpg",
        SESSION_LINKS,
      ),
    ).toEqual({
      kind: "session-attachment",
      path: "C:\\Users\\dev\\AppData\\agent-attachments\\123\\win.jpg",
      displayName: "win.jpg",
    });

    expect(
      classifyImageSource(
        "file:///data/app/agent-attachments/123/file-shot.avif",
        SESSION_LINKS,
      ),
    ).toEqual({
      kind: "session-attachment",
      path: "/data/app/agent-attachments/123/file-shot.avif",
      displayName: "file-shot.avif",
    });
  });

  it("classifies http and https image URLs as external", () => {
    expect(
      classifyImageSource(
        "https://example.com/preview.jpg?w=600",
        SESSION_LINKS,
      ),
    ).toEqual({
      kind: "external",
      url: "https://example.com/preview.jpg?w=600",
      displayName: "preview.jpg",
    });
    expect(
      classifyImageSource("http://localhost:8080/chart.svg#top", SESSION_LINKS),
    ).toEqual({
      kind: "external",
      url: "http://localhost:8080/chart.svg#top",
      displayName: "chart.svg",
    });
  });

  it("rejects cross-session agent-attachments path", () => {
    expect(
      classifyImageSource(
        "/data/app/agent-attachments/999/secret.png",
        SESSION_LINKS,
      ).kind,
    ).toBe("rejected");
  });

  it("rejects path traversal with ..", () => {
    expect(classifyImageSource("../outside.png", SESSION_LINKS).kind).toBe(
      "rejected",
    );
    expect(
      classifyImageSource("assets/../../outside.png", SESSION_LINKS).kind,
    ).toBe("rejected");
    expect(
      classifyImageSource("/Users/dev/repo/../other/outside.png", SESSION_LINKS)
        .kind,
    ).toBe("rejected");
  });

  it("rejects javascript, data, vbscript, and non-image extensions", () => {
    expect(classifyImageSource("javascript:alert(1)", SESSION_LINKS).kind).toBe(
      "rejected",
    );
    expect(
      classifyImageSource("data:image/png;base64,AAA", SESSION_LINKS).kind,
    ).toBe("rejected");
    expect(classifyImageSource("vbscript:msgbox(1)", SESSION_LINKS).kind).toBe(
      "rejected",
    );
    expect(classifyImageSource("docs/notes.txt", SESSION_LINKS).kind).toBe(
      "rejected",
    );
  });

  it("rejects local paths when sessionFileLinks is omitted while allowing http(s)", () => {
    expect(classifyImageSource("assets/diagram.png").kind).toBe("rejected");
    expect(classifyImageSource("https://example.com/ok.png").kind).toBe(
      "external",
    );
  });
});

describe("extractUserMessageImageAttachments", () => {
  it("extracts deduplicated image attachment paths from user message text", () => {
    const text = [
      "请看一下截图 image.png",
      "[附件] clip.png: /data/app/agent-attachments/123/clip.png",
      "[附件] clip.png: /data/app/agent-attachments/123/clip.png",
      "[附件] notes.txt: /data/app/agent-attachments/123/notes.txt",
      "/data/app/agent-attachments/999/other.png",
      "assets/wireframe.webp",
    ].join("\n");

    expect(extractUserMessageImageAttachments(text, SESSION_LINKS)).toEqual([
      "/data/app/agent-attachments/123/clip.png",
      "assets/wireframe.webp",
    ]);
  });

  it("returns empty for local attachments when sessionFileLinks is omitted", () => {
    const text = "[附件] clip.png: /data/app/agent-attachments/123/clip.png";
    expect(extractUserMessageImageAttachments(text)).toEqual([]);
  });
});

describe("useSessionImagePreview", () => {
  it("loads local workspace image via readSessionImagePreview and caches by projectId:sessionId:path", async () => {
    readSessionImagePreviewMock.mockResolvedValueOnce({
      resolvedPath: "/Users/dev/repo/assets/diagram.png",
      displayName: "diagram.png",
      mimeType: "image/png",
      bytesBase64: "iVBORw0KGgo=",
      sizeBytes: 8,
      width: 320,
      height: 180,
    });

    const { result, rerender } = renderHook(
      ({ src }: { src: string }) => useSessionImagePreview(src, SESSION_LINKS),
      { initialProps: { src: "assets/diagram.png" } },
    );

    expect(result.current.status).toBe("loading");

    await waitFor(() => {
      expect(result.current.status).toBe("loaded");
    });
    expect(result.current.width).toBe(320);
    expect(result.current.height).toBe(180);
    expect(result.current.displayName).toBe("diagram.png");
    expect(result.current.url).toBeTruthy();
    expect(readSessionImagePreviewMock).toHaveBeenCalledTimes(1);
    expect(readSessionImagePreviewMock).toHaveBeenCalledWith({
      projectId: 1,
      sessionId: 123,
      path: "assets/diagram.png",
    });

    rerender({ src: "/Users/dev/repo/assets/diagram.png" });
    expect(result.current.status).toBe("loaded");
    expect(readSessionImagePreviewMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to data URL when URL.createObjectURL is unavailable", async () => {
    const originalCreateObjectURL = URL.createObjectURL;
    Object.defineProperty(URL, "createObjectURL", {
      value: undefined,
      configurable: true,
    });

    try {
      readSessionImagePreviewMock.mockResolvedValueOnce({
        resolvedPath: "/Users/dev/repo/assets/fallback.png",
        displayName: "fallback.png",
        mimeType: "image/png",
        bytesBase64: "AQID",
        sizeBytes: 3,
        width: 10,
        height: 10,
      });

      const { result } = renderHook(() =>
        useSessionImagePreview("assets/fallback.png", SESSION_LINKS),
      );

      await waitFor(() => {
        expect(result.current.status).toBe("loaded");
      });
      expect(result.current.url).toBe("data:image/png;base64,AQID");
    } finally {
      Object.defineProperty(URL, "createObjectURL", {
        value: originalCreateObjectURL,
        configurable: true,
      });
    }
  });

  it("returns error state when readSessionImagePreview fails", async () => {
    readSessionImagePreviewMock.mockRejectedValueOnce(new Error("not found"));

    const { result } = renderHook(() =>
      useSessionImagePreview("assets/missing.png", SESSION_LINKS),
    );

    await waitFor(() => {
      expect(result.current.status).toBe("error");
    });
    expect(result.current.url).toBeNull();
  });
});
