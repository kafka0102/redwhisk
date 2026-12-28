import type { ReactElement } from "react";
import { Play, Plus } from "lucide-react";

import { Button } from "../../components/ui/button";
import { useI18n } from "../../shared/i18n/i18n";
import type { ProjectTerminalCardState } from "./project-terminals-activity-state";

export interface ProjectTerminalsEmptyPaneProps {
  activeTerminal: ProjectTerminalCardState | null;
  creatingTerminal: boolean;
  startingTerminal: boolean;
  onCreateTerminal: () => void;
  onStartTerminal: (configId: number) => void;
}

/** 项目终端主区空态：0 终端时引导新建，选中未运行终端时提供原地启动入口。 */
export function ProjectTerminalsEmptyPane({
  activeTerminal,
  creatingTerminal,
  startingTerminal,
  onCreateTerminal,
  onStartTerminal,
}: ProjectTerminalsEmptyPaneProps): ReactElement {
  const { messages, t } = useI18n();

  if (activeTerminal === null) {
    return (
      <div className="project-terminals-workspace__empty">
        <Button
          aria-label={messages.settings.newTerminal}
          className="project-terminals-workspace__empty-create-button"
          disabled={creatingTerminal}
          size="lg"
          type="button"
          variant="outline"
          onClick={onCreateTerminal}
        >
          <Plus aria-hidden="true" size={16} strokeWidth={2} />
          <span>{messages.settings.newTerminal}</span>
        </Button>
      </div>
    );
  }

  const startLabel = startingTerminal
    ? t("settings.startingTerminal")
    : t("settings.startTerminal");

  return (
    <div className="project-terminals-workspace__empty">
      <div className="project-terminals-workspace__empty-copy">
        <h3>{activeTerminal.name}</h3>
        <p>{messages.settings.terminalUnavailable}</p>
      </div>
      <Button
        aria-label={startLabel}
        className="project-terminals-workspace__empty-create-button"
        disabled={startingTerminal || creatingTerminal}
        size="lg"
        type="button"
        variant="outline"
        onClick={() => {
          onStartTerminal(activeTerminal.configId);
        }}
      >
        <Play aria-hidden="true" size={16} strokeWidth={2} />
        <span>{startLabel}</span>
      </Button>
    </div>
  );
}
