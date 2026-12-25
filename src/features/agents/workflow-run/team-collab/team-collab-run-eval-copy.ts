import type {
  RunEvalAnchorOption,
  RunEvalRecommendation,
  RunEvalRecommendationKind,
  RunEvalRecommendationPreview,
} from "../../../../shared/commands/workflow-eval-commands";

type TranslateFn = (
  key: string,
  params?: Record<string, string | number>,
) => string;

export const RECOMMENDATION_KIND_KEY: Record<
  RunEvalRecommendationKind,
  string
> = {
  increase_max_reworks: "agentsFeature.workflowRun.runEvalRecKindMaxReworks",
  enable_require_confirm_after:
    "agentsFeature.workflowRun.runEvalRecKindConfirmAfter",
  append_node_instruction:
    "agentsFeature.workflowRun.runEvalRecKindAppendInstruction",
  adjust_team_max_dispatch_rounds:
    "agentsFeature.workflowRun.runEvalRecKindMaxDispatchRounds",
};

const FIELD_LABEL_KEY_BY_FIELD: Record<string, string> = {
  max_reworks: "agentsFeature.workflowRun.runEvalFieldMaxReworks",
  require_confirm_after:
    "agentsFeature.workflowRun.runEvalFieldRequireConfirmAfter",
  instruction: "agentsFeature.workflowRun.runEvalFieldInstruction",
  max_dispatch_rounds:
    "agentsFeature.workflowRun.runEvalFieldMaxDispatchRounds",
};

const FIELD_KEY_BY_KIND: Record<RunEvalRecommendationKind, string> = {
  increase_max_reworks: "max_reworks",
  enable_require_confirm_after: "require_confirm_after",
  append_node_instruction: "instruction",
  adjust_team_max_dispatch_rounds: "max_dispatch_rounds",
};

function getPayloadRecord(payload: unknown): Record<string, unknown> {
  return payload && typeof payload === "object"
    ? (payload as Record<string, unknown>)
    : {};
}

function getNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function getFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function getRecNodeName(rec: RunEvalRecommendation): string | null {
  return getNonEmptyString(getPayloadRecord(rec.payload).nodeName);
}

export function getFieldLabelByKey(
  fieldKey: string,
  fallback: string,
  t: TranslateFn,
): string {
  const key = FIELD_LABEL_KEY_BY_FIELD[fieldKey];
  return key ? t(key) : fallback;
}

export function getRecFieldLabel(
  rec: RunEvalRecommendation,
  t: TranslateFn,
): string {
  const payload = getPayloadRecord(rec.payload);
  const fieldKey =
    getNonEmptyString(payload.fieldKey) ?? FIELD_KEY_BY_KIND[rec.kind];
  const fallback = getNonEmptyString(payload.fieldLabel) ?? fieldKey;
  return getFieldLabelByKey(fieldKey, fallback, t);
}

export function getRecTitle(
  rec: RunEvalRecommendation,
  t: TranslateFn,
): string {
  const payload = getPayloadRecord(rec.payload);
  const targetName = getRecNodeName(rec) ?? rec.targetNodeId;
  if (rec.kind === "adjust_team_max_dispatch_rounds") {
    const nextRounds = getFiniteNumber(payload.maxDispatchRounds);
    return nextRounds !== null
      ? t("agentsFeature.workflowRun.runEvalRecTitleMaxDispatchRounds", {
          value: nextRounds,
        })
      : rec.title;
  }
  if (!targetName) return rec.title;
  if (rec.kind === "increase_max_reworks") {
    return t("agentsFeature.workflowRun.runEvalRecTitleMaxReworks", {
      name: targetName,
      value: getFiniteNumber(payload.maxReworks) ?? 2,
    });
  }
  if (rec.kind === "enable_require_confirm_after") {
    return t("agentsFeature.workflowRun.runEvalRecTitleConfirmAfter", {
      name: targetName,
    });
  }
  return t("agentsFeature.workflowRun.runEvalRecTitleAppendInstruction", {
    name: targetName,
  });
}

