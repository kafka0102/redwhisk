import { useEffect, useState, type ReactElement } from "react";

import { ChangeRequestPanel } from "../../features/issues/change-request-panel";
import type { IssueOpenRequest } from "../../features/issues/issue-open-request";
import {
  getProjectIssueSourceSettings,
  type ProjectIssueSourceSettings,
} from "../../features/settings/issue-source-commands";
import { useI18n } from "../../shared/i18n/i18n";
import type { ProjectSummary } from "../app";
import { SingleWindowProjectGuide } from "./single-window-project-guide";

export interface SingleWindowPrsViewProps {
  projects: ProjectSummary[];
  anchoredProject: ProjectSummary | null;
  onAnchorProject: (projectId: number) => void;
  onRequestAddProject: () => void;
  onOpenIssue: (request: IssueOpenRequest, projectId?: number) => void;
  onOpenProjectSettings: () => void;
}

/** 单窗口 PRs 视图（未锚定项目时展示项目引导）。 */
export function SingleWindowPrsView({
  projects,
  anchoredProject,
  onAnchorProject,
  onRequestAddProject,
  onOpenIssue,
  onOpenProjectSettings,
}: SingleWindowPrsViewProps): ReactElement {
  const { t } = useI18n();
  const [issueSourceState, setIssueSourceState] = useState<{
    projectId: number;
    settings: ProjectIssueSourceSettings | null;
    failed: boolean;
  } | null>(null);

  const anchoredProjectId = anchoredProject?.id ?? null;

  useEffect(() => {
    if (anchoredProjectId === null) {
      return;
    }

    let isMounted = true;
    void getProjectIssueSourceSettings(anchoredProjectId)
      .then((settings) => {
        if (isMounted) {
          setIssueSourceState({
            projectId: anchoredProjectId,
            settings,
            failed: false,
          });
        }
      })
      .catch(() => {
        if (isMounted) {
          setIssueSourceState({
            projectId: anchoredProjectId,
            settings: null,
            failed: true,
          });
        }
      });

    return () => {
      isMounted = false;
    };
  }, [anchoredProjectId]);

  if (anchoredProject === null) {
    return (
      <SingleWindowProjectGuide
        projects={projects}
        onAnchorProject={onAnchorProject}
        onRequestAddProject={onRequestAddProject}
      />
    );
  }

  const matchedSettings =
    issueSourceState?.projectId === anchoredProject.id
      ? issueSourceState
      : null;
  const sourceMode = matchedSettings?.settings
    ? matchedSettings.settings.issueSourceMode
    : matchedSettings?.failed
      ? "local"
      : null;
  const provider = matchedSettings?.settings?.connection.provider ?? null;

  return (
    <section className="sw-prs-shell" aria-label={t("singleWindow.navPrs")}>
      <ChangeRequestPanel
        key={anchoredProject.id}
        projectId={anchoredProject.id}
        sourceMode={sourceMode}
        provider={provider}
        onOpenProjectSettings={onOpenProjectSettings}
        onOpenLinkedIssue={(issueId) =>
          onOpenIssue({ issueId }, anchoredProject.id)
        }
      />
    </section>
  );
}
