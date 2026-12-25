import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { getCommandErrorMessage } from "../../../../shared/commands/command-error";
import {
  previewRunEvalRecommendation,
  type PreviewRunEvalRecommendationInput,
  type RunEvalRecommendation,
  type RunEvalRecommendationPreview,
} from "../../../../shared/commands/workflow-eval-commands";
import { useI18n } from "../../../../shared/i18n/i18n";
import {
  getFieldLabelByKey,
  getImpactNote,
  getRecTitle,
} from "./team-collab-run-eval-copy";
import { computeInstructionDiff } from "./team-collab-run-eval-diff";
import {
  TeamCollabRunEvalDiffMeta,
  TeamCollabRunEvalInstructionDiff,
  TeamCollabRunEvalParamDiff,
} from "./team-collab-run-eval-diff-view";

export interface ConfirmApplyRecommendationParams {
  recommendationId: string;
  anchorId?: string | null;
  instructionText?: string | null;
}

export interface TeamCollabRunEvalDiffDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  evalId: number;
  recommendation: RunEvalRecommendation | null;
  isApplying?: boolean;
  applyError?: string | null;
  onPreview?: (
    input: PreviewRunEvalRecommendationInput,
  ) => Promise<RunEvalRecommendationPreview>;
  onConfirmApply: (
    params: ConfirmApplyRecommendationParams,
  ) => Promise<boolean>;
}

interface DiffDialogState {
  key: string | null;
  preview: RunEvalRecommendationPreview | null;
  error: string | null;
  selectedAnchorId: string | null;
  editedSnippet: string;
  diffMode: "unified" | "split";
  isAnchorLoading: boolean;
}

const INITIAL_STATE: DiffDialogState = {
  key: null,
  preview: null,
  error: null,
  selectedAnchorId: null,
  editedSnippet: "",
  diffMode: "unified",
  isAnchorLoading: false,
};

/**
 * RunEval 模板变更 Diff 确认弹窗：请求只读预览并防异步竞态，指令类支持锚点切换与实时微调。
 */
