import type {
  IssueProgressMode,
  IssueSyncScope,
} from "./issue-source-commands";
import type {
  MulticaWorkspaceOption,
  ProjectIssueSourceRecord,
} from "./issue-source-multi-commands";

export const MULTICA_SCOPE_OPTIONS: IssueSyncScope[] = [
  "project",
  "assigned_to_me",
  "all_open",
  "label",
  "status",
  "all",
];

export const PROGRESS_MODE_OPTIONS: IssueProgressMode[] = [
  "card_plus_milestones",
  "card",
  "append",
  "off",
];

export function buildWorkspaceOptions(
  fetched: MulticaWorkspaceOption[],
  source: ProjectIssueSourceRecord | null,
): MulticaWorkspaceOption[] {
  if (fetched.length > 0) {
    return fetched;
  }
  if (!source || !source.workspaceId) {
    return [];
  }
  return [
    {
      id: source.workspaceId,
      name: source.workspaceName || source.workspaceId,
      slug: null,
      projects: source.remoteProjectId
        ? [
            {
              id: source.remoteProjectId,
              name: source.remoteProjectName || source.remoteProjectId,
              key: null,
            },
          ]
        : [],
    },
  ];
}

export function reconcileSelectedWorkspace(
  workspaces: MulticaWorkspaceOption[],
  currentWsId: string,
  currentProjId: string,
  apply: (
    wsId: string,
    wsName: string,
    projId: string,
    projName: string,
  ) => void,
): void {
  const matchedWs =
    workspaces.find((ws) => ws.id === currentWsId) ?? workspaces[0];
  if (!matchedWs) {
    return;
  }
  const matchedProj =
    matchedWs.projects.find((proj) => proj.id === currentProjId) ??
    matchedWs.projects[0] ??
    null;
  apply(
    matchedWs.id,
    matchedWs.name,
    matchedProj?.id ?? "",
    matchedProj?.name ?? "",
  );
}

export function parseFilterJson(raw: string): {
  label: string;
  status: string;
} {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      label: typeof parsed.label === "string" ? parsed.label : "",
      status: typeof parsed.status === "string" ? parsed.status : "",
    };
  } catch {
    return { label: "", status: "" };
  }
}

export function buildFilterJson(
  scope: IssueSyncScope,
  label: string,
  status: string,
): string {
  if (scope === "label") {
    return JSON.stringify({ label: label.trim() });
  }
  if (scope === "status" && status.trim()) {
    return JSON.stringify({ status: status.trim() });
  }
  return "{}";
}

export function syncScopeLabel(
  scope: IssueSyncScope,
  t: (key: string) => string,
): string {
  switch (scope) {
    case "project":
      return t("settings.multicaDialog.syncScopeValue.project");
    case "assigned_to_me":
      return t("settings.multicaDialog.syncScopeValue.assigned_to_me");
    case "all_open":
      return t("settings.multicaDialog.syncScopeValue.all_open");
    case "label":
      return t("settings.multicaDialog.syncScopeValue.label");
    case "status":
      return t("settings.multicaDialog.syncScopeValue.status");
    case "all":
      return t("settings.multicaDialog.syncScopeValue.all");
  }
}
