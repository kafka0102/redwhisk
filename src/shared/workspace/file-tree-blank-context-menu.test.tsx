import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/i18n";
import { FileTreeBlankContextMenu } from "./file-tree-blank-context-menu";
import type { FileTreeEntryCreateInput } from "./file-tree-create-draft";
import { FileTreePanel } from "./file-tree-panel";
import * as scrollOffsetModule from "./file-tree-scroll-offset";
import type { FileTreePathTransferInput } from "./use-file-tree-path-edit";
import type { WorkspaceFileTreeNode } from "./workspace-commands";

vi.mock("@tauri-apps/plugin-opener", () => ({
  openPath: vi.fn(),
  revealItemInDir: vi.fn(),
}));

vi.mock("../toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
    update: vi.fn(),
  },
}));

const nestedFile: WorkspaceFileTreeNode = {
  id: "src/nested.ts",
  isIgnored: false,
  kind: "file",
  name: "nested.ts",
  path: "src/nested.ts",
};

const srcDirectory: WorkspaceFileTreeNode = {
  id: "src",
  isIgnored: false,
  kind: "directory",
  name: "src",
  path: "src",
  children: [nestedFile],
};

const rootFile: WorkspaceFileTreeNode = {
  id: "README.md",
  isIgnored: false,
  kind: "file",
  name: "README.md",
  path: "README.md",
};

interface RenderTreeOptions {
  errorMessage?: string | null;
  fileTree?: WorkspaceFileTreeNode[];
  isLoading?: boolean;
  onCreateEntry?: (input: FileTreeEntryCreateInput) => Promise<void>;
  onTransferEntry?: (input: FileTreePathTransferInput) => Promise<void>;
  workspacePath?: string | null;
}

function renderTree(options: RenderTreeOptions = {}) {
  const hasOnCreateEntry = Object.prototype.hasOwnProperty.call(
    options,
    "onCreateEntry",
  );
  const {
    errorMessage = null,
    fileTree = [srcDirectory, rootFile],
    isLoading = false,
    onTransferEntry,
    workspacePath = "/repo",
  } = options;
  const onCreateEntry = hasOnCreateEntry
    ? options.onCreateEntry
    : vi.fn(async () => undefined);
  const view = render(
    <I18nProvider fixedLocale="en">
      <FileTreePanel
        errorMessage={errorMessage}
        fileTree={fileTree}
        initialOpenState={{ src: true }}
        isLoading={isLoading}
        onCreateEntry={onCreateEntry}
        onOpenFile={() => {}}
        onTransferEntry={onTransferEntry}
        workspacePath={workspacePath}
      />
    </I18nProvider>,
  );
  return { ...view, onCreateEntry, onTransferEntry };
}

