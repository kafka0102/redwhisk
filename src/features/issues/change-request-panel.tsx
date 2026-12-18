import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type JSX,
  type ReactNode,
} from "react";

import type { ChangeRequestListRow } from "./change-request-commands";
import type { ChangeRequestDetailListRow } from "./change-request-detail";
import { ChangeRequestList } from "./change-request-list";
import {
  useChangeRequestData,
  type ChangeRequestData,
} from "./use-change-request-data";
import { useI18n } from "../../shared/i18n/i18n";
import { CenteredLoading } from "@/components/ui/centered-loading";
import type { ForgeProvider } from "../settings/issue-source-commands";

const ChangeRequestDetailPage = lazy(async () => {
  const module = await import("./change-request-detail");
  return { default: module.ChangeRequestDetailPage };
});

export function ChangeRequestPanel({
  projectId,
  sourceMode,
  provider = null,
  renderRowProject,
  onOpenProjectSettings,
  onDetailOpenChange,
  openDetail,
  resetDetailSignal = 0,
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
  resetDetailSignal?: number;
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
  const [seenResetSignal, setSeenResetSignal] = useState(resetDetailSignal);
  const [pendingResetConsumedCount, setPendingResetConsumedCount] = useState(0);
  const handledResetConsumedCountRef = useRef(0);
  const [now] = useState(Date.now);

  if (resetDetailSignal !== seenResetSignal) {
    const previousSignal = seenResetSignal;
    setSeenResetSignal(resetDetailSignal);
    if (resetDetailSignal > previousSignal && resetDetailSignal > 0) {
      setSelected(null);
      setPendingResetConsumedCount((count) => count + 1);
    }
  }

  useEffect(() => {
    if (pendingResetConsumedCount > handledResetConsumedCountRef.current) {
      handledResetConsumedCountRef.current = pendingResetConsumedCount;
      onOpenDetailConsumed?.();
    }
  }, [onOpenDetailConsumed, pendingResetConsumedCount]);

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
      <Suspense
        fallback={
          <CenteredLoading
            className="activity-surface__loading"
            label={t("settings.loading")}
          />
        }
      >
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
      </Suspense>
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
