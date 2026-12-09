import type { ReactElement } from "react";
import { Pencil, X } from "lucide-react";

import { useI18n } from "../../shared/i18n/i18n";
import { formatHomePathForDisplay } from "../../shared/paths/home-path";

export interface ProjectTerminalCardProps {
  name: string;
  workingDir: string;
  isActive: boolean;
  allowActions?: boolean;
  closing?: boolean;
  onSelect: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
}

/** 受控两行终端卡片：标题 + `~/` 缩写路径（无左侧图标），可选右上角编辑与关闭按钮。 */
export function ProjectTerminalCard({
  name,
  workingDir,
  isActive,
  allowActions = true,
  closing = false,
  onSelect,
  onEdit,
  onDelete,
}: ProjectTerminalCardProps): ReactElement {
  const { messages } = useI18n();
  const displayPath = formatHomePathForDisplay(workingDir);

  return (
    <section className="project-terminals-card-shell">
      <button
        aria-label={name}
        aria-pressed={isActive}
        className="project-terminals-card"
        type="button"
        onClick={onSelect}
      >
        <span className="project-terminals-card__copy">
          <span className="project-terminals-card__name">{name}</span>
          <span className="project-terminals-card__meta">{displayPath}</span>
        </span>
      </button>
      {allowActions ? (
        <div className="project-terminals-card__actions">
          <button
            aria-label={messages.settings.editTerminal(name)}
            className="project-terminals-card__edit"
            type="button"
            onClick={() => {
              onEdit?.();
            }}
          >
            <Pencil size={12} strokeWidth={2} />
          </button>
          <button
            aria-label={messages.settings.deleteTerminal(name)}
            className="project-terminals-card__delete"
            disabled={closing}
            type="button"
            onClick={() => {
              onDelete?.();
            }}
          >
            <X size={14} strokeWidth={2} />
          </button>
        </div>
      ) : null}
    </section>
  );
}
