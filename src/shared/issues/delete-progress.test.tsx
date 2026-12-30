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
import {
  DELETE_PROGRESS_EVENT,
  isDeleteProgressEvent,
  type DeleteProgressEvent,
} from "./delete-progress-events";
import { DeleteProgressDialog } from "./delete-progress-dialog";
import {
  buildDeleteProgressView,
  createDeleteProgressLabels,
  EMPTY_DELETE_PROGRESS,
  reduceDeleteProgress,
} from "./delete-progress-model";
import { useDeleteProgress } from "./use-delete-progress";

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
  for (const handler of mockState.handlers.get(DELETE_PROGRESS_EVENT) ?? []) {
    handler(payload);
  }
}

function makeWrapper(fixedLocale: "zh" | "en" = "zh") {
  return ({ children }: { children: ReactNode }) => (
    <I18nProvider fixedLocale={fixedLocale}>{children}</I18nProvider>
  );
}

const baseStandaloneEvent: DeleteProgressEvent = {
  scope: "standalone_session",
  projectId: 12,
  sessionId: 101,
  phase: "stopping_runtime",
  steps: [
    "stopping_runtime",
    "cleaning_worktree",
    "deleting_record",
    "cleaning_storage",
  ],
};

const baseIssueEvent: DeleteProgressEvent = {
  scope: "issue",
  projectId: 12,
  issueId: 42,
  phase: "deleting_remote_host",
  steps: [
    "deleting_remote_host",
    "deleting_record",
    "stopping_runtime",
    "cleaning_worktree",
    "cleaning_storage",
  ],
  detail: "#42",
};

describe("delete-progress-events 类型守卫", () => {
  it("接受合法 standalone_session 与 issue 事件（含可选字段省略）", () => {
    expect(isDeleteProgressEvent(baseStandaloneEvent)).toBe(true);
    expect(isDeleteProgressEvent(baseIssueEvent)).toBe(true);
    expect(
      isDeleteProgressEvent({
        scope: "issue",
        projectId: 1,
        phase: "deleting_record",
        steps: ["deleting_record", "cleaning_storage"],
      }),
    ).toBe(true);
  });

  it("拒绝非法载荷", () => {
    expect(isDeleteProgressEvent(null)).toBe(false);
    expect(isDeleteProgressEvent("invalid")).toBe(false);
    expect(
      isDeleteProgressEvent({ ...baseStandaloneEvent, scope: "unknown" }),
    ).toBe(false);
    expect(
      isDeleteProgressEvent({ ...baseStandaloneEvent, projectId: Number.NaN }),
    ).toBe(false);
    expect(
      isDeleteProgressEvent({ ...baseStandaloneEvent, sessionId: "101" }),
    ).toBe(false);
    expect(isDeleteProgressEvent({ ...baseIssueEvent, issueId: "42" })).toBe(
      false,
    );
    expect(
      isDeleteProgressEvent({ ...baseStandaloneEvent, phase: "invalid" }),
    ).toBe(false);
    expect(isDeleteProgressEvent({ ...baseStandaloneEvent, steps: [] })).toBe(
      false,
    );
    expect(
      isDeleteProgressEvent({
        ...baseStandaloneEvent,
        steps: ["deleting_record", "bogus"],
      }),
    ).toBe(false);
    expect(isDeleteProgressEvent({ ...baseStandaloneEvent, detail: 123 })).toBe(
      false,
    );
  });
});

