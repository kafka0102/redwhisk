import { act, renderHook } from "@testing-library/react";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";

import type {
  SingleWindowPrimaryView,
  SingleWindowProjectScope,
} from "./single-window-types";
import { useSingleWindowIssueNavigation } from "./use-single-window-issue-navigation";

function renderIssueNavigationHarness(options?: {
  initialScope?: SingleWindowProjectScope;
  workspaceProjectId?: number | null;
}) {
  const onTouchProjectMru = vi.fn();

  const rendered = renderHook(
    ({ workspaceProjectId }: { workspaceProjectId: number | null }) => {
      const [projectScope, setProjectScope] =
        useState<SingleWindowProjectScope>(options?.initialScope ?? "all");
      const [activeView, setActiveView] =
        useState<SingleWindowPrimaryView>("sessions");
      const projectScopeRef = useRef<SingleWindowProjectScope>(projectScope);
      projectScopeRef.current = projectScope;

      const nav = useSingleWindowIssueNavigation({
        projectScopeRef,
        workspaceProjectId,
        setProjectScope,
        onTouchProjectMru,
        setActiveView,
      });

      return {
        ...nav,
        projectScope,
        activeView,
      };
    },
    {
      initialProps: {
        workspaceProjectId: options?.workspaceProjectId ?? null,
      },
    },
  );

  return {
    ...rendered,
    onTouchProjectMru,
  };
}

describe("useSingleWindowIssueNavigation", () => {
  it("handleOpenIssueDirect 显式传入 projectId 时直接钻取目标项目", () => {
    const { result } = renderIssueNavigationHarness({
      initialScope: "all",
      workspaceProjectId: null,
    });

    act(() => {
      result.current.handleOpenIssueDirect({ issueId: 42 }, 3);
    });

    expect(result.current.issuesDrill).toEqual({ projectId: 3 });
    expect(result.current.requestedIssue).toEqual({ issueId: 42 });
    expect(result.current.activeView).toBe("issues");
  });

  it("handleOpenIssueDirect 未传 projectId 且处于单项目 scope 时直接命中当前项目而不下钻", () => {
    const { result } = renderIssueNavigationHarness({
      initialScope: 1,
      workspaceProjectId: 2,
    });

    act(() => {
      result.current.handleOpenIssueDirect({ issueId: 17 });
    });

    expect(result.current.projectScope).toBe(1);
    expect(result.current.issuesDrill).toBeNull();
    expect(result.current.requestedIssue).toEqual({ issueId: 17 });
    expect(result.current.activeView).toBe("issues");
  });

  it("handleOpenIssueDirect 处于 All 态且存在 workspaceProjectId 时回落记忆项目并下钻", () => {
    const { result } = renderIssueNavigationHarness({
      initialScope: "all",
      workspaceProjectId: 2,
    });

    act(() => {
      result.current.handleOpenIssueDirect({ issueId: 88 });
    });

    expect(result.current.projectScope).toBe("all");
    expect(result.current.issuesDrill).toEqual({ projectId: 2 });
    expect(result.current.requestedIssue).toEqual({ issueId: 88 });
    expect(result.current.activeView).toBe("issues");
  });

  it("handleOpenIssueDirect 处于 All 态且无 workspaceProjectId 时直接切到 Issues 并清理新建请求", () => {
    const { result } = renderIssueNavigationHarness({
      initialScope: "all",
      workspaceProjectId: null,
    });

    act(() => {
      result.current.openCreateIssueInProject(1);
    });
    expect(result.current.issueCreateRequest).not.toBeNull();

    act(() => {
      result.current.exitIssuesDrill();
    });

    act(() => {
      result.current.handleOpenIssueDirect({ issueId: 99 });
    });

    expect(result.current.issuesDrill).toBeNull();
    expect(result.current.issueCreateRequest).toBeNull();
    expect(result.current.requestedIssue).toEqual({ issueId: 99 });
    expect(result.current.activeView).toBe("issues");
  });
});
