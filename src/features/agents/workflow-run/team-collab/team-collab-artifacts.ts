import type {
  TeamCollabArtifact,
  TeamCollabFinding,
  TeamCollabParsedGateResult,
} from "./team-collab-types";

const DIFF_PREFIX = "diff:";
const HTTP_URL_RE = /^https?:\/\//i;
const GITHUB_PR_RE = /\/pull\/(\d+)(?:[/?#]|$)/;
const GITLAB_MR_RE = /\/merge_requests\/(\d+)(?:[/?#]|$)/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function extractBasename(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = normalized.split("/").filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? rawPath;
}

function formatPrOrUrlLabel(url: string): string {
  const ghMatch = GITHUB_PR_RE.exec(url);
  if (ghMatch) return `PR #${ghMatch[1]}`;
  const glMatch = GITLAB_MR_RE.exec(url);
  if (glMatch) return `MR !${glMatch[1]}`;
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split("/").filter(Boolean);
    const tail = segments[segments.length - 1];
    return tail ? `${parsed.host}/${tail}` : parsed.host;
  } catch {
    return url;
  }
}

function parseSingleArtifact(rawItem: unknown): TeamCollabArtifact | null {
  if (typeof rawItem !== "string") return null;
  const raw = rawItem.trim();
  if (raw.length === 0) return null;
  if (raw.startsWith(DIFF_PREFIX)) {
    const target = raw.slice(DIFF_PREFIX.length).trim();
    if (target.length === 0) return null;
    return {
      kind: "diff",
      target,
      label: extractBasename(target),
      raw,
    };
  }
  if (HTTP_URL_RE.test(raw)) {
    return {
      kind: "pr",
      target: raw,
      label: formatPrOrUrlLabel(raw),
      raw,
    };
  }
  return {
    kind: "file",
    target: raw,
    label: extractBasename(raw),
    raw,
  };
}

function parseFindings(rawFindings: unknown): TeamCollabFinding[] {
  if (!Array.isArray(rawFindings)) return [];
  const result: TeamCollabFinding[] = [];
  for (const item of rawFindings) {
    if (!isPlainRecord(item)) continue;
    const title = typeof item.title === "string" ? item.title.trim() : "";
    if (title.length === 0) continue;
    const severity =
      item.severity === "warn" || item.severity === "error"
        ? item.severity
        : "info";
    const evidence =
      typeof item.evidence === "string" && item.evidence.trim().length > 0
        ? item.evidence.trim()
        : null;
    result.push({ severity, title, evidence });
  }
  return result;
}

/**
 * 解析节点 gateResult 中的 artifacts / findings / actionRequired，
 * 自动归类 diff:<path>、PR/MR 链接与普通文件路径并去重。
 */
export function parseWorkflowArtifacts(
  gateResult: unknown,
): TeamCollabParsedGateResult {
  if (!isPlainRecord(gateResult)) {
    return { artifacts: [], findings: [], actionRequired: null };
  }

  const artifacts: TeamCollabArtifact[] = [];
  if (Array.isArray(gateResult.artifacts)) {
    const seen = new Set<string>();
    for (const rawItem of gateResult.artifacts) {
      const parsed = parseSingleArtifact(rawItem);
      if (!parsed) continue;
      const dedupeKey = `${parsed.kind}\0${parsed.target}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      artifacts.push(parsed);
    }
  }

  const findings = parseFindings(gateResult.findings);
  const actionRequired =
    typeof gateResult.actionRequired === "string" &&
    gateResult.actionRequired.trim().length > 0
      ? gateResult.actionRequired.trim()
      : null;

  return { artifacts, findings, actionRequired };
}