describe("reduceDeleteProgress", () => {
  it("忽略不在 steps 中的非法 phase 并返回原引用", () => {
    const initial = reduceDeleteProgress(
      EMPTY_DELETE_PROGRESS,
      baseStandaloneEvent,
    );
    const ignored = reduceDeleteProgress(initial, {
      ...baseStandaloneEvent,
      phase: "deleting_remote_host",
    });
    expect(ignored).toBe(initial);
    expect(
      reduceDeleteProgress(EMPTY_DELETE_PROGRESS, {
        ...baseStandaloneEvent,
        phase: "deleting_remote_host",
      }),
    ).toBe(EMPTY_DELETE_PROGRESS);
  });

  it("单调推进并持久化累积 detailsByPhase，忽略乱序回退", () => {
    const step1 = reduceDeleteProgress(EMPTY_DELETE_PROGRESS, baseIssueEvent);
    expect(step1).toEqual({
      scope: "issue",
      steps: baseIssueEvent.steps,
      activePhase: "deleting_remote_host",
      detailsByPhase: { deleting_remote_host: "#42" },
    });

    const step2 = reduceDeleteProgress(step1, {
      ...baseIssueEvent,
      phase: "deleting_record",
      detail: undefined,
    });
    expect(step2.activePhase).toBe("deleting_record");
    expect(step2.detailsByPhase).toEqual({ deleting_remote_host: "#42" });

    // 乱序回退被忽略且返回同一引用
    const regressed = reduceDeleteProgress(step2, baseIssueEvent);
    expect(regressed).toBe(step2);

    // 推进到 cleaning_worktree 并累积新 detail
    const step4 = reduceDeleteProgress(step2, {
      ...baseIssueEvent,
      phase: "cleaning_worktree",
      detail: "feat/issue-42",
    });
    expect(step4.detailsByPhase).toEqual({
      deleting_remote_host: "#42",
      cleaning_worktree: "feat/issue-42",
    });
  });

  it("无变化时返回同一引用，同阶段 detail 更新时返回新引用", () => {
    const step1 = reduceDeleteProgress(
      EMPTY_DELETE_PROGRESS,
      baseStandaloneEvent,
    );
    expect(reduceDeleteProgress(step1, baseStandaloneEvent)).toBe(step1);

    const withDetail = reduceDeleteProgress(step1, {
      ...baseStandaloneEvent,
      phase: "cleaning_worktree",
      detail: "feat/wt-a",
    });
    expect(
      reduceDeleteProgress(withDetail, {
        ...baseStandaloneEvent,
        phase: "cleaning_worktree",
        detail: "feat/wt-a",
      }),
    ).toBe(withDetail);

    // 已有 detail 的当前阶段收到 detail: undefined 时保留原 detail 且返回同一引用
    const withUndefinedDetail = reduceDeleteProgress(withDetail, {
      ...baseStandaloneEvent,
      phase: "cleaning_worktree",
      detail: undefined,
    });
    expect(withUndefinedDetail).toBe(withDetail);
    expect(withUndefinedDetail.detailsByPhase.cleaning_worktree).toBe(
      "feat/wt-a",
    );

    const updatedDetail = reduceDeleteProgress(withDetail, {
      ...baseStandaloneEvent,
      phase: "cleaning_worktree",
      detail: "feat/wt-b",
    });
    expect(updatedDetail).not.toBe(withDetail);
    expect(updatedDetail.detailsByPhase.cleaning_worktree).toBe("feat/wt-b");
  });

  it("仅切换 scope（steps、activePhase 与 detail 均不变）时返回新引用并更新 scope", () => {
    const sharedSteps: DeleteProgressEvent["steps"] = [
      "deleting_record",
      "cleaning_storage",
    ];
    const issueProgress = reduceDeleteProgress(EMPTY_DELETE_PROGRESS, {
      scope: "issue",
      projectId: 12,
      issueId: 42,
      phase: "deleting_record",
      steps: sharedSteps,
    });
    const standaloneProgress = reduceDeleteProgress(issueProgress, {
      scope: "standalone_session",
      projectId: 12,
      sessionId: 101,
      phase: "deleting_record",
      steps: sharedSteps,
    });
    expect(standaloneProgress).not.toBe(issueProgress);
    expect(standaloneProgress.scope).toBe("standalone_session");
    expect(standaloneProgress.steps).toBe(issueProgress.steps);
    expect(standaloneProgress.activePhase).toBe("deleting_record");
  });

  it("steps 变更时重置累积态并保留新 steps 的 detail", () => {
    const step1 = reduceDeleteProgress(EMPTY_DELETE_PROGRESS, baseIssueEvent);
    expect(step1.detailsByPhase.deleting_remote_host).toBe("#42");

    const reset = reduceDeleteProgress(step1, {
      scope: "standalone_session",
      projectId: 12,
      sessionId: 101,
      phase: "cleaning_worktree",
      steps: ["cleaning_worktree", "deleting_record", "cleaning_storage"],
      detail: "feat/standalone",
    });
    expect(reset).toEqual({
      scope: "standalone_session",
      steps: ["cleaning_worktree", "deleting_record", "cleaning_storage"],
      activePhase: "cleaning_worktree",
      detailsByPhase: { cleaning_worktree: "feat/standalone" },
    });
  });

  it("steps 等长但元素或顺序不同时也重置累积态与 detailsByPhase", () => {
    const step1 = reduceDeleteProgress(EMPTY_DELETE_PROGRESS, {
      scope: "standalone_session",
      projectId: 12,
      sessionId: 101,
      phase: "stopping_runtime",
      steps: ["stopping_runtime", "deleting_record", "cleaning_storage"],
      detail: "runtime-101",
    });
    expect(step1.detailsByPhase).toEqual({ stopping_runtime: "runtime-101" });

    const reset = reduceDeleteProgress(step1, {
      scope: "standalone_session",
      projectId: 12,
      sessionId: 101,
      phase: "cleaning_worktree",
      steps: ["cleaning_worktree", "deleting_record", "cleaning_storage"],
      detail: "feat/new",
    });
    expect(reset).toEqual({
      scope: "standalone_session",
      steps: ["cleaning_worktree", "deleting_record", "cleaning_storage"],
      activePhase: "cleaning_worktree",
      detailsByPhase: { cleaning_worktree: "feat/new" },
    });
  });
});

