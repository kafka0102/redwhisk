import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  sortActiveTerminalProjectsByMru,
  useSingleWindowProjectMru,
} from "./use-single-window-project-mru";

describe("useSingleWindowProjectMru", () => {
  it("初始化为空数组，并在单帧 act 内连续 touchProjectMru / markTerminalProjectOpened 时不丢失更新", () => {
    const { result } = renderHook(() => useSingleWindowProjectMru());

    expect(result.current.mruProjectIds).toEqual([]);
    expect(result.current.openedTerminalProjectIds).toEqual([]);

    act(() => {
      result.current.touchProjectMru(1);
      result.current.touchProjectMru(2);
      result.current.touchProjectMru(1);
      result.current.markTerminalProjectOpened(10);
      result.current.markTerminalProjectOpened(20);
      result.current.markTerminalProjectOpened(10);
    });

    expect(result.current.mruProjectIds).toEqual([1, 2]);
    expect(result.current.openedTerminalProjectIds).toEqual([10, 20]);

    act(() => {
      result.current.touchProjectMru(3);
      result.current.touchProjectMru(2);
    });

    expect(result.current.mruProjectIds).toEqual([2, 3, 1]);
  });

  it("touchProjectMru 队首已是目标项目时保持数组引用严格 ===，队首不同时正确前置并去重", () => {
    const { result } = renderHook(() => useSingleWindowProjectMru());

    act(() => {
      result.current.touchProjectMru(1);
    });
    const firstRef = result.current.mruProjectIds;
    expect(firstRef).toEqual([1]);

    act(() => {
      result.current.touchProjectMru(1);
    });
    expect(result.current.mruProjectIds).toBe(firstRef);

    act(() => {
      result.current.touchProjectMru(2);
    });
    const secondRef = result.current.mruProjectIds;
    expect(secondRef).toEqual([2, 1]);
    expect(secondRef).not.toBe(firstRef);

    act(() => {
      result.current.touchProjectMru(2);
    });
    expect(result.current.mruProjectIds).toBe(secondRef);

    act(() => {
      result.current.touchProjectMru(1);
    });
    expect(result.current.mruProjectIds).toEqual([1, 2]);
  });

  it("syncTerminalProjectActiveState 支持激活登记与归零移出，removeProjectFromMruAndTerminals 同步清理两份列表", () => {
    const { result } = renderHook(() => useSingleWindowProjectMru());

    act(() => {
      result.current.syncTerminalProjectActiveState(1, true);
      result.current.syncTerminalProjectActiveState(2, true);
      result.current.touchProjectMru(1);
      result.current.touchProjectMru(2);
      result.current.touchProjectMru(3);
    });

    expect(result.current.openedTerminalProjectIds).toEqual([1, 2]);
    expect(result.current.mruProjectIds).toEqual([3, 2, 1]);

    act(() => {
      result.current.syncTerminalProjectActiveState(1, false);
      result.current.syncTerminalProjectActiveState(3, true);
      // 重复激活已开启项目 / 重复关闭未开启项目均幂等不报错
      result.current.syncTerminalProjectActiveState(2, true);
      result.current.syncTerminalProjectActiveState(99, false);
    });

    expect(result.current.openedTerminalProjectIds).toEqual([2, 3]);

    act(() => {
      result.current.removeProjectFromMruAndTerminals(2);
      // 移除不存在于两份列表的项目保持列表不变
      result.current.removeProjectFromMruAndTerminals(999);
    });

    expect(result.current.mruProjectIds).toEqual([3, 1]);
    expect(result.current.openedTerminalProjectIds).toEqual([3]);
  });
});

describe("sortActiveTerminalProjectsByMru", () => {
  it("严格按 mruProjectIds 顺序排列，且次级属性完全反转时不会被覆盖；未命中 MRU 的项目按 id 升序排在末尾", () => {
    const projects = [
      {
        id: 1,
        name: "alpha",
        pinnedAt: 9_000,
        lastIssueActivityAt: 9_000,
      },
      {
        id: 9,
        name: "iota",
        pinnedAt: 8_000,
        lastIssueActivityAt: 8_000,
      },
      {
        id: 3,
        name: "zeta",
        pinnedAt: null,
        lastIssueActivityAt: 100,
      },
      {
        id: 4,
        name: "beta",
        pinnedAt: 5_000,
        lastIssueActivityAt: 5_000,
      },
    ];

    const sorted = sortActiveTerminalProjectsByMru(projects, [3, 1, 3]);
    expect(sorted.map((project) => project.id)).toEqual([3, 1, 4, 9]);
  });
});
