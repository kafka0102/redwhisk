import { Profiler } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import { CodeActivity } from "./code-activity";
import {
  codeWorkspaceCache,
  resetCodeWorkspaceCacheForTests,
} from "./code-workspace-cache";

const { codeSidebarRenderSpy } = vi.hoisted(() => ({
  codeSidebarRenderSpy: vi.fn(),
}));

vi.mock("../../shared/workspace/use-code-workspace-roots", () => ({
  useCodeWorkspaceRoots: (_projectId: number, initialRoots: unknown) => ({
    roots: initialRoots,
  }),
}));

vi.mock("./use-code-workspace-file-tree", () => ({
  useCodeWorkspaceFileTree: () => ({
    tree: [],
    treeError: null,
    isTreeLoading: false,
    changedFileKinds: new Map(),
    directoryKinds: new Map(),
    loadDirectory: vi.fn(),
    refreshDirectory: vi.fn(),
  }),
}));

vi.mock("./use-code-language-intelligence", () => ({
  useCodeLanguageIntelligence: () => ({ unavailableReason: null }),
}));

vi.mock("./use-code-language-definition", () => ({
  useCodeLanguageDefinition: () => {},
}));

vi.mock("./use-code-language-references", () => ({
  useCodeLanguageReferences: () => {},
}));

vi.mock("./use-code-active-file-refresh-binding", () => ({
  useCodeActiveFileRefreshBinding: () => {},
}));

vi.mock("./code-sidebar", () => ({
  CodeSidebar: () => {
    codeSidebarRenderSpy();
    return <div data-testid="code-sidebar-stub" />;
  },
}));

vi.mock("./code-content", () => ({
  CodeContent: () => <div data-testid="code-content-stub" />,
}));

const projectRoot = {
  branch: "main",
  path: "/tmp/repo",
  isProjectRoot: true,
};

function setupRafQueue() {
  let nextId = 1;
  const rafQueue = new Map<number, FrameRequestCallback>();
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    const id = nextId++;
    rafQueue.set(id, cb);
    return id;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    rafQueue.delete(id);
  });
  return () => {
    for (const [id, cb] of [...rafQueue.entries()]) {
      rafQueue.delete(id);
      cb(performance.now());
    }
  };
}

describe("CodeActivity splitter drag", () => {
  beforeEach(() => {
    resetCodeWorkspaceCacheForTests();
    codeSidebarRenderSpy.mockReset();
    window.document.body.style.cursor = "";
    window.document.body.style.userSelect = "";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.document.body.style.cursor = "";
    window.document.body.style.userSelect = "";
  });

  it("拖拽期间零重渲染且不触发 codeWorkspaceCache.set，松手与 window.blur 各提交一次", () => {
    const flushRaf = setupRafQueue();
    const cacheSetSpy = vi.spyOn(codeWorkspaceCache, "set");
    const onRender = vi.fn();

    const { container } = render(
      <I18nProvider initialLocale="en">
        <Profiler id="code-activity" onRender={onRender}>
          <CodeActivity projectId={1} roots={[projectRoot]} />
        </Profiler>
      </I18nProvider>,
    );

    const workspaceEl = container.querySelector(
      "section.code-workspace",
    ) as HTMLElement;
    const splitter = screen.getByRole("separator");

    expect(workspaceEl.style.getPropertyValue("--code-sidebar-width")).toBe(
      "320px",
    );
    expect(splitter).toHaveAttribute("aria-valuenow", "320");
    expect(cacheSetSpy).toHaveBeenCalledTimes(1);
    cacheSetSpy.mockClear();

    const initialRenderCount = onRender.mock.calls.length;
    const initialSidebarRenderCount = codeSidebarRenderSpy.mock.calls.length;

    // 第一段拖拽：多次 mousemove 更新 CSS 变量，零重渲染且不写缓存；mouseup 提交一次
    fireEvent.mouseDown(splitter, { button: 0, clientX: 320 });
    fireEvent.mouseMove(window, { clientX: 380 });
    act(() => {
      flushRaf();
    });
    fireEvent.mouseMove(window, { clientX: 430 });
    act(() => {
      flushRaf();
    });

    expect(workspaceEl.style.getPropertyValue("--code-sidebar-width")).toBe(
      "430px",
    );
    expect(splitter).toHaveAttribute("aria-valuenow", "320");
    expect(onRender.mock.calls.length).toBe(initialRenderCount);
    expect(codeSidebarRenderSpy.mock.calls.length).toBe(
      initialSidebarRenderCount,
    );
    expect(cacheSetSpy).not.toHaveBeenCalled();

    fireEvent.mouseUp(window);
    expect(splitter).toHaveAttribute("aria-valuenow", "430");
    expect(workspaceEl.style.getPropertyValue("--code-sidebar-width")).toBe(
      "430px",
    );
    expect(onRender.mock.calls.length).toBe(initialRenderCount + 1);
    expect(cacheSetSpy).toHaveBeenCalledTimes(1);
    expect(cacheSetSpy).toHaveBeenLastCalledWith(
      1,
      expect.objectContaining({ sidebarWidth: 430 }),
    );

    // 第二段拖拽：多次 mousemove 后由 window.blur 提交一次
    cacheSetSpy.mockClear();
    const rendersBeforeBlurDrag = onRender.mock.calls.length;
    const sidebarRendersBeforeBlurDrag = codeSidebarRenderSpy.mock.calls.length;

    fireEvent.mouseDown(splitter, { button: 0, clientX: 430 });
    fireEvent.mouseMove(window, { clientX: 450 });
    act(() => {
      flushRaf();
    });
    fireEvent.mouseMove(window, { clientX: 470 });
    act(() => {
      flushRaf();
    });

    expect(workspaceEl.style.getPropertyValue("--code-sidebar-width")).toBe(
      "470px",
    );
    expect(splitter).toHaveAttribute("aria-valuenow", "430");
    expect(onRender.mock.calls.length).toBe(rendersBeforeBlurDrag);
    expect(codeSidebarRenderSpy.mock.calls.length).toBe(
      sidebarRendersBeforeBlurDrag,
    );
    expect(cacheSetSpy).not.toHaveBeenCalled();

    fireEvent(window, new Event("blur"));
    expect(splitter).toHaveAttribute("aria-valuenow", "470");
    expect(workspaceEl.style.getPropertyValue("--code-sidebar-width")).toBe(
      "470px",
    );
    expect(onRender.mock.calls.length).toBe(rendersBeforeBlurDrag + 1);
    expect(cacheSetSpy).toHaveBeenCalledTimes(1);
    expect(cacheSetSpy).toHaveBeenLastCalledWith(
      1,
      expect.objectContaining({ sidebarWidth: 470 }),
    );
  });
});
