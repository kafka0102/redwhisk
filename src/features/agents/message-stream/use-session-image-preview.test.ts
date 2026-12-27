import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionFileLinks } from "./session-file-links";
import {
  classifyImageSource,
  classifyIssueAttachmentPath,
  clearSessionImagePreviewCacheForTests,
  extractUserMessageImageAttachments,
  resolveUserMessageAttachments,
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
  issueNumber: 641,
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

  it("allows current issue attachments and rejects cross-issue, standalone, relative, dir-only, and traversal paths", () => {
    expect(
      classifyImageSource(
        "/data/app/issues/641/attachments/diagram.png",
        SESSION_LINKS,
      ),
    ).toEqual({
      kind: "session-attachment",
      path: "/data/app/issues/641/attachments/diagram.png",
      displayName: "diagram.png",
    });
    expect(
      classifyImageSource(
        "C:\\data\\app\\issues\\641\\attachments\\win.png",
        SESSION_LINKS,
      ),
    ).toEqual({
      kind: "session-attachment",
      path: "C:\\data\\app\\issues\\641\\attachments\\win.png",
      displayName: "win.png",
    });
    expect(
      classifyImageSource(
        "/data/app/issues/999/attachments/diagram.png",
        SESSION_LINKS,
      ),
    ).toEqual({ kind: "rejected", reason: "cross-issue-attachment" });
    expect(
      classifyImageSource("/data/app/issues/641/attachments/diagram.png", {
        ...SESSION_LINKS,
        issueNumber: null,
      }),
    ).toEqual({ kind: "rejected", reason: "cross-issue-attachment" });
    expect(
      classifyImageSource("/data/app/issues/641/attachments/diagram.png", {
        ...SESSION_LINKS,
        issueNumber: undefined,
      }),
    ).toEqual({ kind: "rejected", reason: "cross-issue-attachment" });
    expect(
      classifyImageSource("issues/641/attachments/diagram.png", SESSION_LINKS),
    ).toEqual({ kind: "rejected", reason: "cross-issue-attachment" });
    expect(
      classifyImageSource(
        "/data/app/issues/641/attachments/../../999/attachments/diagram.png",
        SESSION_LINKS,
      ),
    ).toEqual({ kind: "rejected", reason: "path-traversal" });

    expect(
      classifyIssueAttachmentPath("/data/app/issues/641/attachments", 641),
    ).toEqual({ matched: true, allowed: false });
    expect(
      classifyIssueAttachmentPath("/data/app/issues/641/other/a.png", 641),
    ).toEqual({ matched: false });
    expect(
      classifyIssueAttachmentPath("/data/app/other/641/attachments/a.png", 641),
    ).toEqual({ matched: false });
    expect(
      classifyIssueAttachmentPath(
        "/data/app/issues/null/attachments/a.png",
        null,
      ),
    ).toEqual({ matched: true, allowed: false });
  });
});

describe("resolveUserMessageAttachments", () => {
  it("prioritizes structured attachments, supplements legacy text images, and deduplicates images and files", () => {
    const resolved = resolveUserMessageAttachments(
      {
        text: [
          "/Users/dev/repo/assets/diagram.png",
          "https://example.com/hero.png",
          "[附件] shadowed.png: /data/app/agent-attachments/123/shadowed.png",
          "assets/legacy.webp",
        ].join("\n"),
        attachments: [
          {
            path: "   ",
            displayName: "empty.png",
            kind: "image",
          },
          {
            path: "assets/diagram.png",
            displayName: "结构化架构图.png",
            kind: "image",
          },
          {
            path: "assets\\diagram.png",
            displayName: "重复架构图.png",
            kind: "image",
          },
          {
            path: "/Users/dev/repo/assets/diagram.png",
            displayName: "绝对路径重复图.png",
            kind: "image",
          },
          {
            path: "https://example.com/hero.png",
            displayName: "头图.png",
            kind: "image",
          },
          {
            path: "/data/app/agent-attachments/123/shadowed.png",
            displayName: "shadowed.pdf",
            kind: "pdf",
          },
          {
            path: "/data/app/agent-attachments/123/spec.pdf",
            displayName: "spec.pdf",
            kind: "pdf",
          },
          {
            path: "/data/app/agent-attachments/123/spec.pdf",
            displayName: "spec-dup.pdf",
            kind: "pdf",
          },
          {
            path: "/data/app/issues/641/attachments/missing-preview.png",
            displayName: "已落盘原名.png",
            kind: "image",
          },
        ],
      },
      SESSION_LINKS,
    );

    expect(resolved).toEqual({
      images: [
        { path: "assets/diagram.png", displayName: "结构化架构图.png" },
        { path: "https://example.com/hero.png", displayName: "头图.png" },
        {
          path: "/data/app/issues/641/attachments/missing-preview.png",
          displayName: "已落盘原名.png",
        },
        { path: "assets/legacy.webp", displayName: "legacy.webp" },
      ],
      files: [
        {
          path: "/data/app/agent-attachments/123/shadowed.png",
          displayName: "shadowed.pdf",
          kind: "pdf",
        },
        {
          path: "/data/app/agent-attachments/123/spec.pdf",
          displayName: "spec.pdf",
          kind: "pdf",
        },
      ],
    });
  });

  it("keeps structured attachments even when sessionFileLinks is omitted", () => {
    const resolved = resolveUserMessageAttachments({
      text: "",
      attachments: [
        {
          path: "/data/app/issues/641/attachments/shot.png",
          displayName: "shot.png",
          kind: "image",
        },
      ],
    });

    expect(resolved).toEqual({
      images: [
        {
          path: "/data/app/issues/641/attachments/shot.png",
          displayName: "shot.png",
        },
      ],
      files: [],
    });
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
