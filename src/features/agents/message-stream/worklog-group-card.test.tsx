import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../../shared/i18n/i18n";
import type { ToolCallDetail, ToolCallStatus } from "../agent-stream-types";
import type { MessageStreamEntry } from "./message-stream-types";
import type { SessionFileLinks } from "./session-file-links";
import { clearSessionImagePreviewCacheForTests } from "./use-session-image-preview";
import { WorklogGroupCard } from "./worklog-group-card";

vi.mock("../../../shared/workspace/workspace-commands", () => ({
  readSessionImagePreview: vi.fn(() => Promise.reject(new Error("not found"))),
}));

const { readSessionImagePreview } =
  await import("../../../shared/workspace/workspace-commands");
const readSessionImagePreviewMock = vi.mocked(readSessionImagePreview);

function makeToolEntry(
  id: string,
  detail: ToolCallDetail,
  overrides: {
    status?: ToolCallStatus;
    logOffset?: number;
  } = {},
): MessageStreamEntry {
  return {
    id,
    kind: "tool_call",
    item: {
      type: "tool_call",
      callId: id,
      name: detail.type,
      detail,
      status: overrides.status ?? "completed",
    },
    ...(overrides.logOffset !== undefined
      ? { logOffset: overrides.logOffset }
      : {}),
  };
}

const SESSION_LINKS: SessionFileLinks = {
  projectId: 1,
  sessionId: 42,
  workspacePath: "/workspace/repo",
  homePath: "/home/dev",
  openFilePath: () => {},
};

