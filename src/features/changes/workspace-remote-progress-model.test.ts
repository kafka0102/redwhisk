import { describe, expect, it } from "vitest";

import enLocale from "../../shared/i18n/locales/en.json";
import zhLocale from "../../shared/i18n/locales/zh.json";
import {
  buildWorkspaceRemoteProgressView,
  EMPTY_WORKSPACE_REMOTE_PROGRESS,
  reduceWorkspaceRemoteProgress,
  type WorkspaceRemoteProgressLabels,
} from "./workspace-remote-progress-model";
import {
  WORKSPACE_REMOTE_PROGRESS_EVENT,
  isWorkspaceRemoteProgressEvent,
  type WorkspaceRemoteProgressEvent,
} from "../../shared/workspace/workspace-remote-progress-types";

const LABELS: WorkspaceRemoteProgressLabels = {
  titlePull: "正在拉取远端更改",
  titlePush: "正在推送本地提交",
  titleSync: "正在同步更改",
  fetchingRemote: "拉取远端更新",
  fetchingRemoteStatus: "拉取远端状态",
  fastForwarding: "快进合并上游",
  integratingRemote: "整合本地提交",
  pushingRemote: "推送提交到远端",
};

function makeEvent(
  overrides: Partial<WorkspaceRemoteProgressEvent> = {},
): WorkspaceRemoteProgressEvent {
  return {
    projectId: 7,
    workspacePath: "/var/folders/tmp/repo",
    operation: "pull",
    phase: "fetching_remote",
    steps: ["fetching_remote", "integrating_remote"],
    detail: "git fetch origin main",
    ...overrides,
  };
}

describe("isWorkspaceRemoteProgressEvent", () => {
  it("exposes expected kebab-case event name", () => {
    expect(WORKSPACE_REMOTE_PROGRESS_EVENT).toBe("workspace-remote-progress");
  });

  it("accepts valid payloads with optional detail", () => {
    expect(isWorkspaceRemoteProgressEvent(makeEvent())).toBe(true);
    expect(
      isWorkspaceRemoteProgressEvent(
        makeEvent({
          operation: "push",
          phase: "fast_forwarding",
          steps: ["fetching_remote", "fast_forwarding", "pushing_remote"],
          detail: undefined,
        }),
      ),
    ).toBe(true);
    expect(
      isWorkspaceRemoteProgressEvent(
        makeEvent({
          operation: "push",
          phase: "pushing_remote",
          steps: ["fetching_remote", "pushing_remote"],
          detail: "",
        }),
      ),
    ).toBe(true);
  });

  it("rejects null, primitives, missing fields, invalid enums, empty steps, and non-string detail", () => {
    expect(isWorkspaceRemoteProgressEvent(null)).toBe(false);
    expect(isWorkspaceRemoteProgressEvent(undefined)).toBe(false);
    expect(isWorkspaceRemoteProgressEvent("invalid")).toBe(false);
    expect(isWorkspaceRemoteProgressEvent(42)).toBe(false);
    expect(isWorkspaceRemoteProgressEvent([])).toBe(false);
    expect(
      isWorkspaceRemoteProgressEvent({ ...makeEvent(), projectId: "7" }),
    ).toBe(false);
    expect(
      isWorkspaceRemoteProgressEvent({ ...makeEvent(), projectId: undefined }),
    ).toBe(false);
    expect(
      isWorkspaceRemoteProgressEvent({ ...makeEvent(), workspacePath: 123 }),
    ).toBe(false);
    expect(
      isWorkspaceRemoteProgressEvent({
        ...makeEvent(),
        workspacePath: undefined,
      }),
    ).toBe(false);
    expect(
      isWorkspaceRemoteProgressEvent({ ...makeEvent(), operation: "sync" }),
    ).toBe(false);
    expect(
      isWorkspaceRemoteProgressEvent({
        ...makeEvent(),
        operation: undefined,
      }),
    ).toBe(false);
    expect(
      isWorkspaceRemoteProgressEvent({ ...makeEvent(), phase: "unknown" }),
    ).toBe(false);
    expect(isWorkspaceRemoteProgressEvent({ ...makeEvent(), steps: [] })).toBe(
      false,
    );
    expect(
      isWorkspaceRemoteProgressEvent({
        ...makeEvent(),
        steps: ["fetching_remote", "invalid_phase"],
      }),
    ).toBe(false);
    expect(
      isWorkspaceRemoteProgressEvent({
        ...makeEvent(),
        steps: "fetching_remote",
      }),
    ).toBe(false);
    expect(
      isWorkspaceRemoteProgressEvent({ ...makeEvent(), detail: 123 }),
    ).toBe(false);
    expect(
      isWorkspaceRemoteProgressEvent({ ...makeEvent(), detail: null }),
    ).toBe(false);
  });
});

