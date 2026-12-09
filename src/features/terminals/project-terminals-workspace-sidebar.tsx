import { useState, type ReactElement } from "react";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";

import { Button } from "../../components/ui/button";
import { useI18n } from "../../shared/i18n/i18n";
import { ProjectTerminalCard } from "./project-terminal-card";
import type {
  ProjectSessionTerminalEntry,
  ProjectTerminalCardState,
} from "./project-terminals-activity-state";

export interface ProjectTerminalsWorkspaceSidebarProps {
  activeConfigId: number | null;
  activeSessionTerminalId: number | null;
  closingConfigId: number | null;
  creatingTerminal: boolean;
  projectPath?: string;
  sessionTerminals: ReadonlyArray<ProjectSessionTerminalEntry>;
  terminalCards: ReadonlyArray<ProjectTerminalCardState>;
  terminalStatusMessage: string | null;
  onCreateTerminal: () => void;
  onDeleteTerminal: (configId: number) => void;
  onEditTerminal: (terminal: ProjectTerminalCardState) => void;
  onSelectProjectTerminal: (configId: number) => void;
  onSelectSessionTerminal: (terminalSessionId: number) => void;
}

/** 单窗口工作区终端侧栏：项目终端与 Session 终端双带边框折叠列表。 */
export function ProjectTerminalsWorkspaceSidebar({
  activeConfigId,
  activeSessionTerminalId,
  closingConfigId,
  creatingTerminal,
  projectPath,
  sessionTerminals,
  terminalCards,
  terminalStatusMessage,
  onCreateTerminal,
  onDeleteTerminal,
  onEditTerminal,
  onSelectProjectTerminal,
  onSelectSessionTerminal,
}: ProjectTerminalsWorkspaceSidebarProps): ReactElement {
  const { messages, t } = useI18n();
  const [isProjectTerminalsExpanded, setIsProjectTerminalsExpanded] =
    useState(true);
  const [isSessionTerminalsExpanded, setIsSessionTerminalsExpanded] =
    useState(true);

  return (
    <aside
      className="project-terminals-sidebar project-terminals-sidebar--workspace"
      aria-label={messages.settings.projectTerminals}
    >
      {terminalStatusMessage ? (
        <p
          className="issues-status"
          role="status"
          aria-label={messages.settings.terminalsStatus}
        >
          {terminalStatusMessage}
        </p>
      ) : null}

      <div className="project-terminals-workspace-sections">
        <div
          className={`project-terminals-collapse-section${
            isProjectTerminalsExpanded
              ? " project-terminals-collapse-section--open"
              : ""
          }`}
        >
          <div className="project-terminals-collapse-section__head">
            <button
              aria-expanded={isProjectTerminalsExpanded}
              className="project-terminals-collapse-section__toggle"
              type="button"
              onClick={() => {
                setIsProjectTerminalsExpanded((expanded) => !expanded);
              }}
            >
              {isProjectTerminalsExpanded ? (
                <ChevronDown aria-hidden="true" size={14} strokeWidth={2} />
              ) : (
                <ChevronRight aria-hidden="true" size={14} strokeWidth={2} />
              )}
              <span>
                {`${t("terminalsWorkspace.projectTerminalsSection")} (${terminalCards.length})`}
              </span>
            </button>
            <Button
              aria-label={messages.settings.newTerminal}
              className="project-terminals-sidebar__create"
              disabled={creatingTerminal}
              size="icon"
              type="button"
              variant="ghost"
              onClick={onCreateTerminal}
            >
              <Plus aria-hidden="true" size={14} strokeWidth={2} />
            </Button>
          </div>

          {isProjectTerminalsExpanded ? (
            <div className="project-terminals-collapse-section__body">
              {terminalCards.map((terminalCard) => (
                <ProjectTerminalCard
                  key={terminalCard.configId}
                  closing={closingConfigId === terminalCard.configId}
                  isActive={
                    activeSessionTerminalId === null &&
                    activeConfigId === terminalCard.configId
                  }
                  name={terminalCard.name}
                  workingDir={terminalCard.workingDir || projectPath || ""}
                  onDelete={() => {
                    onDeleteTerminal(terminalCard.configId);
                  }}
                  onEdit={() => {
                    onEditTerminal(terminalCard);
                  }}
                  onSelect={() => {
                    onSelectProjectTerminal(terminalCard.configId);
                  }}
                />
              ))}
            </div>
          ) : null}
        </div>

        <div
          className={`project-terminals-collapse-section${
            isSessionTerminalsExpanded
              ? " project-terminals-collapse-section--open"
              : ""
          }`}
        >
          <div className="project-terminals-collapse-section__head">
            <button
              aria-expanded={isSessionTerminalsExpanded}
              className="project-terminals-collapse-section__toggle"
              type="button"
              onClick={() => {
                setIsSessionTerminalsExpanded((expanded) => !expanded);
              }}
            >
              {isSessionTerminalsExpanded ? (
                <ChevronDown aria-hidden="true" size={14} strokeWidth={2} />
              ) : (
                <ChevronRight aria-hidden="true" size={14} strokeWidth={2} />
              )}
              <span>
                {`${t("terminalsWorkspace.sessionTerminalsSection")} (${sessionTerminals.length})`}
              </span>
            </button>
          </div>

          {isSessionTerminalsExpanded ? (
            <div className="project-terminals-collapse-section__body">
              {sessionTerminals.length === 0 ? (
                <div className="project-terminals-workspace-section__empty">
                  {t("terminalsWorkspace.emptySessionTerminals")}
                </div>
              ) : (
                sessionTerminals.map((entry) => (
                  <ProjectTerminalCard
                    key={entry.terminalSessionId}
                    allowActions={false}
                    isActive={
                      activeSessionTerminalId === entry.terminalSessionId
                    }
                    name={entry.label}
                    workingDir={entry.workingDir}
                    onSelect={() => {
                      onSelectSessionTerminal(entry.terminalSessionId);
                    }}
                  />
                ))
              )}
            </div>
          ) : null}
        </div>
      </div>
    </aside>
  );
}
