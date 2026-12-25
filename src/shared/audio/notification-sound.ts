// 用 Web Audio API 合成两音上行短促提示音（880Hz -> 1175Hz）。
// 纯前端、无音频资源；AudioContext 不可用或播放失败时静默，不阻断调用方。
// 复用模块级单例 AudioContext 并在空闲后 suspend()，避免每次提示音新建/关闭
// 实例在 WebKit 中持续泄漏 RemoteAudioDestinationProxy render thread。

const NOTIFICATION_GAIN = 0.5;
const FIRST_TONE_FREQUENCY = 880;
const SECOND_TONE_FREQUENCY = 1175;
const TONE_DURATION_MS = 120;
const RAMP_MS = 10;
// 两音串行播放的总时长；空闲挂起必须在此之后再执行，避免截断提示音。
const NOTIFICATION_TOTAL_DURATION_MS = TONE_DURATION_MS * 2;
const IDLE_SUSPEND_GRACE_MS = 500;
const IDLE_SUSPEND_DELAY_MS =
  NOTIFICATION_TOTAL_DURATION_MS + IDLE_SUSPEND_GRACE_MS;

type AudioContextConstructor = new () => AudioContext;

interface CachedAudioContext {
  ctor: AudioContextConstructor;
  context: AudioContext;
}

let cachedAudioContext: CachedAudioContext | null = null;
let idleSuspendTimer: number | null = null;

function clearIdleSuspendTimer(): void {
  if (idleSuspendTimer !== null) {
    window.clearTimeout(idleSuspendTimer);
    idleSuspendTimer = null;
  }
}

function acquireAudioContext(
  AudioContextCtor: AudioContextConstructor,
): AudioContext | null {
  if (
    cachedAudioContext !== null &&
    cachedAudioContext.ctor === AudioContextCtor &&
    cachedAudioContext.context.state !== "closed"
  ) {
    return cachedAudioContext.context;
  }

  cachedAudioContext = null;
  try {
    const context = new AudioContextCtor();
    cachedAudioContext = { ctor: AudioContextCtor, context };
    return context;
  } catch {
    return null;
  }
}

export function resetNotificationAudioContextForTest(): void {
  clearIdleSuspendTimer();
  cachedAudioContext = null;
}

export function playNotificationSound(): void {
  const AudioContextCtor = getAudioContextConstructor();
  if (!AudioContextCtor) {
    return;
  }

  clearIdleSuspendTimer();

  const audioContext = acquireAudioContext(AudioContextCtor);
  if (!audioContext) {
    return;
  }

  // 部分 webview 需用户手势或空闲 suspend 后 resume；resume 失败仍尝试调度。
  if (typeof audioContext.resume === "function") {
    void audioContext.resume().catch(() => {});
  }

  try {
    scheduleTwoToneBeep(audioContext);
  } catch {
    // 节点连接或调度异常静默，并丢弃损坏实例确保下次调用自动重建。
    if (cachedAudioContext?.context === audioContext) {
      cachedAudioContext = null;
    }
    if (typeof audioContext.close === "function") {
      void audioContext.close().catch(() => {});
    }
    return;
  }

  // 延迟 suspend 释放音频渲染资源；连续播放时由下一次调用取消旧定时器。
  idleSuspendTimer = window.setTimeout(() => {
    idleSuspendTimer = null;
    if (
      audioContext.state !== "closed" &&
      typeof audioContext.suspend === "function"
    ) {
      void audioContext.suspend().catch(() => {});
    }
  }, IDLE_SUSPEND_DELAY_MS);
}

function scheduleTwoToneBeep(audioContext: AudioContext): void {
  const toneDurationSeconds = TONE_DURATION_MS / 1000;
  const startTime = audioContext.currentTime;
  scheduleTone(
    audioContext,
    FIRST_TONE_FREQUENCY,
    startTime,
    toneDurationSeconds,
  );
  scheduleTone(
    audioContext,
    SECOND_TONE_FREQUENCY,
    startTime + toneDurationSeconds,
    toneDurationSeconds,
  );
}

function scheduleTone(
  audioContext: AudioContext,
  frequency: number,
  startAt: number,
  durationSeconds: number,
): void {
  const oscillator = audioContext.createOscillator();
  const gain = audioContext.createGain();

  oscillator.frequency.setValueAtTime(frequency, startAt);
  gain.gain.setValueAtTime(0, startAt);
  gain.gain.linearRampToValueAtTime(
    NOTIFICATION_GAIN,
    startAt + RAMP_MS / 1000,
  );
  gain.gain.linearRampToValueAtTime(0, startAt + durationSeconds);

  oscillator.onended = () => {
    oscillator.disconnect?.();
    gain.disconnect?.();
  };

  oscillator.connect(gain);
  gain.connect(audioContext.destination);

  oscillator.start(startAt);
  oscillator.stop(startAt + durationSeconds);
}

function getAudioContextConstructor(): AudioContextConstructor | null {
  if (typeof window === "undefined") {
    return null;
  }
  const windowWithLegacyAudio = window as typeof window & {
    webkitAudioContext?: AudioContextConstructor;
  };
  return (
    windowWithLegacyAudio.AudioContext ??
    windowWithLegacyAudio.webkitAudioContext ??
    null
  );
}