describe("buildDeleteProgressView", () => {
  it("空状态返回 null", () => {
    const labels = createDeleteProgressLabels(i18n.t.bind(i18n));
    expect(buildDeleteProgressView(EMPTY_DELETE_PROGRESS, labels)).toBeNull();
  });

  it("区分 standalone_session 与 issue 标题及步骤文案，并正确映射状态与 detail/fullDetail", async () => {
    await i18n.changeLanguage("zh");
    const labels = createDeleteProgressLabels(i18n.t.bind(i18n));

    const standaloneProgress = reduceDeleteProgress(
      reduceDeleteProgress(EMPTY_DELETE_PROGRESS, {
        ...baseStandaloneEvent,
        phase: "cleaning_worktree",
        detail: "feat/standalone-wt",
      }),
      {
        ...baseStandaloneEvent,
        phase: "deleting_record",
      },
    );
    const standaloneView = buildDeleteProgressView(standaloneProgress, labels);
    expect(standaloneView).toEqual({
      title: "正在删除会话",
      activeStepIndex: 2,
      steps: [
        {
          key: "stopping_runtime",
          label: "停止会话运行态",
          detail: undefined,
          fullDetail: undefined,
          status: "done",
        },
        {
          key: "cleaning_worktree",
          label: "清理托管工作区与分支",
          detail: "feat/standalone-wt",
          fullDetail: "feat/standalone-wt",
          status: "done",
        },
        {
          key: "deleting_record",
          label: "删除会话记录",
          detail: undefined,
          fullDetail: undefined,
          status: "active",
        },
        {
          key: "cleaning_storage",
          label: "清理日志与本地数据",
          detail: undefined,
          fullDetail: undefined,
          status: "pending",
        },
      ],
    });

    const issueProgress = reduceDeleteProgress(
      EMPTY_DELETE_PROGRESS,
      baseIssueEvent,
    );
    const issueView = buildDeleteProgressView(issueProgress, labels);
    expect(issueView?.title).toBe("正在删除 Issue");
    expect(issueView?.activeStepIndex).toBe(0);
    expect(issueView?.steps.map((s) => [s.key, s.label, s.status])).toEqual([
      ["deleting_remote_host", "同步删除远端 Issue", "active"],
      ["deleting_record", "删除 Issue 与会话记录", "pending"],
      ["stopping_runtime", "停止关联会话", "pending"],
      ["cleaning_worktree", "清理托管工作区与分支", "pending"],
      ["cleaning_storage", "清理日志与本地数据", "pending"],
    ]);
    expect(issueView?.steps[0]).toMatchObject({
      detail: "#42",
      fullDetail: "#42",
    });
  });

  it("英文 locale 返回对应英文标题与步骤文案", async () => {
    await i18n.changeLanguage("en");
    try {
      const labels = createDeleteProgressLabels(i18n.t.bind(i18n));
      const standaloneView = buildDeleteProgressView(
        reduceDeleteProgress(EMPTY_DELETE_PROGRESS, baseStandaloneEvent),
        labels,
      );
      expect(standaloneView?.title).toBe("Deleting session");
      expect(standaloneView?.steps[0].label).toBe("Stopping session runtime");
      expect(standaloneView?.steps[2].label).toBe("Deleting session record");

      const issueView = buildDeleteProgressView(
        reduceDeleteProgress(EMPTY_DELETE_PROGRESS, baseIssueEvent),
        labels,
      );
      expect(issueView?.title).toBe("Deleting issue");
      expect(issueView?.steps[0].label).toBe("Deleting remote issue");
      expect(issueView?.steps[1].label).toBe(
        "Deleting issue and session records",
      );
      expect(issueView?.steps[2].label).toBe("Stopping linked sessions");
    } finally {
      await i18n.changeLanguage("zh");
    }
  });
});

