import { useMemo } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import {
  resolveWorkspaceRelativePath,
  type SessionFileLinks,
} from "./session-file-links";
import { useWorkspaceFileExistence } from "./use-workspace-file-existence";

const NO_TOOL_CANDIDATE_PATHS: readonly string[] = [];

/**
 * 工具卡里的文件路径：能收成工作区相对路径时渲染成按钮（点击交给侧栏
 * `SessionFileViewer`），收不干净时回落纯文本（与 `AgentMarkdown` 同口径）；
 * 仅在 `sessionFileLinks.verifyFileLinks === true` 时触发存在性校验并在缺失时降级。
 */
export function ToolPath({
  path,
  sessionFileLinks,
}: {
  path: string;
  sessionFileLinks: SessionFileLinks | undefined;
}) {
  const { t } = useI18n();
  const filePath =
    sessionFileLinks === undefined
      ? null
      : resolveWorkspaceRelativePath(
          path,
          sessionFileLinks.workspacePath,
          sessionFileLinks.homePath,
        );
  const verifyFileLinks = sessionFileLinks?.verifyFileLinks === true;
  const candidatePaths = useMemo(
    () =>
      verifyFileLinks && filePath !== null
        ? [filePath]
        : NO_TOOL_CANDIDATE_PATHS,
    [filePath, verifyFileLinks],
  );
  const isWorkspaceFilePath = useWorkspaceFileExistence(
    sessionFileLinks,
    candidatePaths,
  );

  if (
    sessionFileLinks === undefined ||
    filePath === null ||
    (verifyFileLinks && !isWorkspaceFilePath(filePath))
  ) {
    return (
      <code className="agents-message__path agents-message__path--details">
        {path}
      </code>
    );
  }

  const openFilePath = sessionFileLinks.openFilePath;
  return (
    <button
      type="button"
      className="agents-message__path agents-message__path--details agents-message__path--button"
      aria-label={t("agentsFeature.openWorkspaceFileLink", { path: filePath })}
      onClick={() => openFilePath(filePath)}
    >
      {path}
    </button>
  );
}