describe("workspace-remote-progress-model", () => {
  it("returns null view before any matching event arrives or when steps/activePhase is incomplete", () => {
    expect(
      buildWorkspaceRemoteProgressView({
        mode: "pull",
        progress: EMPTY_WORKSPACE_REMOTE_PROGRESS,
        labels: LABELS,
      }),
    ).toBeNull();
    expect(
      buildWorkspaceRemoteProgressView({
        mode: "pull",
        progress: {
          steps: [],
          activePhase: "fetching_remote",
          detailsByPhase: {},
        },
        labels: LABELS,
      }),
    ).toBeNull();
    expect(
      buildWorkspaceRemoteProgressView({
        mode: "pull",
        progress: {
          steps: ["fetching_remote"],
          activePhase: null,
          detailsByPhase: {},
        },
        labels: LABELS,
      }),
    ).toBeNull();
  });

  it("preserves existing detail when duplicate omits detail, handles detail-less advance, and emits step-only upgrade", () => {
    let state = reduceWorkspaceRemoteProgress(
      EMPTY_WORKSPACE_REMOTE_PROGRESS,
      makeEvent({
        operation: "push",
        phase: "fetching_remote",
        steps: ["fetching_remote", "pushing_remote"],
        detail: "git fetch origin",
      }),
      "push",
    );
    const sameRefOnMissingDetail = reduceWorkspaceRemoteProgress(
      state,
      makeEvent({
        operation: "push",
        phase: "fetching_remote",
        steps: ["fetching_remote", "pushing_remote"],
        detail: undefined,
      }),
      "push",
    );
    expect(sameRefOnMissingDetail).toBe(state);
    expect(sameRefOnMissingDetail.detailsByPhase.fetching_remote).toBe(
      "git fetch origin",
    );

    const upgradedSamePhase = reduceWorkspaceRemoteProgress(
      state,
      makeEvent({
        operation: "push",
        phase: "fetching_remote",
        steps: ["fetching_remote", "fast_forwarding", "pushing_remote"],
        detail: "git fetch origin",
      }),
      "push",
    );
    expect(upgradedSamePhase).not.toBe(state);
    expect(upgradedSamePhase.steps).toEqual([
      "fetching_remote",
      "fast_forwarding",
      "pushing_remote",
    ]);

    state = reduceWorkspaceRemoteProgress(
      EMPTY_WORKSPACE_REMOTE_PROGRESS,
      makeEvent({
        operation: "pull",
        phase: "fetching_remote",
        steps: ["fetching_remote", "integrating_remote"],
        detail: undefined,
      }),
      "pull",
    );
    const advancedWithoutDetail = reduceWorkspaceRemoteProgress(
      state,
      makeEvent({
        operation: "pull",
        phase: "integrating_remote",
        steps: ["fetching_remote", "integrating_remote"],
        detail: undefined,
      }),
      "pull",
    );
    expect(advancedWithoutDetail).not.toBe(state);
    expect(advancedWithoutDetail.activePhase).toBe("integrating_remote");
  });

  it("handles pull two-step flow, preserves per-step details, and ignores out-of-order/duplicate/wrong-op events", () => {
    let state = EMPTY_WORKSPACE_REMOTE_PROGRESS;
    state = reduceWorkspaceRemoteProgress(
      state,
      makeEvent({
        operation: "push",
        phase: "fetching_remote",
        steps: ["fetching_remote", "pushing_remote"],
      }),
      "pull",
    );
    expect(state).toBe(EMPTY_WORKSPACE_REMOTE_PROGRESS);

    state = reduceWorkspaceRemoteProgress(
      state,
      makeEvent({
        operation: "pull",
        phase: "fetching_remote",
        steps: ["fetching_remote", "integrating_remote"],
        detail: "git fetch origin main",
      }),
      "pull",
    );
    const sameRef = reduceWorkspaceRemoteProgress(
      state,
      makeEvent({
        operation: "pull",
        phase: "fetching_remote",
        steps: ["fetching_remote", "integrating_remote"],
        detail: "git fetch origin main",
      }),
      "pull",
    );
    expect(sameRef).toBe(state);

    state = reduceWorkspaceRemoteProgress(
      state,
      makeEvent({
        operation: "pull",
        phase: "fetching_remote",
        steps: ["fetching_remote", "integrating_remote"],
        detail: "git fetch origin feature/a",
      }),
      "pull",
    );
    state = reduceWorkspaceRemoteProgress(
      state,
      makeEvent({
        operation: "pull",
        phase: "integrating_remote",
        steps: ["fetching_remote", "integrating_remote"],
        detail: "git rebase origin/main",
      }),
      "pull",
    );
    const regressed = reduceWorkspaceRemoteProgress(
      state,
      makeEvent({
        operation: "pull",
        phase: "fetching_remote",
        steps: ["fetching_remote", "integrating_remote"],
        detail: "stale fetch",
      }),
      "pull",
    );
    expect(regressed).toBe(state);

    const unknownPhase = reduceWorkspaceRemoteProgress(
      state,
      makeEvent({
        operation: "pull",
        phase: "pushing_remote",
        steps: ["fetching_remote", "integrating_remote"],
        detail: "ignored",
      }),
      "pull",
    );
    expect(unknownPhase).toBe(state);

    const view = buildWorkspaceRemoteProgressView({
      mode: "pull",
      progress: state,
      labels: LABELS,
    });
    expect(view).toEqual({
      title: "正在拉取远端更改",
      activeIndex: 1,
      steps: [
        {
          key: "fetching_remote",
          label: "拉取远端更新",
          detail: "git fetch origin feature/a",
          status: "done",
        },
        {
          key: "integrating_remote",
          label: "整合本地提交",
          detail: "git rebase origin/main",
          status: "active",
        },
      ],
    });
  });

  it("handles push dynamic upgrade from 2 steps to 3 steps without downgrading", () => {
    let state = EMPTY_WORKSPACE_REMOTE_PROGRESS;
    state = reduceWorkspaceRemoteProgress(
      state,
      makeEvent({
        operation: "push",
        phase: "fetching_remote",
        steps: ["fetching_remote", "pushing_remote"],
        detail: "git fetch origin",
      }),
      "push",
    );
    expect(
      buildWorkspaceRemoteProgressView({
        mode: "push",
        progress: state,
        labels: LABELS,
      }),
    ).toEqual({
      title: "正在推送本地提交",
      activeIndex: 0,
      steps: [
        {
          key: "fetching_remote",
          label: "拉取远端状态",
          detail: "git fetch origin",
          status: "active",
        },
        {
          key: "pushing_remote",
          label: "推送提交到远端",
          detail: undefined,
          status: "pending",
        },
      ],
    });

    state = reduceWorkspaceRemoteProgress(
      state,
      makeEvent({
        operation: "push",
        phase: "fast_forwarding",
        steps: ["fetching_remote", "fast_forwarding", "pushing_remote"],
        detail: "git merge --ff-only origin/main",
      }),
      "push",
    );
    expect(
      buildWorkspaceRemoteProgressView({
        mode: "push",
        progress: state,
        labels: LABELS,
      }),
    ).toEqual({
      title: "正在推送本地提交",
      activeIndex: 1,
      steps: [
        {
          key: "fetching_remote",
          label: "拉取远端状态",
          detail: "git fetch origin",
          status: "done",
        },
        {
          key: "fast_forwarding",
          label: "快进合并上游",
          detail: "git merge --ff-only origin/main",
          status: "active",
        },
        {
          key: "pushing_remote",
          label: "推送提交到远端",
          detail: undefined,
          status: "pending",
        },
      ],
    });

    const staleTwoStep = reduceWorkspaceRemoteProgress(
      state,
      makeEvent({
        operation: "push",
        phase: "fetching_remote",
        steps: ["fetching_remote", "pushing_remote"],
        detail: "stale fetch",
      }),
      "push",
    );
    expect(staleTwoStep).toBe(state);

    state = reduceWorkspaceRemoteProgress(
      state,
      makeEvent({
        operation: "push",
        phase: "pushing_remote",
        steps: ["fetching_remote", "fast_forwarding", "pushing_remote"],
        detail: "git push origin HEAD:main",
      }),
      "push",
    );
    const view = buildWorkspaceRemoteProgressView({
      mode: "push",
      progress: state,
      labels: LABELS,
    });
    expect(view?.activeIndex).toBe(2);
    expect(view?.steps.map((step) => step.status)).toEqual([
      "done",
      "done",
      "active",
    ]);
    expect(view?.steps[2].detail).toBe("git push origin HEAD:main");
  });

  it("handles sync mode as cohesive 3 steps and swallows push-side fetch/fast_forwarding", () => {
    let state = EMPTY_WORKSPACE_REMOTE_PROGRESS;
    const ignoredPushFetch = reduceWorkspaceRemoteProgress(
      state,
      makeEvent({
        operation: "push",
        phase: "fetching_remote",
        steps: ["fetching_remote", "pushing_remote"],
        detail: "git fetch origin",
      }),
      "sync",
    );
    expect(ignoredPushFetch).toBe(EMPTY_WORKSPACE_REMOTE_PROGRESS);

    state = reduceWorkspaceRemoteProgress(
      state,
      makeEvent({
        operation: "pull",
        phase: "fetching_remote",
        steps: ["fetching_remote", "integrating_remote"],
        detail: "git fetch origin main",
      }),
      "sync",
    );
    expect(
      buildWorkspaceRemoteProgressView({
        mode: "sync",
        progress: state,
        labels: LABELS,
      }),
    ).toEqual({
      title: "正在同步更改",
      activeIndex: 0,
      steps: [
        {
          key: "fetching_remote",
          label: "拉取远端更新",
          detail: "git fetch origin main",
          status: "active",
        },
        {
          key: "integrating_remote",
          label: "整合本地提交",
          detail: undefined,
          status: "pending",
        },
        {
          key: "pushing_remote",
          label: "推送提交到远端",
          detail: undefined,
          status: "pending",
        },
      ],
    });

    state = reduceWorkspaceRemoteProgress(
      state,
      makeEvent({
        operation: "pull",
        phase: "integrating_remote",
        steps: ["fetching_remote", "integrating_remote"],
        detail: "git rebase origin/main",
      }),
      "sync",
    );

    const swallowedFetch = reduceWorkspaceRemoteProgress(
      state,
      makeEvent({
        operation: "push",
        phase: "fetching_remote",
        steps: ["fetching_remote", "pushing_remote"],
        detail: "git fetch origin",
      }),
      "sync",
    );
    expect(swallowedFetch).toBe(state);

    const swallowedFf = reduceWorkspaceRemoteProgress(
      state,
      makeEvent({
        operation: "push",
        phase: "fast_forwarding",
        steps: ["fetching_remote", "fast_forwarding", "pushing_remote"],
        detail: "git merge --ff-only origin/main",
      }),
      "sync",
    );
    expect(swallowedFf).toBe(state);

    state = reduceWorkspaceRemoteProgress(
      state,
      makeEvent({
        operation: "push",
        phase: "pushing_remote",
        steps: ["fetching_remote", "pushing_remote"],
        detail: "git push origin HEAD:main",
      }),
      "sync",
    );
    const regressed = reduceWorkspaceRemoteProgress(
      state,
      makeEvent({
        operation: "pull",
        phase: "integrating_remote",
        steps: ["fetching_remote", "integrating_remote"],
        detail: "stale integrate",
      }),
      "sync",
    );
    expect(regressed).toBe(state);

    const view = buildWorkspaceRemoteProgressView({
      mode: "sync",
      progress: state,
      labels: LABELS,
    });
    expect(view).toEqual({
      title: "正在同步更改",
      activeIndex: 2,
      steps: [
        {
          key: "fetching_remote",
          label: "拉取远端更新",
          detail: "git fetch origin main",
          status: "done",
        },
        {
          key: "integrating_remote",
          label: "整合本地提交",
          detail: "git rebase origin/main",
          status: "done",
        },
        {
          key: "pushing_remote",
          label: "推送提交到远端",
          detail: "git push origin HEAD:main",
          status: "active",
        },
      ],
    });
  });

  it("keeps zh and en changesRemoteProgress locale keys aligned and non-empty", () => {
    const zh = zhLocale.changesRemoteProgress;
    const en = enLocale.changesRemoteProgress;
    expect(zh).toBeDefined();
    expect(en).toBeDefined();
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort());
    expect(Object.keys(zh.steps).sort()).toEqual(Object.keys(en.steps).sort());
    for (const value of [
      zh.titlePull,
      zh.titlePush,
      zh.titleSync,
      ...Object.values(zh.steps),
      en.titlePull,
      en.titlePush,
      en.titleSync,
      ...Object.values(en.steps),
    ]) {
      expect(typeof value).toBe("string");
      expect(value.trim().length).toBeGreaterThan(0);
    }
  });
});
