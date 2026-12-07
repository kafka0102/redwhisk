import { useEffect, useMemo, useState, type ReactElement } from "react";

import { ChangeRequestPanel } from "../../features/issues/change-request-panel";
import type { IssueOpenRequest } from "../../features/issues/issue-open-request";
import { IssueSurfaceHeader } from "../../features/issues/issue-surface-header";
import { IssueSyncToolbar } from "../../features/issues/issue-sync-toolbar";
import { useChangeRequestData } from "../../features/issues/use-change-request-data";
import {
  getProjectIssueSourceSettings,
  type ProjectIssueSourceSettings,
} from "../../features/settings/issue-source-commands";
import {
  PROJECT_LIST_CHANGED_EVENT,
  type ProjectListChangedEvent,
} from "../../shared/commands/project-management-commands";
import { useI18n } from "../../shared/i18n/i18n";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import { subscribeTauriEvent } from "../../shared/tauri-event/use-tauri-event";
import type { ProjectSummary } from "../app";
import { SingleWindowProjectGuide } from "./single-window-project-guide";
import type { SingleWindowProjectScope } from "./single-window-types";
import type { SingleWindowPrOpenRequest } from "./use-single-window-issue-navigation";

export interface SingleWindowPrsViewProps {
  projects: ProjectSummary[];
  projectScope: SingleWindowProjectScope;
  openDetail?: SingleWindowPrOpenRequest | null;
  onOpenDetailConsumed?: () => void;
  onAnchorProject: (projectId: number) => void;
  onRequestAddProject: () => void;
  onOpenIssueInProject: (projectId: number, request: IssueOpenRequest) => void;
  onOpenProjectSettings: () => void;
}

/** 单窗口独立 PRs 一等视图：按 projectScope 路由到跨项目聚合或单项目 PR 面板。 */
export function SingleWindowPrsView({
  projects,
  projectScope,
  openDetail = null,
  onOpenDetailConsumed,
  onAnchorProject,
  onRequestAddProject,
  onOpenIssueInProject,
  onOpenProjectSettings,
}: SingleWindowPrsViewProps): ReactElement {
  const { t } = useI18n();
  const [detailOpen, setDetailOpen] = useState(false);
  const [issueSourceState, setIssueSourceState] = useState<{
    projectId: number;
    settings: ProjectIssueSourceSettings | null;
    failed: boolean;
  } | null>(null);

  const isAllScope = projectScope === "all";
  const scopedProjectId = isAllScope ? null : projectScope;

  useEffect(() => {
    if (scopedProjectId === null) {
      return;
    }

    let isMounted = true;
    void getProjectIssueSourceSettings(scopedProjectId)
      .then((settings) => {
        if (isMounted) {
          setIssueSourceState({
            projectId: scopedProjectId,
            settings,
            failed: false,
          });
        }
      })
      .catch(() => {
        if (isMounted) {
          setIssueSourceState({
            projectId: scopedProjectId,
            settings: null,
            failed: true,
          });
        }
      });

    return () => {
      isMounted = false;
    };
  }, [scopedProjectId]);

  const projectsById = useMemo(() => {
    const map = new Map<number, ProjectSummary>();
    for (const project of projects) {
      map.set(project.id, project);
    }
    return map;
  }, [projects]);

  const visibleAllProjects = useMemo(
    () => projects.filter((project) => !project.hiddenInAll),
    [projects],
  );

  const projectIds = useMemo(
    () => visibleAllProjects.map((project) => project.id),
    [visibleAllProjects],
  );

  const matchedSettings =
    scopedProjectId !== null && issueSourceState?.projectId === scopedProjectId
      ? issueSourceState
      : null;
  const scopedSourceMode = matchedSettings?.settings
    ? matchedSettings.settings.issueSourceMode
    : matchedSettings?.failed
      ? "local"
      : null;
  const scopedProvider = matchedSettings?.settings?.connection.provider ?? null;

  const effectiveSourceMode = isAllScope ? "mixed" : scopedSourceMode;
  const effectiveProvider = isAllScope ? null : scopedProvider;

  const changeRequestData = useChangeRequestData({
    enabled: projects.length > 0,
    projectId: scopedProjectId,
    projectIds: isAllScope ? projectIds : undefined,
    sourceMode: effectiveSourceMode,
  });

  const reloadChangeRequests = changeRequestData.reload;

  useEffect(() => {
    if (!isAllScope || projects.length === 0) {
      return;
    }
    return subscribeTauriEvent<ProjectListChangedEvent>(
      PROJECT_LIST_CHANGED_EVENT,
      () => {
        void reloadChangeRequests().catch(() => undefined);
      },
    );
  }, [isAllScope, projects.length, reloadChangeRequests]);

  if (projects.length === 0) {
    return (
      <SingleWindowProjectGuide
        projects={projects}
        onAnchorProject={onAnchorProject}
        onRequestAddProject={onRequestAddProject}
      />
    );
  }

  const showSyncToolbar =
    isAllScope ||
    effectiveSourceMode === "remote" ||
    effectiveSourceMode === "mixed";
  const matchedOpenDetail =
    openDetail &&
    (isAllScope ||
      openDetail.projectId == null ||
      openDetail.projectId === scopedProjectId)
      ? openDetail
      : null;

  return (
    <section className="sw-prs-shell" aria-label={t("singleWindow.navPrs")}>
      {detailOpen ? null : (
        <IssueSurfaceHeader
          title={t("singleWindow.prsTitle")}
          titleLevel={2}
          variant="activity"
          dragRegion
          actions={
            showSyncToolbar ? (
              <IssueSyncToolbar
                provider={effectiveProvider}
                status={changeRequestData.status}
                syncing={changeRequestData.syncing}
                onRefresh={() => {
                  void changeRequestData
                    .runSync()
                    .then(changeRequestData.noteManualResult);
                }}
              />
            ) : undefined
          }
        />
      )}
      <ChangeRequestPanel
        key={isAllScope ? "all" : scopedProjectId}
        projectId={scopedProjectId}
        sourceMode={effectiveSourceMode}
        provider={effectiveProvider}
        dragRegion
        data={changeRequestData}
        openDetail={matchedOpenDetail}
        onOpenDetailConsumed={onOpenDetailConsumed}
        onDetailOpenChange={setDetailOpen}
        onOpenProjectSettings={onOpenProjectSettings}
        onOpenLinkedIssue={(issueId, targetProjectId) =>
          onOpenIssueInProject(targetProjectId, { issueId })
        }
        renderRowProject={
          isAllScope
            ? (row) => {
                const project = projectsById.get(row.projectId);
                if (!project) {
                  return null;
                }
                return (
                  <span className="sw-issue-project-badge">
                    <span
                      aria-hidden="true"
                      className="sw-project-dot"
                      style={{ backgroundColor: getProjectIconColor(project) }}
                    />
                    <span className="sw-issue-project-badge__name">
                      {project.name}
                    </span>
                  </span>
                );
              }
            : undefined
        }
      />
    </section>
  );
}
