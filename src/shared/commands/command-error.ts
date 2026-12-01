import type { TFunction } from "i18next";

import { formatAgentDisplayName } from "../agents/agent-metadata";

export interface CommandErrorDetail {
  "@type": string;
  [key: string]: unknown;
}

export interface CommandError {
  code: string;
  message: string;
  reason?: string;
  details?: CommandErrorDetail[];
}

export function isCommandError(value: unknown): value is CommandError {
  if (!value || typeof value !== "object") {
    return false;
  }

  const candidate = value as Partial<CommandError>;
  return (
    typeof candidate.code === "string" &&
    /^[A-Z][A-Z0-9_]*$/.test(candidate.code) &&
    typeof candidate.message === "string" &&
    hasValidDetails(candidate.details)
  );
}

export function toCommandError(value: unknown): CommandError {
  if (isCommandError(value)) {
    return value;
  }

  return {
    code: "UNKNOWN_COMMAND_ERROR",
    message:
      value instanceof Error
        ? value.message
        : (getObjectMessage(value) ?? String(value)),
  };
}

export function getCommandErrorMessage(error: unknown, t: TFunction): string {
  const commandError = toCommandError(error);
  const reason = commandError.reason ?? "default";
  const key = `errors.${commandError.code}.${reason}`;
  const url = getRemoteIssueUrl(commandError.details);
  const checkDetail = getAgentCommandCheckDetail(commandError.details, t);
  const params: Record<string, string> = {};
  if (url) {
    params.url = url;
  }
  if (checkDetail) {
    params.expectedAgent = checkDetail.expectedAgent;
    params.detectedAgent = checkDetail.detectedAgent;
  }
  const localized = Object.keys(params).length > 0 ? t(key, params) : t(key);
  let message =
    localized && localized !== key ? localized : commandError.message;

  if (
    checkDetail?.versionOutput &&
    !message.includes(checkDetail.versionOutput)
  ) {
    const outputKey = "errors.AGENT_COMMAND_UNAVAILABLE.commandOutput";
    const outputLine = t(outputKey, { output: checkDetail.versionOutput });
    if (outputLine && outputLine !== outputKey) {
      message = `${message} ${outputLine}`.trim();
    }
  }

  const cause = getCauseDetailMessage(commandError.details);
  if (cause && !message.includes(cause)) {
    return `${message} ${cause}`.trim();
  }
  return message;
}

function getCauseDetailMessage(
  details: CommandError["details"] | undefined,
): string | null {
  if (!details) {
    return null;
  }
  for (const detail of details) {
    if (
      detail["@type"] === "Cause" &&
      typeof detail.message === "string" &&
      detail.message.trim().length > 0
    ) {
      return detail.message;
    }
  }
  return null;
}

function getRemoteIssueUrl(
  details: CommandError["details"] | undefined,
): string | null {
  if (!details) {
    return null;
  }
  for (const detail of details) {
    if (detail["@type"] !== "RemoteIssue") {
      continue;
    }
    const url = detail.url;
    if (typeof url === "string" && url.trim().length > 0) {
      return url.trim();
    }
  }
  return null;
}

interface AgentCommandCheckDetailView {
  expectedAgent: string;
  detectedAgent: string;
  versionOutput: string | null;
}

function getAgentCommandCheckDetail(
  details: CommandError["details"] | undefined,
  t: TFunction,
): AgentCommandCheckDetailView | null {
  if (!details) {
    return null;
  }
  for (const detail of details) {
    if (detail["@type"] !== "AgentCommandCheck") {
      continue;
    }
    const expectedRaw =
      typeof detail.expectedAgentType === "string"
        ? detail.expectedAgentType.trim()
        : "";
    const detectedRaw =
      typeof detail.detectedAgentType === "string"
        ? detail.detectedAgentType.trim()
        : "";
    const versionOutput =
      typeof detail.versionOutput === "string" &&
      detail.versionOutput.trim().length > 0
        ? detail.versionOutput.trim()
        : null;
    return {
      expectedAgent: expectedRaw
        ? formatAgentDisplayName(expectedRaw)
        : t("settings.agentGeneric"),
      detectedAgent: detectedRaw
        ? formatAgentDisplayName(detectedRaw)
        : t("settings.unknownAgent"),
      versionOutput,
    };
  }
  return null;
}

function hasValidDetails(
  details: CommandError["details"] | undefined,
): boolean {
  if (details === undefined) {
    return true;
  }

  return (
    Array.isArray(details) &&
    details.every(
      (detail) =>
        !!detail &&
        typeof detail === "object" &&
        typeof detail["@type"] === "string",
    )
  );
}

function getObjectMessage(value: unknown): string | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const candidate = value as { message?: unknown };
  return typeof candidate.message === "string" ? candidate.message : null;
}
