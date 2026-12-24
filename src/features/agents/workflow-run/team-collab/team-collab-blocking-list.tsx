import type { ReactElement } from "react";

import { Badge } from "@/components/ui/badge";
import { useI18n } from "../../../../shared/i18n/i18n";
import { parseBlockingCategoryCounts } from "./team-collab-artifacts";
import type { TeamCollabBlockingItem } from "./team-collab-types";

const BLOCKING_CATEGORY_I18N_KEY: Readonly<Record<string, string>> = {
  correctness: "agentsFeature.workflowRun.blockingCategoryCorrectness",
  spec: "agentsFeature.workflowRun.blockingCategorySpec",
  test_quality: "agentsFeature.workflowRun.blockingCategoryTestQuality",
  docs: "agentsFeature.workflowRun.blockingCategoryDocs",
  evidence: "agentsFeature.workflowRun.blockingCategoryEvidence",
  other: "agentsFeature.workflowRun.blockingCategoryOther",
};

function resolveCategoryLabel(
  category: string,
  t: ReturnType<typeof useI18n>["t"],
): string {
  const key = BLOCKING_CATEGORY_I18N_KEY[category];
  return key ? t(key) : category;
}

export interface TeamCollabBlockingCategoryBadgesProps {
  counts?: Readonly<Record<string, number>> | null;
  testId?: string;
}

/**
 * 渲染阻塞类别分布徽标，过滤非正数或无效项。
 */
export function TeamCollabBlockingCategoryBadges({
  counts,
  testId,
}: TeamCollabBlockingCategoryBadgesProps): ReactElement | null {
  const { t } = useI18n();
  const normalized = parseBlockingCategoryCounts(counts);
  const entries = Object.entries(normalized);
  if (entries.length === 0) return null;

  return (
    <div className="tf-blocking-cats" data-testid={testId}>
      {entries.map(([category, count]) => (
        <Badge key={category} variant="outline">
          {resolveCategoryLabel(category, t)} · {count}
        </Badge>
      ))}
    </div>
  );
}

export interface TeamCollabBlockingListProps {
  items?: readonly TeamCollabBlockingItem[];
  categoryCounts?: Readonly<Record<string, number>> | null;
  compact?: boolean;
}

/**
 * 展示结构化阻塞条目与分类分布徽标，供成员节点卡与 rework 交接分隔条复用。
 */
export function TeamCollabBlockingList({
  items = [],
  categoryCounts = null,
  compact = false,
}: TeamCollabBlockingListProps): ReactElement | null {
  const { t } = useI18n();
  const normalizedCounts = parseBlockingCategoryCounts(categoryCounts);
  const hasCounts = Object.keys(normalizedCounts).length > 0;
  if (items.length === 0 && !hasCounts) return null;

  return (
    <div
      className={compact ? "tf-blocking tf-blocking--compact" : "tf-blocking"}
    >
      <TeamCollabBlockingCategoryBadges counts={normalizedCounts} />
      {items.length > 0 ? (
        <ul className="tf-blocking-list">
          {items.map((item, idx) => (
            <li
              key={`${idx}:${item.category}:${item.location}`}
              className="tf-blocking-item"
            >
              <Badge variant={item.blocking ? "destructive" : "outline"}>
                {t(
                  item.blocking
                    ? "agentsFeature.workflowRun.blockingBadgeBlocking"
                    : "agentsFeature.workflowRun.blockingBadgeNote",
                )}
              </Badge>
              <Badge variant="secondary">
                {resolveCategoryLabel(item.category, t)}
              </Badge>
              <code className="tf-finding__evidence">{item.location}</code>
              <span className="tf-finding__title">{item.message}</span>
              {item.fixRequirement ? (
                <span className="tf-blocking-item__fix">
                  {t("agentsFeature.workflowRun.blockingFixRequirement", {
                    text: item.fixRequirement,
                  })}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
