import { Code, GitBranch, SquareTerminal, type LucideIcon } from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
} from "react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ChangedSourceFileOpenRequest } from "../../features/changes/changes-activity";
import type { SourceFileOpenRequest } from "../../features/code/use-consume-source-file-open-request";
import { useI18n } from "../../shared/i18n/i18n";
import { DEFAULT_ACTIVITY_SIDEBAR_WIDTH } from "../../shared/layout/sidebar-width";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import type { CodeWorkspaceRoot } from "../../shared/workspace/workspace-commands";
import type { ProjectSummary } from "../app";
import { SingleWindowProjectGuide } from "./single-window-project-guide";
import type { SingleWindowWorkspaceTab } from "./single-window-types";

const CodeActivity = lazy(async () => {
  const module = await import("../../features/code/code-activity");
  return { default: module.CodeActivity };
});

const ChangesActivity = lazy(async () => {
  const module = await import("../../features/changes/changes-activity");
  return { default: module.ChangesActivity };
});

export interface SingleWindowWorkspaceViewProps {
  projects: ProjectSummary[];
  anchoredProject: ProjectSummary | null;
  workspaceTab: SingleWindowWorkspaceTab;
  onAnchorProject: (projectId: number) => void;
  onRequestAddProject: () => void;
  onOpenAgentSession?: (sessionId: number, projectId: number) => void;
  onWorkspaceTabChange: (tab: SingleWindowWorkspaceTab) => void;
}

/** 单窗口工作区视图：顶栏项目切换 + Code / Branches / Terminals 切换。 */
export function SingleWindowWorkspaceView({
  projects,
  anchoredProject,
  workspaceTab,
  onAnchorProject,
  onRequestAddProject,
  onOpenAgentSession,
  onWorkspaceTabChange,
}: SingleWindowWorkspaceViewProps): ReactElement {
  const { messages, t } = useI18n();
  const sourceFileRequestIdRef = useRef(0);
  const [sourceFileOpenRequest, setSourceFileOpenRequest] =
    useState<SourceFileOpenRequest | null>(null);

  const handleOpenChangedSourceFile = useCallback(
    (request: ChangedSourceFileOpenRequest) => {
      sourceFileRequestIdRef.current += 1;
      setSourceFileOpenRequest({
        filePath: request.filePath,
        requestId: sourceFileRequestIdRef.current,
        workspacePath: request.workspacePath,
      });
      onWorkspaceTabChange("code");
    },
    [onWorkspaceTabChange],
  );

  const workspaceRoots = useMemo<CodeWorkspaceRoot[]>(() => {
    if (!anchoredProject) {
      return [];
    }
    if (
      anchoredProject.codeWorkspaces &&
      anchoredProject.codeWorkspaces.length > 0
    ) {
      return anchoredProject.codeWorkspaces;
    }
    return [
      {
        branch: "",
        path: anchoredProject.path,
        isProjectRoot: true,
      },
    ];
  }, [anchoredProject]);

  if (anchoredProject === null) {
    return (
      <SingleWindowProjectGuide
        projects={projects}
        onAnchorProject={onAnchorProject}
        onRequestAddProject={onRequestAddProject}
      />
    );
  }

  const loadingFallback = (
    <p className="activity-surface__loading" role="status">
      {messages.settings.loading}
    </p>
  );

  const workspaceTabs: ReadonlyArray<{
    key: SingleWindowWorkspaceTab;
    label: string;
    Icon: LucideIcon;
  }> = [
    {
      key: "code",
      label: t("singleWindow.workspaceTabCode"),
      Icon: Code,
    },
    {
      key: "changes",
      label: t("singleWindow.workspaceTabBranches"),
      Icon: GitBranch,
    },
    {
      key: "terminals",
      label: t("singleWindow.workspaceTabTerminals"),
      Icon: SquareTerminal,
    },
  ];

  const isTerminalsTab = workspaceTab === "terminals";
  const workspaceProjectSelectWidthStyle = {
    "--sw-workspace-project-select-width": `${DEFAULT_ACTIVITY_SIDEBAR_WIDTH}px`,
  } as CSSProperties;

  return (
    <section
      className={`sw-workspace-shell${
        isTerminalsTab ? " sw-workspace-shell--terminals" : ""
      }`}
      aria-label={t("singleWindow.navWorkspace")}
    >
      <header
        className="sw-workspace-bar"
        data-tauri-drag-region="deep"
        style={workspaceProjectSelectWidthStyle}
      >
        <Select
          items={projects.map((project) => ({
            value: String(project.id),
            label: project.name,
          }))}
          value={String(anchoredProject.id)}
          onValueChange={(value) => {
            if (typeof value === "string") {
              const nextId = Number(value);
              if (Number.isFinite(nextId)) {
                onAnchorProject(nextId);
              }
            }
          }}
        >
          <SelectTrigger
            aria-label={t("singleWindow.workspaceProjectSwitcherAriaLabel")}
            className="sw-workspace-project-select"
            data-tauri-drag-region="false"
          >
            <span className="inline-flex min-w-0 flex-1 items-center gap-1.5">
              <span
                aria-hidden="true"
                className="sw-project-dot"
                style={{
                  backgroundColor: getProjectIconColor(anchoredProject),
                }}
              />
              <SelectValue className="block min-w-0 flex-1 truncate" />
            </span>
          </SelectTrigger>
          <SelectContent
            className="sw-workspace-project-select-content"
            style={workspaceProjectSelectWidthStyle}
          >
            {projects.map((project) => (
              <SelectItem key={project.id} value={String(project.id)}>
                <span className="inline-flex min-w-0 flex-1 items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="sw-project-dot"
                    style={{ backgroundColor: getProjectIconColor(project) }}
                  />
                  <span className="truncate">{project.name}</span>
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div
          role="group"
          aria-label={t("singleWindow.workspaceTabsAriaLabel")}
          className="sw-workspace-segmented"
          data-tauri-drag-region="false"
        >
          {workspaceTabs.map(({ key, label, Icon }) => (
            <button
              key={key}
              type="button"
              aria-pressed={workspaceTab === key}
              className={`sw-workspace-seg-btn${
                workspaceTab === key ? " is-active" : ""
              }`}
              onClick={() => onWorkspaceTabChange(key)}
            >
              <Icon aria-hidden="true" size={14} strokeWidth={1.8} />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </header>

      {isTerminalsTab ? null : (
        <div className="sw-workspace-body">
          {workspaceTab === "code" ? (
            <Suspense fallback={loadingFallback}>
              <CodeActivity
                key={anchoredProject.id}
                projectId={anchoredProject.id}
                roots={workspaceRoots}
                sourceFileOpenRequest={sourceFileOpenRequest}
              />
            </Suspense>
          ) : null}
          {workspaceTab === "changes" ? (
            <Suspense fallback={loadingFallback}>
              <ChangesActivity
                key={anchoredProject.id}
                projectId={anchoredProject.id}
                roots={workspaceRoots}
                onOpenAgentSession={onOpenAgentSession}
                onOpenChangedSourceFile={handleOpenChangedSourceFile}
              />
            </Suspense>
          ) : null}
        </div>
      )}
    </section>
  );
}
