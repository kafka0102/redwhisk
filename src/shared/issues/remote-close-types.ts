export type RemoteCloseDecision = "retry" | "skip";

export interface RemoteCloseErrorInfo {
  reason: string;
  detail: string;
  failedTargets: string[];
}
