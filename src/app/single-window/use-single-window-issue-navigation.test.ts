import { act, renderHook } from "@testing-library/react";
import { useRef, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EMPTY_FORM } from "../../features/issues/issue-activity-types";
import {
  issuePageStateCache,
  resetIssuePageStateCacheForTests,
} from "../../features/issues/issues-activity-cache";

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
  beforeEach(() => {
    resetIssuePageStateCacheForTests();
  });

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

  it("globalIssueCount 持久读写且不受 clearIssueNavigationState 重置", () => {
    const { result } = renderIssueNavigationHarness({
      initialScope: "all",
    });

    expect(result.current.globalIssueCount).toBe(0);

    act(() => {
      result.current.setGlobalIssueCount(14);
      result.current.openIssueInProject(1, { issueId: 101 });
    });
    expect(result.current.globalIssueCount).toBe(14);

    act(() => {
      result.current.exitIssuesDrill();
    });
    expect(result.current.issuesDrill).toBeNull();
    expect(result.current.globalIssueCount).toBe(14);
  });

  it("handleLinkedIssueDeleted 隔离覆盖缓存命中、requestedIssue 命中、单项目清缓存与项目/Issue 不匹配反例", () => {
    // 1. 命中缓存 + 命中下钻 -> 同清缓存与下钻
    const first = renderIssueNavigationHarness({ initialScope: "all" });
    issuePageStateCache.set(2, {
      dialogMode: "edit",
      form: EMPTY_FORM,
      previousSelectedIssueId: null,
      selectedIssueId: 201,
      isReadOnlyEditRequested: false,
      issueSnapshot: null,
    });
    act(() => {
      first.result.current.openIssueInProject(2, { issueId: 201 });
    });
    act(() => {
      first.result.current.handleLinkedIssueDeleted(2, 201);
    });
    expect(issuePageStateCache.has(2)).toBe(false);
    expect(first.result.current.issuesDrill).toBeNull();
    expect(first.result.current.requestedIssue).toBeNull();
    first.unmount();

    // 2. 未命中缓存 + 命中 requestedIssueRef + 命中下钻 -> 仍清下钻
    resetIssuePageStateCacheForTests();
    const second = renderIssueNavigationHarness({ initialScope: "all" });
    act(() => {
      second.result.current.openIssueInProject(2, { issueId: 202 });
    });
    expect(issuePageStateCache.has(2)).toBe(false);
    act(() => {
      second.result.current.handleLinkedIssueDeleted(2, 202);
    });
    expect(second.result.current.issuesDrill).toBeNull();
    expect(second.result.current.requestedIssue).toBeNull();
    second.unmount();

    // 3. 命中缓存 + 未下钻（单项目）-> 仅清缓存
    resetIssuePageStateCacheForTests();
    const third = renderIssueNavigationHarness({ initialScope: 1 });
    issuePageStateCache.set(1, {
      dialogMode: "edit",
      form: EMPTY_FORM,
      previousSelectedIssueId: null,
      selectedIssueId: 101,
      isReadOnlyEditRequested: false,
      issueSnapshot: null,
    });
    act(() => {
      third.result.current.handleLinkedIssueDeleted(1, 101);
    });
    expect(issuePageStateCache.has(1)).toBe(false);
    expect(third.result.current.issuesDrill).toBeNull();
    third.unmount();

    // 4. 命中下钻项目但 deletedIssueId 不匹配（缓存与 requestedIssueRef 均不等于 deletedIssueId）-> 不清缓存也不清下钻
    resetIssuePageStateCacheForTests();
    const fourth = renderIssueNavigationHarness({ initialScope: "all" });
    issuePageStateCache.set(2, {
      dialogMode: "edit",
      form: EMPTY_FORM,
      previousSelectedIssueId: null,
      selectedIssueId: 201,
      isReadOnlyEditRequested: false,
      issueSnapshot: null,
    });
    act(() => {
      fourth.result.current.openIssueInProject(2, { issueId: 201 });
    });
    act(() => {
      fourth.result.current.handleLinkedIssueDeleted(2, 999);
    });
    expect(issuePageStateCache.has(2)).toBe(true);
    expect(fourth.result.current.issuesDrill).toEqual({ projectId: 2 });
    fourth.unmount();

    // 5. deletedProjectId 不匹配当前下钻项目（清被删项目的缓存但不清当前项目的下钻）
    resetIssuePageStateCacheForTests();
    const fifth = renderIssueNavigationHarness({ initialScope: "all" });
    issuePageStateCache.set(3, {
      dialogMode: "edit",
      form: EMPTY_FORM,
      previousSelectedIssueId: null,
      selectedIssueId: 301,
      isReadOnlyEditRequested: false,
      issueSnapshot: null,
    });
    act(() => {
      fifth.result.current.openIssueInProject(1, { issueId: 301 });
    });
    act(() => {
      fifth.result.current.handleLinkedIssueDeleted(3, 301);
    });
    expect(issuePageStateCache.has(3)).toBe(false);
    expect(fifth.result.current.issuesDrill).toEqual({ projectId: 1 });
    fifth.unmount();
  });

  it("handleLinkedIssueReturnedToBacklog 清理下钻与目标项目缓存、复位导航态并切至 issues 视图", () => {
    // 1. 存在下钻（project 1）且退回另一项目（project 2）：双缓存均被清理，导航态清空，切至 issues
    const withDrill = renderIssueNavigationHarness({ initialScope: "all" });
    issuePageStateCache.set(1, {
      dialogMode: "edit",
      form: EMPTY_FORM,
      previousSelectedIssueId: null,
      selectedIssueId: 101,
      isReadOnlyEditRequested: false,
      issueSnapshot: null,
    });
    issuePageStateCache.set(2, {
      dialogMode: "edit",
      form: EMPTY_FORM,
      previousSelectedIssueId: null,
      selectedIssueId: 201,
      isReadOnlyEditRequested: false,
      issueSnapshot: null,
    });
    act(() => {
      withDrill.result.current.openIssueInProject(1, { issueId: 101 });
    });
    expect(withDrill.result.current.issuesDrill).toEqual({ projectId: 1 });

    act(() => {
      withDrill.result.current.handleLinkedIssueReturnedToBacklog(2);
    });
    expect(issuePageStateCache.has(1)).toBe(false);
    expect(issuePageStateCache.has(2)).toBe(false);
    expect(withDrill.result.current.issuesDrill).toBeNull();
    expect(withDrill.result.current.requestedIssue).toBeNull();
    expect(withDrill.result.current.activeView).toBe("issues");
    withDrill.unmount();

    // 2. 无下钻（单项目 scope）：仅清目标项目缓存并切至 issues
    resetIssuePageStateCacheForTests();
    const withoutDrill = renderIssueNavigationHarness({ initialScope: 2 });
    issuePageStateCache.set(2, {
      dialogMode: "edit",
      form: EMPTY_FORM,
      previousSelectedIssueId: null,
      selectedIssueId: 202,
      isReadOnlyEditRequested: false,
      issueSnapshot: null,
    });
    act(() => {
      withoutDrill.result.current.handleLinkedIssueReturnedToBacklog(2);
    });
    expect(issuePageStateCache.has(2)).toBe(false);
    expect(withoutDrill.result.current.issuesDrill).toBeNull();
    expect(withoutDrill.result.current.activeView).toBe("issues");
    withoutDrill.unmount();
  });
});
