import { lazy, Suspense, useMemo, type ReactElement } from "react";

import { CenteredLoading } from "@/components/ui/centered-loading";

import type { ChangedSourceFileOpenRequest } from "../../features/changes/changes-activity";
import type { SourceFileOpenRequest } from "../../features/code/use-consume-source-file-open-request";
import { useI18n } from "../../shared/i18n/i18n";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import type { CodeWorkspaceRoot } from "../../shared/workspace/workspace-commands";
import type { ProjectSummary } from "../app";
import { SingleWindowProjectGuide } from "./single-window-project-guide";
import type { SingleWindowProjectScope } from "./single-window-types";

const CodeActivity = lazy(async () => {
  const module = await import("../../features/code/code-activity");
  return { default: module.CodeActivity };
});

const ChangesActivity = lazy(async () => {
  const module = await import("../../features/changes/changes-activity");
  return { default: module.ChangesActivity };
});

export interface SingleWindowWorkspaceProjectViewProps {
  mode: "code" | "changes";
  projects: ProjectSummary[];
  projectScope: SingleWindowProjectScope;
  effectiveProject: ProjectSummary | null;
  sourceFileOpenRequest?: SourceFileOpenRequest | null;
  onSelectWorkspaceProject: (projectId: number) => void;
  onBackToWorkspaceProjectList: () => void;
  onRequestAddProject: () => void;
  onOpenAgentSession?: (sessionId: number, projectId: number) => void;
  onOpenChangedSourceFile?: (request: ChangedSourceFileOpenRequest) => void;
}

/** 独立承载单窗口「代码」与「变更」视图：无记忆项目时渲染项目引导，All 态展示返回按钮与项目前缀。 */
export function SingleWindowWorkspaceProjectView({
  mode,
  projects,
  projectScope,
  effectiveProject,
  sourceFileOpenRequest = null,
  onSelectWorkspaceProject,
  onBackToWorkspaceProjectList,
  onRequestAddProject,
  onOpenAgentSession,
  onOpenChangedSourceFile,
}: SingleWindowWorkspaceProjectViewProps): ReactElement {
  const { messages, t } = useI18n();

  const workspaceRoots = useMemo<CodeWorkspaceRoot[]>(() => {
    if (!effectiveProject) {
      return [];
    }
    if (
      effectiveProject.codeWorkspaces &&
      effectiveProject.codeWorkspaces.length > 0
    ) {
      return effectiveProject.codeWorkspaces;
    }
    return [
      {
        branch: "",
        path: effectiveProject.path,
        isProjectRoot: true,
      },
    ];
  }, [effectiveProject]);

  if (effectiveProject === null) {
    const guideTitle =
      mode === "code"
        ? t("singleWindow.selectProjectForCodeTitle")
        : t("singleWindow.selectProjectForChangesTitle");

    return (
      <SingleWindowProjectGuide
        projects={projects}
        title={guideTitle}
        onAnchorProject={onSelectWorkspaceProject}
        onRequestAddProject={onRequestAddProject}
      />
    );
  }

  const loadingFallback = (
    <CenteredLoading
      className="activity-surface__loading"
      label={messages.settings.loading}
    />
  );

  const allScopeBranchProps =
    projectScope === "all"
      ? {
          branchPrefix: effectiveProject.name,
          branchPrefixDotColor: getProjectIconColor(effectiveProject),
          onBackToProjectList: onBackToWorkspaceProjectList,
        }
      : {};

  if (mode === "code") {
    return (
      <section
        className="sw-workspace-shell"
        aria-label={t("agentsFeature.codeTab")}
      >
        <Suspense fallback={loadingFallback}>
          <CodeActivity
            key={effectiveProject.id}
            projectId={effectiveProject.id}
            roots={workspaceRoots}
            sourceFileOpenRequest={sourceFileOpenRequest}
            {...allScopeBranchProps}
          />
        </Suspense>
      </section>
    );
  }

  return (
    <section className="sw-workspace-shell" aria-label={t("app.changes")}>
      <Suspense fallback={loadingFallback}>
        <ChangesActivity
          key={effectiveProject.id}
          projectId={effectiveProject.id}
          roots={workspaceRoots}
          onOpenAgentSession={onOpenAgentSession}
          onOpenChangedSourceFile={onOpenChangedSourceFile}
          {...allScopeBranchProps}
        />
      </Suspense>
    </section>
  );
}
