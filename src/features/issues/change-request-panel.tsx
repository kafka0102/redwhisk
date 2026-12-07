import { useEffect, useState, type JSX, type ReactNode } from "react";

import type { ChangeRequestListRow } from "./change-request-commands";
import {
  ChangeRequestDetailPage,
  type ChangeRequestDetailListRow,
} from "./change-request-detail";
import { ChangeRequestList } from "./change-request-list";
import {
  useChangeRequestData,
  type ChangeRequestData,
} from "./use-change-request-data";
import { useI18n } from "../../shared/i18n/i18n";
import type { ForgeProvider } from "../settings/issue-source-commands";

export function ChangeRequestPanel({
  projectId,
  sourceMode,
  provider = null,
  renderRowProject,
  onOpenProjectSettings,
  onDetailOpenChange,
  openDetail,
  onOpenDetailConsumed,
  onOpenLinkedIssue,
  data: suppliedData,
  dragRegion = false,
}: {
  projectId: number | null;
  sourceMode: "local" | "remote" | "mixed" | null;
  provider?: ForgeProvider | null;
  renderRowProject?: (row: ChangeRequestListRow) => ReactNode;
  onOpenProjectSettings?: () => void;
  onDetailOpenChange?: (open: boolean) => void;
  openDetail?: {
    projectId?: number;
    provider: string;
    number: number;
  } | null;
  onOpenDetailConsumed?: () => void;
  onOpenLinkedIssue?: (issueId: number, projectId: number) => void;
  data?: ChangeRequestData;
  dragRegion?: boolean;
}): JSX.Element | null {
  const { t } = useI18n();
  const internalData = useChangeRequestData({
    enabled: suppliedData == null,
    projectId,
    sourceMode,
  });
  const data = suppliedData ?? internalData;
  const [selected, setSelected] = useState<{
    projectId?: number;
    provider: string;
    number: number;
    listRow: ChangeRequestDetailListRow;
  } | null>(null);
  const [now] = useState(Date.now);

  const activeDetail = openDetail ?? selected ?? null;
  const activeDetailProjectId =
    selected && !openDetail
      ? (projectId ?? selected.projectId ?? null)
      : (openDetail?.projectId ?? projectId);
  const isDetailRenderable =
    activeDetail != null && activeDetailProjectId != null;

  useEffect(() => {
    onDetailOpenChange?.(isDetailRenderable);
  }, [isDetailRenderable, onDetailOpenChange]);

  if (activeDetail != null && activeDetailProjectId != null) {
    return (
      <ChangeRequestDetailPage
        key={`${activeDetailProjectId}:${activeDetail.provider}:${activeDetail.number}`}
        number={activeDetail.number}
        projectId={activeDetailProjectId}
        provider={activeDetail.provider}
        listRow={selected && !openDetail ? selected.listRow : undefined}
        dragRegion={dragRegion}
        onBack={() => {
          setSelected(null);
          onOpenDetailConsumed?.();
        }}
        onOpenIssue={(issueId) => {
          setSelected(null);
          onOpenDetailConsumed?.();
          onOpenLinkedIssue?.(issueId, activeDetailProjectId);
        }}
      />
    );
  }

  return (
    <ChangeRequestList
      filter={data.filter}
      now={now}
      response={data.response}
      sourceMode={sourceMode}
      provider={provider}
      renderRowProject={renderRowProject}
      syncSlot={
        suppliedData != null || data.syncError == null ? null : (
          <p role="status">{t("issues.syncCacheFailed")}</p>
        )
      }
      onFilterChange={data.selectFilter}
      onOpenDetail={(row) =>
        setSelected({
          projectId: row.projectId,
          provider: row.provider,
          number: row.number,
          listRow: {
            number: row.number,
            title: row.title,
            url: row.url,
            provider: row.provider,
            state: row.state,
          },
        })
      }
      onOpenProjectSettings={onOpenProjectSettings}
    />
  );
}