export function TeamCollabRunEvalDiffDialog({
  open,
  onOpenChange,
  evalId,
  recommendation,
  isApplying = false,
  applyError = null,
  onPreview,
  onConfirmApply,
}: TeamCollabRunEvalDiffDialogProps): ReactElement {
  const { t } = useI18n();
  const [state, setState] = useState<DiffDialogState>(INITIAL_STATE);
  const [reloadNonce, setReloadNonce] = useState(0);

  const epochRef = useRef(0);
  const fetchPreview = onPreview ?? previewRunEvalRecommendation;
  const recommendationId = recommendation?.id ?? null;
  const isOpenWithRec = open && recommendationId !== null;
  const [prevActive, setPrevActive] = useState(isOpenWithRec);
  if (isOpenWithRec !== prevActive) {
    setPrevActive(isOpenWithRec);
    if (!isOpenWithRec) {
      setState(INITIAL_STATE);
    }
  }
  const reqKey =
    isOpenWithRec && recommendationId
      ? `${evalId}:${recommendationId}:${reloadNonce}`
      : null;

  useEffect(() => {
    epochRef.current += 1;
    if (!reqKey || !recommendationId) {
      return;
    }

    const reqEpoch = epochRef.current;
    void fetchPreview({ evalId, recommendationId })
      .then((res) => {
        if (epochRef.current !== reqEpoch) return;
        setState({
          key: reqKey,
          preview: res,
          error: null,
          selectedAnchorId: res.selectedAnchorId,
          editedSnippet: res.defaultSnippet ?? "",
          diffMode: "unified",
          isAnchorLoading: false,
        });
      })
      .catch((error: unknown) => {
        if (epochRef.current !== reqEpoch) return;
        setState({
          key: reqKey,
          preview: null,
          error: getCommandErrorMessage(error, t),
          selectedAnchorId: null,
          editedSnippet: "",
          diffMode: "unified",
          isAnchorLoading: false,
        });
      });

    return () => {
      epochRef.current += 1;
    };
  }, [evalId, fetchPreview, recommendationId, reqKey, t]);

  const isActive = reqKey !== null && state.key === reqKey;
  const preview = isActive ? state.preview : null;
  const previewError = isActive ? state.error : null;
  const selectedAnchorId = isActive ? state.selectedAnchorId : null;
  const editedSnippet = isActive ? state.editedSnippet : "";
  const diffMode = isActive ? state.diffMode : "unified";
  const isLoading =
    reqKey !== null &&
    (!isActive ||
      state.isAnchorLoading ||
      (state.preview === null && state.error === null));

  const handleAnchorChange = useCallback(
    (recId: string, nextAnchorId: string, rollbackAnchorId: string | null) => {
      epochRef.current += 1;
      const reqEpoch = epochRef.current;
      setState((prev) => ({
        ...prev,
        selectedAnchorId: nextAnchorId,
        error: null,
        isAnchorLoading: true,
      }));

      void fetchPreview({
        evalId,
        recommendationId: recId,
        anchorId: nextAnchorId,
        instructionText: editedSnippet,
      })
        .then((res) => {
          if (epochRef.current !== reqEpoch) return;
          setState((prev) => ({
            ...prev,
            preview: res,
            error: null,
            isAnchorLoading: false,
          }));
        })
        .catch((error: unknown) => {
          if (epochRef.current !== reqEpoch) return;
          setState((prev) => ({
            ...prev,
            selectedAnchorId: rollbackAnchorId,
            error: getCommandErrorMessage(error, t),
            isAnchorLoading: false,
          }));
        });
    },
    [editedSnippet, evalId, fetchPreview, t],
  );

  const handleDiffModeChange = useCallback((mode: "unified" | "split") => {
    setState((prev) => ({ ...prev, diffMode: mode }));
  }, []);

  const handleEditedSnippetChange = useCallback((value: string) => {
    setState((prev) => ({ ...prev, editedSnippet: value }));
  }, []);

  const isInstruction = recommendation?.kind === "append_node_instruction";
  const isApplied = recommendation?.applied === true;
  const trimmedSnippet = editedSnippet.trim();
  const isSnippetEmpty = isInstruction && !isApplied && trimmedSnippet === "";

  const selectedAnchor = useMemo(() => {
    if (!preview || preview.anchorOptions.length === 0) return null;
    return (
      preview.anchorOptions.find((opt) => opt.id === selectedAnchorId) ??
      preview.anchorOptions[0]
    );
  }, [preview, selectedAnchorId]);

  const defaultTrimmed = (preview?.defaultSnippet ?? "").trim();
  const showAlreadySatisfiedNote =
    !isApplied &&
    preview?.alreadySatisfied === true &&
    trimmedSnippet === defaultTrimmed;

  const diffResult = useMemo(() => {
    if (!preview || !isInstruction) return null;
    return computeInstructionDiff({
      baseText: preview.beforeValue,
      snippet: isApplied ? defaultTrimmed : editedSnippet,
      insertLine: selectedAnchor?.insertLine ?? null,
      alreadySatisfied: showAlreadySatisfiedNote,
    });
  }, [
    defaultTrimmed,
    editedSnippet,
    isApplied,
    isInstruction,
    preview,
    selectedAnchor,
    showAlreadySatisfiedNote,
  ]);

  const handleConfirm = useCallback(
    async (rec: RunEvalRecommendation) => {
      const ok = await onConfirmApply(
        rec.kind === "append_node_instruction"
          ? {
              recommendationId: rec.id,
              anchorId: selectedAnchor?.id,
              instructionText: editedSnippet.trim(),
            }
          : { recommendationId: rec.id },
      );
      if (ok) onOpenChange(false);
    },
    [editedSnippet, onConfirmApply, onOpenChange, selectedAnchor],
  );

  const fieldLabel = preview
    ? getFieldLabelByKey(preview.fieldKey, preview.fieldLabel, t)
    : "";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="tf-eval-diff-dialog sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {t(
              isApplied
                ? "agentsFeature.workflowRun.runEvalDiffDialogTitleApplied"
                : "agentsFeature.workflowRun.runEvalDiffDialogTitle",
            )}
          </DialogTitle>
          {recommendation ? (
            <DialogDescription>
              {getRecTitle(recommendation, t)}
            </DialogDescription>
          ) : null}
        </DialogHeader>

        {isLoading && !preview ? (
          <p className="tf-feed-notice" role="status">
            {t("agentsFeature.workflowRun.runEvalDiffLoading")}
          </p>
        ) : null}

        {previewError ? (
          <div className="tf-eval-diff-error" role="alert">
            <span>{previewError}</span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => setReloadNonce((n) => n + 1)}
            >
              {t("agentsFeature.workflowRun.runEvalDiffRetry")}
            </Button>
          </div>
        ) : null}

        {preview && recommendation ? (
          <div className="tf-eval-diff-body">
            <TeamCollabRunEvalDiffMeta
              fieldLabel={fieldLabel}
              preview={preview}
              recommendation={recommendation}
              selectedAnchor={selectedAnchor}
            />

            {isInstruction && diffResult ? (
              <TeamCollabRunEvalInstructionDiff
                diffMode={diffMode}
                diffResult={diffResult}
                editedSnippet={editedSnippet}
                fieldLabel={fieldLabel}
                isApplied={isApplied}
                isLoading={isLoading}
                isSnippetEmpty={isSnippetEmpty}
                preview={preview}
                selectedAnchor={selectedAnchor}
                showAlreadySatisfiedNote={showAlreadySatisfiedNote}
                onAnchorChange={(nextAnchorId) => {
                  if (nextAnchorId) {
                    handleAnchorChange(
                      recommendation.id,
                      nextAnchorId,
                      preview.selectedAnchorId,
                    );
                  }
                }}
                onDiffModeChange={handleDiffModeChange}
                onEditedSnippetChange={handleEditedSnippetChange}
              />
            ) : (
              <TeamCollabRunEvalParamDiff preview={preview} />
            )}

            <p className="tf-eval-diff-impact">{getImpactNote(preview, t)}</p>
          </div>
        ) : null}

        {applyError ? (
          <p className="tf-directive-card__alert" role="alert">
            {applyError}
          </p>
        ) : null}

        <DialogFooter>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            {t(
              isApplied
                ? "agentsFeature.workflowRun.runEvalDiffCloseButton"
                : "agentsFeature.workflowRun.runEvalDiffCancelButton",
            )}
          </Button>
          {!isApplied ? (
            <Button
              type="button"
              size="sm"
              variant="default"
              disabled={!preview || isLoading || isApplying || isSnippetEmpty}
              onClick={() => {
                if (recommendation && preview) {
                  void handleConfirm(recommendation);
                }
              }}
            >
              {isApplying
                ? t("agentsFeature.workflowRun.runEvalApplyingButton")
                : t("agentsFeature.workflowRun.runEvalDiffConfirmButton")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
