import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createElement,
  Profiler,
  useEffect,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_SIDEBAR_WIDTH,
  selectInitialRoot,
  useWorkspaceShell,
} from "./use-workspace-shell";
import { WorkspaceShell } from "./workspace-shell";

vi.mock("./workspace-commands", () => ({
  CODE_WORKSPACE_ROOTS_UPDATED_EVENT: "code-workspace-roots-updated",
  listCodeWorkspaceRoots: vi.fn(),
}));
vi.mock("../tauri-event/use-tauri-event", () => ({
  subscribeTauriEvent: () => () => {},
}));

import { listCodeWorkspaceRoots } from "./workspace-commands";

const listRootsMock = vi.mocked(listCodeWorkspaceRoots);

const projectRoot = { branch: "main", path: "/tmp/repo", isProjectRoot: true };
const featureRoot = {
  branch: "issue-1",
  path: "/tmp/repo.wt/issue-1",
  isProjectRoot: false,
};

describe("selectInitialRoot", () => {
  it("returns the project root when present", () => {
    expect(selectInitialRoot([featureRoot, projectRoot])).toEqual(projectRoot);
  });

  it("returns null when no project root exists", () => {
    expect(selectInitialRoot([featureRoot])).toBeNull();
  });
});

describe("useWorkspaceShell", () => {
  beforeEach(() => {
    listRootsMock.mockReset();
    listRootsMock.mockResolvedValue({ roots: [projectRoot] });
    window.document.body.style.cursor = "";
    window.document.body.style.userSelect = "";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.document.body.style.cursor = "";
    window.document.body.style.userSelect = "";
  });

  it("exposes DEFAULT_SIDEBAR_WIDTH equal to 320", () => {
    expect(DEFAULT_SIDEBAR_WIDTH).toBe(320);
  });

  it("uses 320px fallback for --code-sidebar-width in code-workspace.css", () => {
    const css = readFileSync(
      resolve(process.cwd(), "src/shared/styles/code-workspace.css"),
      "utf8",
    );
    expect(css).toContain("var(--code-sidebar-width, 320px)");
  });

  it("initializes selectedRoot from initialSelectedRootPath when it exists in roots", async () => {
    listRootsMock.mockResolvedValue({ roots: [projectRoot, featureRoot] });
    const { result } = renderHook(() =>
      useWorkspaceShell({
        projectId: 1,
        initialRoots: [projectRoot, featureRoot],
        initialSelectedRootPath: featureRoot.path,
        initialSidebarWidth: DEFAULT_SIDEBAR_WIDTH,
      }),
    );

    expect(result.current.selectedRootWorkspacePath).toBe(featureRoot.path);
  });

  it("falls back to the project root when the cached selected root disappears", async () => {
    listRootsMock.mockResolvedValue({ roots: [projectRoot] });
    const { result } = renderHook(() =>
      useWorkspaceShell({
        projectId: 1,
        initialRoots: [projectRoot],
        initialSelectedRootPath: "/tmp/repo.wt/gone",
        initialSidebarWidth: DEFAULT_SIDEBAR_WIDTH,
      }),
    );

    await vi.waitFor(() => {
      expect(result.current.selectedRootWorkspacePath).toBe(projectRoot.path);
    });
  });

  it("invokes onRootChange when selectRoot is called", async () => {
    const onRootChange = vi.fn();
    listRootsMock.mockResolvedValue({ roots: [projectRoot, featureRoot] });
    const { result } = renderHook(() =>
      useWorkspaceShell({
        projectId: 1,
        initialRoots: [projectRoot, featureRoot],
        initialSelectedRootPath: projectRoot.path,
        initialSidebarWidth: DEFAULT_SIDEBAR_WIDTH,
        onRootChange,
      }),
    );

    await vi.waitFor(() => {
      expect(result.current.roots).toHaveLength(2);
    });

    act(() => {
      result.current.selectRoot(featureRoot);
    });

    expect(result.current.selectedRootWorkspacePath).toBe(featureRoot.path);
    expect(onRootChange).toHaveBeenCalled();
  });

  it("returns 320 when initialized with DEFAULT_SIDEBAR_WIDTH and preserves explicit cached width", () => {
    const { result: defaultResult } = renderHook(() =>
      useWorkspaceShell({
        projectId: 1,
        initialRoots: [projectRoot],
        initialSelectedRootPath: projectRoot.path,
        initialSidebarWidth: DEFAULT_SIDEBAR_WIDTH,
      }),
    );
    expect(defaultResult.current.sidebarWidth).toBe(320);

    const { result: cachedResult } = renderHook(() =>
      useWorkspaceShell({
        projectId: 1,
        initialRoots: [projectRoot],
        initialSelectedRootPath: projectRoot.path,
        initialSidebarWidth: 480,
      }),
    );
    expect(cachedResult.current.sidebarWidth).toBe(480);
  });

  it("clamps sidebarWidth within [230, 640] during beginResize", () => {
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
    const flushRaf = () => {
      for (const [id, cb] of [...rafQueue.entries()]) {
        rafQueue.delete(id);
        cb(performance.now());
      }
    };

    const { result } = renderHook(() =>
      useWorkspaceShell({
        projectId: 1,
        initialRoots: [projectRoot],
        initialSelectedRootPath: projectRoot.path,
        initialSidebarWidth: DEFAULT_SIDEBAR_WIDTH,
      }),
    );
    const container = document.createElement("section");
    result.current.containerRef.current = container;

    const nonPrimaryEvent = {
      button: 2,
      clientX: 300,
      preventDefault: vi.fn(),
    } as unknown as ReactMouseEvent<HTMLDivElement>;
    act(() => {
      result.current.beginResize(nonPrimaryEvent);
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 500 }));
      flushRaf();
    });
    expect(nonPrimaryEvent.preventDefault).not.toHaveBeenCalled();
    expect(container.style.getPropertyValue("--code-sidebar-width")).toBe("");

    const mouseEvent = {
      button: 0,
      clientX: 300,
      preventDefault: vi.fn(),
    } as unknown as ReactMouseEvent<HTMLDivElement>;

    act(() => {
      result.current.beginResize(mouseEvent);
    });
    expect(mouseEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(window.document.body.style.cursor).toBe("col-resize");

    act(() => {
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 100 }));
      flushRaf();
    });
    expect(container.style.getPropertyValue("--code-sidebar-width")).toBe(
      "230px",
    );
    expect(result.current.sidebarWidth).toBe(DEFAULT_SIDEBAR_WIDTH);

    act(() => {
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 1200 }));
      flushRaf();
    });
    expect(container.style.getPropertyValue("--code-sidebar-width")).toBe(
      "640px",
    );
    expect(result.current.sidebarWidth).toBe(DEFAULT_SIDEBAR_WIDTH);

    act(() => {
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 400 }));
      flushRaf();
    });
    expect(container.style.getPropertyValue("--code-sidebar-width")).toBe(
      "420px",
    );
    expect(result.current.sidebarWidth).toBe(DEFAULT_SIDEBAR_WIDTH);

    act(() => {
      window.dispatchEvent(new MouseEvent("mouseup"));
    });
    expect(window.document.body.style.cursor).toBe("");
    expect(result.current.sidebarWidth).toBe(420);
  });

  it("supports optional containerRef on WorkspaceShell and commits cache once after drag without high-frequency re-renders", () => {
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
    const flushRaf = () => {
      for (const [id, cb] of [...rafQueue.entries()]) {
        rafQueue.delete(id);
        cb(performance.now());
      }
    };

    const standalone = render(
      createElement(WorkspaceShell, {
        ariaLabel: "Standalone",
        loadingBranchText: "Loading",
        roots: [projectRoot],
        selectedRoot: projectRoot,
        onSelectRoot: () => {},
        sidebarWidth: 320,
        onBeginResize: () => {},
        sidebar: createElement("div", null, "side"),
        main: createElement("div", null, "main"),
      }),
    );
    const standaloneSection = standalone.container.querySelector(
      "section.code-workspace",
    ) as HTMLElement;
    expect(
      standaloneSection.style.getPropertyValue("--code-sidebar-width"),
    ).toBe("320px");
    standalone.unmount();

    const cacheWriteSpy = vi.fn();
    const renderProfilerSpy = vi.fn();

    function ShellHost() {
      const shell = useWorkspaceShell({
        projectId: 1,
        initialRoots: [projectRoot],
        initialSelectedRootPath: projectRoot.path,
        initialSidebarWidth: DEFAULT_SIDEBAR_WIDTH,
      });

      useEffect(() => {
        cacheWriteSpy(shell.sidebarWidth);
      }, [shell.sidebarWidth]);

      return createElement(WorkspaceShell, {
        ariaLabel: "Code",
        loadingBranchText: "Loading",
        roots: shell.roots,
        selectedRoot: shell.selectedRoot,
        onSelectRoot: shell.selectRoot,
        sidebarWidth: shell.sidebarWidth,
        containerRef: shell.containerRef,
        onBeginResize: shell.beginResize,
        sidebar: createElement("div", null, "side"),
        main: createElement("div", null, "main"),
      });
    }

    const { container } = render(
      createElement(
        Profiler,
        { id: "workspace-shell-host", onRender: renderProfilerSpy },
        createElement(ShellHost),
      ),
    );

    const workspaceEl = container.querySelector(
      "section.code-workspace",
    ) as HTMLElement;
    const splitter = screen.getByRole("separator");

    expect(cacheWriteSpy).toHaveBeenCalledTimes(1);
    expect(cacheWriteSpy).toHaveBeenLastCalledWith(320);
    const initialRenders = renderProfilerSpy.mock.calls.length;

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
    expect(renderProfilerSpy.mock.calls.length).toBe(initialRenders);
    expect(cacheWriteSpy).toHaveBeenCalledTimes(1);

    fireEvent.mouseUp(window);
    expect(splitter).toHaveAttribute("aria-valuenow", "430");
    expect(cacheWriteSpy).toHaveBeenCalledTimes(2);
    expect(cacheWriteSpy).toHaveBeenLastCalledWith(430);
    expect(renderProfilerSpy.mock.calls.length).toBe(initialRenders + 1);

    fireEvent.mouseDown(splitter, { button: 0, clientX: 430 });
    fireEvent.mouseMove(window, { clientX: 470 });
    fireEvent(window, new Event("blur"));
    expect(splitter).toHaveAttribute("aria-valuenow", "470");
    expect(workspaceEl.style.getPropertyValue("--code-sidebar-width")).toBe(
      "470px",
    );
    expect(cacheWriteSpy).toHaveBeenCalledTimes(3);
    expect(cacheWriteSpy).toHaveBeenLastCalledWith(470);
  });
});
