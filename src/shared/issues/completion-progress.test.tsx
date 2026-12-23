import {
  act,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/i18n";
import i18n from "../i18n/i18n-instance";
import { CompletionProgressDialog } from "./completion-progress-dialog";
import {
  buildCompletionProgressView,
  createCompletionProgressLabels,
  EMPTY_COMPLETION_PROGRESS,
  reduceCompletionProgress,
} from "./completion-progress-model";
import {
  COMPLETION_PROGRESS_EVENT,
  isCompletionProgressEvent,
  type CompletionProgressEvent,
} from "./completion-progress-types";
import { useCompletionProgress } from "./use-completion-progress";

type EventHandler = (payload: unknown) => void;
const mockState = vi.hoisted(() => ({
  handlers: new Map<string, Set<EventHandler>>(),
  unlistenCount: 0,
}));

vi.mock("../tauri-event/use-tauri-event", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../tauri-event/use-tauri-event")>();
  const React = await import("react");
  return {
    ...actual,
    useTauriEvent: (name: string, handler: EventHandler) => {
      const ref = React.useRef(handler);
      React.useEffect(() => {
        ref.current = handler;
      });
      React.useEffect(() => {
        const wrapped: EventHandler = (payload) => ref.current(payload);
        let set = mockState.handlers.get(name);
        if (!set) {
          set = new Set();
          mockState.handlers.set(name, set);
        }
        set.add(wrapped);
        return () => {
          set?.delete(wrapped);
          mockState.unlistenCount += 1;
        };
      }, [name]);
    },
  };
});

function emit(payload: unknown) {
  for (const handler of mockState.handlers.get(COMPLETION_PROGRESS_EVENT) ??
    []) {
    handler(payload);
  }
}

function makeWrapper(fixedLocale: "zh" | "en" = "zh") {
  return ({ children }: { children: ReactNode }) => (
    <I18nProvider fixedLocale={fixedLocale}>{children}</I18nProvider>
  );
}

const baseEvent: CompletionProgressEvent = {
  scope: "issue_flow",
  projectId: 1,
  issueId: 10,
  sessionId: 20,
  route: "no_merge",
  phase: "detecting_workspace",
  steps: [
    "detecting_workspace",
    "cleaning_worktree",
    "archiving_and_completing",
  ],
  noMergeReason: "no_new_commits",
  detail: "issue-10",
};

describe("isCompletionProgressEvent", () => {
  it("接受合法完整与省略可选字段的事件", () => {
    expect(isCompletionProgressEvent(baseEvent)).toBe(true);
    expect(
      isCompletionProgressEvent({
        scope: "issue_no_session",
        projectId: 2,
        route: "remote_close_only",
        phase: "closing_remote_issue",
        steps: ["closing_remote_issue", "committing_completion"],
      }),
    ).toBe(true);
  });

  it("拒绝 null、非对象、缺字段与非法枚举", () => {
    expect(isCompletionProgressEvent(null)).toBe(false);
    expect(isCompletionProgressEvent("bad")).toBe(false);
    expect(isCompletionProgressEvent(Object.assign(() => {}, baseEvent))).toBe(
      false,
    );
    expect(isCompletionProgressEvent({ ...baseEvent, scope: "bad" })).toBe(
      false,
    );
    expect(isCompletionProgressEvent({ ...baseEvent, projectId: "1" })).toBe(
      false,
    );
    expect(isCompletionProgressEvent({ ...baseEvent, issueId: "10" })).toBe(
      false,
    );
    expect(isCompletionProgressEvent({ ...baseEvent, sessionId: true })).toBe(
      false,
    );
    expect(isCompletionProgressEvent({ ...baseEvent, route: "bad" })).toBe(
      false,
    );
    expect(isCompletionProgressEvent({ ...baseEvent, phase: "bad" })).toBe(
      false,
    );
    expect(isCompletionProgressEvent({ ...baseEvent, steps: [] })).toBe(false);
    expect(isCompletionProgressEvent({ ...baseEvent, steps: ["bad"] })).toBe(
      false,
    );
    expect(isCompletionProgressEvent({ ...baseEvent, steps: "bad" })).toBe(
      false,
    );
    expect(
      isCompletionProgressEvent({ ...baseEvent, noMergeReason: "bad" }),
    ).toBe(false);
    expect(isCompletionProgressEvent({ ...baseEvent, detail: 123 })).toBe(
      false,
    );
  });
});

