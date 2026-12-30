import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { playNativeNotificationSound } from "../commands/notification-sound-commands";
import {
  playNotificationSound,
  resetNotificationAudioContextForTest,
  resetNotificationSoundCooldownForTest,
} from "./notification-sound";

vi.mock("../commands/notification-sound-commands", () => ({
  playNativeNotificationSound: vi.fn(),
}));

const playNativeMock = vi.mocked(playNativeNotificationSound);

interface FakeAudioParam {
  setValueAtTime: ReturnType<typeof vi.fn>;
  linearRampToValueAtTime: ReturnType<typeof vi.fn>;
}

interface FakeOscillator {
  frequency: { setValueAtTime: ReturnType<typeof vi.fn> };
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  onended: (() => void) | null;
}

interface FakeGain {
  gain: FakeAudioParam;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

interface FakeAudioContextController {
  ctx: AudioContext;
  state: AudioContextState;
  resume: ReturnType<typeof vi.fn>;
  suspend: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  oscillators: FakeOscillator[];
  gains: FakeGain[];
  setState: (next: AudioContextState) => void;
}

function createFakeAudioContext(
  initialState: AudioContextState = "running",
): FakeAudioContextController {
  const oscillators: FakeOscillator[] = [];
  const gains: FakeGain[] = [];
  let state: AudioContextState = initialState;
  const resume = vi.fn().mockImplementation(async () => {
    state = "running";
  });
  const suspend = vi.fn().mockResolvedValue(undefined);
  const close = vi.fn().mockResolvedValue(undefined);
  const ctx = {
    currentTime: 0,
    destination: Symbol("destination"),
    get state() {
      return state;
    },
    resume,
    suspend,
    close,
    createOscillator: vi.fn(() => {
      const oscillator: FakeOscillator = {
        frequency: { setValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null,
      };
      oscillators.push(oscillator);
      return oscillator;
    }),
    createGain: vi.fn(() => {
      const gain: FakeGain = {
        gain: {
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      gains.push(gain);
      return gain;
    }),
  };
  return {
    ctx: ctx as unknown as AudioContext,
    get state() {
      return state;
    },
    resume,
    suspend,
    close,
    oscillators,
    gains,
    setState: (next) => {
      state = next;
    },
  };
}

function stubAudioContextCtor(controller: FakeAudioContextController) {
  const ctorSpy = vi.fn(function () {
    return controller.ctx;
  });
  vi.stubGlobal("AudioContext", ctorSpy);
  return ctorSpy;
}

describe("playNotificationSound", () => {
  beforeEach(() => {
    playNativeMock.mockReset();
    playNativeMock.mockResolvedValue({
      played: false,
      backend: "unsupported",
    });
  });

  afterEach(() => {
    resetNotificationAudioContextForTest();
    resetNotificationSoundCooldownForTest();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("原生播放成功时直接返回且不创建 AudioContext", async () => {
    playNativeMock.mockResolvedValue({
      played: true,
      backend: "macos_ns_sound",
    });
    const controller = createFakeAudioContext();
    const ctorSpy = stubAudioContextCtor(controller);

    await playNotificationSound("urgent");

    expect(playNativeMock).toHaveBeenCalledWith("urgent");
    expect(ctorSpy).not.toHaveBeenCalled();
    expect(controller.oscillators).toHaveLength(0);
  });

  it("原生返回 played: false 时回退 Web Audio，默认无参按 normal 播放", async () => {
    playNativeMock.mockResolvedValue({
      played: false,
      backend: "unsupported",
    });
    const controller = createFakeAudioContext();
    stubAudioContextCtor(controller);

    await playNotificationSound();

    expect(playNativeMock).toHaveBeenCalledWith("normal");
    expect(controller.oscillators).toHaveLength(2);
    expect(controller.gains).toHaveLength(2);
    for (const oscillator of controller.oscillators) {
      expect(oscillator.start).toHaveBeenCalledTimes(1);
      expect(oscillator.stop).toHaveBeenCalledTimes(1);
    }
    expect(
      controller.oscillators[0].frequency.setValueAtTime,
    ).toHaveBeenCalledWith(880, 0);
    expect(
      controller.oscillators[1].frequency.setValueAtTime,
    ).toHaveBeenCalledWith(1175, expect.any(Number));
    const rampValues = controller.gains.flatMap(
      (gain) => gain.gain.linearRampToValueAtTime.mock.calls,
    );
    expect(rampValues.some(([value]) => value === 0.5)).toBe(true);
  });

  it("原生抛错时静默回退 Web Audio", async () => {
    playNativeMock.mockRejectedValue(new Error("native boom"));
    const controller = createFakeAudioContext();
    stubAudioContextCtor(controller);

    await expect(playNotificationSound("normal")).resolves.toBeUndefined();
    expect(controller.oscillators).toHaveLength(2);
  });

  it("normal 与 urgent 在 Web Audio 回退路径下频率不同", async () => {
    vi.useFakeTimers();
    const controller = createFakeAudioContext();
    stubAudioContextCtor(controller);

    await playNotificationSound("normal");
    expect(
      controller.oscillators[0].frequency.setValueAtTime,
    ).toHaveBeenCalledWith(880, 0);
    expect(
      controller.oscillators[1].frequency.setValueAtTime,
    ).toHaveBeenCalledWith(1175, expect.any(Number));

    vi.advanceTimersByTime(300);
    await playNotificationSound("urgent");
    expect(controller.oscillators).toHaveLength(4);
    expect(
      controller.oscillators[2].frequency.setValueAtTime,
    ).toHaveBeenCalledWith(988, 0);
    expect(
      controller.oscillators[3].frequency.setValueAtTime,
    ).toHaveBeenCalledWith(1319, expect.any(Number));
  });

  it("Web Audio state 为 suspended 时必须先 await resume 完成再 start", async () => {
    const controller = createFakeAudioContext("suspended");
    let resolveResume: (() => void) | undefined;
    controller.resume.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveResume = () => {
            controller.setState("running");
            resolve();
          };
        }),
    );
    stubAudioContextCtor(controller);

    const playPromise = playNotificationSound("normal");
    await Promise.resolve();
    await Promise.resolve();

    expect(controller.resume).toHaveBeenCalledTimes(1);
    expect(controller.oscillators).toHaveLength(0);

    resolveResume?.();
    await playPromise;

    expect(controller.oscillators).toHaveLength(2);
    expect(controller.oscillators[0].start).toHaveBeenCalledTimes(1);
    expect(controller.oscillators[1].start).toHaveBeenCalledTimes(1);
  });

  it("Web Audio suspended 时 resume 抛错仍静默继续调度", async () => {
    const controller = createFakeAudioContext("suspended");
    controller.resume.mockRejectedValue(new Error("resume denied"));
    stubAudioContextCtor(controller);

    await expect(playNotificationSound("normal")).resolves.toBeUndefined();
    expect(controller.resume).toHaveBeenCalledTimes(1);
    expect(controller.oscillators).toHaveLength(2);
  });

  it("Web Audio suspended 且缺少 resume 方法时不抛错并继续调度", async () => {
    const controller = createFakeAudioContext("suspended");
    Reflect.deleteProperty(controller.ctx, "resume");
    stubAudioContextCtor(controller);

    await expect(playNotificationSound("normal")).resolves.toBeUndefined();
    expect(controller.oscillators).toHaveLength(2);
  });

  it("播放后 740ms 及更久均不再调用 audioContext.suspend()", async () => {
    vi.useFakeTimers();
    const controller = createFakeAudioContext();
    stubAudioContextCtor(controller);

    await playNotificationSound("normal");
    vi.advanceTimersByTime(740);
    expect(controller.suspend).not.toHaveBeenCalled();
    expect(controller.close).not.toHaveBeenCalled();

    vi.advanceTimersByTime(5000);
    expect(controller.suspend).not.toHaveBeenCalled();
    expect(controller.close).not.toHaveBeenCalled();
  });

  it("300ms 冷却防抖：重复 normal 合并，urgent 穿透 normal，连续 urgent 合并，urgent 后 normal 合并", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    playNativeMock.mockResolvedValue({
      played: true,
      backend: "macos_ns_sound",
    });

    await playNotificationSound("normal");
    vi.advanceTimersByTime(299);
    await playNotificationSound("normal");
    expect(playNativeMock).toHaveBeenCalledTimes(1);

    // 边界 300ms 刚好过期，允许再次播放 normal。
    vi.advanceTimersByTime(1);
    await playNotificationSound("normal");
    expect(playNativeMock).toHaveBeenCalledTimes(2);

    // normal 冷却窗口内 urgent 立即穿透播音。
    vi.advanceTimersByTime(50);
    await playNotificationSound("urgent");
    expect(playNativeMock).toHaveBeenCalledTimes(3);
    expect(playNativeMock).toHaveBeenLastCalledWith("urgent");

    // 连续 urgent 在 300ms 内合并。
    vi.advanceTimersByTime(299);
    await playNotificationSound("urgent");
    expect(playNativeMock).toHaveBeenCalledTimes(3);

    // 300ms 后 urgent 可再次播放。
    vi.advanceTimersByTime(1);
    await playNotificationSound("urgent");
    expect(playNativeMock).toHaveBeenCalledTimes(4);

    // urgent 冷却窗口内 normal 被合并。
    vi.advanceTimersByTime(150);
    await playNotificationSound("normal");
    expect(playNativeMock).toHaveBeenCalledTimes(4);

    // 剩余 150ms 后 normal 可再次播放。
    vi.advanceTimersByTime(150);
    await playNotificationSound("normal");
    expect(playNativeMock).toHaveBeenCalledTimes(5);
  });

  it("并发触发重复 normal 时在 await 原生 IPC 前即完成防抖", async () => {
    vi.useFakeTimers();
    let resolveNative:
      | ((value: { played: boolean; backend: "macos_ns_sound" }) => void)
      | undefined;
    playNativeMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveNative = resolve;
        }),
    );

    const first = playNotificationSound("normal");
    const second = playNotificationSound("normal");
    resolveNative?.({ played: true, backend: "macos_ns_sound" });
    await Promise.all([first, second]);

    expect(playNativeMock).toHaveBeenCalledTimes(1);
  });