export function getRecDescription(
  rec: RunEvalRecommendation,
  t: TranslateFn,
): string {
  const payload = getPayloadRecord(rec.payload);
  if (rec.kind === "increase_max_reworks") {
    const current = getFiniteNumber(payload.currentMaxReworks);
    return current !== null
      ? t("agentsFeature.workflowRun.runEvalRecDescMaxReworks", {
          current,
          next: getFiniteNumber(payload.maxReworks) ?? 2,
        })
      : rec.description;
  }
  if (rec.kind === "enable_require_confirm_after") {
    return getRecNodeName(rec)
      ? t("agentsFeature.workflowRun.runEvalRecDescConfirmAfter")
      : rec.description;
  }
  if (rec.kind === "append_node_instruction") {
    return getRecNodeName(rec)
      ? t("agentsFeature.workflowRun.runEvalRecDescAppendInstruction")
      : rec.description;
  }
  const currentRounds = getFiniteNumber(payload.currentRounds);
  return currentRounds !== null
    ? t("agentsFeature.workflowRun.runEvalRecDescMaxDispatchRounds", {
        current: currentRounds,
        next: getFiniteNumber(payload.maxDispatchRounds) ?? currentRounds,
      })
    : rec.description;
}

export function getRecTriggerReason(
  rec: RunEvalRecommendation,
  t: TranslateFn,
): string {
  const payload = getPayloadRecord(rec.payload);
  const waitingReason = getNonEmptyString(payload.waitingReason);
  const reworkCount = getFiniteNumber(payload.reworkCount);
  const failedCalls = getFiniteNumber(payload.failedCalls);
  const hasFailure = payload.hasFailure === true;

  if (rec.kind === "increase_max_reworks") {
    const current = getFiniteNumber(payload.currentMaxReworks);
    if (waitingReason === "rework_limit_exceeded" && current !== null) {
      return t("agentsFeature.workflowRun.runEvalTriggerReworkLimit", {
        current,
      });
    }
    if (current !== null) {
      return t("agentsFeature.workflowRun.runEvalTriggerRework", {
        count: Math.max(1, reworkCount ?? 1),
        current,
      });
    }
  } else if (rec.kind === "adjust_team_max_dispatch_rounds") {
    const rounds = getFiniteNumber(payload.currentRounds);
    if (rounds !== null) {
      return t("agentsFeature.workflowRun.runEvalTriggerCircuitBreaker", {
        rounds,
      });
    }
  } else {
    const signals: string[] = [];
    if (failedCalls !== null && failedCalls > 0) {
      signals.push(
        t("agentsFeature.workflowRun.runEvalSignalFailedCalls", {
          count: failedCalls,
        }),
      );
    }
    if (hasFailure) {
      signals.push(t("agentsFeature.workflowRun.runEvalSignalNodeFailed"));
    }
    if (waitingReason === "rework_limit_exceeded") {
      signals.push(t("agentsFeature.workflowRun.runEvalSignalReworkLimit"));
    } else if (reworkCount !== null && reworkCount > 0) {
      signals.push(
        t("agentsFeature.workflowRun.runEvalSignalReworkCount", {
          count: reworkCount,
        }),
      );
    }
    if (signals.length > 0) {
      return signals.join(
        t("agentsFeature.workflowRun.runEvalSignalSeparator"),
      );
    }
  }

  return (
    getNonEmptyString(payload.triggerReason) ??
    t("agentsFeature.workflowRun.runEvalTriggerDefault")
  );
}

export function getRecPositionHint(
  rec: RunEvalRecommendation,
  t: TranslateFn,
): string {
  if (rec.kind === "append_node_instruction") {
    return t("agentsFeature.workflowRun.runEvalRecPosAppendHint");
  }
  if (rec.kind === "adjust_team_max_dispatch_rounds") {
    return t("agentsFeature.workflowRun.runEvalRecPosTeamFieldHint");
  }
  return t("agentsFeature.workflowRun.runEvalRecPosNodeFieldHint");
}

