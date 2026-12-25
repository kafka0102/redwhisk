import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useLayoutEffect, useMemo, useRef, useState, type JSX } from "react";

import { useI18n } from "../../shared/i18n/i18n";
import {
  computeCardLabelLayout,
  type CardLabelLayoutResult,
} from "./issue-card-label-layout";
import { observeCardLabelResize } from "./issue-card-label-resize-observer";
import type { IssueRecord } from "./issue-commands";
import { partitionIssueLabels } from "./issue-label-partition";

const LABEL_ROW_GAP_PX = 4;

type CardLabelItem =
  | { kind: "project"; key: string; name: string; color: string }
  | { kind: "remote"; key: string; name: string };

function sameLayout(
  left: CardLabelLayoutResult,
  right: CardLabelLayoutResult,
): boolean {
  return (
    left.visibleCount === right.visibleCount &&
    left.hiddenCount === right.hiddenCount &&
    left.truncateFirst === right.truncateFirst
  );
}

export function IssueCardLabelRow({
  issue,
  id,
}: {
  issue: IssueRecord;
  id: string;
}): JSX.Element | null {
  const { messages, t } = useI18n();
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const { projectLabels, remoteLabels } = partitionIssueLabels(issue);

  const items = useMemo<CardLabelItem[]>(() => {
    const projectItems: CardLabelItem[] = projectLabels.map((label) => ({
      kind: "project",
      key: `project:${label.id}`,
      name: label.name,
      color: label.color,
    }));
    const remoteItems: CardLabelItem[] = remoteLabels.map((label) => ({
      kind: "remote",
      key: `remote:${label}`,
      name: label,
    }));
    return projectItems.concat(remoteItems);
  }, [projectLabels, remoteLabels]);

  const itemCount = items.length;
  const overflowMeasureDigits =
    itemCount > 1
      ? Array.from(
          { length: String(itemCount - 1).length },
          (_, index) => index + 1,
        )
      : [];
  const labelSignature = items.map((item) => item.key).join("\0");
  const [layout, setLayout] = useState<CardLabelLayoutResult>(() => ({
    visibleCount: itemCount,
    hiddenCount: 0,
    truncateFirst: false,
  }));

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const measure = (availableWidth: number) => {
      if (availableWidth <= 0) {
        return;
      }
      const chipNodes = container.querySelectorAll<HTMLElement>(
        ".issue-card__label-measure-chip",
      );
      const chipWidths = Array.from(
        chipNodes,
        (node) => node.getBoundingClientRect().width,
      );
      const overflowNodes = container.querySelectorAll<HTMLElement>(
        ".issue-card__label-overflow--measure",
      );
      const overflowWidths = Array.from(
        overflowNodes,
        (node) => node.getBoundingClientRect().width,
      );
      const next = computeCardLabelLayout(
        availableWidth,
        chipWidths,
        (hiddenCount) => overflowWidths[String(hiddenCount).length - 1],
        LABEL_ROW_GAP_PX,
      );
      setLayout((prev) => (sameLayout(prev, next) ? prev : next));
    };

    const unobserve = observeCardLabelResize(container, measure);
    if (!unobserve) {
      return;
    }
    measure(container.clientWidth);
    return unobserve;
  }, [itemCount, labelSignature]);

  if (itemCount === 0) {
    return null;
  }

  const effectiveLayout =
    layout.visibleCount + layout.hiddenCount === itemCount
      ? layout
      : { visibleCount: itemCount, hiddenCount: 0, truncateFirst: false };
  const visibleItems = items.slice(0, effectiveLayout.visibleCount);
  const allLabelNames = items.map((item) => item.name).join(", ");

  return (
    <span
      className="issue-card__labels issue-card__labels--single-line"
      id={id}
      ref={containerRef}
    >
      <span className="sr-only">
        {`${messages.issues.labels}: ${allLabelNames}`}
      </span>
      <span aria-hidden="true" className="issue-card__labels-measure">
        {items.map((item) => (
          <span
            className={
              item.kind === "remote"
                ? "issue-card__label-measure-chip issue-card__label-measure-chip--remote"
                : "issue-card__label-measure-chip"
            }
            data-label-text={item.name}
            key={item.key}
          />
        ))}
        {overflowMeasureDigits.map((digits) => (
          <span
            className="issue-card__label-overflow--measure"
            data-digit-count={digits}
            data-label-text={`+${"9".repeat(digits)}`}
            key={digits}
          />
        ))}
      </span>
      {visibleItems.map((item, index) => {
        const isTruncated = index === 0 && effectiveLayout.truncateFirst;
        const className = [
          "issue-card__label-chip",
          item.kind === "remote" ? "issue-card__label-chip--remote" : "",
          isTruncated ? "issue-card__label-chip--truncate" : "",
        ]
          .filter(Boolean)
          .join(" ");
        return (
          <span
            aria-hidden="true"
            className={className}
            key={item.key}
            style={
              item.kind === "project"
                ? { backgroundColor: item.color }
                : undefined
            }
          >
            {item.name}
          </span>
        );
      })}
      {effectiveLayout.hiddenCount > 0 ? (
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger
              aria-label={t("issues.moreLabelsAria", {
                count: effectiveLayout.hiddenCount,
                labels: allLabelNames,
              })}
              className="issue-card__label-chip issue-card__label-overflow"
              type="button"
              onClick={(event) => event.stopPropagation()}
            >
              +{effectiveLayout.hiddenCount}
            </TooltipTrigger>
            <TooltipContent
              className="issue-card__label-tooltip"
              side="top"
              sideOffset={6}
            >
              <div className="issue-card__label-tooltip-list">
                {items.map((item) => (
                  <span
                    className={
                      item.kind === "remote"
                        ? "issue-card__label-chip issue-card__label-chip--remote"
                        : "issue-card__label-chip"
                    }
                    key={item.key}
                    style={
                      item.kind === "project"
                        ? { backgroundColor: item.color }
                        : undefined
                    }
                  >
                    {item.name}
                  </span>
                ))}
              </div>
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      ) : null}
    </span>
  );
}