  it("resetNotificationSoundCooldownForTest 清空冷却状态", async () => {
    vi.useFakeTimers();
    playNativeMock.mockResolvedValue({
      played: true,
      backend: "macos_ns_sound",
    });

    await playNotificationSound("normal");
    resetNotificationSoundCooldownForTest();
    await playNotificationSound("normal");

    expect(playNativeMock).toHaveBeenCalledTimes(2);
  });

  it("AudioContext 不可用或构造抛错时静默返回", async () => {
    vi.stubGlobal("AudioContext", undefined);
    await expect(playNotificationSound("normal")).resolves.toBeUndefined();

    resetNotificationSoundCooldownForTest();
    vi.stubGlobal(
      "AudioContext",
      vi.fn(function () {
        throw new Error("boom");
      }),
    );
    await expect(playNotificationSound("normal")).resolves.toBeUndefined();
  });

  it("缓存实例变为 closed 或调度抛错时清除缓存并在下次调用重建", async () => {
    vi.useFakeTimers();
    const first = createFakeAudioContext();
    const second = createFakeAudioContext();
    const third = createFakeAudioContext();
    const instances = [first, second, third];
    let cursor = 0;
    const ctorSpy = vi.fn(function () {
      const next = instances[cursor];
      cursor += 1;
      return next.ctx;
    });
    vi.stubGlobal("AudioContext", ctorSpy);

    await playNotificationSound("normal");
    expect(ctorSpy).toHaveBeenCalledTimes(1);
    expect(first.resume).not.toHaveBeenCalled();

    first.setState("closed");
    vi.advanceTimersByTime(300);
    await playNotificationSound("normal");
    expect(ctorSpy).toHaveBeenCalledTimes(2);

    (
      second.ctx.createOscillator as ReturnType<typeof vi.fn>
    ).mockImplementationOnce(() => {
      throw new Error("schedule failed");
    });
    vi.advanceTimersByTime(300);
    await expect(playNotificationSound("normal")).resolves.toBeUndefined();
    expect(second.close).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(300);
    await playNotificationSound("normal");
    expect(ctorSpy).toHaveBeenCalledTimes(3);
    expect(third.oscillators).toHaveLength(2);

    const fourth = createFakeAudioContext();
    const replacementCtorSpy = stubAudioContextCtor(fourth);
    vi.advanceTimersByTime(300);
    await playNotificationSound("normal");
    expect(replacementCtorSpy).toHaveBeenCalledTimes(1);
    expect(fourth.oscillators).toHaveLength(2);
  });

  it("oscillator 结束时断开 oscillator 与 gain 节点释放引用", async () => {
    vi.useFakeTimers();
    const controller = createFakeAudioContext();
    stubAudioContextCtor(controller);

    await playNotificationSound("normal");

    for (let i = 0; i < controller.oscillators.length; i += 1) {
      controller.oscillators[i].onended?.();
      expect(controller.oscillators[i].disconnect).toHaveBeenCalledTimes(1);
      expect(controller.gains[i].disconnect).toHaveBeenCalledTimes(1);
    }

    const minimal = createFakeAudioContext();
    const origOsc = minimal.ctx.createOscillator;
    const origGain = minimal.ctx.createGain;
    minimal.ctx.createOscillator = vi.fn(() => {
      const osc = origOsc();
      Reflect.deleteProperty(osc, "disconnect");
      return osc;
    });
    minimal.ctx.createGain = vi.fn(() => {
      const gain = origGain();
      Reflect.deleteProperty(gain, "disconnect");
      return gain;
    });
    minimal.setState("closed");
    stubAudioContextCtor(minimal);
    vi.advanceTimersByTime(300);
    await playNotificationSound("normal");
    expect(() => {
      minimal.oscillators[0].onended?.();
    }).not.toThrow();
  });
});
