import { useState, type ReactElement, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";

import { Button } from "../../components/ui/button";
import { useI18n } from "../../shared/i18n/i18n";
import { ProjectTerminalCard } from "./project-terminal-card";
import type { ProjectTerminalCardState } from "./project-terminals-activity-state";

export interface AllProjectsTerminalsSidebarGroup {
  projectId: number;
  projectName: string;
  projectPath?: string;
  dotColor?: string;
  hiddenInAll?: boolean;
  terminalCards: ReadonlyArray<ProjectTerminalCardState>;
}

export interface AllProjectsTerminalsSidebarProps {
  groups: ReadonlyArray<AllProjectsTerminalsSidebarGroup>;
  activeProjectId: number | null;
  activeConfigId: number | null;
  closingConfigByProjectId?: Readonly<Record<number, number | null>>;
  creatingProjectId?: number | null;
  renderGlobalCreateButton?: () => ReactNode;
  renderEmptyAction?: () => ReactNode;
  onSelectTerminal: (projectId: number, configId: number) => void;
  onCreateTerminalInProject: (projectId: number) => void;
  onEditTerminal: (
    projectId: number,
    terminal: ProjectTerminalCardState,
  ) => void;
  onDeleteTerminal: (projectId: number, configId: number) => void;
}

/** 单窗口「所有项目」终端侧栏：仅展示未隐藏且有活跃项目终端的 MRU 折叠树（隐藏 worktree 终端）。 */
export function AllProjectsTerminalsSidebar({
  groups,
  activeProjectId,
  activeConfigId,
  closingConfigByProjectId,
  creatingProjectId = null,
  renderGlobalCreateButton,
  renderEmptyAction,
  onSelectTerminal,
  onCreateTerminalInProject,
  onEditTerminal,
  onDeleteTerminal,
}: AllProjectsTerminalsSidebarProps): ReactElement {
  const { t } = useI18n();
  const [collapsedByProjectId, setCollapsedByProjectId] = useState<
    Record<number, boolean>
  >({});

  const visibleGroups = groups.filter(
    (group) => !group.hiddenInAll && group.terminalCards.length > 0,
  );

  return (
    <aside
      aria-label={t("terminalsWorkspace.allProjectsSidebarAriaLabel")}
      className="project-terminals-all-sidebar"
    >
      <div className="project-terminals-all-sidebar__head">
        <span>{t("terminalsWorkspace.allProjectsHeaderTitle")}</span>
        {renderGlobalCreateButton ? renderGlobalCreateButton() : null}
      </div>

      <div className="project-terminals-all-sections">
        {visibleGroups.length === 0 ? (
          <div className="project-terminals-all-empty">
            <div className="project-terminals-all-empty__title">
              {t("terminalsWorkspace.allProjectsEmptyTitle")}
            </div>
            <p className="project-terminals-all-empty__hint">
              {t("terminalsWorkspace.allProjectsEmptyHint")}
            </p>
            {renderEmptyAction ? (
              <div className="project-terminals-all-empty__action">
                {renderEmptyAction()}
              </div>
            ) : null}
          </div>
        ) : (
          visibleGroups.map((group) => {
            const isExpanded = !collapsedByProjectId[group.projectId];
            return (
              <div
                key={group.projectId}
                className={`project-terminals-collapse-section${
                  isExpanded ? " project-terminals-collapse-section--open" : ""
                }`}
              >
                <div className="project-terminals-collapse-section__head">
                  <button
                    aria-expanded={isExpanded}
                    className="project-terminals-collapse-section__toggle"
                    type="button"
                    onClick={() => {
                      setCollapsedByProjectId((current) => ({
                        ...current,
                        [group.projectId]: isExpanded,
                      }));
                    }}
                  >
                    {isExpanded ? (
                      <ChevronDown
                        aria-hidden="true"
                        size={14}
                        strokeWidth={2}
                      />
                    ) : (
                      <ChevronRight
                        aria-hidden="true"
                        size={14}
                        strokeWidth={2}
                      />
                    )}
                    <span
                      aria-hidden="true"
                      className="project-terminals-all-group__dot"
                      style={{
                        backgroundColor:
                          group.dotColor ?? "var(--color-text-subtle)",
                      }}
                    />
                    <span className="project-terminals-all-group__name">
                      {group.projectName}
                    </span>
                    <span className="project-terminals-all-group__count">
                      {`(${group.terminalCards.length})`}
                    </span>
                  </button>
                  <Button
                    aria-label={t(
                      "terminalsWorkspace.createTerminalInProjectAriaLabel",
                      { projectName: group.projectName },
                    )}
                    className="project-terminals-all-group__add"
                    disabled={creatingProjectId === group.projectId}
                    size="icon"
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      onCreateTerminalInProject(group.projectId);
                    }}
                  >
                    <Plus aria-hidden="true" size={14} strokeWidth={2} />
                  </Button>
                </div>

                {isExpanded ? (
                  <div className="project-terminals-collapse-section__body">
                    {group.terminalCards.map((terminalCard) => (
                      <ProjectTerminalCard
                        key={terminalCard.configId}
                        closing={
                          closingConfigByProjectId?.[group.projectId] ===
                          terminalCard.configId
                        }
                        isActive={
                          activeProjectId === group.projectId &&
                          activeConfigId === terminalCard.configId
                        }
                        name={terminalCard.name}
                        workingDir={
                          terminalCard.workingDir || group.projectPath || ""
                        }
                        onDelete={() => {
                          onDeleteTerminal(
                            group.projectId,
                            terminalCard.configId,
                          );
                        }}
                        onEdit={() => {
                          onEditTerminal(group.projectId, terminalCard);
                        }}
                        onSelect={() => {
                          onSelectTerminal(
                            group.projectId,
                            terminalCard.configId,
                          );
                        }}
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