describe("completion-progress-model", () => {
  it("空状态或任一核心字段缺失返回 null，阶段不在 steps 内忽略", () => {
    const labels = createCompletionProgressLabels(i18n.getFixedT("zh"));
    expect(buildCompletionProgressView(EMPTY_COMPLETION_PROGRESS, labels)).toBe(
      null,
    );
    expect(
      buildCompletionProgressView(
        {
          ...EMPTY_COMPLETION_PROGRESS,
          steps: ["detecting_workspace"],
          activePhase: "detecting_workspace",
        },
        labels,
      ),
    ).toBe(null);
    expect(
      buildCompletionProgressView(
        {
          ...EMPTY_COMPLETION_PROGRESS,
          route: "no_merge",
          activePhase: "detecting_workspace",
        },
        labels,
      ),
    ).toBe(null);
    expect(
      buildCompletionProgressView(
        {
          ...EMPTY_COMPLETION_PROGRESS,
          route: "no_merge",
          steps: ["detecting_workspace"],
        },
        labels,
      ),
    ).toBe(null);
    expect(
      reduceCompletionProgress(EMPTY_COMPLETION_PROGRESS, {
        ...baseEvent,
        phase: "pushing_branch",
      }),
    ).toBe(EMPTY_COMPLETION_PROGRESS);
  });

  it("保留每步 detailsByPhase 与 noMergeReason，同 steps 乱序不倒退，重复事件返回原引用", () => {
    const s1 = reduceCompletionProgress(EMPTY_COMPLETION_PROGRESS, {
      ...baseEvent,
      detail: undefined,
    });
    const s2 = reduceCompletionProgress(s1, {
      ...baseEvent,
      phase: "cleaning_worktree",
      noMergeReason: undefined,
      detail: "issue-581",
    });
    // 乱序回退与重复事件均忽略
    expect(
      reduceCompletionProgress(s2, {
        ...baseEvent,
        phase: "detecting_workspace",
        detail: "stale",
      }),
    ).toBe(s2);
    expect(
      reduceCompletionProgress(s2, {
        ...baseEvent,
        phase: "cleaning_worktree",
        noMergeReason: undefined,
        detail: "issue-581",
      }),
    ).toBe(s2);

    // 同 phase 分别只改 detail / noMergeReason / route，及推进且 detail=undefined
    const updatedDetail = reduceCompletionProgress(s2, {
      ...baseEvent,
      phase: "cleaning_worktree",
      noMergeReason: undefined,
      detail: "issue-582",
    });
    expect(updatedDetail.detailsByPhase.cleaning_worktree).toBe("issue-582");
    const updatedReason = reduceCompletionProgress(s1, {
      ...baseEvent,
      detail: undefined,
      noMergeReason: "already_merged",
    });
    expect(updatedReason.noMergeReason).toBe("already_merged");
    const updatedRoute = reduceCompletionProgress(s1, {
      ...baseEvent,
      detail: undefined,
      route: "merge_to_base",
    });
    expect(updatedRoute.route).toBe("merge_to_base");
    const noDetailStep = reduceCompletionProgress(s1, {
      ...baseEvent,
      phase: "cleaning_worktree",
      noMergeReason: undefined,
      detail: undefined,
    });
    expect(noDetailStep.activePhase).toBe("cleaning_worktree");
    expect(noDetailStep.detailsByPhase).toEqual({});

    // 同 phase 只改 route 且 detail=undefined 时不抹掉既有 detail
    const routeOnlyChange = reduceCompletionProgress(s2, {
      ...baseEvent,
      phase: "cleaning_worktree",
      route: "merge_to_base",
      noMergeReason: undefined,
      detail: undefined,
    });
    expect(routeOnlyChange.detailsByPhase.cleaning_worktree).toBe("issue-581");

    // activePhase 为 null 但 steps 匹配时按新状态初始化（丢弃旧详情与原因）
    const fromNullActive = reduceCompletionProgress(
      {
        ...EMPTY_COMPLETION_PROGRESS,
        steps: baseEvent.steps,
        activePhase: null,
        detailsByPhase: { cleaning_worktree: "stale" },
        noMergeReason: "already_merged",
      },
      { ...baseEvent, noMergeReason: undefined, detail: "fresh" },
    );
    expect(fromNullActive.activePhase).toBe("detecting_workspace");
    expect(fromNullActive.detailsByPhase).toEqual({
      detecting_workspace: "fresh",
    });
    expect(fromNullActive.noMergeReason).toBeUndefined();

    // 右侧更长且前缀相同（length 不同）仍触发重排
    const longerSteps = reduceCompletionProgress(
      {
        ...EMPTY_COMPLETION_PROGRESS,
        route: "no_merge",
        steps: ["detecting_workspace", "archiving_and_completing"],
        activePhase: "detecting_workspace",
      },
      {
        ...baseEvent,
        steps: [
          "detecting_workspace",
          "archiving_and_completing",
          "cleaning_worktree",
        ],
        phase: "cleaning_worktree",
        detail: "wt",
      },
    );
    expect(longerSteps.steps).toHaveLength(3);
    expect(longerSteps.activePhase).toBe("cleaning_worktree");

    const view = buildCompletionProgressView(
      s2,
      createCompletionProgressLabels(i18n.getFixedT("zh")),
    );
    expect(view?.activeStepIndex).toBe(1);
    expect(view?.steps[0]).toMatchObject({
      key: "detecting_workspace",
      status: "done",
      detail: "无需合并 · 0 个新增提交",
    });
    expect(view?.steps[1]).toMatchObject({
      key: "cleaning_worktree",
      status: "active",
      detail: "issue-581",
    });
    expect(view?.steps[2]).toMatchObject({
      key: "archiving_and_completing",
      status: "pending",
    });
  });

  it("新 steps 清单触发重排并重置旧详情与原因，带 rawDetail 的 current_branch 拼接展示", () => {
    const first = reduceCompletionProgress(EMPTY_COMPLETION_PROGRESS, {
      ...baseEvent,
      noMergeReason: "current_branch",
      detail: "main",
    });
    const zhView = buildCompletionProgressView(
      first,
      createCompletionProgressLabels(i18n.getFixedT("zh")),
    );
    expect(zhView?.steps[0]?.detail).toBe("无需合并 · 当前分支 (main)");

    const second = reduceCompletionProgress(first, {
      ...baseEvent,
      route: "remote_close_only",
      phase: "closing_remote_issue",
      steps: ["closing_remote_issue", "archiving_and_completing"],
      noMergeReason: undefined,
      detail: "GH #101",
    });
    expect(second.noMergeReason).toBeUndefined();
    expect(second.detailsByPhase).toEqual({ closing_remote_issue: "GH #101" });
    expect(
      buildCompletionProgressView(
        second,
        createCompletionProgressLabels(i18n.getFixedT("en")),
      )?.title,
    ).toBe("Closing remote issue");

    // 同长度不同 steps 仍触发重排，merge_to_base 无 noMergeReason 保留原始 detail
    const sameLenDifferent = reduceCompletionProgress(first, {
      ...baseEvent,
      route: "merge_to_base",
      steps: [
        "detecting_workspace",
        "merging_worktree",
        "archiving_and_completing",
      ],
      noMergeReason: undefined,
      detail: "issue-16 -> main",
    });
    expect(sameLenDifferent.noMergeReason).toBeUndefined();
    expect(
      buildCompletionProgressView(
        sameLenDifferent,
        createCompletionProgressLabels(i18n.getFixedT("zh")),
      )?.steps[0]?.detail,
    ).toBe("issue-16 -> main");
  });

  it("完整映射全部枚举且无缺失文案（中英双语）", () => {
    const phases = [
      "detecting_workspace",
      "discarding_changes",
      "merging_worktree",
      "cleaning_worktree",
      "pushing_branch",
      "publishing_change_request",
      "closing_remote_issue",
      "archiving_and_completing",
      "committing_completion",
    ] as const;
    for (const locale of ["zh", "en"] as const) {
      const labels = createCompletionProgressLabels(i18n.getFixedT(locale));
      for (const phase of phases) {
        expect(labels.steps[phase].length).toBeGreaterThan(0);
      }
    }
  });
});

