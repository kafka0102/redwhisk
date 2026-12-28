import { act, render, waitFor } from "@testing-library/react";
import { useState, type Dispatch, type SetStateAction } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider, useI18n } from "../../shared/i18n/i18n";
import {
  ensureProjectTerminals,
  listProjectTerminals,
  type EnsureProjectTerminalsResult,
  type ListProjectTerminalsResult,
  type ProjectTerminalSummary,
} from "./project-terminal-commands";
import {
  getDefaultProjectTerminalsActivityState,
  type ProjectTerminalsActivityState,
} from "./project-terminals-activity-state";
import { useProjectTerminalsSync } from "./use-project-terminals-sync";

vi.mock("./project-terminal-commands", () => ({
  ensureProjectTerminals: vi.fn(),
  listProjectTerminals: vi.fn(),
}));

vi.mock("../../shared/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const listMock = vi.mocked(listProjectTerminals);
const ensureMock = vi.mocked(ensureProjectTerminals);

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSummary(
  configId: number,
  sessionId: number,
  name: string,
  launchCommand = "/bin/zsh",
): ProjectTerminalSummary {
  return {
    configId,
    sessionId,
    name,
    workingDir: `/tmp/redwhisk/${name.toLowerCase()}`,
    launchCommand,
  };
}

interface HarnessSnapshot {
  hydratingTerminals: boolean;
  state: ProjectTerminalsActivityState;
  statusMessage: string | null;
}

interface SyncHarnessProps {
  projectId: number;
  initialState: ProjectTerminalsActivityState;
  isVisible: boolean;
  onSnapshot: (snapshot: HarnessSnapshot) => void;
  onStateChangeSpy?: Dispatch<SetStateAction<ProjectTerminalsActivityState>>;
  setStatusSpy?: Dispatch<SetStateAction<string | null>>;
}

function SyncHarness({
  projectId,
  initialState,
  isVisible,
  onSnapshot,
  onStateChangeSpy,
  setStatusSpy,
}: SyncHarnessProps) {
  const { t } = useI18n();
  const [state, setState] =
    useState<ProjectTerminalsActivityState>(initialState);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const { hydratingTerminals } = useProjectTerminalsSync({
    projectId,
    hasHydrated: state.hasHydrated,
    isVisible,
    onStateChange: onStateChangeSpy ?? setState,
    setTerminalStatusMessage: setStatusSpy ?? setStatusMessage,
    t,
  });

  onSnapshot({ hydratingTerminals, state, statusMessage });

  return (
    <div
      data-testid="sync-state"
      data-hydrating={String(hydratingTerminals)}
      data-hydrated={String(state.hasHydrated)}
      data-status={statusMessage ?? ""}
    >
      {state.terminalCards
        .map((card) => `${card.configId}:${card.sessionId}`)
        .join(",")}
    </div>
  );
}

function renderHarness(
  projectId: number,
  initialState: ProjectTerminalsActivityState,
  isVisible: boolean,
  onSnapshot: (snapshot: HarnessSnapshot) => void,
  spies?: {
    onStateChangeSpy?: Dispatch<SetStateAction<ProjectTerminalsActivityState>>;
    setStatusSpy?: Dispatch<SetStateAction<string | null>>;
  },
) {
  const view = render(
    <I18nProvider>
      <SyncHarness
        projectId={projectId}
        initialState={initialState}
        isVisible={isVisible}
        onSnapshot={onSnapshot}
        onStateChangeSpy={spies?.onStateChangeSpy}
        setStatusSpy={spies?.setStatusSpy}
      />
    </I18nProvider>,
  );

  return {
    ...view,
    updateProps: (nextProjectId: number, nextIsVisible: boolean) => {
      view.rerender(
        <I18nProvider>
          <SyncHarness
            projectId={nextProjectId}
            initialState={initialState}
            isVisible={nextIsVisible}
            onSnapshot={onSnapshot}
            onStateChangeSpy={spies?.onStateChangeSpy}
            setStatusSpy={spies?.setStatusSpy}
          />
        </I18nProvider>,
      );
    },
  };
}

describe("useProjectTerminalsSync", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("defers visible refresh during LRU remount hydrate and clears hydratingTerminals after ensure", async () => {
    const ensureDeferred = createDeferred<EnsureProjectTerminalsResult>();
    const refreshedList = [makeSummary(1, -10, "Shell")];
    listMock
      .mockResolvedValueOnce({ terminals: [makeSummary(1, 0, "Shell")] })
      .mockResolvedValueOnce({ terminals: refreshedList });
    ensureMock.mockReturnValueOnce(ensureDeferred.promise);

    let latest!: HarnessSnapshot;
    const initialState: ProjectTerminalsActivityState = {
      ...getDefaultProjectTerminalsActivityState(),
      hasHydrated: true,
      selectedConfigId: 1,
      terminalCards: [makeSummary(1, 0, "Shell")],
    };

    const { updateProps } = renderHarness(1, initialState, false, (snap) => {
      latest = snap;
    });

    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(1);
      expect(ensureMock).toHaveBeenCalledTimes(1);
      expect(latest.hydratingTerminals).toBe(true);
    });

    updateProps(1, true);

    expect(listMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      ensureDeferred.resolve({
        terminals: [makeSummary(1, -10, "Shell")],
        shellFailures: [],
      });
      await ensureDeferred.promise;
    });

    await waitFor(() => {
      expect(latest.hydratingTerminals).toBe(false);
      expect(latest.state.terminalCards[0]?.sessionId).toBe(-10);
      expect(listMock).toHaveBeenCalledTimes(2);
    });
  });

  it("immediately refreshes on becoming visible when already hydrated and not hydrating", async () => {
    listMock
      .mockResolvedValueOnce({ terminals: [makeSummary(1, -10, "Shell")] })
      .mockResolvedValueOnce({ terminals: [makeSummary(1, -11, "Shell")] });

    let latest!: HarnessSnapshot;
    const initialState: ProjectTerminalsActivityState = {
      ...getDefaultProjectTerminalsActivityState(),
      hasHydrated: true,
      selectedConfigId: 1,
      terminalCards: [makeSummary(1, -10, "Shell")],
    };

    const { updateProps } = renderHarness(1, initialState, false, (snap) => {
      latest = snap;
    });

    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(1);
      expect(latest.hydratingTerminals).toBe(false);
    });

    updateProps(1, true);

    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(2);
      expect(latest.state.terminalCards[0]?.sessionId).toBe(-11);
    });
  });

  it("queues visible refresh instead of running immediately when not yet hydrated", async () => {
    listMock
      .mockResolvedValueOnce({ terminals: [makeSummary(1, -10, "Shell")] })
      .mockResolvedValueOnce({ terminals: [makeSummary(1, -12, "Shell")] });

    let latest!: HarnessSnapshot;
    const initialState = getDefaultProjectTerminalsActivityState();

    const { updateProps } = renderHarness(1, initialState, false, (snap) => {
      latest = snap;
    });

    // 在 setTimeout(0) 启动 hydrateTerminals 前切换可见态，确保仅 hasHydratedRef 生效。
    updateProps(1, true);
    expect(listMock).toHaveBeenCalledTimes(0);

    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(2);
      expect(latest.hydratingTerminals).toBe(false);
      expect(latest.state.hasHydrated).toBe(true);
      expect(latest.state.terminalCards[0]?.sessionId).toBe(-12);
    });
  });

  it("skips deferred visible refresh when visibility returns to false before hydrate completes", async () => {
    const ensureDeferred = createDeferred<EnsureProjectTerminalsResult>();
    listMock.mockResolvedValueOnce({
      terminals: [makeSummary(1, 0, "Shell")],
    });
    ensureMock.mockReturnValueOnce(ensureDeferred.promise);

    let latest!: HarnessSnapshot;
    const initialState: ProjectTerminalsActivityState = {
      ...getDefaultProjectTerminalsActivityState(),
      hasHydrated: true,
      selectedConfigId: 1,
      terminalCards: [makeSummary(1, 0, "Shell")],
    };

    const { updateProps } = renderHarness(1, initialState, false, (snap) => {
      latest = snap;
    });

    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(1);
      expect(ensureMock).toHaveBeenCalledTimes(1);
    });

    updateProps(1, true);
    updateProps(1, false);

    await act(async () => {
      ensureDeferred.resolve({
        terminals: [makeSummary(1, -10, "Shell")],
        shellFailures: [],
      });
      await ensureDeferred.promise;
    });

    await waitFor(() => {
      expect(latest.hydratingTerminals).toBe(false);
      expect(latest.state.terminalCards[0]?.sessionId).toBe(-10);
    });
    expect(listMock).toHaveBeenCalledTimes(1);
  });

  it("does not run an extra visible refresh after hydrate when no refresh was queued", async () => {
    listMock.mockResolvedValueOnce({
      terminals: [makeSummary(1, -10, "Shell")],
    });

    let latest!: HarnessSnapshot;
    const initialState: ProjectTerminalsActivityState = {
      ...getDefaultProjectTerminalsActivityState(),
      hasHydrated: true,
      selectedConfigId: 1,
      terminalCards: [makeSummary(1, -10, "Shell")],
    };

    renderHarness(1, initialState, true, (snap) => {
      latest = snap;
    });

    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(1);
      expect(latest.hydratingTerminals).toBe(false);
    });
    expect(listMock).toHaveBeenCalledTimes(1);
  });

  it("discards stale visible refresh results resolved after a newer hydrate applies", async () => {
    const staleRefreshDeferred = createDeferred<ListProjectTerminalsResult>();
    listMock
      .mockResolvedValueOnce({ terminals: [makeSummary(1, -10, "Shell")] })
      .mockReturnValueOnce(staleRefreshDeferred.promise)
      .mockResolvedValueOnce({ terminals: [makeSummary(2, -20, "Second")] });

    let latest!: HarnessSnapshot;
    const initialState: ProjectTerminalsActivityState = {
      ...getDefaultProjectTerminalsActivityState(),
      hasHydrated: true,
      selectedConfigId: 1,
      terminalCards: [makeSummary(1, -10, "Shell")],
    };

    const { updateProps } = renderHarness(1, initialState, false, (snap) => {
      latest = snap;
    });

    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(1);
      expect(latest.hydratingTerminals).toBe(false);
    });

    updateProps(1, true);
    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(2);
    });

    updateProps(2, true);
    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(3);
      expect(latest.state.terminalCards[0]?.configId).toBe(2);
      expect(latest.state.terminalCards[0]?.sessionId).toBe(-20);
      expect(latest.hydratingTerminals).toBe(false);
    });

    await act(async () => {
      staleRefreshDeferred.resolve({
        terminals: [makeSummary(1, 0, "Stale")],
      });
      await staleRefreshDeferred.promise;
    });

    expect(latest.state.terminalCards[0]?.configId).toBe(2);
    expect(latest.state.terminalCards[0]?.sessionId).toBe(-20);
  });

  it("resets cleanly without throwing when unmounted while hydrate is in flight", async () => {
    const ensureDeferred = createDeferred<EnsureProjectTerminalsResult>();
    const onStateChangeSpy = vi.fn();
    listMock.mockResolvedValueOnce({
      terminals: [makeSummary(1, 0, "Shell")],
    });
    ensureMock.mockReturnValueOnce(ensureDeferred.promise);

    const initialState: ProjectTerminalsActivityState = {
      ...getDefaultProjectTerminalsActivityState(),
      hasHydrated: true,
      selectedConfigId: 1,
      terminalCards: [makeSummary(1, 0, "Shell")],
    };

    const { unmount, updateProps } = renderHarness(
      1,
      initialState,
      false,
      () => undefined,
      { onStateChangeSpy },
    );

    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(1);
      expect(ensureMock).toHaveBeenCalledTimes(1);
    });

    // 在卸载前排队一次 pending visible refresh，确保 finally 缺少 isMountedRef 检查时会多发 listProjectTerminals。
    updateProps(1, true);
    unmount();

    await expect(
      act(async () => {
        ensureDeferred.resolve({
          terminals: [makeSummary(1, -10, "Shell")],
          shellFailures: [],
        });
        await ensureDeferred.promise;
      }),
    ).resolves.not.toThrow();

    expect(onStateChangeSpy).not.toHaveBeenCalled();
    expect(listMock).toHaveBeenCalledTimes(1);
  });

  it("ignores visible refresh result and error when invisible or unmounted", async () => {
    const invisibleDeferred = createDeferred<ListProjectTerminalsResult>();
    const errorDeferred = createDeferred<ListProjectTerminalsResult>();
    const onStateChangeSpy = vi.fn();
    const setStatusSpy = vi.fn();
    listMock
      .mockResolvedValueOnce({ terminals: [makeSummary(1, -10, "Shell")] })
      .mockReturnValueOnce(invisibleDeferred.promise)
      .mockReturnValueOnce(errorDeferred.promise);

    let latest!: HarnessSnapshot;
    const initialState: ProjectTerminalsActivityState = {
      ...getDefaultProjectTerminalsActivityState(),
      hasHydrated: true,
      selectedConfigId: 1,
      terminalCards: [makeSummary(1, -10, "Shell")],
    };

    const { updateProps } = renderHarness(
      1,
      initialState,
      false,
      (snap) => {
        latest = snap;
      },
      { onStateChangeSpy, setStatusSpy },
    );

    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(1);
      expect(latest.hydratingTerminals).toBe(false);
    });
    onStateChangeSpy.mockClear();
    setStatusSpy.mockClear();

    updateProps(1, true);
    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(2);
    });
    updateProps(1, false);
    await act(async () => {
      invisibleDeferred.resolve({ terminals: [makeSummary(1, -99, "Late")] });
      await invisibleDeferred.promise;
    });
    expect(onStateChangeSpy).not.toHaveBeenCalled();

    updateProps(1, true);
    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(3);
    });
    updateProps(1, false);
    await act(async () => {
      errorDeferred.reject(new Error("invisible failure"));
      await errorDeferred.promise.catch(() => undefined);
    });
    expect(setStatusSpy).not.toHaveBeenCalled();
  });

  it("surfaces visible refresh error when mounted and visible, and ignores stale or unmounted errors", async () => {
    const staleErrorDeferred = createDeferred<ListProjectTerminalsResult>();
    const unmountErrorDeferred = createDeferred<ListProjectTerminalsResult>();
    const unmountResolveDeferred = createDeferred<ListProjectTerminalsResult>();
    const onStateChangeSpy = vi.fn();
    const setStatusSpy = vi.fn();
    listMock
      .mockResolvedValueOnce({ terminals: [makeSummary(1, -10, "Shell")] })
      .mockRejectedValueOnce(new Error("visible refresh boom"))
      .mockReturnValueOnce(staleErrorDeferred.promise)
      .mockResolvedValueOnce({ terminals: [makeSummary(2, -20, "Second")] })
      .mockReturnValueOnce(unmountResolveDeferred.promise);

    let latest!: HarnessSnapshot;
    const initialState: ProjectTerminalsActivityState = {
      ...getDefaultProjectTerminalsActivityState(),
      hasHydrated: true,
      selectedConfigId: 1,
      terminalCards: [makeSummary(1, -10, "Shell")],
    };

    const { updateProps, unmount } = renderHarness(
      1,
      initialState,
      false,
      (snap) => {
        latest = snap;
      },
      { onStateChangeSpy, setStatusSpy },
    );

    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(1);
      expect(latest.hydratingTerminals).toBe(false);
    });

    updateProps(1, true);
    await waitFor(() => {
      expect(setStatusSpy).toHaveBeenCalledWith("visible refresh boom");
    });

    setStatusSpy.mockClear();
    updateProps(1, false);
    updateProps(1, true);
    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(3);
    });

    updateProps(2, true);
    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(4);
      expect(latest.hydratingTerminals).toBe(false);
    });

    await act(async () => {
      staleErrorDeferred.reject(new Error("stale refresh boom"));
      await staleErrorDeferred.promise.catch(() => undefined);
    });
    expect(setStatusSpy).not.toHaveBeenCalledWith("stale refresh boom");

    onStateChangeSpy.mockClear();
    updateProps(2, false);
    updateProps(2, true);
    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(5);
    });
    unmount();
    await act(async () => {
      unmountResolveDeferred.resolve({
        terminals: [makeSummary(2, -99, "Unmounted")],
      });
      await unmountResolveDeferred.promise;
    });
    expect(onStateChangeSpy).not.toHaveBeenCalled();

    const unmountStatusSpy = vi.fn();
    let secondSnap!: HarnessSnapshot;
    listMock
      .mockResolvedValueOnce({ terminals: [makeSummary(3, -30, "Third")] })
      .mockReturnValueOnce(unmountErrorDeferred.promise);
    const secondView = renderHarness(
      3,
      initialState,
      false,
      (snap) => {
        secondSnap = snap;
      },
      { setStatusSpy: unmountStatusSpy },
    );
    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(6);
      expect(secondSnap.hydratingTerminals).toBe(false);
    });
    unmountStatusSpy.mockClear();
    secondView.updateProps(3, true);
    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(7);
    });
    secondView.unmount();
    await act(async () => {
      unmountErrorDeferred.reject(new Error("unmounted refresh boom"));
      await unmountErrorDeferred.promise.catch(() => undefined);
    });
    expect(unmountStatusSpy).not.toHaveBeenCalledWith("unmounted refresh boom");
  });

  it("handles hydrate list failure, unmount during initial list or retry sleep, and superseded hydrate", async () => {
    const firstListDeferred = createDeferred<ListProjectTerminalsResult>();
    const onStateChangeSpy = vi.fn();
    listMock.mockReturnValueOnce(firstListDeferred.promise);

    const view1 = renderHarness(
      1,
      getDefaultProjectTerminalsActivityState(),
      false,
      () => undefined,
      { onStateChangeSpy },
    );
    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(1);
    });
    view1.unmount();
    await act(async () => {
      firstListDeferred.resolve({ terminals: [makeSummary(1, 0, "Shell")] });
      await firstListDeferred.promise;
    });
    expect(ensureMock).not.toHaveBeenCalled();
    expect(onStateChangeSpy).not.toHaveBeenCalled();

    // Unmount during retry sleep after first ensure still returns inactive shell.
    listMock.mockResolvedValueOnce({ terminals: [makeSummary(1, 0, "Shell")] });
    ensureMock.mockResolvedValueOnce({
      terminals: [makeSummary(1, 0, "Shell")],
      shellFailures: [],
    });
    const sleepView = renderHarness(
      1,
      getDefaultProjectTerminalsActivityState(),
      false,
      () => undefined,
      { onStateChangeSpy },
    );
    await waitFor(() => {
      expect(ensureMock).toHaveBeenCalledTimes(1);
    });
    sleepView.unmount();
    await act(async () => {
      await new Promise((resolve) => {
        window.setTimeout(resolve, 200);
      });
    });
    expect(ensureMock).toHaveBeenCalledTimes(1);
    expect(onStateChangeSpy).not.toHaveBeenCalled();

    // Superseded during retry sleep (isMounted stays true, seq !== hydrateSeqRef.current) skips second ensure attempt.
    const nextProjectDeferred = createDeferred<ListProjectTerminalsResult>();
    const sleepSupersedeStateSpy = vi.fn();
    const callsBeforeSleepSupersede = listMock.mock.calls.length;
    const ensureCallsBeforeSleepSupersede = ensureMock.mock.calls.length;
    listMock
      .mockResolvedValueOnce({ terminals: [makeSummary(1, 0, "Shell")] })
      .mockReturnValueOnce(nextProjectDeferred.promise);
    ensureMock.mockResolvedValueOnce({
      terminals: [makeSummary(1, 0, "Shell")],
      shellFailures: [],
    });
    const sleepSupersedeView = renderHarness(
      1,
      getDefaultProjectTerminalsActivityState(),
      false,
      () => undefined,
      { onStateChangeSpy: sleepSupersedeStateSpy },
    );
    await waitFor(() => {
      expect(ensureMock).toHaveBeenCalledTimes(
        ensureCallsBeforeSleepSupersede + 1,
      );
    });
    sleepSupersedeView.updateProps(2, false);
    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(callsBeforeSleepSupersede + 2);
    });
    await act(async () => {
      await new Promise((resolve) => {
        window.setTimeout(resolve, 200);
      });
    });
    expect(ensureMock).toHaveBeenCalledTimes(
      ensureCallsBeforeSleepSupersede + 1,
    );
    await act(async () => {
      nextProjectDeferred.resolve({
        terminals: [makeSummary(2, -20, "Active")],
      });
      await nextProjectDeferred.promise;
    });
    sleepSupersedeView.unmount();

    // Hydrate failure while mounted marks hydrated and exposes error.
    listMock.mockRejectedValueOnce(new Error("hydrate failed"));
    let latestErr!: HarnessSnapshot;
    renderHarness(
      1,
      getDefaultProjectTerminalsActivityState(),
      false,
      (snap) => {
        latestErr = snap;
      },
    );
    await waitFor(() => {
      expect(latestErr.state.hasHydrated).toBe(true);
      expect(latestErr.hydratingTerminals).toBe(false);
      expect(latestErr.statusMessage).toBe("hydrate failed");
    });

    // Hydrate failure after unmount does not call state setters.
    const rejectAfterUnmount = createDeferred<ListProjectTerminalsResult>();
    const failStatusSpy = vi.fn();
    listMock.mockReturnValueOnce(rejectAfterUnmount.promise);
    const failView = renderHarness(
      1,
      getDefaultProjectTerminalsActivityState(),
      false,
      () => undefined,
      { setStatusSpy: failStatusSpy, onStateChangeSpy },
    );
    await waitFor(() => {
      expect(failStatusSpy).toHaveBeenCalledTimes(1);
    });
    failStatusSpy.mockClear();
    onStateChangeSpy.mockClear();
    failView.unmount();
    await act(async () => {
      rejectAfterUnmount.reject(new Error("unmounted hydrate failure"));
      await rejectAfterUnmount.promise.catch(() => undefined);
    });
    expect(failStatusSpy).not.toHaveBeenCalled();
    expect(onStateChangeSpy).not.toHaveBeenCalled();

    // Superseded hydrate (seq !== hydrateSeqRef.current) drops stale list, ensure, error, and finally reset.
    const staleList = createDeferred<ListProjectTerminalsResult>();
    const staleEnsure = createDeferred<EnsureProjectTerminalsResult>();
    const staleErr = createDeferred<ListProjectTerminalsResult>();
    const activeHydrate = createDeferred<ListProjectTerminalsResult>();
    const supersededStatusSpy = vi.fn();
    const supersededStateSpy = vi.fn();
    listMock
      .mockReturnValueOnce(staleList.promise)
      .mockResolvedValueOnce({ terminals: [makeSummary(1, 0, "Shell")] })
      .mockReturnValueOnce(staleErr.promise)
      .mockReturnValueOnce(activeHydrate.promise);
    ensureMock.mockReturnValueOnce(staleEnsure.promise);

    let supSnap!: HarnessSnapshot;
    const supView = renderHarness(
      1,
      getDefaultProjectTerminalsActivityState(),
      false,
      (snap) => {
        supSnap = snap;
      },
      {
        onStateChangeSpy: supersededStateSpy,
        setStatusSpy: supersededStatusSpy,
      },
    );
    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(listMock.mock.calls.length);
      expect(supersededStatusSpy).toHaveBeenCalledTimes(1);
    });
    const listCallsBeforeSupersede = listMock.mock.calls.length;
    const ensureCallsBeforeSupersede = ensureMock.mock.calls.length;
    supView.updateProps(2, false);
    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(listCallsBeforeSupersede + 1);
      expect(ensureMock).toHaveBeenCalledTimes(ensureCallsBeforeSupersede + 1);
    });
    supView.updateProps(3, false);
    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(listCallsBeforeSupersede + 2);
    });
    supView.updateProps(4, false);
    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(listCallsBeforeSupersede + 3);
      expect(supSnap.hydratingTerminals).toBe(true);
    });
    supersededStateSpy.mockClear();
    supersededStatusSpy.mockClear();

    await act(async () => {
      staleList.resolve({ terminals: [makeSummary(1, -1, "StaleList")] });
      staleEnsure.resolve({
        terminals: [makeSummary(2, -2, "StaleEnsure")],
        shellFailures: [],
      });
      staleErr.reject(new Error("stale hydrate error"));
      await Promise.all([
        staleList.promise,
        staleEnsure.promise,
        staleErr.promise.catch(() => undefined),
      ]);
    });
    expect(supersededStateSpy).not.toHaveBeenCalled();
    expect(supersededStatusSpy).not.toHaveBeenCalled();
    expect(supSnap.hydratingTerminals).toBe(true);

    await act(async () => {
      activeHydrate.resolve({ terminals: [makeSummary(4, -40, "Current")] });
      await activeHydrate.promise;
    });
    await waitFor(() => {
      expect(supSnap.hydratingTerminals).toBe(false);
      expect(supersededStateSpy).toHaveBeenCalledTimes(1);
    });
  });
});
