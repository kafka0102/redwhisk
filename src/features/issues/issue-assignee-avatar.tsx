import { convertFileSrc } from "@tauri-apps/api/core";
import { useState, type JSX } from "react";

import { useI18n } from "../../shared/i18n/i18n";
import { useUserProfileAvatar } from "../../shared/user-profile/use-user-profile-avatar";
import type { IssueRecord } from "./issue-commands";
import { toBoardRecord } from "./issue-mirror-fields";

export function IssueAssigneeAvatar({
  issue,
}: {
  issue: IssueRecord;
}): JSX.Element | null {
  const { t } = useI18n();
  const userAvatarPath = useUserProfileAvatar();
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const record = toBoardRecord(issue);

  if (record.source !== "remote") {
    const label = t("issues.assignToMe");
    const localAvatarSrc = userAvatarPath ? convertFileSrc(userAvatarPath) : "";
    return (
      <span className="issue-assignee">
        <span
          aria-label={label}
          className="issue-assignee__avatar"
          role="img"
          tabIndex={0}
          title={label}
        >
          <AvatarGraphic
            failedSrc={failedSrc}
            src={localAvatarSrc}
            onImageError={setFailedSrc}
          />
        </span>
      </span>
    );
  }

  const assignee = record.remoteAssignee;
  if (assignee == null || assignee.login.trim() === "") {
    return null;
  }
  const name = assignee.name.trim() || assignee.login;
  const identity = `${name} @${assignee.login}`;
  const remoteAvatarUrl = assignee.avatarUrl?.trim() ?? "";
  return (
    <span className="issue-assignee">
      <span
        aria-label={`${t("issues.assigneeLabel")} ${identity}`}
        className="issue-assignee__avatar"
        role="img"
        tabIndex={0}
        title={identity}
      >
        <AvatarGraphic
          failedSrc={failedSrc}
          src={remoteAvatarUrl}
          onImageError={setFailedSrc}
        />
      </span>
      <span className="issue-assignee__tip">
        <span>{t("issues.assigneeLabel")}</span>
        <span>{identity}</span>
      </span>
    </span>
  );
}

function AvatarGraphic({
  src,
  failedSrc,
  onImageError,
}: {
  src: string;
  failedSrc: string | null;
  onImageError: (failed: string) => void;
}): JSX.Element {
  if (src !== "" && failedSrc !== src) {
    return <img alt="" src={src} onError={() => onImageError(src)} />;
  }
  return <DefaultAvatar />;
}

function DefaultAvatar(): JSX.Element {
  return (
    <svg
      aria-hidden="true"
      className="issue-assignee__glyph"
      viewBox="0 0 16 16"
    >
      <circle cx="8" cy="6.2" fill="currentColor" r="2.1" />
      <path
        d="M5.2 11.2c.45-1.7 1.4-2.5 2.8-2.5s2.35.8 2.8 2.5c.08.3-.14.55-.42.55H5.62c-.28 0-.5-.25-.42-.55z"
        fill="currentColor"
      />
    </svg>
  );
}
