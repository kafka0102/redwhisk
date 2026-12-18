import { convertFileSrc } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Camera } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Card, CardContent, Input } from "@/components/ui";
import defaultUserProfile from "@/assets/images/default_user_profile.png";
import { useAlertDialog } from "@/components/ui/use-alert-dialog";
import { getCommandErrorMessage } from "@/shared/commands/command-error";
import { useI18n } from "@/shared/i18n/i18n";
import { useTauriEvent } from "@/shared/tauri-event/use-tauri-event";
import { publishUserProfile } from "@/shared/user-profile/use-user-profile-avatar";

import {
  USER_PROFILE_CHANGED_EVENT,
  getUserProfile,
  updateUserProfile,
  type UserProfileChangedEvent,
} from "./settings-commands";

const PROFILE_NAME_SAVE_DELAY_MS = 300;

function isUserProfileChangedEvent(
  payload: unknown,
): payload is UserProfileChangedEvent {
  if (
    typeof payload !== "object" ||
    payload === null ||
    Array.isArray(payload)
  ) {
    return false;
  }
  return (
    "name" in payload &&
    typeof payload.name === "string" &&
    "avatarPath" in payload &&
    (payload.avatarPath === null || typeof payload.avatarPath === "string")
  );
}

export function UserProfilePanel() {
  const { t } = useI18n();
  const { alertDialog, showAlert } = useAlertDialog();
  const [name, setName] = useState("");
  const [avatarPath, setAvatarPath] = useState<string | null>(null);
  const [failedAvatarPath, setFailedAvatarPath] = useState<string | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nameRevisionRef = useRef(0);
  const avatarRevisionRef = useRef(0);
  const inFlightNameSaveCountRef = useRef(0);
  const latestNameSaveIdRef = useRef(0);
  const inFlightAvatarUpdateCountRef = useRef(0);

  function hasPendingNameEdit(): boolean {
    return (
      saveTimerRef.current !== null || inFlightNameSaveCountRef.current > 0
    );
  }

  useTauriEvent<unknown>(USER_PROFILE_CHANGED_EVENT, (payload) => {
    if (!isUserProfileChangedEvent(payload)) {
      return;
    }
    if (!hasPendingNameEdit()) {
      nameRevisionRef.current += 1;
      setName(payload.name);
    }
    avatarRevisionRef.current += 1;
    setAvatarPath(payload.avatarPath);
    setFailedAvatarPath(null);
  });

  useEffect(() => {
    let isCurrent = true;
    const requestNameRevision = nameRevisionRef.current;
    const requestAvatarRevision = avatarRevisionRef.current;

    void getUserProfile()
      .then((profile) => {
        if (!isCurrent) {
          return;
        }
        if (requestNameRevision === nameRevisionRef.current) {
          nameRevisionRef.current += 1;
          setName(profile.name);
        }
        if (requestAvatarRevision === avatarRevisionRef.current) {
          avatarRevisionRef.current += 1;
          setAvatarPath(profile.avatarPath);
          setFailedAvatarPath(null);
        }
      })
      .catch((error: unknown) => {
        if (isCurrent) {
          showAlert({
            message: getCommandErrorMessage(error, t),
            type: "error",
          });
        }
      });

    return () => {
      isCurrent = false;
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [showAlert, t]);

  function handleNameChange(nextName: string) {
    nameRevisionRef.current += 1;
    setName(nextName);
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      void saveName(nextName);
    }, PROFILE_NAME_SAVE_DELAY_MS);
  }

  async function saveName(nextName: string) {
    const saveId = ++latestNameSaveIdRef.current;
    const requestAvatarRevision = avatarRevisionRef.current;
    inFlightNameSaveCountRef.current += 1;
    try {
      const profile = await updateUserProfile({ name: nextName });
      if (saveId === latestNameSaveIdRef.current) {
        if (
          inFlightAvatarUpdateCountRef.current === 0 &&
          requestAvatarRevision === avatarRevisionRef.current
        ) {
          avatarRevisionRef.current += 1;
          setAvatarPath(profile.avatarPath);
          publishUserProfile({
            name: profile.name,
            avatarPath: profile.avatarPath,
          });
        } else {
          publishUserProfile({ name: profile.name });
        }
      }
    } catch (error) {
      showAlert({ message: getCommandErrorMessage(error, t), type: "error" });
    } finally {
      inFlightNameSaveCountRef.current = Math.max(
        0,
        inFlightNameSaveCountRef.current - 1,
      );
    }
  }

  async function handleAvatarSelect() {
    const requestNameRevision = nameRevisionRef.current;
    try {
      const sourcePath = await open({
        directory: false,
        filters: [
          {
            extensions: ["png", "jpg", "jpeg", "webp"],
            name: t("globalSettings.imageFilterName"),
          },
        ],
        multiple: false,
      });
      if (!sourcePath || Array.isArray(sourcePath)) {
        return;
      }

      avatarRevisionRef.current += 1;
      const requestAvatarRevision = avatarRevisionRef.current;
      inFlightAvatarUpdateCountRef.current += 1;
      try {
        const profile = await updateUserProfile({
          avatarSourcePath: sourcePath,
        });
        const canApplyName =
          !hasPendingNameEdit() &&
          requestNameRevision === nameRevisionRef.current;
        if (canApplyName) {
          nameRevisionRef.current += 1;
          setName(profile.name);
        }
        if (requestAvatarRevision === avatarRevisionRef.current) {
          setAvatarPath(profile.avatarPath);
          setFailedAvatarPath(null);
          publishUserProfile(
            canApplyName
              ? { name: profile.name, avatarPath: profile.avatarPath }
              : { avatarPath: profile.avatarPath },
          );
        }
      } finally {
        inFlightAvatarUpdateCountRef.current = Math.max(
          0,
          inFlightAvatarUpdateCountRef.current - 1,
        );
      }
    } catch (error) {
      showAlert({ message: getCommandErrorMessage(error, t), type: "error" });
    }
  }

  const profileLabel = t("globalSettings.profile");
  const trimmedAvatarPath = avatarPath?.trim() ?? "";
  const currentSrc =
    trimmedAvatarPath.length > 0 ? convertFileSrc(trimmedAvatarPath) : null;
  const displayAvatarSrc =
    currentSrc && failedAvatarPath !== currentSrc
      ? currentSrc
      : defaultUserProfile;

  return (
    <>
      <section
        className="settings-section settings-section--user-profile"
        aria-label={profileLabel}
      >
        <div className="settings-section__header">
          <h3>{profileLabel}</h3>
        </div>
        <div className="settings-section__body">
          <Card>
            <CardContent className="grid gap-5 p-7">
              <section className="grid min-w-0 grid-cols-[120px_minmax(0,1fr)] items-center gap-x-6 gap-y-3">
                <h4 className="m-0 text-[15px] font-bold leading-[1.3]">
                  {t("globalSettings.avatar")}
                </h4>
                <button
                  className="group relative size-20 overflow-hidden rounded-full bg-muted"
                  type="button"
                  aria-label={t("globalSettings.avatarPickerLabel")}
                  onClick={() => void handleAvatarSelect()}
                >
                  <img
                    alt=""
                    className="size-full object-cover"
                    src={displayAvatarSrc}
                    onError={() => {
                      if (currentSrc) {
                        setFailedAvatarPath(currentSrc);
                      }
                    }}
                  />
                  <span className="absolute inset-0 grid place-items-center bg-black/45 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                    <Camera aria-hidden="true" size={22} />
                  </span>
                </button>
              </section>
              <section className="grid min-w-0 grid-cols-[120px_minmax(0,1fr)] items-center gap-x-6 gap-y-3">
                <h4 className="m-0 text-[15px] font-bold leading-[1.3]">
                  {t("globalSettings.name")}
                </h4>
                <Input
                  aria-label={t("globalSettings.name")}
                  maxLength={20}
                  value={name}
                  onChange={(event) => handleNameChange(event.target.value)}
                />
              </section>
            </CardContent>
          </Card>
        </div>
      </section>
      {alertDialog}
    </>
  );
}
