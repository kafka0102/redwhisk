import { useState, type ReactElement } from "react";
import { ChevronDown, ChevronRight, Pencil, Plus, X } from "lucide-react";

import { Button } from "../../components/ui/button";
import { useI18n } from "../../shared/i18n/i18n";
import { formatHomePathForDisplay } from "../../shared/paths/home-path";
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

/** 单窗口工作区终端侧栏：项目终端与 Session 终端双折叠列表。 */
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
        <div className="project-terminals-collapse-section">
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
              {terminalCards.map((terminalCard) => {
                const isActive =
                  activeSessionTerminalId === null &&
                  activeConfigId === terminalCard.configId;
                const displayPath = formatHomePathForDisplay(
                  terminalCard.workingDir || projectPath || "",
                );

                return (
                  <section
                    key={terminalCard.configId}
                    className="project-terminals-card-shell"
                  >
                    <button
                      aria-label={terminalCard.name}
                      aria-pressed={isActive}
                      className="project-terminals-card"
                      type="button"
                      onClick={() => {
                        onSelectProjectTerminal(terminalCard.configId);
                      }}
                    >
                      <span className="project-terminals-card__copy">
                        <span className="project-terminals-card__name">
                          {terminalCard.name}
                        </span>
                        <span className="project-terminals-card__meta">
                          {displayPath}
                        </span>
                      </span>
                    </button>
                    <div className="project-terminals-card__actions">
                      <button
                        aria-label={messages.settings.editTerminal(
                          terminalCard.name,
                        )}
                        className="project-terminals-card__edit"
                        type="button"
                        onClick={() => {
                          onEditTerminal(terminalCard);
                        }}
                      >
                        <Pencil size={12} strokeWidth={2} />
                      </button>
                      <button
                        aria-label={messages.settings.deleteTerminal(
                          terminalCard.name,
                        )}
                        className="project-terminals-card__delete"
                        disabled={closingConfigId === terminalCard.configId}
                        type="button"
                        onClick={() => {
                          onDeleteTerminal(terminalCard.configId);
                        }}
                      >
                        <X size={14} strokeWidth={2} />
                      </button>
                    </div>
                  </section>
                );
              })}
            </div>
          ) : null}
        </div>

        <div className="project-terminals-collapse-section">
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
                sessionTerminals.map((entry) => {
                  const isActive =
                    activeSessionTerminalId === entry.terminalSessionId;
                  const displayPath = formatHomePathForDisplay(
                    entry.workingDir,
                  );

                  return (
                    <section
                      key={entry.terminalSessionId}
                      className="project-terminals-card-shell"
                    >
                      <button
                        aria-label={entry.label}
                        aria-pressed={isActive}
                        className="project-terminals-card"
                        type="button"
                        onClick={() => {
                          onSelectSessionTerminal(entry.terminalSessionId);
                        }}
                      >
                        <span className="project-terminals-card__copy">
                          <span className="project-terminals-card__name">
                            {entry.label}
                          </span>
                          <span className="project-terminals-card__meta">
                            {displayPath}
                          </span>
                        </span>
                      </button>
                    </section>
                  );
                })
              )}
            </div>
          ) : null}
        </div>
      </div>
    </aside>
  );
}
