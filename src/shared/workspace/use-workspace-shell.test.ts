import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { MouseEvent as ReactMouseEvent } from "react";
import { renderHook, act } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ACTIVITY_SIDEBAR_WIDTH } from "../layout/sidebar-width";
import {
  DEFAULT_SIDEBAR_WIDTH,
  selectInitialRoot,
  useWorkspaceShell,
} from "./use-workspace-shell";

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
  });

  it("exposes DEFAULT_SIDEBAR_WIDTH matching DEFAULT_ACTIVITY_SIDEBAR_WIDTH + 20 (250)", () => {
    expect(DEFAULT_SIDEBAR_WIDTH).toBe(DEFAULT_ACTIVITY_SIDEBAR_WIDTH + 20);
    expect(DEFAULT_SIDEBAR_WIDTH).toBe(250);
  });

  it("uses 250px fallback for --code-sidebar-width in code-workspace.css", () => {
    const css = readFileSync(
      resolve(process.cwd(), "src/shared/styles/code-workspace.css"),
      "utf8",
    );
    expect(css).toContain("var(--code-sidebar-width, 250px)");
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

  it("returns 250 when initialized with DEFAULT_SIDEBAR_WIDTH and preserves explicit cached width", () => {
    const { result: defaultResult } = renderHook(() =>
      useWorkspaceShell({
        projectId: 1,
        initialRoots: [projectRoot],
        initialSelectedRootPath: projectRoot.path,
        initialSidebarWidth: DEFAULT_SIDEBAR_WIDTH,
      }),
    );
    expect(defaultResult.current.sidebarWidth).toBe(250);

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
    const { result } = renderHook(() =>
      useWorkspaceShell({
        projectId: 1,
        initialRoots: [projectRoot],
        initialSelectedRootPath: projectRoot.path,
        initialSidebarWidth: DEFAULT_SIDEBAR_WIDTH,
      }),
    );

    const mouseEvent = {
      clientX: 300,
      preventDefault: vi.fn(),
    } as unknown as ReactMouseEvent<HTMLDivElement>;

    act(() => {
      result.current.beginResize(mouseEvent);
    });

    act(() => {
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 100 }));
    });
    expect(result.current.sidebarWidth).toBe(230);

    act(() => {
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 1200 }));
    });
    expect(result.current.sidebarWidth).toBe(640);

    act(() => {
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 400 }));
    });
    expect(result.current.sidebarWidth).toBe(350);

    act(() => {
      window.dispatchEvent(new MouseEvent("mouseup"));
    });
  });
});
