import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/i18n";
import { estimateDiffEditorContentHeightPx } from "./estimate-diff-editor-content-height";
import type { MultiDiffViewState } from "./multi-diff-types";
import { MultiDiffViewer } from "./multi-diff-viewer";

const {
  diffEditorRenderCounts,
  multiDiffEditorHeightProp,
  renderStatusIconCalls,
} = vi.hoisted(() => ({
  diffEditorRenderCounts: new Map<string, number>(),
  multiDiffEditorHeightProp: {
    current: undefined as string | number | undefined,
  },
  renderStatusIconCalls: {
    count: 0,
  },
}));

vi.mock("./workspace-commit-file-status", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./workspace-commit-file-status")>();
  return {
    ...actual,
    renderCommitFileStatusIcon: (
      status: Parameters<typeof actual.renderCommitFileStatusIcon>[0],
    ) => {
      renderStatusIconCalls.count += 1;
      return actual.renderCommitFileStatusIcon(status);
    },
  };
});

vi.mock("@monaco-editor/react", () => ({
  DiffEditor: ({
    height,
    original,
  }: {
    height?: string | number;
    original?: string;
  }) => {
    multiDiffEditorHeightProp.current = height;
    const key = (original ?? "").split("\n")[0];
    diffEditorRenderCounts.set(key, (diffEditorRenderCounts.get(key) ?? 0) + 1);
    return <div data-testid={`mock-diff-editor-${key}`} />;
  },
}));

vi.mock("../use-monaco-editor-ready", () => ({
  useMonacoEditorReady: () => true,
}));

const loadedState: MultiDiffViewState = {
  commitHash: "abc",
  mode: "details",
  files: [
    {
      fileName: "a.ts",
      filePath: "src/a.ts",
      status: "M",
      kind: "modified",
      diff: {
        filePath: "src/a.ts",
        oldPath: null,
        kind: "modified",
        language: "typescript",
        originalContent: "old\nline2\nline3\nline4",
        modifiedContent: "new\nline2\nline3",
        isBinary: false,
        isTooLarge: false,
        previewKind: null,
        originalPreviewBytesBase64: "",
        modifiedPreviewBytesBase64: "",
      },
      isLoading: false,
      errorMessage: null,
    },
    {
      fileName: "b.ts",
      filePath: "src/b.ts",
      status: "A",
      kind: "added",
      diff: null,
      isLoading: true,
      errorMessage: null,
    },
  ],
};

function makeTextFiles(
  count: number,
  prefix = "file",
): MultiDiffViewState["files"] {
  return Array.from({ length: count }, (_, index) => {
    const fileName = `${prefix}-${index}.ts`;
    const filePath = `src/${fileName}`;
    return {
      fileName,
      filePath,
      status: "M",
      kind: "modified",
      diff: {
        filePath,
        oldPath: null,
        kind: "modified",
        language: "typescript",
        originalContent: `orig-${index}\nline2\nline3`,
        modifiedContent: `mod-${index}\nline2\nline3`,
        isBinary: false,
        isTooLarge: false,
        previewKind: null,
        originalPreviewBytesBase64: "",
        modifiedPreviewBytesBase64: "",
      },
      isLoading: false,
      errorMessage: null,
    };
  });
}

interface MockObserverControl {
  optionsHistory: Array<IntersectionObserverInit | undefined>;
  observedElements: Set<Element>;
  trigger: (
    entries: Array<{ target: Element; isIntersecting: boolean }>,
  ) => void;
}

function installMockIntersectionObserver(): MockObserverControl {
  const optionsHistory: Array<IntersectionObserverInit | undefined> = [];
  const observedElements = new Set<Element>();
  let latestCallback: IntersectionObserverCallback | null = null;

  class MockIntersectionObserver implements IntersectionObserver {
    readonly root: Element | Document | null;
    readonly rootMargin: string;
    readonly thresholds: ReadonlyArray<number>;

    constructor(
      callback: IntersectionObserverCallback,
      options?: IntersectionObserverInit,
    ) {
      latestCallback = callback;
      optionsHistory.push(options);
      this.root = options?.root ?? null;
      this.rootMargin = options?.rootMargin ?? "0px";
      this.thresholds = [0];
    }

    disconnect(): void {
      observedElements.clear();
    }

    observe(target: Element): void {
      observedElements.add(target);
    }

    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }

    unobserve(target: Element): void {
      observedElements.delete(target);
    }
  }

  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);

  return {
    optionsHistory,
    observedElements,
    trigger: (entries) => {
      if (!latestCallback) {
        return;
      }
      const mapped = entries.map(
        ({ target, isIntersecting }) =>
          ({
            target,
            isIntersecting,
            boundingClientRect: target.getBoundingClientRect(),
            intersectionRatio: isIntersecting ? 1 : 0,
            intersectionRect: target.getBoundingClientRect(),
            rootBounds: null,
            time: 0,
          }) as IntersectionObserverEntry,
      );
      latestCallback(mapped, {} as IntersectionObserver);
    },
  };
}

