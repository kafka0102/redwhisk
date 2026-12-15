import type {
  RetroDimensionBucket,
  RetroDimensionKey,
  RetroReportRecord,
} from "../commands/workflow-eval-commands";

const RETRO_DIMENSION_ORDER: readonly RetroDimensionKey[] = [
  "navigation",
  "automation_checks",
  "conventions",
  "agents_md",
  "tool_economy",
  "gate_config",
  "error_recovery",
];

export const RETRO_DIMENSION_I18N_KEY: Record<RetroDimensionKey, string> = {
  navigation: "agentsFeature.workflowRun.retroDimNavigation",
  automation_checks: "agentsFeature.workflowRun.retroDimAutomationChecks",
  conventions: "agentsFeature.workflowRun.retroDimConventions",
  agents_md: "agentsFeature.workflowRun.retroDimAgentsMd",
  tool_economy: "agentsFeature.workflowRun.retroDimToolEconomy",
  gate_config: "agentsFeature.workflowRun.retroDimGateConfig",
  error_recovery: "agentsFeature.workflowRun.retroDimErrorRecovery",
};

export function normalizeRetroDimensions(
  buckets: readonly RetroDimensionBucket[],
): RetroDimensionBucket[] {
  const byKey = new Map<RetroDimensionKey, RetroDimensionBucket>();
  for (const bucket of buckets) {
    byKey.set(bucket.dimension, bucket);
  }
  return RETRO_DIMENSION_ORDER.map((dimension) => {
    const existing = byKey.get(dimension);
    return (
      existing ?? {
        dimension,
        evidenceCount: 0,
        items: [],
      }
    );
  });
}

export function formatRetroReportMarkdown(
  report: RetroReportRecord,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  const lines: string[] = [
    `# Retro #${report.id}`,
    "",
    t("agentsFeature.workflowRun.retroSessionStats", {
      analyzed: report.analyzedSessionCount,
      skipped: report.skippedCleanSessionCount,
    }),
  ];
  if (report.summary) {
    lines.push("", report.summary);
  }

  for (const bucket of normalizeRetroDimensions(report.dimensions)) {
    lines.push(
      "",
      `## ${t(RETRO_DIMENSION_I18N_KEY[bucket.dimension])} (${bucket.evidenceCount})`,
    );
    if (bucket.items.length === 0) {
      lines.push(`- ${t("agentsFeature.workflowRun.retroDimEmpty")}`);
      continue;
    }
    for (const item of bucket.items) {
      lines.push(
        `- **${item.title}** [${item.patternKey}] (${t(
          "agentsFeature.workflowRun.retroEvidenceHits",
          {
            count: item.hitSessionCount,
            target: item.targetHint,
          },
        )})`,
      );
      if (item.summary) {
        lines.push(`  - ${item.summary}`);
      }
      for (const excerpt of item.sampleExcerpts) {
        lines.push(`  > ${excerpt}`);
      }
    }
  }

  return lines.join("\n");
}
