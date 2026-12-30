// 通知提示音播放模块：
// - 300ms 轻防抖：同级/降级合并，urgent 可穿透 normal 冷却；
// - 优先调用 Rust 原生音频命令（macOS NSSound / AudioServicesPlaySystemSound）；
// - 原生返回 played: false 或抛错时回退至 Web Audio 合成两音上行提示音；
// - Web Audio 复用模块级单例 AudioContext，若处于 suspended 先 await resume() 再排程，
//   且不再使用 740ms 激进 suspend() 定时器避免截断或挂起音频渲染线程。

import {
  type NotificationSoundUrgency,
  playNativeNotificationSound,
} from "../commands/notification-sound-commands";

const NOTIFICATION_GAIN = 0.5;
const NORMAL_FREQUENCIES: readonly [number, number] = [880, 1175];
const URGENT_FREQUENCIES: readonly [number, number] = [988, 1319];
const TONE_DURATION_MS = 120;
const RAMP_MS = 10;
const COOLDOWN_WINDOW_MS = 300;

type AudioContextConstructor = new () => AudioContext;

interface CachedAudioContext {
  ctor: AudioContextConstructor;
  context: AudioContext;
}

let cachedAudioContext: CachedAudioContext | null = null;
let lastPlayAtMs: number | null = null;
let lastPlayUrgency: NotificationSoundUrgency | null = null;

function shouldSkipForCooldown(
  urgency: NotificationSoundUrgency,
  nowMs: number,
): boolean {
  if (lastPlayAtMs === null) {
    return false;
  }
  const elapsedMs = nowMs - lastPlayAtMs;
  if (elapsedMs >= COOLDOWN_WINDOW_MS) {
    return false;
  }
  if (urgency === "urgent" && lastPlayUrgency !== "urgent") {
    return false;
  }
  return true;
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
  cachedAudioContext = null;
}

export function resetNotificationSoundCooldownForTest(): void {
  lastPlayAtMs = null;
  lastPlayUrgency = null;
}

export async function playNotificationSound(
  urgency: NotificationSoundUrgency = "normal",
): Promise<void> {
  const nowMs = Date.now();
  if (shouldSkipForCooldown(urgency, nowMs)) {
    return;
  }
  lastPlayAtMs = nowMs;
  lastPlayUrgency = urgency;

  try {
    const result = await playNativeNotificationSound(urgency);
    if (result.played) {
      return;
    }
  } catch {
    // 原生音频调用失败时静默回退至 Web Audio。
  }

  await playWebAudioFallback(urgency);
}

async function playWebAudioFallback(
  urgency: NotificationSoundUrgency,
): Promise<void> {
  const AudioContextCtor = getAudioContextConstructor();
  if (!AudioContextCtor) {
    return;
  }

  const audioContext = acquireAudioContext(AudioContextCtor);
  if (!audioContext) {
    return;
  }

  // 部分 webview 需用户手势或后台挂起后先 await resume() 完成再排程；resume 失败仍尝试调度。
  if (
    audioContext.state === "suspended" &&
    typeof audioContext.resume === "function"
  ) {
    await audioContext.resume().catch(() => {});
  }

  try {
    scheduleTwoToneBeep(audioContext, urgency);
  } catch {
    // 节点连接或调度异常静默，并丢弃损坏实例确保下次调用自动重建。
    if (cachedAudioContext?.context === audioContext) {
      cachedAudioContext = null;
    }
    if (typeof audioContext.close === "function") {
      void audioContext.close().catch(() => {});
    }
  }
}

function scheduleTwoToneBeep(
  audioContext: AudioContext,
  urgency: NotificationSoundUrgency,
): void {
  const toneDurationSeconds = TONE_DURATION_MS / 1000;
  const startTime = audioContext.currentTime;
  const [firstFrequency, secondFrequency] =
    urgency === "urgent" ? URGENT_FREQUENCIES : NORMAL_FREQUENCIES;
  scheduleTone(audioContext, firstFrequency, startTime, toneDurationSeconds);
  scheduleTone(
    audioContext,
    secondFrequency,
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
