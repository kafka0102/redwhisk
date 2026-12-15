import type {
  IssueProgressMode,
  IssueSourceMode,
  IssueSyncScope,
  ProjectIssueConnection,
  ProjectIssueSourceSettings,
} from "./issue-source-commands";

export interface SettingsSetters {
  setMode: (value: IssueSourceMode) => void;
  setScope: (value: IssueSyncScope) => void;
  setLabel: (value: string) => void;
  setSyncEnabled: (value: boolean) => void;
  setIntervalSeconds: (value: number) => void;
  setCloseOnComplete: (value: boolean) => void;
  setCloseOnMerge: (value: boolean) => void;
  setWritebackComment: (value: boolean) => void;
  setProgressMode: (value: IssueProgressMode) => void;
  setConnection: (value: ProjectIssueConnection) => void;
}

export function applyIssueSourceSettings(
  settings: ProjectIssueSourceSettings,
  setters: SettingsSetters,
): void {
  setters.setMode(settings.issueSourceMode);
  setters.setScope(settings.issueSyncScope);
  setters.setLabel(settings.issueSyncLabel ?? "");
  setters.setSyncEnabled(settings.issueSyncEnabled);
  setters.setIntervalSeconds(settings.issueSyncIntervalSeconds);
  setters.setCloseOnComplete(settings.issueWritebackCloseOnComplete);
  setters.setCloseOnMerge(settings.issueWritebackCloseOnPrMerge);
  setters.setWritebackComment(settings.issueWritebackComment);
  setters.setProgressMode(settings.issueProgressMode);
  setters.setConnection(settings.connection);
}
