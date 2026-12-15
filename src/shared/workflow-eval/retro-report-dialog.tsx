import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { useMemo, type ReactElement } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { RetroScope } from "../commands/workflow-eval-commands";
import { useI18n } from "../i18n/i18n";
import {
  normalizeRetroDimensions,
  RETRO_DIMENSION_I18N_KEY,
} from "./retro-markdown";
import { useRetroReportDialog } from "./use-retro-report-dialog";

export interface RetroReportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scope: RetroScope;
  projectId?: number | null;
  workflowDefinitionId?: number | null;
  runId?: number | null;
  workflowName?: string | null;
  onOpenDeepDiveSession?: (sessionId: number) => void;
}

/**
 * 环境级 Retro 复盘弹窗：支持单 Run 与跨 Run 聚合口径，展示 7 维去重证据清单与深度复盘入口。
 */
export function RetroReportDialog({
  open,
  onOpenChange,
  scope,
  projectId = null,
  workflowDefinitionId = null,
  runId = null,
  workflowName = null,
  onOpenDeepDiveSession,
}: RetroReportDialogProps): ReactElement {
  const { t } = useI18n();
  const state = useRetroReportDialog({
    open,
    scope,
    projectId,
    workflowDefinitionId,
    runId,
    onOpenDeepDiveSession,
  });

  const buckets = useMemo(
    () =>
      state.report ? normalizeRetroDimensions(state.report.dimensions) : [],
    [state.report],
  );

  const title =
    scope === "single_run"
      ? t("agentsFeature.workflowRun.retroDialogSingleRunTitle", {
          runId: runId ?? 0,
        })
      : t("agentsFeature.workflowRun.retroDialogAggregateTitle");

  const showProjectSelect =
    scope === "workflow_aggregate" &&
    (state.projects.length > 1 || projectId == null);

  const selectedProject =
    state.projects.find((p) => p.id === state.effectiveProjectId) ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] max-w-2xl flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {scope === "workflow_aggregate" && workflowName
              ? `${t("agentsFeature.workflowRun.retroDialogAggregateSubtitle", {
                  name: workflowName,
                })} · ${t("agentsFeature.workflowRun.retroDialogDesc")}`
              : t("agentsFeature.workflowRun.retroDialogDesc")}
          </DialogDescription>
        </DialogHeader>

        {showProjectSelect ? (
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">
              {t("agentsFeature.workflowRun.retroProjectLabel")}
            </span>
            <Select
              value={
                state.effectiveProjectId != null
                  ? String(state.effectiveProjectId)
                  : ""
              }
              onValueChange={(val) => state.setSelectedProjectId(Number(val))}
            >
              <SelectTrigger
                aria-label={t("agentsFeature.workflowRun.retroProjectLabel")}
                className="h-8 w-56"
              >
                <SelectValue
                  placeholder={t(
                    "agentsFeature.workflowRun.retroProjectPlaceholder",
                  )}
                >
                  {selectedProject
                    ? selectedProject.name
                    : t("agentsFeature.workflowRun.retroProjectPlaceholder")}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {state.projects.map((p) => (
                  <SelectItem key={p.id} value={String(p.id)}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
          {state.errorMessage ? (
            <p className="text-xs text-destructive" role="alert">
              {state.errorMessage}
            </p>
          ) : null}

          {state.effectiveProjectId == null ? (
            <p className="text-xs text-muted-foreground">
              {t("agentsFeature.workflowRun.retroNoProjectHint")}
            </p>
          ) : state.isLoading ? (
            <p className="text-xs text-muted-foreground" role="status">
              {t("agentsFeature.workflowRun.retroLoading")}
            </p>
          ) : !state.report ? (
            <div className="flex flex-col items-start gap-3 rounded-[var(--radius-card)] border border-border bg-muted/30 p-4">
              <p className="text-xs text-muted-foreground">
                {t("agentsFeature.workflowRun.retroEmpty")}
              </p>
              <Button
                type="button"
                size="sm"
                disabled={state.isGenerating}
                onClick={() => void state.handleGenerate()}
              >
                <Sparkles className="mr-1.5 size-3.5" aria-hidden="true" />
                {state.isGenerating
                  ? t("agentsFeature.workflowRun.retroGeneratingButton")
                  : t("agentsFeature.workflowRun.retroGenerateButton")}
              </Button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border bg-muted/40 px-3 py-2 text-xs">
                <span>
                  {t("agentsFeature.workflowRun.retroSessionStats", {
                    analyzed: state.report.analyzedSessionCount,
                    skipped: state.report.skippedCleanSessionCount,
                  })}
                </span>
                <div className="flex items-center gap-2">
                  {(() => {
                    const deepDiveSessionId = state.report.deepDiveSessionId;
                    if (deepDiveSessionId == null) return null;
                    return onOpenDeepDiveSession ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="secondary"
                        onClick={() => onOpenDeepDiveSession(deepDiveSessionId)}
                      >
                        {t(
                          "agentsFeature.workflowRun.retroOpenDeepDiveSession",
                          {
                            sessionId: deepDiveSessionId,
                          },
                        )}
                      </Button>
                    ) : (
                      <Badge variant="secondary">
                        {t(
                          "agentsFeature.workflowRun.retroDeepDiveSessionLabel",
                          { sessionId: deepDiveSessionId },
                        )}
                      </Badge>
                    );
                  })()}
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={state.isGenerating}
                    onClick={() => void state.handleGenerate()}
                  >
                    <RefreshCw className="mr-1 size-3" aria-hidden="true" />
                    {state.isGenerating
                      ? t("agentsFeature.workflowRun.retroGeneratingButton")
                      : t("agentsFeature.workflowRun.retroRegenerateButton")}
                  </Button>
                </div>
              </div>

              <div className="flex flex-col gap-2">
                {buckets.map((bucket) => {
                  const isExpanded = state.expandedDims[bucket.dimension];
                  const label = t(RETRO_DIMENSION_I18N_KEY[bucket.dimension]);

                  return (
                    <div
                      key={bucket.dimension}
                      className="rounded-[var(--radius-control)] border border-border bg-card"
                    >
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        aria-label={label}
                        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium hover:bg-muted/40"
                        onClick={() => state.toggleDimension(bucket.dimension)}
                      >
                        <span className="flex items-center gap-1.5">
                          {isExpanded ? (
                            <ChevronDown
                              className="size-3.5"
                              aria-hidden="true"
                            />
                          ) : (
                            <ChevronRight
                              className="size-3.5"
                              aria-hidden="true"
                            />
                          )}
                          <span>{label}</span>
                        </span>
                        <Badge variant="outline">{bucket.evidenceCount}</Badge>
                      </button>

                      {isExpanded ? (
                        <div className="border-t border-border px-3 py-2">
                          {bucket.items.length === 0 ? (
                            <p className="text-xs text-muted-foreground">
                              {t("agentsFeature.workflowRun.retroDimEmpty")}
                            </p>
                          ) : (
                            <ul className="flex flex-col gap-2.5">
                              {bucket.items.map((item) => (
                                <li
                                  key={item.patternKey}
                                  className="flex flex-col gap-1 text-xs"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-1">
                                    <strong>{item.title}</strong>
                                    <span className="text-muted-foreground">
                                      {t(
                                        "agentsFeature.workflowRun.retroEvidenceHits",
                                        {
                                          count: item.hitSessionCount,
                                          target: item.targetHint,
                                        },
                                      )}
                                    </span>
                                  </div>
                                  {item.summary ? (
                                    <p className="text-muted-foreground">
                                      {item.summary}
                                    </p>
                                  ) : null}
                                  {item.sampleExcerpts.length > 0 ? (
                                    <div className="flex flex-col gap-1">
                                      {item.sampleExcerpts.map(
                                        (excerpt, idx) => (
                                          <code
                                            key={`${item.patternKey}-ex-${idx}`}
                                            className="block rounded-[var(--radius-control)] bg-muted px-2 py-1 font-mono text-[11px]"
                                          >
                                            {excerpt}
                                          </code>
                                        ),
                                      )}
                                    </div>
                                  ) : null}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <DialogFooter className="flex flex-wrap items-center justify-between gap-2 pt-2">
          <div className="flex flex-wrap items-center gap-2">
            {state.report ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void state.handleCopyMarkdown()}
                >
                  {state.copied ? (
                    <Check className="mr-1.5 size-3.5" aria-hidden="true" />
                  ) : (
                    <Copy className="mr-1.5 size-3.5" aria-hidden="true" />
                  )}
                  {state.copied
                    ? t("agentsFeature.workflowRun.retroCopiedMarkdownButton")
                    : t("agentsFeature.workflowRun.retroCopyMarkdownButton")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={state.isLaunching}
                  onClick={() => void state.handleLaunchDeepDive()}
                >
                  <Sparkles className="mr-1.5 size-3.5" aria-hidden="true" />
                  {state.isLaunching
                    ? t(
                        "agentsFeature.workflowRun.retroLaunchingDeepDiveButton",
                      )
                    : t("agentsFeature.workflowRun.retroLaunchDeepDiveButton")}
                </Button>
              </>
            ) : null}
          </div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => onOpenChange(false)}
          >
            {t("agentsFeature.workflowRun.retroCloseButton")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