function dispatchContextMenu(
  target: Node,
  init: MouseEventInit = { clientX: 80, clientY: 120 },
): MouseEvent {
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

function getMenuItemNames(): string[] {
  return screen
    .queryAllByRole("menuitem")
    .map((item) => item.textContent?.trim() ?? "");
}

function hasMenuTargetClass(container: HTMLElement): boolean {
  return container.querySelector('[class*="--menu-target"]') !== null;
}

describe("file tree blank context menu", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    );
  });

  it("opens blank menu on viewport with create items only when onTransferEntry is omitted", async () => {
    const { container } = renderTree({ onTransferEntry: undefined });
    const viewport = container.querySelector(".session-file-tree__viewport");
    expect(viewport).not.toBeNull();

    const event = dispatchContextMenu(viewport as Element);
    expect(event.defaultPrevented).toBe(true);
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    expect(getMenuItemNames()).toEqual(["New File", "New Folder"]);
    expect(screen.queryAllByRole("separator")).toHaveLength(0);
    expect(hasMenuTargetClass(container)).toBe(false);
  });

  it("shows separator and disabled Paste when onTransferEntry is provided without clipboard", async () => {
    const onTransferEntry = vi.fn(async () => undefined);
    const { container } = renderTree({ onTransferEntry });
    const viewport = container.querySelector(".session-file-tree__viewport");
    expect(viewport).not.toBeNull();

    const event = dispatchContextMenu(viewport as Element);
    expect(event.defaultPrevented).toBe(true);
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    expect(getMenuItemNames()).toEqual(["New File", "New Folder", "Paste"]);
    expect(screen.queryAllByRole("separator")).toHaveLength(1);

    const pasteItem = screen.getByRole("menuitem", { name: "Paste" });
    expect(pasteItem).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(pasteItem);
    expect(onTransferEntry).not.toHaveBeenCalled();
  });

  it.each(["New File", "New Folder"] as const)(
    "creates a root entry when %s is chosen from blank menu",
    async (label) => {
      const user = userEvent.setup();
      const onCreateEntry = vi.fn(async () => undefined);
      const { container } = renderTree({ onCreateEntry });
      const viewport = container.querySelector(".session-file-tree__viewport");
      expect(viewport).not.toBeNull();

      dispatchContextMenu(viewport as Element);
      fireEvent.click(await screen.findByRole("menuitem", { name: label }));

      const input = (await screen.findByRole("textbox", {
        name: label,
      })) as HTMLInputElement;
      expect(input).toHaveFocus();
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();

      await user.type(input, "root-entry{Enter}", { skipClick: true });
      await waitFor(() => {
        expect(onCreateEntry).toHaveBeenCalledWith({
          directoryPath: "",
          kind: label === "New File" ? "file" : "directory",
          name: "root-entry",
        });
      });
    },
  );

  it("opens blank menu in empty repo from container and empty text node, supports create and Escape restore", async () => {
    const onCreateEntry = vi.fn(async () => undefined);
    const { container } = renderTree({ fileTree: [], onCreateEntry });
    const root = container.querySelector(".session-file-tree");
    const emptyTextNode = container.querySelector(
      ".session-side-panel__empty",
    )?.firstChild;
    expect(root).not.toBeNull();
    expect(emptyTextNode).toBeInstanceOf(Text);

    const containerEvent = dispatchContextMenu(root as Element);
    expect(containerEvent.defaultPrevented).toBe(true);
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    });

    const textNodeEvent = dispatchContextMenu(emptyTextNode as Node);
    expect(textNodeEvent.defaultPrevented).toBe(true);
    fireEvent.click(await screen.findByRole("menuitem", { name: "New File" }));

    const input = await screen.findByRole("textbox", { name: "New File" });
    expect(input).toHaveFocus();
    expect(
      container.querySelector(".session-file-tree__viewport"),
    ).not.toBeNull();
    expect(container.querySelector(".session-side-panel__empty")).toBeNull();

    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => {
      expect(
        container.querySelector(".session-side-panel__empty"),
      ).toHaveTextContent("No files");
    });
    expect(container.querySelector(".session-file-tree__viewport")).toBeNull();
  });

  it("pastes copied and cut nested files into root directory and disables paste after workspace switch", async () => {
    const onTransferEntry = vi.fn(async () => undefined);
    const { container, rerender } = renderTree({ onTransferEntry });

    for (const action of ["Copy", "Cut"] as const) {
      const nestedRow = await screen.findByRole("button", {
        name: nestedFile.name,
      });
      fireEvent.contextMenu(nestedRow, { clientX: 20, clientY: 20 });
      fireEvent.click(await screen.findByRole("menuitem", { name: action }));

      const viewport = container.querySelector(".session-file-tree__viewport");
      expect(viewport).not.toBeNull();
      dispatchContextMenu(viewport as Element);
      const pasteItem = await screen.findByRole("menuitem", { name: "Paste" });
      expect(pasteItem).not.toHaveAttribute("aria-disabled", "true");
      fireEvent.click(pasteItem);

      await waitFor(() => {
        expect(onTransferEntry).toHaveBeenLastCalledWith({
          destinationDirectory: "",
          destinationPath: "nested.ts",
          operation: action === "Copy" ? "copy" : "move",
          sourceDirectory: "src",
          sourcePath: "src/nested.ts",
        });
      });
    }

    const nestedRow = await screen.findByRole("button", {
      name: nestedFile.name,
    });
    fireEvent.contextMenu(nestedRow, { clientX: 20, clientY: 20 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy" }));

    rerender(
      <I18nProvider fixedLocale="en">
        <FileTreePanel
          errorMessage={null}
          fileTree={[srcDirectory, rootFile]}
          initialOpenState={{ src: true }}
          isLoading={false}
          onCreateEntry={vi.fn(async () => undefined)}
          onOpenFile={() => {}}
          onTransferEntry={onTransferEntry}
          workspacePath="/other-repo"
        />
      </I18nProvider>,
    );

    const viewport = container.querySelector(".session-file-tree__viewport");
    dispatchContextMenu(viewport as Element);
    const pasteItem = await screen.findByRole("menuitem", { name: "Paste" });
    expect(pasteItem).toHaveAttribute("aria-disabled", "true");
  });

  it("ignores blank menu when directory row already handled contextmenu", async () => {
    const { container } = renderTree({
      onTransferEntry: vi.fn(async () => undefined),
    });
    const folderRow = await screen.findByRole("button", {
      name: srcDirectory.name,
    });
    const event = dispatchContextMenu(folderRow, { clientX: 16, clientY: 16 });
    expect(event.defaultPrevented).toBe(true);
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    expect(hasMenuTargetClass(container)).toBe(true);
    expect(
      screen.queryByRole("menuitem", { name: "Copy relative path" }),
    ).toBeInTheDocument();
  });

  it("ignores blank menu when onCreateEntry is omitted, loading, or errored", () => {
    const readOnly = renderTree({ onCreateEntry: undefined });
    const readOnlyViewport = readOnly.container.querySelector(
      ".session-file-tree__viewport",
    );
    const readOnlyEvent = dispatchContextMenu(readOnlyViewport as Element);
    expect(readOnlyEvent.defaultPrevented).toBe(false);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    readOnly.unmount();

    const loading = renderTree({ fileTree: [], isLoading: true });
    const loadingRoot = loading.container.querySelector(".session-file-tree");
    const loadingEvent = dispatchContextMenu(loadingRoot as Element);
    expect(loadingEvent.defaultPrevented).toBe(false);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    loading.unmount();

    const errored = renderTree({ errorMessage: "boom" });
    const erroredRoot = errored.container.querySelector(".session-file-tree");
    const erroredEvent = dispatchContextMenu(erroredRoot as Element);
    expect(erroredEvent.defaultPrevented).toBe(false);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(
      errored.container.querySelector(".session-file-tree__viewport"),
    ).toBeNull();
    expect(screen.queryByText("No files")).not.toBeInTheDocument();
    expect(
      errored.container.querySelectorAll(".session-side-panel__empty"),
    ).toHaveLength(1);
  });

  it("hides create, edit, and delete actions in read-only row menu", async () => {
    renderTree({ onCreateEntry: undefined });
    const folderRow = await screen.findByRole("button", {
      name: srcDirectory.name,
    });
    dispatchContextMenu(folderRow, { clientX: 16, clientY: 16 });
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    for (const label of [
      "New File",
      "New Folder",
      "Cut",
      "Copy",
      "Paste",
      "Rename",
      "Delete",
    ]) {
      expect(
        screen.queryByRole("menuitem", { name: label }),
      ).not.toBeInTheDocument();
    }
    expect(
      screen.getByRole("menuitem", { name: "Copy relative path" }),
    ).toBeInTheDocument();
  });

  it("defers reading cached scroll offset until tree nodes exist", async () => {
    scrollOffsetModule.resetFileTreeScrollOffsetCacheForTests();
    const readSpy = vi.spyOn(scrollOffsetModule, "readFileTreeScrollOffset");
    try {
      const { rerender } = renderTree({
        fileTree: [],
        isLoading: true,
        workspacePath: "/repo-deferred-scroll",
      });
      expect(readSpy).not.toHaveBeenCalled();

      scrollOffsetModule.writeFileTreeScrollOffset(
        "/repo-deferred-scroll",
        120,
      );
      rerender(
        <I18nProvider fixedLocale="en">
          <FileTreePanel
            errorMessage={null}
            fileTree={[srcDirectory, rootFile]}
            initialOpenState={{ src: true }}
            isLoading={false}
            onCreateEntry={vi.fn(async () => undefined)}
            onOpenFile={() => {}}
            workspacePath="/repo-deferred-scroll"
          />
        </I18nProvider>,
      );
      await waitFor(() => {
        expect(readSpy).toHaveBeenCalledWith("/repo-deferred-scroll");
      });
    } finally {
      readSpy.mockRestore();
      scrollOffsetModule.resetFileTreeScrollOffsetCacheForTests();
    }
  });

  it("does not open blank menu or prevent default on draft row input", async () => {
    const { container } = renderTree();
    const viewport = container.querySelector(".session-file-tree__viewport");
    dispatchContextMenu(viewport as Element);
    fireEvent.click(await screen.findByRole("menuitem", { name: "New File" }));

    const draftInput = await screen.findByRole("textbox", { name: "New File" });
    const event = dispatchContextMenu(draftInput);
    expect(event.defaultPrevented).toBe(false);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("keeps blank menu and row menu mutually exclusive and clears menu-target", async () => {
    const { container } = renderTree();
    const folderRow = await screen.findByRole("button", {
      name: srcDirectory.name,
    });
    fireEvent.contextMenu(folderRow, { clientX: 16, clientY: 16 });
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    expect(hasMenuTargetClass(container)).toBe(true);

    const viewport = container.querySelector(".session-file-tree__viewport");
    dispatchContextMenu(viewport as Element, { clientX: 100, clientY: 160 });
    await waitFor(() => {
      expect(hasMenuTargetClass(container)).toBe(false);
    });
    expect(getMenuItemNames()).toEqual(["New File", "New Folder"]);

    fireEvent.contextMenu(folderRow, { clientX: 16, clientY: 16 });
    await waitFor(() => {
      expect(hasMenuTargetClass(container)).toBe(true);
    });
    expect(
      screen.queryByRole("menuitem", { name: "Copy relative path" }),
    ).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    });
  });

  it("gates Paste solely through disabled and handles enabled actions on FileTreeBlankContextMenu", async () => {
    const onPasteDisabled = vi.fn();
    const onClose = vi.fn();
    const onCreateFile = vi.fn();
    const onCreateDirectory = vi.fn();
    const disabledView = render(
      <I18nProvider fixedLocale="en">
        <FileTreeBlankContextMenu
          anchor={{ x: 10, y: 20 }}
          onClose={onClose}
          onCreateDirectory={onCreateDirectory}
          onCreateFile={onCreateFile}
          pasteAction={{ canPaste: false, onPaste: onPasteDisabled }}
        />
      </I18nProvider>,
    );
    const disabledPaste = await screen.findByRole("menuitem", {
      name: "Paste",
    });
    expect(disabledPaste).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(disabledPaste);
    expect(onPasteDisabled).not.toHaveBeenCalled();
    disabledView.unmount();

    const onPasteEnabled = vi.fn();
    render(
      <I18nProvider fixedLocale="en">
        <FileTreeBlankContextMenu
          anchor={{ x: 10, y: 20 }}
          onClose={onClose}
          onCreateDirectory={onCreateDirectory}
          onCreateFile={onCreateFile}
          pasteAction={{ canPaste: true, onPaste: onPasteEnabled }}
        />
      </I18nProvider>,
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Paste" }));
    expect(onPasteEnabled).toHaveBeenCalledTimes(1);
  });
});
