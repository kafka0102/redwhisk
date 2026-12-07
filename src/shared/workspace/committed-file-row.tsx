import { useState } from "react";

import {
  canOpenChangedSourceFile,
  getWorkspaceParentPath,
} from "./workspace-change-status";
import type { WorkspaceCommitChangedFile } from "./workspace-commands";
import {
  getCommitFileStatusClassName,
  renderCommitFileStatusIcon,
} from "./workspace-commit-file-status";
import {
  WorkspacePathContextMenu,
  type WorkspacePathContextMenuTarget,
} from "./workspace-path-context-menu";

interface CommittedFileRowProps {
  commitHash: string;
  file: WorkspaceCommitChangedFile;
  onOpenCommittedChangedFile: (
    commitHash: string,
    file: WorkspaceCommitChangedFile,
  ) => void;
  onOpenSourceFile?: (relativePath: string) => void;
  workspacePath?: string | null;
}

export function CommittedFileRow({
  commitHash,
  file,
  onOpenCommittedChangedFile,
  onOpenSourceFile,
  workspacePath,
}: CommittedFileRowProps) {
  const [isTooltipVisible, setIsTooltipVisible] = useState(false);
  const [pathMenu, setPathMenu] =
    useState<WorkspacePathContextMenuTarget | null>(null);
  const parentPath = getWorkspaceParentPath(file.filePath);

  return (
    <li>
      <button
        aria-label={`${file.fileName} ${parentPath} ${file.status}`}
        className="session-commit-file"
        type="button"
        onBlur={() => setIsTooltipVisible(false)}
        onClick={() => onOpenCommittedChangedFile(commitHash, file)}
        onContextMenu={(event) => {
          event.preventDefault();
          setPathMenu({
            displayName: file.fileName,
            relativePath: file.filePath,
            x: event.clientX,
            y: event.clientY,
          });
        }}
        onFocus={() => setIsTooltipVisible(true)}
        onMouseEnter={() => setIsTooltipVisible(true)}
        onMouseLeave={() => setIsTooltipVisible(false)}
      >
        {renderCommitFileStatusIcon(file.status)}
        <span className="session-commit-file__identity">
          <span className="session-commit-file__name">{file.fileName}</span>
          {parentPath ? (
            <span className="session-commit-file__path">{parentPath}</span>
          ) : null}
        </span>
        <span
          className={`session-commit-file__status ${getCommitFileStatusClassName(file.status)}`}
        >
          {file.status}
        </span>
        {isTooltipVisible ? (
          <span className="session-commit-file__tooltip" role="tooltip">
            {file.filePath}
          </span>
        ) : null}
      </button>
      <WorkspacePathContextMenu
        target={pathMenu}
        workspacePath={workspacePath}
        onOpenSourceFile={
          canOpenChangedSourceFile(file, workspacePath)
            ? onOpenSourceFile
            : undefined
        }
        onClose={() => setPathMenu(null)}
      />
    </li>
  );
}
