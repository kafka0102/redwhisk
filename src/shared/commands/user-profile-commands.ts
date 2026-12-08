import { invokeCommand } from "./command-client";

/** 用户档案变更事件名（与 Rust `USER_PROFILE_CHANGED_EVENT` 同步）。 */
export const USER_PROFILE_CHANGED_EVENT = "user-profile-changed";

export interface UserProfileRecord {
  id: number;
  name: string;
  avatarPath: string | null;
}

export interface UpdateUserProfileInput {
  name?: string;
  avatarSourcePath?: string;
}

/** `user-profile-changed` 事件载荷（与 Rust `UserProfileChangedEvent` 同步）。 */
export interface UserProfileChangedEvent {
  profileId: number;
  name: string;
  avatarPath: string | null;
}

export function getUserProfile(): Promise<UserProfileRecord> {
  return invokeCommand<UserProfileRecord>("get_user_profile");
}

export function updateUserProfile(
  input: UpdateUserProfileInput,
): Promise<UserProfileRecord> {
  return invokeCommand<UserProfileRecord>("update_user_profile", { input });
}
