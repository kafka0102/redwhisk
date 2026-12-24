import type {
  TeamCollabArtifact,
  TeamCollabBlockingCategory,
  TeamCollabBlockingItem,
  TeamCollabFinding,
  TeamCollabParsedGateResult,
} from "./team-collab-types";

const BLOCKING_CATEGORIES = new Set<string>([
  "correctness",
  "spec",
  "test_quality",
  "docs",
  "evidence",
  "other",
]);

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

function toBlockingCategory(value: unknown): TeamCollabBlockingCategory {
  if (typeof value === "string" && BLOCKING_CATEGORIES.has(value)) {
    return value as TeamCollabBlockingCategory;
  }
  return "other";
}

/**
 * 解析结构化 blocking 阻塞清单条目，过滤非法记录并归一化未知类别为 other。
 */
export function parseBlockingItems(
  rawBlocking: unknown,
): TeamCollabBlockingItem[] {
  if (!Array.isArray(rawBlocking)) return [];
  const result: TeamCollabBlockingItem[] = [];
  for (const item of rawBlocking) {
    if (!isPlainRecord(item)) continue;
    const location =
      typeof item.location === "string" ? item.location.trim() : "";
    const message = typeof item.message === "string" ? item.message.trim() : "";
    if (
      location.length === 0 ||
      message.length === 0 ||
      typeof item.blocking !== "boolean"
    ) {
      continue;
    }
    const fixRequirement =
      typeof item.fixRequirement === "string" &&
      item.fixRequirement.trim().length > 0
        ? item.fixRequirement.trim()
        : null;
    result.push({
      category: toBlockingCategory(item.category),
      location,
      blocking: item.blocking,
      message,
      fixRequirement,
    });
  }
  return result;
}

/**
 * 解析阻塞类别计数映射，仅保留非空键及有限正整数计数。
 */
export function parseBlockingCategoryCounts(
  rawCounts: unknown,
): Record<string, number> {
  if (!isPlainRecord(rawCounts)) return {};
  const result: Record<string, number> = {};
  for (const [rawKey, rawValue] of Object.entries(rawCounts)) {
    const key = rawKey.trim();
    if (
      key.length === 0 ||
      typeof rawValue !== "number" ||
      !Number.isFinite(rawValue)
    ) {
      continue;
    }
    const normalized = Math.trunc(rawValue);
    if (normalized > 0) {
      result[key] = normalized;
    }
  }
  return result;
}

/**
 * 解析节点 gateResult 中的 artifacts / findings / actionRequired / blocking / blockingCategoryCounts，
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
  const blocking = parseBlockingItems(gateResult.blocking);
  const blockingCategoryCounts = parseBlockingCategoryCounts(
    gateResult.blockingCategoryCounts,
  );

  return {
    artifacts,
    findings,
    actionRequired,
    ...(blocking.length > 0 ? { blocking } : {}),
    ...(Object.keys(blockingCategoryCounts).length > 0
      ? { blockingCategoryCounts }
      : {}),
  };
}
