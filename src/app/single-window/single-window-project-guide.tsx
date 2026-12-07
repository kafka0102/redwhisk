import { Plus } from "lucide-react";
import type { ReactElement } from "react";

import { Button } from "@/components/ui/button";
import { useI18n } from "../../shared/i18n/i18n";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import type { ProjectSummary } from "../app";

export interface SingleWindowProjectGuideProps {
  projects: ProjectSummary[];
  onAnchorProject: (projectId: number) => void;
  onRequestAddProject: () => void;
}

/** 冷启动或无可用项目时展示的项目选择 / 添加引导。 */
export function SingleWindowProjectGuide({
  projects,
  onAnchorProject,
  onRequestAddProject,
}: SingleWindowProjectGuideProps): ReactElement {
  const { t } = useI18n();

  return (
    <section
      className="sw-anchor-guide"
      aria-label={t("singleWindow.selectProjectGuideTitle")}
    >
      <div
        className="sw-window-drag-strip"
        data-tauri-drag-region="deep"
        aria-hidden="true"
      />
      <div className="sw-anchor-guide__card">
        <h2 className="sw-anchor-guide__title">
          {t("singleWindow.selectProjectGuideTitle")}
        </h2>
        <p className="sw-anchor-guide__hint">
          {projects.length > 0
            ? t("singleWindow.selectProjectGuideHint")
            : t("singleWindow.noProjectsGuideHint")}
        </p>
        {projects.length > 0 ? (
          <div className="sw-anchor-guide__list">
            {projects.map((project) => (
              <button
                key={project.id}
                type="button"
                className="sw-anchor-guide__item"
                onClick={() => onAnchorProject(project.id)}
              >
                <span
                  aria-hidden="true"
                  className="sw-project-dot"
                  style={{ backgroundColor: getProjectIconColor(project) }}
                />
                <span className="sw-anchor-guide__item-text">
                  <span className="sw-anchor-guide__item-name">
                    {project.name}
                  </span>
                  <span className="sw-anchor-guide__item-path">
                    {project.path}
                  </span>
                </span>
              </button>
            ))}
          </div>
        ) : null}
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRequestAddProject}
          >
            <Plus aria-hidden="true" size={14} strokeWidth={2} />
            {t("singleWindow.addProject")}
          </Button>
        </div>
      </div>
    </section>
  );
}