describe("useCompletionProgress", () => {
  beforeEach(() => {
    mockState.handlers.clear();
    mockState.unlistenCount = 0;
  });

  it("严格过滤跨实体事件，支持 A -> B -> A 复位、reset 与卸载释放", () => {
    const { result, rerender, unmount } = renderHook(
      (props: {
        scope: "issue_flow" | "standalone_session";
        projectId: number | null;
        issueId?: number | null;
        sessionId?: number | null;
        active: boolean;
        isWaitingAutoCommit?: boolean;
      }) => useCompletionProgress(props),
      {
        wrapper: makeWrapper("zh"),
        initialProps: {
          scope: "issue_flow",
          projectId: 1,
          issueId: 10,
          active: true,
        },
      },
    );

    act(() => {
      emit({ ...baseEvent, projectId: 99 }); // 跨项目忽略
    });
    expect(result.current.steps).toHaveLength(0);
    act(() => {
      emit({ ...baseEvent, issueId: 99 }); // 跨 issue 忽略
    });
    expect(result.current.steps).toHaveLength(0);
    act(() => {
      emit({ ...baseEvent, scope: "issue_no_session" }); // 跨 scope 忽略
    });
    expect(result.current.steps).toHaveLength(0);
    act(() => {
      emit({ ...baseEvent, detail: 123 }); // 非法 payload 忽略
    });
    expect(result.current.steps).toHaveLength(0);
    act(() => {
      emit(baseEvent);
    });
    expect(result.current.steps).toHaveLength(3);

    // 重复事件不触发无谓重算
    act(() => emit(baseEvent));
    expect(result.current.activeStepIndex).toBe(0);

    // A -> B -> A 自动复位
    rerender({ scope: "issue_flow", projectId: 1, issueId: 11, active: true });
    expect(result.current.steps).toHaveLength(0);
    rerender({ scope: "issue_flow", projectId: 1, issueId: 10, active: true });
    expect(result.current.steps).toHaveLength(0);

    // 缺少 issueId / projectId=null 均忽略
    rerender({
      scope: "issue_flow",
      projectId: 1,
      issueId: undefined,
      active: true,
    });
    act(() => emit(baseEvent));
    expect(result.current.steps).toHaveLength(0);
    rerender({
      scope: "issue_flow",
      projectId: null,
      issueId: 10,
      active: true,
    });
    act(() => emit(baseEvent));
    expect(result.current.steps).toHaveLength(0);

    // standalone_session 按 sessionId 过滤（含缺 sessionId）
    rerender({
      scope: "standalone_session",
      projectId: 1,
      sessionId: undefined,
      active: true,
    });
    act(() =>
      emit({
        ...baseEvent,
        scope: "standalone_session",
        sessionId: 77,
        route: "standalone_worktree",
      }),
    );
    expect(result.current.steps).toHaveLength(0);
    rerender({
      scope: "standalone_session",
      projectId: 1,
      sessionId: 77,
      active: true,
    });
    act(() => {
      emit({ ...baseEvent, scope: "standalone_session", sessionId: 88 });
    });
    expect(result.current.steps).toHaveLength(0);
    act(() => {
      emit({
        ...baseEvent,
        scope: "standalone_session",
        sessionId: 77,
        route: "standalone_worktree",
      });
    });
    expect(result.current.steps).toHaveLength(3);

    // reset 清零
    act(() => result.current.reset());
    expect(result.current.steps).toHaveLength(0);

    // active=false 忽略事件
    rerender({
      scope: "standalone_session",
      projectId: 1,
      sessionId: 77,
      active: false,
    });
    act(() =>
      emit({ ...baseEvent, scope: "standalone_session", sessionId: 77 }),
    );
    expect(result.current.steps).toHaveLength(0);

    unmount();
    expect(mockState.unlistenCount).toBe(1);
  });

  it("仅 waiting_auto_commit 且 active 时允许 dismiss，切换目标或退出自动复位", () => {
    const { result, rerender } = renderHook(
      (props: {
        isWaitingAutoCommit?: boolean;
        active: boolean;
        issueId: number;
      }) =>
        useCompletionProgress({
          scope: "issue_flow",
          projectId: 1,
          issueId: props.issueId,
          active: props.active,
          isWaitingAutoCommit: props.isWaitingAutoCommit,
        }),
      {
        wrapper: makeWrapper("zh"),
        initialProps: {
          isWaitingAutoCommit: false as boolean | undefined,
          active: true,
          issueId: 10,
        },
      },
    );

    act(() => result.current.dismiss());
    expect(result.current.dismissed).toBe(false);

    rerender({ isWaitingAutoCommit: undefined, active: true, issueId: 10 });
    act(() => result.current.dismiss());
    expect(result.current.dismissed).toBe(false);

    rerender({ isWaitingAutoCommit: true, active: false, issueId: 10 });
    act(() => result.current.dismiss());
    expect(result.current.dismissed).toBe(false);

    // waiting=true 且 active=true 但 projectId=null 时 dismiss 不生效
    const nullProject = renderHook(
      () =>
        useCompletionProgress({
          scope: "issue_flow",
          projectId: null,
          issueId: 10,
          active: true,
          isWaitingAutoCommit: true,
        }),
      { wrapper: makeWrapper("zh") },
    );
    act(() => nullProject.result.current.dismiss());
    expect(nullProject.result.current.dismissed).toBe(false);
    nullProject.unmount();

    rerender({ isWaitingAutoCommit: true, active: true, issueId: 10 });
    act(() => result.current.dismiss());
    expect(result.current.dismissed).toBe(true);

    // active 变 false（waiting 仍为 true）立即复位
    rerender({ isWaitingAutoCommit: true, active: false, issueId: 10 });
    expect(result.current.dismissed).toBe(false);
    rerender({ isWaitingAutoCommit: true, active: true, issueId: 10 });
    expect(result.current.dismissed).toBe(false);

    // dismissed 后直接切换 issueId（waiting 仍为 true）也立即复位
    act(() => result.current.dismiss());
    expect(result.current.dismissed).toBe(true);
    rerender({ isWaitingAutoCommit: true, active: true, issueId: 11 });
    expect(result.current.dismissed).toBe(false);

    // 退出 waiting 复位
    act(() => result.current.dismiss());
    expect(result.current.dismissed).toBe(true);
    rerender({ isWaitingAutoCommit: false, active: true, issueId: 11 });
    expect(result.current.dismissed).toBe(false);
    rerender({ isWaitingAutoCommit: true, active: true, issueId: 11 });
    expect(result.current.dismissed).toBe(false);
  });
});