describe("useDeleteProgress", () => {
  beforeEach(() => {
    mockState.handlers.clear();
    mockState.unlistenCount = 0;
  });

  it("按 scope/projectId/sessionId 严格过滤并忽略后台草稿、其他会话与 active=false 事件", () => {
    const { result, rerender } = renderHook(
      (props: { active: boolean; sessionId: number | null }) =>
        useDeleteProgress({
          scope: "standalone_session",
          projectId: 12,
          sessionId: props.sessionId,
          active: props.active,
        }),
      {
        initialProps: { active: false, sessionId: 101 },
        wrapper: makeWrapper("zh"),
      },
    );

    act(() => {
      emit(baseStandaloneEvent);
    });
    expect(result.current.steps).toHaveLength(0);

    rerender({ active: true, sessionId: 101 });

    // 忽略非法载荷、scope 不匹配、projectId 不匹配、sessionId 不匹配（如后台草稿）
    act(() => {
      emit({ invalid: true });
      emit(baseIssueEvent);
      emit({ ...baseStandaloneEvent, projectId: 99 });
      emit({ ...baseStandaloneEvent, sessionId: 999 });
    });
    expect(result.current.steps).toHaveLength(0);

    act(() => {
      emit(baseStandaloneEvent);
    });
    expect(result.current.title).toBe("正在删除会话");
    expect(result.current.steps).toHaveLength(4);
    expect(result.current.activeStepIndex).toBe(0);
  });

  it("active=true 且 projectId=null 时不接收任何事件（steps 保持为空）", () => {
    const { result } = renderHook(
      () =>
        useDeleteProgress({
          scope: "standalone_session",
          projectId: null,
          sessionId: 101,
          active: true,
        }),
      { wrapper: makeWrapper("zh") },
    );

    act(() => {
      emit(baseStandaloneEvent);
      emit({ ...baseStandaloneEvent, projectId: null });
    });
    expect(result.current.steps).toHaveLength(0);
    expect(result.current.title).toBeNull();
  });

  it("issue scope 严格核对 issueId，并支持 A -> B -> A 切换无残留与 reset()", () => {
    const { result, rerender } = renderHook(
      (props: { issueId: number }) =>
        useDeleteProgress({
          scope: "issue",
          projectId: 12,
          issueId: props.issueId,
          active: true,
        }),
      {
        initialProps: { issueId: 42 },
        wrapper: makeWrapper("zh"),
      },
    );

    act(() => {
      emit({ ...baseIssueEvent, issueId: 77 });
    });
    expect(result.current.steps).toHaveLength(0);

    act(() => {
      emit(baseIssueEvent);
    });
    expect(result.current.steps).toHaveLength(5);
    expect(result.current.steps[0].detail).toBe("#42");

    // 重复事件无变化
    act(() => {
      emit(baseIssueEvent);
    });
    expect(result.current.activeStepIndex).toBe(0);

    // 切到 B
    rerender({ issueId: 77 });
    expect(result.current.steps).toHaveLength(0);
    expect(result.current.title).toBeNull();

    // 切回 A，应无残留
    rerender({ issueId: 42 });
    expect(result.current.steps).toHaveLength(0);
    expect(result.current.title).toBeNull();

    // 再发事件后 reset() 立即清空
    act(() => {
      emit(baseIssueEvent);
    });
    expect(result.current.steps).toHaveLength(5);

    act(() => {
      result.current.reset();
    });
    expect(result.current.steps).toHaveLength(0);
    expect(result.current.title).toBeNull();
    expect(result.current.activeStepIndex).toBe(0);
  });
});