export interface RecChangePreview {
  kind: "add" | "update";
  oldValue?: string;
  newValue?: string;
  text?: string;
}

export function getRecChangePreview(
  rec: RunEvalRecommendation,
): RecChangePreview {
  const payload = getPayloadRecord(rec.payload);
  if (rec.kind === "append_node_instruction") {
    return {
      kind: "add",
      text:
        getNonEmptyString(payload.instructionSuffix) ??
        getNonEmptyString(payload.appendText) ??
        "",
    };
  }
  if (rec.kind === "increase_max_reworks") {
    return {
      kind: "update",
      oldValue: String(getFiniteNumber(payload.currentMaxReworks) ?? "—"),
      newValue: String(getFiniteNumber(payload.maxReworks) ?? 2),
    };
  }
  if (rec.kind === "enable_require_confirm_after") {
    return { kind: "update", oldValue: "false", newValue: "true" };
  }
  return {
    kind: "update",
    oldValue: String(getFiniteNumber(payload.currentRounds) ?? "—"),
    newValue: String(getFiniteNumber(payload.maxDispatchRounds) ?? "—"),
  };
}

export function getAnchorLabel(
  anchor: RunEvalAnchorOption,
  t: TranslateFn,
): string {
  if (anchor.anchorKind === "doc_tail") {
    return t("agentsFeature.workflowRun.runEvalAnchorTailLabel");
  }
  if (anchor.sectionHeader) {
    return t("agentsFeature.workflowRun.runEvalAnchorSectionLabel", {
      header: anchor.sectionHeader,
    });
  }
  return anchor.label;
}

export function getAnchorDesc(
  anchor: RunEvalAnchorOption,
  t: TranslateFn,
): string {
  if (anchor.anchorKind === "doc_tail") {
    return t("agentsFeature.workflowRun.runEvalAnchorTailDesc");
  }
  if (anchor.sectionHeader) {
    return t("agentsFeature.workflowRun.runEvalAnchorSectionDesc", {
      header: anchor.sectionHeader,
    });
  }
  return anchor.desc;
}

export function getPositionReason(
  preview: RunEvalRecommendationPreview,
  anchor: RunEvalAnchorOption | null,
  t: TranslateFn,
): string {
  const line = anchor?.insertLine ?? 1;
  if (preview.positionKey === "doc_tail") {
    return t("agentsFeature.workflowRun.runEvalPosTail", { line });
  }
  if (preview.positionKey === "anchor_recommended" && anchor?.sectionHeader) {
    return t("agentsFeature.workflowRun.runEvalPosRecommended", {
      header: anchor.sectionHeader,
      line,
    });
  }
  if (preview.positionKey === "anchor_selected" && anchor?.sectionHeader) {
    return t("agentsFeature.workflowRun.runEvalPosSelected", {
      header: anchor.sectionHeader,
      line,
    });
  }
  if (preview.positionKey === "field_update") {
    return t("agentsFeature.workflowRun.runEvalPosFieldUpdate", {
      field: getFieldLabelByKey(preview.fieldKey, preview.fieldLabel, t),
    });
  }
  return preview.positionReason;
}

export function getImpactNote(
  preview: RunEvalRecommendationPreview,
  t: TranslateFn,
): string {
  if (preview.impactKey === "team_template") {
    return t("agentsFeature.workflowRun.runEvalImpactTeamTemplate");
  }
  if (preview.impactKey === "workflow_template") {
    return t("agentsFeature.workflowRun.runEvalImpactWorkflowTemplate");
  }
  return preview.impactNote;
}

export function formatParamValue(
  fieldKey: string,
  value: string,
  t: TranslateFn,
): string {
  if (fieldKey === "require_confirm_after") {
    return value === "true"
      ? t("agentsFeature.workflowRun.runEvalDiffBoolTrue")
      : t("agentsFeature.workflowRun.runEvalDiffBoolFalse");
  }
  return value;
}