describe("CompletionProgressDialog", () => {
  it("open=false 不渲染，无步骤渲染不可关闭 LoadingDialog", () => {
    const { rerender } = render(
      <CompletionProgressDialog
        open={false}
        steps={[]}
        activeStepIndex={0}
        fallbackMessage="正在提交..."
      />,
      { wrapper: makeWrapper("zh") },
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    rerender(
      <CompletionProgressDialog
        open
        steps={[]}
        activeStepIndex={0}
        fallbackMessage="正在提交..."
      />,
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("正在提交...");
    expect(within(dialog).queryByRole("button")).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
  });

  it("有步骤且非 waiting_auto_commit 不可关闭，title 缺省使用默认标题", async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    render(
      <CompletionProgressDialog
        open
        steps={[
          {
            key: "detecting_workspace",
            label: "检测工作区状态",
            status: "active",
          },
        ]}
        activeStepIndex={0}
        fallbackMessage="正在提交..."
        closeLabel="关闭提交进度"
        onDismiss={onDismiss}
      />,
      { wrapper: makeWrapper("zh") },
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("正在完成任务");
    expect(within(dialog).queryByRole("button")).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
    await user.keyboard("{Escape}");
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("waiting_auto_commit 开放关闭按钮并触发 onDismiss", async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    render(
      <CompletionProgressDialog
        open
        isWaitingAutoCommit
        steps={[]}
        activeStepIndex={0}
        fallbackMessage="正在提交..."
        closeLabel="关闭提交进度"
        onDismiss={onDismiss}
      />,
      { wrapper: makeWrapper("zh") },
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("正在等待自动提交");
    expect(dialog).toHaveTextContent("等待智能体自动提交");
    await user.click(screen.getByRole("button", { name: "关闭提交进度" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