describe("DeleteProgressDialog", () => {
  it("open=false 不渲染", () => {
    render(
      <DeleteProgressDialog
        open={false}
        steps={[]}
        activeStepIndex={0}
        fallbackMessage="正在删除会话…"
      />,
      { wrapper: makeWrapper("zh") },
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("steps 为空时渲染不可关闭 LoadingDialog(fallbackMessage)", async () => {
    const user = userEvent.setup();
    render(
      <DeleteProgressDialog
        open
        steps={[]}
        activeStepIndex={0}
        fallbackMessage="正在删除会话…"
      />,
      { wrapper: makeWrapper("zh") },
    );
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("正在删除会话…")).toBeInTheDocument();
    expect(within(dialog).queryByRole("button")).not.toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("steps 非空时渲染不可关闭 StepProgressDialog（含 1 / N、步骤名与 detail）", async () => {
    await i18n.changeLanguage("zh");
    const user = userEvent.setup();
    const labels = createDeleteProgressLabels(i18n.t.bind(i18n));
    const view = buildDeleteProgressView(
      reduceDeleteProgress(EMPTY_DELETE_PROGRESS, {
        ...baseIssueEvent,
        phase: "deleting_remote_host",
        detail: "#42",
      }),
      labels,
    )!;

    render(
      <DeleteProgressDialog
        open
        title={view.title}
        steps={view.steps}
        activeStepIndex={view.activeStepIndex}
        fallbackMessage="正在删除 Issue…"
      />,
      { wrapper: makeWrapper("zh") },
    );

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("正在删除 Issue")).toBeInTheDocument();
    expect(within(dialog).getByText("1 / 5")).toBeInTheDocument();
    expect(within(dialog).getByText("同步删除远端 Issue")).toBeInTheDocument();
    const detail = within(dialog).getByText("#42");
    expect(detail).toHaveAttribute("title", "#42");
    expect(within(dialog).queryByRole("button")).not.toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("steps 非空且未传 title 时回退使用 fallbackMessage 作为弹窗标题", () => {
    render(
      <DeleteProgressDialog
        open
        steps={[
          {
            key: "deleting_record",
            label: "删除会话记录",
            status: "active",
          },
        ]}
        activeStepIndex={0}
        fallbackMessage="正在删除会话…"
      />,
      { wrapper: makeWrapper("zh") },
    );

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("正在删除会话…")).toBeInTheDocument();
    expect(within(dialog).getByText("1 / 1")).toBeInTheDocument();
  });
});
