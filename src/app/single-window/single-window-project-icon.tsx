import { useState, type ReactElement } from "react";

import { deriveProjectMonogram } from "../../shared/project/project-monogram";

export interface SingleWindowProjectIconProps {
  projectName: string;
  iconDataUri?: string | null;
}

/**
 * 渲染单窗口 SessionCard 的 15x15 项目图标，加载失败或缺失时自动回退为 Monogram。
 */
export function SingleWindowProjectIcon({
  projectName,
  iconDataUri = null,
}: SingleWindowProjectIconProps): ReactElement {
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const showImage = Boolean(iconDataUri) && failedUri !== iconDataUri;

  if (showImage) {
    return (
      <span
        className="sw-session-project-icon"
        data-testid="session-project-icon"
      >
        <img
          alt=""
          aria-hidden="true"
          className="sw-session-project-icon__img"
          src={iconDataUri ?? undefined}
          onError={() => setFailedUri(iconDataUri ?? null)}
        />
      </span>
    );
  }

  const monogram = deriveProjectMonogram(projectName);

  return (
    <span
      aria-hidden="true"
      data-testid="session-project-monogram"
      className={`sw-session-project-monogram${
        monogram.isSingleGlyph
          ? " sw-session-project-monogram--single-glyph"
          : ""
      }`}
    >
      {monogram.text}
    </span>
  );
}
