import { useState } from "react";

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../../components/ui/tooltip";
import {
  extractCommitAuthorInitial,
  getCommitAuthorToneIndex,
} from "./commit-author-avatar-model";

export interface CommitAuthorAvatarProps {
  authorName: string;
  avatarUrl?: string | null;
}

/**
 * 提交行右侧 16×16 圆形作者头像：优先加载远程图片，缺失或加载失败时回退
 * 首字符圆形头像，并经 Base UI Portal Tooltip 在悬停/聚焦时提示完整作者名。
 */
export function CommitAuthorAvatar({
  authorName,
  avatarUrl = null,
}: CommitAuthorAvatarProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const trimmedName = authorName.trim();
  if (trimmedName.length === 0) {
    return null;
  }

  const trimmedUrl = avatarUrl?.trim() ?? "";
  const showImage = trimmedUrl.length > 0 && failedUrl !== trimmedUrl;
  const toneIndex = getCommitAuthorToneIndex(trimmedName);
  const initial = extractCommitAuthorInitial(trimmedName);

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            aria-label={trimmedName}
            className="session-commit-row__avatar"
            data-tone={showImage ? undefined : String(toneIndex)}
            role="img"
          >
            {showImage ? (
              <img
                alt=""
                className="session-commit-row__avatar-img"
                decoding="async"
                loading="lazy"
                src={trimmedUrl}
                onError={() => setFailedUrl(trimmedUrl)}
              />
            ) : (
              <span
                aria-hidden="true"
                className="session-commit-row__avatar-initial"
              >
                {initial}
              </span>
            )}
          </span>
        }
      />
      <TooltipContent align="end" side="top">
        {trimmedName}
      </TooltipContent>
    </Tooltip>
  );
}
