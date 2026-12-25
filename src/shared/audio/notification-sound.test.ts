import { afterEach, describe, expect, it, vi } from "vitest";

import {
  playNotificationSound,
  resetNotificationAudioContextForTest,
} from "./notification-sound";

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

function createFakeAudioContext(): FakeAudioContextController {
  const oscillators: FakeOscillator[] = [];
  const gains: FakeGain[] = [];
  let state: AudioContextState = "running";
  const resume = vi.fn().mockResolvedValue(undefined);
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

describe("playNotificationSound", () => {
  afterEach(() => {
    resetNotificationAudioContextForTest();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("合成两音上行 beep 并以适中音量调度", () => {
    const { ctx, oscillators, gains } = createFakeAudioContext();
    vi.stubGlobal(
      "AudioContext",
      // 用 function（非箭头）以便 `new AudioContextCtor()` 返回 fake ctx。
      vi.fn(function () {
        return ctx;
      }),
    );

    playNotificationSound();

    expect(oscillators).toHaveLength(2);
    expect(gains).toHaveLength(2);

    for (const oscillator of oscillators) {
      expect(oscillator.start).toHaveBeenCalledTimes(1);
      expect(oscillator.stop).toHaveBeenCalledTimes(1);
    }

    expect(oscillators[0].frequency.setValueAtTime).toHaveBeenCalledWith(
      880,
      0,
    );
    expect(oscillators[1].frequency.setValueAtTime).toHaveBeenCalledWith(
      1175,
      expect.any(Number),
    );

    const rampValues = gains.flatMap(
      (gain) => gain.gain.linearRampToValueAtTime.mock.calls,
    );
    expect(rampValues.some(([value]) => value === 0.5)).toBe(true);
  });

  it("AudioContext 不可用时静默返回", () => {
    vi.stubGlobal("AudioContext", undefined);
    expect(() => playNotificationSound()).not.toThrow();
  });

  it("AudioContext 构造抛错时静默", () => {
    vi.stubGlobal(
      "AudioContext",
      vi.fn(function () {
        throw new Error("boom");
      }),
    );
    expect(() => playNotificationSound()).not.toThrow();
  });

  it("调度提示音后不同步关闭或挂起 AudioContext，避免中断正在播放的提示音", () => {
    vi.useFakeTimers();
    const { ctx, suspend, close } = createFakeAudioContext();
    vi.stubGlobal(
      "AudioContext",
      vi.fn(function () {
        return ctx;
      }),
    );

    playNotificationSound();

    expect(close).not.toHaveBeenCalled();
    expect(suspend).not.toHaveBeenCalled();

    vi.advanceTimersByTime(240);
    expect(suspend).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();

    vi.advanceTimersByTime(500);
    expect(suspend).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
  });

  it("连续播放复用单一 AudioContext 并重置空闲 suspend 定时器", () => {
    vi.useFakeTimers();
    const controller = createFakeAudioContext();
    const ctorSpy = vi.fn(function () {
      return controller.ctx;
    });
    vi.stubGlobal("AudioContext", ctorSpy);

    playNotificationSound();
    vi.advanceTimersByTime(500);
    expect(controller.suspend).not.toHaveBeenCalled();

    playNotificationSound();
    vi.advanceTimersByTime(739);
    expect(controller.suspend).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(controller.suspend).toHaveBeenCalledTimes(1);
    expect(controller.close).not.toHaveBeenCalled();
    expect(ctorSpy).toHaveBeenCalledTimes(1);
    expect(controller.oscillators).toHaveLength(4);
    expect(controller.resume).toHaveBeenCalledTimes(2);
  });

  it("缓存实例变为 closed 或调度抛错时清除缓存并在下次调用重建", () => {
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

    playNotificationSound();
    expect(ctorSpy).toHaveBeenCalledTimes(1);

    first.setState("closed");
    playNotificationSound();
    expect(ctorSpy).toHaveBeenCalledTimes(2);

    // 第二个实例调度抛错时应关闭并丢弃缓存。
    (
      second.ctx.createOscillator as ReturnType<typeof vi.fn>
    ).mockImplementationOnce(() => {
      throw new Error("schedule failed");
    });
    expect(() => playNotificationSound()).not.toThrow();
    expect(second.close).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1000);
    expect(second.suspend).not.toHaveBeenCalled();

    playNotificationSound();
    expect(ctorSpy).toHaveBeenCalledTimes(3);
    expect(third.oscillators).toHaveLength(2);

    // 构造器被替换后必须放弃旧缓存并重建新实例。
    const fourth = createFakeAudioContext();
    const replacementCtorSpy = vi.fn(function () {
      return fourth.ctx;
    });
    vi.stubGlobal("AudioContext", replacementCtorSpy);
    playNotificationSound();
    expect(replacementCtorSpy).toHaveBeenCalledTimes(1);
    expect(fourth.oscillators).toHaveLength(2);

    // 定时器到期前实例已变为 closed 时不应调用 suspend。
    fourth.setState("closed");
    vi.advanceTimersByTime(1000);
    expect(fourth.suspend).not.toHaveBeenCalled();

    // 宿主缺少 suspend 方法时到期也不抛错。
    const noSuspend = createFakeAudioContext();
    Reflect.deleteProperty(noSuspend.ctx, "suspend");
    vi.stubGlobal(
      "AudioContext",
      vi.fn(function () {
        return noSuspend.ctx;
      }),
    );
    playNotificationSound();
    expect(() => vi.advanceTimersByTime(1000)).not.toThrow();
  });

  it("oscillator 结束时断开 oscillator 与 gain 节点释放引用", () => {
    const controller = createFakeAudioContext();
    vi.stubGlobal(
      "AudioContext",
      vi.fn(function () {
        return controller.ctx;
      }),
    );

    playNotificationSound();

    for (let i = 0; i < controller.oscillators.length; i += 1) {
      controller.oscillators[i].onended?.();
      expect(controller.oscillators[i].disconnect).toHaveBeenCalledTimes(1);
      expect(controller.gains[i].disconnect).toHaveBeenCalledTimes(1);
    }

    // 精简节点缺少 disconnect 方法时 onended 仍静默不抛错。
    const minimal = createFakeAudioContext();
    for (const key of ["disconnect"] as const) {
      const origOsc = minimal.ctx.createOscillator;
      const origGain = minimal.ctx.createGain;
      minimal.ctx.createOscillator = vi.fn(() => {
        const osc = origOsc();
        Reflect.deleteProperty(osc, key);
        return osc;
      });
      minimal.ctx.createGain = vi.fn(() => {
        const gain = origGain();
        Reflect.deleteProperty(gain, key);
        return gain;
      });
    }
    minimal.setState("closed");
    vi.stubGlobal(
      "AudioContext",
      vi.fn(function () {
        return minimal.ctx;
      }),
    );
    playNotificationSound();
    expect(() => {
      minimal.oscillators[0].onended?.();
    }).not.toThrow();
  });
});