describe("WorklogGroupCard", () => {
  beforeEach(() => {
    readSessionImagePreviewMock.mockReset();
    readSessionImagePreviewMock.mockImplementation(() =>
      Promise.reject(new Error("not found")),
    );
    clearSessionImagePreviewCacheForTests();
  });

  it("renders collapsed by default with count summary and toggles expanded state with aria-expanded", async () => {
    const entries = [
      makeToolEntry("t1", { type: "read", path: "src/a.ts", content: "a" }),
      makeToolEntry("t2", {
        type: "shell",
        command: "pnpm test",
        output: "ok",
        exitCode: 0,
      }),
      makeToolEntry("t3", { type: "edit", path: "src/b.ts", diff: "+line" }),
    ];
    const user = userEvent.setup();

    const { container } = render(
      <I18nProvider initialLocale="zh">
        <WorklogGroupCard
          entries={entries}
          viewedImagePaths={[]}
          sessionFileLinks={SESSION_LINKS}
        />
      </I18nProvider>,
    );

    const headerBtn = screen.getByRole("button", {
      name: /3 项工具调用/,
    });
    expect(headerBtn).toHaveAttribute("aria-expanded", "false");
    expect(headerBtn).toHaveTextContent("展开");
    expect(container.querySelector(".agents-message__worklog-body")).toBeNull();
    expect(
      container.querySelector(".agents-message__worklog-images"),
    ).toBeNull();
    expect(screen.queryByText("src/a.ts")).not.toBeInTheDocument();

    await user.click(headerBtn);
    expect(headerBtn).toHaveAttribute("aria-expanded", "true");
    expect(headerBtn).toHaveTextContent("收起");
    expect(
      container.querySelector(".agents-message__worklog-body"),
    ).not.toBeNull();
    expect(screen.getByText("src/a.ts")).toBeInTheDocument();
    expect(screen.getByText("pnpm test")).toBeInTheDocument();
    expect(screen.getByText("src/b.ts")).toBeInTheDocument();

    await user.click(headerBtn);
    expect(headerBtn).toHaveAttribute("aria-expanded", "false");
    expect(container.querySelector(".agents-message__worklog-body")).toBeNull();
  });

  it("keeps viewed images strip visible even when collapsed and opens gallery lightbox on click", async () => {
    readSessionImagePreviewMock
      .mockResolvedValueOnce({
        resolvedPath: "/workspace/repo/assets/first.png",
        displayName: "first.png",
        mimeType: "image/png",
        bytesBase64: "AQID",
        sizeBytes: 3,
        width: 100,
        height: 80,
      })
      .mockResolvedValueOnce({
        resolvedPath: "/workspace/repo/assets/second.webp",
        displayName: "second.webp",
        mimeType: "image/webp",
        bytesBase64: "BAUG",
        sizeBytes: 3,
        width: 200,
        height: 120,
      });

    const entries = [
      makeToolEntry("t1", { type: "read", path: "assets/first.png" }),
      makeToolEntry("t2", { type: "write", path: "assets/second.webp" }),
    ];
    const onOpenImageLightbox = vi.fn();
    const user = userEvent.setup();

    const { container } = render(
      <I18nProvider initialLocale="en">
        <WorklogGroupCard
          entries={entries}
          viewedImagePaths={["assets/first.png", "assets/second.webp"]}
          sessionFileLinks={SESSION_LINKS}
          onOpenImageLightbox={onOpenImageLightbox}
        />
      </I18nProvider>,
    );

    const headerBtn = screen.getByRole("button", { name: /2 tool calls/ });
    expect(headerBtn).toHaveAttribute("aria-expanded", "false");
    expect(
      container.querySelector(".agents-message__worklog-images"),
    ).not.toBeNull();

    const secondBtn = await screen.findByRole("button", {
      name: "Inspect image second.webp",
    });
    expect(
      screen.getByRole("button", { name: "Inspect image first.png" }),
    ).toBeInTheDocument();

    await user.click(secondBtn);
    expect(onOpenImageLightbox).toHaveBeenCalledTimes(1);
    const [gallery, index] = onOpenImageLightbox.mock.calls[0]!;
    expect(index).toBe(1);
    expect(gallery).toHaveLength(2);
    expect(gallery.map((img: { title?: string }) => img.title)).toEqual([
      "first.png",
      "second.webp",
    ]);

    // 展开态下外露图片条依然保留
    await user.click(headerBtn);
    expect(headerBtn).toHaveAttribute("aria-expanded", "true");
    expect(
      container.querySelector(".agents-message__worklog-images"),
    ).not.toBeNull();
  });

  it("renders compact filename placeholder cards when image preview fails or sessionFileLinks is undefined", async () => {
    const entries = [
      makeToolEntry("t1", { type: "read", path: "assets/broken.png" }),
      makeToolEntry("t2", { type: "edit", path: "assets/other.jpg" }),
    ];

    const { rerender } = render(
      <I18nProvider initialLocale="en">
        <WorklogGroupCard
          entries={entries}
          viewedImagePaths={["assets/broken.png", "assets/other.jpg"]}
          sessionFileLinks={undefined}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("broken.png")).toBeInTheDocument();
    expect(screen.getByText("other.jpg")).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(readSessionImagePreviewMock).not.toHaveBeenCalled();

    rerender(
      <I18nProvider initialLocale="en">
        <WorklogGroupCard
          entries={entries}
          viewedImagePaths={["assets/broken.png", "assets/other.jpg"]}
          sessionFileLinks={SESSION_LINKS}
        />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(readSessionImagePreviewMock).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByText("broken.png")).toBeInTheDocument();
    expect(screen.getByText("other.jpg")).toBeInTheDocument();
  });

  it("handles omitted optional props safely (expandedEntryIds, entryLoadErrors, onEntryExpandedChange, onOpenImageLightbox)", async () => {
    readSessionImagePreviewMock.mockResolvedValueOnce({
      resolvedPath: "/workspace/repo/assets/ok.png",
      displayName: "ok.png",
      mimeType: "image/png",
      bytesBase64: "AQID",
      sizeBytes: 3,
      width: 50,
      height: 50,
    });
    const entries = [
      makeToolEntry("t1", {
        type: "shell",
        command: "ls",
        output: "local output",
        exitCode: 0,
      }),
      makeToolEntry("t2", { type: "read", path: "assets/ok.png" }),
    ];
    const user = userEvent.setup();

    render(
      <I18nProvider initialLocale="en">
        <WorklogGroupCard
          entries={entries}
          viewedImagePaths={["assets/ok.png"]}
          sessionFileLinks={SESSION_LINKS}
        />
      </I18nProvider>,
    );

    // Click loaded image with omitted onOpenImageLightbox: must not throw.
    const imgBtn = await screen.findByRole("button", {
      name: "Inspect image ok.png",
    });
    await user.click(imgBtn);

    // Expand group and expand child ToolCallCard locally with omitted onEntryExpandedChange / expandedEntryIds / entryLoadErrors.
    await user.click(screen.getByRole("button", { name: /2 tool calls/ }));
    expect(screen.queryByText("local output")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Shell"));
    expect(screen.getByText("local output")).toBeInTheDocument();
  });

  it("forwards entryId, logOffset, expandedEntryIds, entryLoadErrors, and onEntryExpandedChange to child ToolCallCards", async () => {
    const entries = [
      makeToolEntry(
        "call-1",
        { type: "shell", command: "echo 1" },
        { logOffset: 512 },
      ),
      makeToolEntry(
        "call-2",
        { type: "read", path: "src/b.ts", content: "const b = 2;" },
        { logOffset: 1024 },
      ),
    ];
    const onEntryExpandedChange = vi.fn();
    const user = userEvent.setup();

    render(
      <I18nProvider initialLocale="en">
        <WorklogGroupCard
          entries={entries}
          viewedImagePaths={[]}
          expandedEntryIds={["call-2"]}
          entryLoadErrors={{ "call-1": "Offset read failed" }}
          onEntryExpandedChange={onEntryExpandedChange}
          sessionFileLinks={SESSION_LINKS}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: /2 tool calls/ }));

    expect(screen.getByText("Offset read failed")).toBeInTheDocument();
    // call-2 is expanded via expandedEntryIds
    expect(screen.getByText("const b = 2;")).toBeInTheDocument();

    // Clicking call-1 invokes onEntryExpandedChange with entryId and true (compatible with logOffset lazy load)
    fireEvent.click(screen.getByText("Shell"));
    expect(onEntryExpandedChange).toHaveBeenCalledWith("call-1", true);
  });
});
