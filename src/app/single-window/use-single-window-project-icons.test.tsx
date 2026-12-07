import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getProjectIcon } from "../../features/project/project-commands";
import type { ProjectSummary } from "../app";
import { useSingleWindowProjectIcons } from "./use-single-window-project-icons";

vi.mock("../../features/project/project-commands", () => ({
  getProjectIcon: vi.fn(),
}));

const mockedGetProjectIcon = vi.mocked(getProjectIcon);

function makeProject(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    id: 1,
    name: "redwhisk",
    path: "/tmp/redwhisk",
    worktreeLocation: "repo_sibling",
    worktreeSetupCommand: "",
    recentOpenedAt: "Opened just now",
    status: "available",
    hasOpenWindow: false,
    codeWorkspaces: [],
    ...overrides,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useSingleWindowProjectIcons", () => {
  beforeEach(() => {
    mockedGetProjectIcon.mockReset();
  });

  it("并发请求多项目并按 projectId 映射返回", async () => {
    mockedGetProjectIcon.mockImplementation(async ({ projectId }) => {
      if (projectId === 1) {
        return { projectId: 1, dataUri: "data:image/png;base64,ONE" };
      }
      return { projectId, dataUri: null };
    });

    const projects = [
      makeProject({ id: 1, name: "redwhisk", path: "/tmp/redwhisk" }),
      makeProject({ id: 2, name: "acme-api", path: "/tmp/acme-api" }),
    ];

    const { result } = renderHook(() => useSingleWindowProjectIcons(projects));

    await waitFor(() => {
      expect(result.current).toEqual({
        1: "data:image/png;base64,ONE",
        2: null,
      });
    });

    expect(mockedGetProjectIcon).toHaveBeenCalledTimes(2);
    expect(mockedGetProjectIcon).toHaveBeenCalledWith({ projectId: 1 });
    expect(mockedGetProjectIcon).toHaveBeenCalledWith({ projectId: 2 });
  });

  it("同 id + path 重渲染不重复请求，在途请求不并发重复触发", async () => {
    const firstDeferred = createDeferred<{
      projectId: number;
      dataUri: string | null;
    }>();
    const secondDeferred = createDeferred<{
      projectId: number;
      dataUri: string | null;
    }>();

    mockedGetProjectIcon.mockImplementation(({ projectId }) => {
      if (projectId === 1) {
        return firstDeferred.promise;
      }
      return secondDeferred.promise;
    });

    const initialProjects = [
      makeProject({ id: 1, name: "redwhisk", path: "/tmp/redwhisk" }),
    ];
    const { result, rerender } = renderHook(
      ({ projects }: { projects: ProjectSummary[] }) =>
        useSingleWindowProjectIcons(projects),
      { initialProps: { projects: initialProjects } },
    );

    expect(mockedGetProjectIcon).toHaveBeenCalledTimes(1);

    // 在途期间传入新数组引用（同 id + path）以及新增项目 2：项目 1 不得重复并发请求
    rerender({
      projects: [
        makeProject({
          id: 1,
          name: "redwhisk",
          path: "/tmp/redwhisk",
          recentOpenedAt: "1m ago",
        }),
        makeProject({ id: 2, name: "acme-api", path: "/tmp/acme-api" }),
      ],
    });

    expect(mockedGetProjectIcon).toHaveBeenCalledTimes(2);

    await act(async () => {
      firstDeferred.resolve({
        projectId: 1,
        dataUri: "data:image/png;base64,ONE",
      });
      secondDeferred.resolve({
        projectId: 2,
        dataUri: "data:image/png;base64,TWO",
      });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(result.current).toEqual({
        1: "data:image/png;base64,ONE",
        2: "data:image/png;base64,TWO",
      });
    });

    // 已完成后同 id + path 再次重渲染不重复调用
    rerender({
      projects: [
        makeProject({ id: 1, name: "redwhisk-renamed", path: "/tmp/redwhisk" }),
        makeProject({ id: 2, name: "acme-api", path: "/tmp/acme-api" }),
      ],
    });

    expect(mockedGetProjectIcon).toHaveBeenCalledTimes(2);
  });

  it("project.path 改变时触发新一轮拉取并覆盖结果，且忽略旧 path 的迟到响应", async () => {
    const oldPathDeferred = createDeferred<{
      projectId: number;
      dataUri: string | null;
    }>();
    const newPathDeferred = createDeferred<{
      projectId: number;
      dataUri: string | null;
    }>();

    mockedGetProjectIcon
      .mockReturnValueOnce(oldPathDeferred.promise)
      .mockReturnValueOnce(newPathDeferred.promise);

    const { result, rerender } = renderHook(
      ({ projects }: { projects: ProjectSummary[] }) =>
        useSingleWindowProjectIcons(projects),
      {
        initialProps: {
          projects: [
            makeProject({ id: 1, name: "redwhisk", path: "/tmp/old-path" }),
          ],
        },
      },
    );

    expect(mockedGetProjectIcon).toHaveBeenCalledTimes(1);

    rerender({
      projects: [
        makeProject({ id: 1, name: "redwhisk", path: "/tmp/new-path" }),
      ],
    });

    expect(mockedGetProjectIcon).toHaveBeenCalledTimes(2);

    await act(async () => {
      newPathDeferred.resolve({
        projectId: 1,
        dataUri: "data:image/png;base64,NEW",
      });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(result.current).toEqual({ 1: "data:image/png;base64,NEW" });
    });

    // 旧 path 的在途请求随后到达时，不得覆盖新 path 结果
    await act(async () => {
      oldPathDeferred.resolve({
        projectId: 1,
        dataUri: "data:image/png;base64,OLD_STALE",
      });
      await Promise.resolve();
    });

    expect(result.current).toEqual({ 1: "data:image/png;base64,NEW" });
  });

  it("project.path 变更并加载新路径后切回原 path，会清理旧缓存并重新拉取最新结果", async () => {
    mockedGetProjectIcon
      .mockResolvedValueOnce({
        projectId: 1,
        dataUri: "data:image/png;base64,ICON_A",
      })
      .mockResolvedValueOnce({
        projectId: 1,
        dataUri: "data:image/png;base64,ICON_B",
      })
      .mockResolvedValueOnce({
        projectId: 1,
        dataUri: "data:image/png;base64,ICON_A_REFRESHED",
      });

    const { result, rerender } = renderHook(
      ({ projects }: { projects: ProjectSummary[] }) =>
        useSingleWindowProjectIcons(projects),
      {
        initialProps: {
          projects: [
            makeProject({ id: 1, name: "redwhisk", path: "/tmp/path-a" }),
          ],
        },
      },
    );

    await waitFor(() => {
      expect(result.current).toEqual({ 1: "data:image/png;base64,ICON_A" });
    });
    expect(mockedGetProjectIcon).toHaveBeenCalledTimes(1);

    rerender({
      projects: [makeProject({ id: 1, name: "redwhisk", path: "/tmp/path-b" })],
    });

    await waitFor(() => {
      expect(result.current).toEqual({ 1: "data:image/png;base64,ICON_B" });
    });
    expect(mockedGetProjectIcon).toHaveBeenCalledTimes(2);

    rerender({
      projects: [makeProject({ id: 1, name: "redwhisk", path: "/tmp/path-a" })],
    });

    expect(mockedGetProjectIcon).toHaveBeenCalledTimes(3);
    await waitFor(() => {
      expect(result.current).toEqual({
        1: "data:image/png;base64,ICON_A_REFRESHED",
      });
    });
  });

  it("组件卸载后忽略在途响应，且单项目失败静默降级为 null 不影响其他项目", async () => {
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    try {
      const pendingUnmount = createDeferred<{
        projectId: number;
        dataUri: string | null;
      }>();
      mockedGetProjectIcon.mockReturnValueOnce(pendingUnmount.promise);

      const { unmount } = renderHook(() =>
        useSingleWindowProjectIcons([
          makeProject({ id: 1, name: "redwhisk", path: "/tmp/redwhisk" }),
        ]),
      );

      unmount();

      await act(async () => {
        pendingUnmount.resolve({
          projectId: 1,
          dataUri: "data:image/png;base64,LATE",
        });
        await Promise.resolve();
      });

      mockedGetProjectIcon.mockReset();
      mockedGetProjectIcon.mockImplementation(async ({ projectId }) => {
        if (projectId === 1) {
          throw new Error("boom");
        }
        return { projectId, dataUri: "data:image/svg+xml;base64,OK" };
      });

      const { result } = renderHook(() =>
        useSingleWindowProjectIcons([
          makeProject({ id: 1, name: "broken", path: "/tmp/broken" }),
          makeProject({ id: 2, name: "healthy", path: "/tmp/healthy" }),
        ]),
      );

      await waitFor(() => {
        expect(result.current).toEqual({
          1: null,
          2: "data:image/svg+xml;base64,OK",
        });
      });

      expect(consoleErrorSpy).not.toHaveBeenCalled();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });
});
