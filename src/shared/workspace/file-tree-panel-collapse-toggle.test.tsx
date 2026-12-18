import { forwardRef, useImperativeHandle } from "react";
import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/i18n";
import { FileTreePanel, type FileTreeOpenState } from "./file-tree-panel";
import type { WorkspaceFileTreeNode } from "./workspace-commands";

const mockTreeState = vi.hoisted(() => ({
  openState: {} as Record<string, boolean | undefined>,
  onToggle: null as ((id: string) => void) | null,
}));

vi.mock("react-arborist", () => ({
  Tree: forwardRef(function MockToggleTree(
    {
      onToggle,
      initialOpenState,
    }: {
      onToggle?: (id: string) => void;
      initialOpenState?: Record<string, boolean>;
    },
    ref,
  ) {
    mockTreeState.onToggle = onToggle ?? null;
    if (initialOpenState) {
      for (const [key, value] of Object.entries(initialOpenState)) {
        if (!(key in mockTreeState.openState)) {
          mockTreeState.openState[key] = value;
        }
      }
    }
    useImperativeHandle(ref, () => ({
      list: { current: null },
      listEl: { current: null },
      isOpen: (id: string) => mockTreeState.openState[id],
      get openState() {
        const snapshot: Record<string, boolean> = {};
        for (const [key, value] of Object.entries(mockTreeState.openState)) {
          if (value !== undefined) {
            snapshot[key] = value;
          }
        }
        return snapshot;
      },
      open: vi.fn(),
      close: vi.fn(),
      select: vi.fn(),
    }));
    return <div data-testid="mock-toggle-tree" />;
  }),
}));

const sampleTree: WorkspaceFileTreeNode[] = [
  {
    id: "src",
    name: "src",
    path: "src",
    kind: "directory",
    isIgnored: false,
    children: [
      {
        id: "src/index.ts",
        name: "index.ts",
        path: "src/index.ts",
        kind: "file",
        isIgnored: false,
      },
    ],
  },
];

describe("FileTreePanel collapse toggle", () => {
  beforeEach(() => {
    mockTreeState.openState = {};
    mockTreeState.onToggle = null;
  });

  it("calls onDirectoryOpen when expanding and skips it when collapsing", () => {
    const onDirectoryOpen = vi.fn();
    const onOpenStateChange = vi.fn<(state: FileTreeOpenState) => void>();

    render(
      <I18nProvider fixedLocale="en">
        <FileTreePanel
          errorMessage={null}
          fileTree={sampleTree}
          isLoading={false}
          onDirectoryOpen={onDirectoryOpen}
          onOpenFile={() => {}}
          onOpenStateChange={onOpenStateChange}
        />
      </I18nProvider>,
    );

    // 展开目录：isOpen("src") === true -> 调用 onDirectoryOpen("src") 并同步展开状态。
    act(() => {
      mockTreeState.openState.src = true;
      mockTreeState.onToggle?.("src");
    });
    expect(onDirectoryOpen).toHaveBeenCalledTimes(1);
    expect(onDirectoryOpen).toHaveBeenCalledWith("src");
    expect(onOpenStateChange).toHaveBeenLastCalledWith({ src: true });

    onDirectoryOpen.mockClear();

    // 折叠目录：isOpen("src") === false -> 不得误调用 onDirectoryOpen，但仍须同步折叠状态。
    act(() => {
      mockTreeState.openState.src = false;
      mockTreeState.onToggle?.("src");
    });
    expect(onDirectoryOpen).not.toHaveBeenCalled();
    expect(onOpenStateChange).toHaveBeenLastCalledWith({ src: false });
  });

  it("falls back to calling onDirectoryOpen when treeApi.isOpen does not return false", () => {
    const onDirectoryOpen = vi.fn();

    render(
      <I18nProvider fixedLocale="en">
        <FileTreePanel
          errorMessage={null}
          fileTree={sampleTree}
          isLoading={false}
          onDirectoryOpen={onDirectoryOpen}
          onOpenFile={() => {}}
        />
      </I18nProvider>,
    );

    // 当 isOpen 返回 undefined（非 false）时按展开兜底调用 onDirectoryOpen。
    act(() => {
      delete mockTreeState.openState.src;
      mockTreeState.onToggle?.("src");
    });
    expect(onDirectoryOpen).toHaveBeenCalledTimes(1);
    expect(onDirectoryOpen).toHaveBeenCalledWith("src");
  });
});