describe("MultiDiffViewer", () => {
  afterEach(() => {
    diffEditorRenderCounts.clear();
    renderStatusIconCalls.count = 0;
    vi.unstubAllGlobals();
  });

  it("renders prompt state when state is null", () => {
    render(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer state={null} />
      </I18nProvider>,
    );

    expect(screen.getByText("Select a changed file.")).toBeInTheDocument();
  });

  it("renders empty state when the commit has no files", () => {
    render(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer
          state={{ commitHash: "empty", mode: "details", files: [] }}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByText("This commit has no file changes."),
    ).toBeInTheDocument();
  });

  it("renders sticky panel headers with filename and full relative path", () => {
    render(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer state={loadedState} />
      </I18nProvider>,
    );

    expect(screen.getByLabelText("Commit all changes")).toBeInTheDocument();
    expect(screen.getByText("a.ts")).toBeInTheDocument();
    expect(screen.getByText("src/a.ts")).toBeInTheDocument();
    expect(screen.getByText("b.ts")).toBeInTheDocument();
    expect(screen.getByText("src/b.ts")).toBeInTheDocument();
    expect(
      screen.getAllByRole("status", { name: "Loading diff..." }).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText("Loading diff...")).toBeNull();

    const headers = document.querySelectorAll(".multi-diff-panel__header");
    expect(headers).toHaveLength(2);
    for (const header of headers) {
      expect(header).toHaveClass("multi-diff-panel__header");
    }
  });

  it("collapses a panel body by default-expanded toggle", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer state={loadedState} />
      </I18nProvider>,
    );

    const collapseA = screen.getByRole("button", { name: "Collapse a.ts" });
    expect(collapseA).toHaveAttribute("aria-expanded", "true");
    await user.click(collapseA);
    expect(screen.getByRole("button", { name: "Expand a.ts" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    // b still loading visible; a collapsed so only one Loading if b still loading
    expect(
      screen.getAllByRole("status", { name: "Loading diff..." }).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText("Loading diff...")).toBeNull();
  });

  it("shows per-file error without a page-level summary bar", () => {
    const errorState: MultiDiffViewState = {
      commitHash: "err",
      mode: "details",
      files: [
        {
          fileName: "a.ts",
          filePath: "src/a.ts",
          status: "M",
          kind: "modified",
          diff: null,
          isLoading: false,
          errorMessage: "diff failed",
        },
      ],
    };
    render(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer state={errorState} />
      </I18nProvider>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("diff failed");
    expect(
      document.querySelector(".session-diff-viewer__status"),
    ).not.toBeInTheDocument();
  });

  it("uses content-height Monaco panes so outer multi-diff is the only scroller", () => {
    multiDiffEditorHeightProp.current = undefined;
    render(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer state={loadedState} />
      </I18nProvider>,
    );

    expect(document.querySelector(".multi-diff-viewer")).toBeInTheDocument();
    const body = document.querySelector(".multi-diff-panel__body");
    expect(body).toBeInTheDocument();
    // body is a layout shell, not an inline fixed 360px window
    expect((body as HTMLElement).style.height).not.toBe("360px");

    const expected = estimateDiffEditorContentHeightPx(
      "old\nline2\nline3\nline4",
      "new\nline2\nline3",
      14,
    );
    expect(multiDiffEditorHeightProp.current).toBe(`${expected}px`);
    expect(multiDiffEditorHeightProp.current).not.toBe("100%");
  });

  it("keeps sticky panel headers for VSCode-style top replacement", () => {
    render(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer state={loadedState} />
      </I18nProvider>,
    );

    const headers = document.querySelectorAll(".multi-diff-panel__header");
    expect(headers.length).toBe(2);
    headers.forEach((header) => {
      expect(header).toHaveClass("multi-diff-panel__header");
    });
  });

  it("renders hunks instead of the whole-file diff in summary mode", () => {
    multiDiffEditorHeightProp.current = undefined;
    const summaryState: MultiDiffViewState = {
      commitHash: "sum",
      mode: "summary",
      files: [
        {
          fileName: "a.ts",
          filePath: "src/a.ts",
          status: "M",
          kind: "modified",
          diff: {
            filePath: "src/a.ts",
            oldPath: null,
            kind: "modified",
            language: "typescript",
            originalContent: "l1\nl2\nl3\nl4\nl5\nl6\n",
            modifiedContent: "l1\nl2\nL3\nl4\nl5\nl6\n",
            isBinary: false,
            isTooLarge: false,
            previewKind: null,
            originalPreviewBytesBase64: "",
            modifiedPreviewBytesBase64: "",
          },
          isLoading: false,
          errorMessage: null,
        },
      ],
    };
    render(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer state={summaryState} />
      </I18nProvider>,
    );

    expect(screen.getByLabelText("Commit change summary")).toBeInTheDocument();
    expect(screen.getByText("a.ts")).toBeInTheDocument();
    expect(screen.getByText("src/a.ts")).toBeInTheDocument();
    expect(document.querySelectorAll(".diff-summary__hunk")).toHaveLength(1);
    expect(screen.getByText("Lines 1-6")).toBeInTheDocument();
    expect(screen.getByText("Original lines 1-6")).toBeInTheDocument();
    // 摘要模式不再渲染整文件 Monaco 对比
    expect(multiDiffEditorHeightProp.current).toBeUndefined();
  });

  it("lets each SVG diff switch to text without changing the other file", async () => {
    const user = userEvent.setup();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg">mark</svg>';
    const svgDiff = {
      oldPath: null,
      kind: "modified" as const,
      language: "xml",
      originalContent: svg,
      modifiedContent: svg,
      isBinary: false,
      isTooLarge: false,
      previewKind: "image" as const,
      originalPreviewBytesBase64: btoa(svg),
      modifiedPreviewBytesBase64: btoa(svg),
    };
    render(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer
          state={{
            commitHash: "svg",
            mode: "details",
            files: [
              {
                fileName: "a.svg",
                filePath: "assets/a.svg",
                status: "M",
                kind: "modified",
                diff: { ...svgDiff, filePath: "assets/a.svg" },
                isLoading: false,
                errorMessage: null,
              },
              {
                fileName: "b.svg",
                filePath: "assets/b.svg",
                status: "M",
                kind: "modified",
                diff: { ...svgDiff, filePath: "assets/b.svg" },
                isLoading: false,
                errorMessage: null,
              },
            ],
          }}
        />
      </I18nProvider>,
    );

    const toggles = screen.getAllByRole("button", { name: "SVG preview" });
    expect(toggles).toHaveLength(2);
    expect(screen.getAllByRole("img")).toHaveLength(4);

    await user.click(toggles[0]);

    expect(screen.getAllByRole("img")).toHaveLength(2);
    expect(
      screen.getAllByRole("button", { name: "SVG preview" })[0],
    ).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.getAllByRole("button", { name: "SVG preview" })[1],
    ).toHaveAttribute("aria-pressed", "true");
    expect(multiDiffEditorHeightProp.current).toBe(
      `${estimateDiffEditorContentHeightPx(svg, svg, 14)}px`,
    );
  });

  it("keeps the details label in details mode", () => {
    render(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer state={loadedState} />
      </I18nProvider>,
    );

    expect(screen.getByLabelText("Commit all changes")).toBeInTheDocument();
    expect(screen.queryByLabelText("Commit change summary")).toBeNull();
  });

  it("auto-collapses files after index 4 in details mode when file count exceeds 15", () => {
    const files = makeTextFiles(20);
    render(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer
          state={{ commitHash: "large-details", mode: "details", files }}
        />
      </I18nProvider>,
    );

    for (let index = 0; index < 5; index += 1) {
      expect(
        screen.getByRole("button", { name: `Collapse file-${index}.ts` }),
      ).toHaveAttribute("aria-expanded", "true");
    }
    for (let index = 5; index < 20; index += 1) {
      expect(
        screen.getByRole("button", { name: `Expand file-${index}.ts` }),
      ).toHaveAttribute("aria-expanded", "false");
    }
    expect(screen.getAllByTestId(/^mock-diff-editor-orig-/)).toHaveLength(5);
  });

  it("keeps all panels expanded in details mode when file count is 15 or fewer", () => {
    const files = makeTextFiles(15);
    render(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer
          state={{ commitHash: "boundary-15", mode: "details", files }}
        />
      </I18nProvider>,
    );

    for (let index = 0; index < 15; index += 1) {
      expect(
        screen.getByRole("button", { name: `Collapse file-${index}.ts` }),
      ).toHaveAttribute("aria-expanded", "true");
    }
    expect(screen.getAllByTestId(/^mock-diff-editor-orig-/)).toHaveLength(15);
  });

  it("keeps all panels expanded in summary mode even when file count exceeds 15", () => {
    const files = makeTextFiles(18);
    render(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer
          state={{ commitHash: "large-summary", mode: "summary", files }}
        />
      </I18nProvider>,
    );

    for (let index = 0; index < 18; index += 1) {
      expect(
        screen.getByRole("button", { name: `Collapse file-${index}.ts` }),
      ).toHaveAttribute("aria-expanded", "true");
    }
    expect(document.querySelectorAll(".diff-summary__hunk")).toHaveLength(18);
  });

  it("lazy-mounts expanded panels via IntersectionObserver with 600px overscan and preserves measured placeholder heights", () => {
    const observer = installMockIntersectionObserver();
    const files: MultiDiffViewState["files"] = [
      ...makeTextFiles(2),
      {
        fileName: "loading.ts",
        filePath: "src/loading.ts",
        status: "A",
        kind: "added",
        diff: null,
        isLoading: true,
        errorMessage: null,
      },
      {
        fileName: "bin.png",
        filePath: "assets/bin.png",
        status: "M",
        kind: "modified",
        diff: {
          filePath: "assets/bin.png",
          oldPath: null,
          kind: "modified",
          language: "plaintext",
          originalContent: "",
          modifiedContent: "",
          isBinary: true,
          isTooLarge: false,
          previewKind: null,
          originalPreviewBytesBase64: "",
          modifiedPreviewBytesBase64: "",
        },
        isLoading: false,
        errorMessage: null,
      },
    ];

    render(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer
          state={{ commitHash: "io-commit", mode: "details", files }}
        />
      </I18nProvider>,
    );

    const rootContainer = document.querySelector(".multi-diff-viewer");
    expect(observer.optionsHistory[0]).toEqual({
      root: rootContainer,
      rootMargin: "600px 0px",
    });

    // 初始均未相交：不挂载 DiffEditor，展示估算/默认高度占位
    expect(screen.queryByTestId(/^mock-diff-editor-/)).toBeNull();
    const placeholders = screen.getAllByTestId("multi-diff-placeholder");
    expect(placeholders).toHaveLength(4);
    expect(placeholders[0]).toHaveStyle({
      height: `${estimateDiffEditorContentHeightPx(
        files[0].diff!.originalContent,
        files[0].diff!.modifiedContent,
        14,
      )}px`,
    });
    expect(placeholders[2]).toHaveStyle({ height: "140px" });
    expect(placeholders[3]).toHaveStyle({ height: "200px" });

    const body0 = document.querySelector(
      '[data-diff-panel-path="src/file-0.ts"]',
    ) as HTMLElement;
    expect(body0).toBeTruthy();

    // 进入视口：挂载 file-0
    act(() => {
      observer.trigger([{ target: body0, isIntersecting: true }]);
    });
    expect(screen.getByTestId("mock-diff-editor-orig-0")).toBeInTheDocument();

    // 离开视口前测量实测高度并保留占位高度
    vi.spyOn(body0, "getBoundingClientRect").mockReturnValue({
      height: 412,
    } as DOMRect);
    act(() => {
      observer.trigger([{ target: body0, isIntersecting: false }]);
    });

    expect(screen.queryByTestId("mock-diff-editor-orig-0")).toBeNull();
    const updatedPlaceholders = screen.getAllByTestId("multi-diff-placeholder");
    expect(updatedPlaceholders[0]).toHaveStyle({ height: "412px" });
  });

  it("resets collapsed state, visibility, and measured heights when commitHash or mode changes", async () => {
    const user = userEvent.setup();
    const observer = installMockIntersectionObserver();
    const filesA = makeTextFiles(16, "alpha");
    const filesB = makeTextFiles(2, "beta");

    const { rerender } = render(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer
          state={{ commitHash: "commit-a", mode: "details", files: filesA }}
        />
      </I18nProvider>,
    );

    const bodyA0 = document.querySelector(
      '[data-diff-panel-path="src/alpha-0.ts"]',
    ) as HTMLElement;
    vi.spyOn(bodyA0, "getBoundingClientRect").mockReturnValue({
      height: 360,
    } as DOMRect);
    act(() => {
      observer.trigger([
        { target: bodyA0, isIntersecting: true },
        { target: bodyA0, isIntersecting: false },
      ]);
    });
    expect(screen.getAllByTestId("multi-diff-placeholder")[0]).toHaveStyle({
      height: "360px",
    });

    // 手动展开第 6 个文件并折叠第 1 个文件
    await user.click(screen.getByRole("button", { name: "Expand alpha-5.ts" }));
    await user.click(
      screen.getByRole("button", { name: "Collapse alpha-0.ts" }),
    );
    expect(
      screen.getByRole("button", { name: "Collapse alpha-5.ts" }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByRole("button", { name: "Expand alpha-0.ts" }),
    ).toHaveAttribute("aria-expanded", "false");

    // 切换到 commit-b 后再切回 commit-a：折叠态和已测高度都应重置
    rerender(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer
          state={{ commitHash: "commit-b", mode: "details", files: filesB }}
        />
      </I18nProvider>,
    );
    rerender(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer
          state={{ commitHash: "commit-a", mode: "details", files: filesA }}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByRole("button", { name: "Collapse alpha-0.ts" }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByRole("button", { name: "Expand alpha-5.ts" }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(screen.getAllByTestId("multi-diff-placeholder")[0]).not.toHaveStyle({
      height: "360px",
    });

    // 同 commitHash 从 details 切换到 summary，也应重置折叠态与可见性
    rerender(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer
          state={{ commitHash: "commit-a", mode: "summary", files: filesA }}
        />
      </I18nProvider>,
    );
    expect(
      screen.getByRole("button", { name: "Collapse alpha-5.ts" }),
    ).toHaveAttribute("aria-expanded", "true");
  });

  it("does not re-render unaffected DiffViewer panels when one file finishes loading or toggles", async () => {
    const user = userEvent.setup();
    const initialFiles = makeTextFiles(2);
    const loadingSecond: MultiDiffViewState["files"] = [
      initialFiles[0],
      {
        ...initialFiles[1],
        diff: null,
        isLoading: true,
      },
    ];

    const { rerender } = render(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer
          state={{ commitHash: "memo", mode: "details", files: loadingSecond }}
        />
      </I18nProvider>,
    );

    const firstOriginal = "orig-0";
    expect(diffEditorRenderCounts.get(firstOriginal)).toBe(1);

    // 仅更新第 2 个文件，第 1 个文件引用不变，不应重渲染第 1 个 MultiDiffPanel 或 DiffViewer
    const iconCallsBeforeUpdate = renderStatusIconCalls.count;
    rerender(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer
          state={{
            commitHash: "memo",
            mode: "details",
            files: [initialFiles[0], initialFiles[1]],
          }}
        />
      </I18nProvider>,
    );
    expect(diffEditorRenderCounts.get(firstOriginal)).toBe(1);
    expect(renderStatusIconCalls.count - iconCallsBeforeUpdate).toBe(1);

    // 折叠第 2 个文件触发父级状态变化，第 1 个面板也不应因 onToggle 引用变化而重渲染
    const iconCallsBeforeToggle = renderStatusIconCalls.count;
    await user.click(
      screen.getByRole("button", { name: "Collapse file-1.ts" }),
    );
    expect(diffEditorRenderCounts.get(firstOriginal)).toBe(1);
    expect(renderStatusIconCalls.count - iconCallsBeforeToggle).toBe(1);
  });

  it("falls back to offsetHeight when getBoundingClientRect height is 0, ignores 0 heights, and handles all fallback kinds", () => {
    const observer = installMockIntersectionObserver();
    const files: MultiDiffViewState["files"] = [
      ...makeTextFiles(1),
      {
        fileName: "too-large.ts",
        filePath: "src/too-large.ts",
        status: "M",
        kind: "modified",
        diff: {
          filePath: "src/too-large.ts",
          oldPath: null,
          kind: "modified",
          language: "typescript",
          originalContent: "",
          modifiedContent: "",
          isBinary: false,
          isTooLarge: true,
          previewKind: null,
          originalPreviewBytesBase64: "",
          modifiedPreviewBytesBase64: "",
        },
        isLoading: false,
        errorMessage: null,
      },
      {
        fileName: "pic.png",
        filePath: "assets/pic.png",
        status: "M",
        kind: "modified",
        diff: {
          filePath: "assets/pic.png",
          oldPath: null,
          kind: "modified",
          language: "plaintext",
          originalContent: "",
          modifiedContent: "",
          isBinary: false,
          isTooLarge: false,
          previewKind: "image",
          originalPreviewBytesBase64: "",
          modifiedPreviewBytesBase64: "",
        },
        isLoading: false,
        errorMessage: null,
      },
      {
        fileName: "err.ts",
        filePath: "src/err.ts",
        status: "M",
        kind: "modified",
        diff: null,
        isLoading: false,
        errorMessage: "failed",
      },
    ];

    render(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer
          state={{ commitHash: "fallback-kinds", mode: "details", files }}
        />
      </I18nProvider>,
    );

    const placeholders = screen.getAllByTestId("multi-diff-placeholder");
    expect(placeholders).toHaveLength(4);
    expect(placeholders[1]).toHaveStyle({ height: "200px" });
    expect(placeholders[2]).toHaveStyle({ height: "200px" });
    expect(placeholders[3]).toHaveStyle({ height: "200px" });

    const body0 = document.querySelector(
      '[data-diff-panel-path="src/file-0.ts"]',
    ) as HTMLElement;
    const body1 = document.querySelector(
      '[data-diff-panel-path="src/too-large.ts"]',
    ) as HTMLElement;

    // 初始未相交触发 false，不记录占位高度；进入后再重复 true 不重复变更
    act(() => {
      observer.trigger([
        { target: body1, isIntersecting: false },
        { target: body0, isIntersecting: true },
      ]);
      observer.trigger([{ target: body0, isIntersecting: true }]);
    });
    expect(screen.getByTestId("mock-diff-editor-orig-0")).toBeInTheDocument();

    // getBoundingClientRect().height 为 0 时回退 offsetHeight
    vi.spyOn(body0, "getBoundingClientRect").mockReturnValue({
      height: 0,
    } as DOMRect);
    Object.defineProperty(body0, "offsetHeight", {
      configurable: true,
      value: 275,
    });
    act(() => {
      observer.trigger([{ target: body0, isIntersecting: false }]);
    });
    expect(screen.getAllByTestId("multi-diff-placeholder")[0]).toHaveStyle({
      height: "275px",
    });

    // 若实测高度为 0（getBoundingClientRect 与 offsetHeight 均为 0），保留回退高度而不写 0px
    vi.spyOn(body1, "getBoundingClientRect").mockReturnValue({
      height: 0,
    } as DOMRect);
    Object.defineProperty(body1, "offsetHeight", {
      configurable: true,
      value: 0,
    });
    act(() => {
      observer.trigger([
        { target: body1, isIntersecting: true },
        { target: body1, isIntersecting: false },
      ]);
    });
    expect(screen.getAllByTestId("multi-diff-placeholder")[1]).toHaveStyle({
      height: "200px",
    });
  });

  it("uses 200px fallback placeholder for offscreen summary panels and observes newly expanded panels", async () => {
    const user = userEvent.setup();
    const observer = installMockIntersectionObserver();
    const files = makeTextFiles(16);

    const { rerender } = render(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer
          state={{ commitHash: "sum-io", mode: "summary", files }}
        />
      </I18nProvider>,
    );

    expect(screen.getAllByTestId("multi-diff-placeholder")[0]).toHaveStyle({
      height: "200px",
    });

    // 切到 details 大提交，先点击折叠再点击展开，覆盖 active observer 下的 unobserve 与 observe
    rerender(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer
          state={{ commitHash: "details-io", mode: "details", files }}
        />
      </I18nProvider>,
    );

    await user.click(
      screen.getByRole("button", { name: "Collapse file-0.ts" }),
    );
    expect(
      document.querySelector('[data-diff-panel-path="src/file-0.ts"]'),
    ).toBeNull();

    await user.click(screen.getByRole("button", { name: "Expand file-5.ts" }));
    const body5 = document.querySelector(
      '[data-diff-panel-path="src/file-5.ts"]',
    ) as HTMLElement;
    expect(observer.observedElements.has(body5)).toBe(true);

    act(() => {
      observer.trigger([{ target: body5, isIntersecting: true }]);
    });
    expect(screen.getByTestId("mock-diff-editor-orig-5")).toBeInTheDocument();
  });

  it("renders all expanded panels directly when IntersectionObserver is undefined", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const files = makeTextFiles(2);
    render(
      <I18nProvider initialLocale="en">
        <MultiDiffViewer
          state={{ commitHash: "no-io", mode: "details", files }}
        />
      </I18nProvider>,
    );

    expect(screen.queryByTestId("multi-diff-placeholder")).toBeNull();
    expect(screen.getAllByTestId(/^mock-diff-editor-orig-/)).toHaveLength(2);
  });
});
