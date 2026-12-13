import { useCallback, useEffect, useRef, useState } from "react";

import {
  getSavedAgentSkillDeleteImpact,
  readSavedAgentSkillContent,
  type SavedAgentSkillContentResponse,
  type SavedAgentSkillDeleteImpact,
} from "../../../shared/agent-skills/managed-skill-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";

export interface SkillDetailContentState {
  skillId: number;
  status: "loading" | "ready" | "error";
  data: SavedAgentSkillContentResponse | null;
  errorMessage: string | null;
  revision: number;
}

export interface SkillDetailRefsState {
  skillId: number;
  status: "loading" | "ready" | "error";
  impact: SavedAgentSkillDeleteImpact | null;
}

interface EpochContentState extends SkillDetailContentState {
  epoch: number;
}

interface EpochRefsState extends SkillDetailRefsState {
  epoch: number;
}

export type SkillDetailContentBuilder = (
  prev: SkillDetailContentState | null,
) => Pick<SkillDetailContentState, "status" | "data" | "errorMessage">;

export function useStudioSkillDetail(activeSkillId: number | null) {
  const { t } = useI18n();
  const [detailContent, setDetailContent] = useState<EpochContentState | null>(
    null,
  );
  const [detailRefs, setDetailRefs] = useState<EpochRefsState | null>(null);
  // 选中代际：每次选中技能变化（含 A -> B -> A）都递增，仅同代际的结果才算命中。
  const [selection, setSelection] = useState<{
    skillId: number | null;
    epoch: number;
  }>({ skillId: activeSkillId, epoch: 0 });
  const selectionEpoch =
    selection.skillId === activeSkillId ? selection.epoch : selection.epoch + 1;
  if (selection.skillId !== activeSkillId) {
    setSelection({ skillId: activeSkillId, epoch: selectionEpoch });
  }

  const contentSeqRef = useRef(0);
  const refsSeqRef = useRef(0);
  const activeSkillIdRef = useRef<number | null>(null);
  const selectionEpochRef = useRef(0);

  useEffect(() => {
    activeSkillIdRef.current = activeSkillId;
    selectionEpochRef.current = selectionEpoch;
    if (activeSkillId === null) {
      return;
    }

    let cancelled = false;
    const contentSeq = ++contentSeqRef.current;
    const refsSeq = ++refsSeqRef.current;
    const targetId = activeSkillId;
    const epoch = selectionEpoch;

    const isStale = (seq: number, seqRef: { current: number }) =>
      cancelled ||
      seq !== seqRef.current ||
      activeSkillIdRef.current !== targetId;

    void readSavedAgentSkillContent({ id: targetId })
      .then((response) => {
        if (isStale(contentSeq, contentSeqRef)) return;
        setDetailContent((prev) => ({
          skillId: targetId,
          epoch,
          status: "ready",
          data: response,
          errorMessage: null,
          revision: nextRevision(prev, targetId, epoch),
        }));
      })
      .catch((error: unknown) => {
        if (isStale(contentSeq, contentSeqRef)) return;
        setDetailContent((prev) => ({
          skillId: targetId,
          epoch,
          status: "error",
          data: null,
          errorMessage: getCommandErrorMessage(error, t),
          revision: nextRevision(prev, targetId, epoch),
        }));
      });

    void getSavedAgentSkillDeleteImpact({ id: targetId })
      .then((impact) => {
        if (isStale(refsSeq, refsSeqRef)) return;
        setDetailRefs({ skillId: targetId, epoch, status: "ready", impact });
      })
      .catch(() => {
        if (isStale(refsSeq, refsSeqRef)) return;
        setDetailRefs({
          skillId: targetId,
          epoch,
          status: "error",
          impact: null,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [activeSkillId, selectionEpoch, t]);

  /** 写入当前选中技能的内容状态，并使仍在途的旧读取失效；非当前选中技能直接忽略。 */
  const commitContent = useCallback(
    (skillId: number, build: SkillDetailContentBuilder) => {
      if (activeSkillIdRef.current !== skillId) return;
      const epoch = selectionEpochRef.current;
      contentSeqRef.current += 1;
      setDetailContent((prev) => {
        const matched = isSameSelection(prev, skillId, epoch) ? prev : null;
        return {
          skillId,
          epoch,
          ...build(matched),
          revision: nextRevision(prev, skillId, epoch),
        };
      });
    },
    [],
  );

  /** 重新拉取当前选中技能的 SKILL.md；失败保留原内容展示，竞态由 contentSeq 与选中代际保护。 */
  const refreshContent = useCallback(async (skillId: number) => {
    if (activeSkillIdRef.current !== skillId) return;
    const epoch = selectionEpochRef.current;
    const seq = ++contentSeqRef.current;
    try {
      const response = await readSavedAgentSkillContent({ id: skillId });
      if (
        seq !== contentSeqRef.current ||
        activeSkillIdRef.current !== skillId ||
        selectionEpochRef.current !== epoch
      ) {
        return;
      }
      setDetailContent((prev) => ({
        skillId,
        epoch,
        status: "ready",
        data: response,
        errorMessage: null,
        revision: nextRevision(prev, skillId, epoch),
      }));
    } catch {
      // 保留原内容展示
    }
  }, []);

  const activeContentState: SkillDetailContentState | null =
    activeSkillId === null
      ? null
      : isSameSelection(detailContent, activeSkillId, selectionEpoch)
        ? detailContent
        : {
            skillId: activeSkillId,
            status: "loading",
            data: null,
            errorMessage: null,
            revision: 0,
          };

  const activeRefsState: SkillDetailRefsState | null =
    activeSkillId === null
      ? null
      : isSameSelection(detailRefs, activeSkillId, selectionEpoch)
        ? detailRefs
        : {
            skillId: activeSkillId,
            status: "loading",
            impact: null,
          };

  return {
    activeContentState,
    activeRefsState,
    commitContent,
    refreshContent,
  };
}

function isSameSelection(
  state: { skillId: number; epoch: number } | null,
  skillId: number,
  epoch: number,
): state is { skillId: number; epoch: number } {
  return state?.skillId === skillId && state.epoch === epoch;
}

function nextRevision(
  prev: EpochContentState | null,
  skillId: number,
  epoch: number,
): number {
  return (isSameSelection(prev, skillId, epoch) ? prev.revision : 0) + 1;
}
