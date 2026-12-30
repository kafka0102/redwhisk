import { invokeCommand } from "./command-client";

export type NotificationSoundUrgency = "normal" | "urgent";

export type NotificationSoundBackend =
  | "macos_ns_sound"
  | "macos_system_sound"
  | "unsupported";

export interface PlayNotificationSoundInput {
  urgency: NotificationSoundUrgency;
}

export interface PlayNotificationSoundResponse {
  played: boolean;
  backend: NotificationSoundBackend;
}

export function playNativeNotificationSound(
  urgency: NotificationSoundUrgency,
): Promise<PlayNotificationSoundResponse> {
  return invokeCommand<PlayNotificationSoundResponse>(
    "play_notification_sound",
    {
      input: { urgency },
    },
  );
}
