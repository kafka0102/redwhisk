import { useCallback, useRef, useState } from "react";

export interface SingleWindowMruProjectCandidate {
  id: number;
}

/** 按内存态 MRU 列表先后排序，未命中的项目按 id 升序排在末尾。 */
export function sortActiveTerminalProjectsByMru<
  T extends SingleWindowMruProjectCandidate,
>(projects: readonly T[], mruProjectIds: readonly number[]): T[] {
  const rankById = new Map<number, number>();
  mruProjectIds.forEach((projectId, index) => {
    if (!rankById.has(projectId)) {
      rankById.set(projectId, index);
    }
  });

  return [...projects].sort((left, right) => {
    const leftRank = rankById.get(left.id);
    const rightRank = rankById.get(right.id);
    if (leftRank !== undefined && rightRank !== undefined) {
      return leftRank - rightRank;
    }
    if (leftRank !== undefined) {
      return -1;
    }
    if (rightRank !== undefined) {
      return 1;
    }
    return left.id - right.id;
  });
}

/** 管理单窗口内存态最近访问项目序（MRU）与已激活终端项目集合。 */
export function useSingleWindowProjectMru() {
  const [mruProjectIds, setMruProjectIds] = useState<number[]>([]);
  const [openedTerminalProjectIds, setOpenedTerminalProjectIds] = useState<
    number[]
  >([]);

  // 使用 ref 同步最新数组，避免同一 act/渲染帧内连续更新互相覆盖。
  const mruProjectIdsRef = useRef<number[]>(mruProjectIds);
  const openedTerminalProjectIdsRef = useRef<number[]>(
    openedTerminalProjectIds,
  );

  const touchProjectMru = useCallback((projectId: number) => {
    if (mruProjectIdsRef.current[0] === projectId) {
      return;
    }
    const next = [
      projectId,
      ...mruProjectIdsRef.current.filter((id) => id !== projectId),
    ];
    mruProjectIdsRef.current = next;
    setMruProjectIds(next);
  }, []);

  const markTerminalProjectOpened = useCallback((projectId: number) => {
    if (openedTerminalProjectIdsRef.current.includes(projectId)) {
      return;
    }
    const next = [...openedTerminalProjectIdsRef.current, projectId];
    openedTerminalProjectIdsRef.current = next;
    setOpenedTerminalProjectIds(next);
  }, []);

  const syncTerminalProjectActiveState = useCallback(
    (projectId: number, hasActiveProjectTerminals: boolean) => {
      const current = openedTerminalProjectIdsRef.current;
      const alreadyOpened = current.includes(projectId);
      if (hasActiveProjectTerminals) {
        if (alreadyOpened) {
          return;
        }
        const next = [...current, projectId];
        openedTerminalProjectIdsRef.current = next;
        setOpenedTerminalProjectIds(next);
        return;
      }
      if (!alreadyOpened) {
        return;
      }
      const next = current.filter((id) => id !== projectId);
      openedTerminalProjectIdsRef.current = next;
      setOpenedTerminalProjectIds(next);
    },
    [],
  );

  const removeProjectFromMruAndTerminals = useCallback((projectId: number) => {
    if (mruProjectIdsRef.current.includes(projectId)) {
      const nextMru = mruProjectIdsRef.current.filter((id) => id !== projectId);
      mruProjectIdsRef.current = nextMru;
      setMruProjectIds(nextMru);
    }
    if (openedTerminalProjectIdsRef.current.includes(projectId)) {
      const nextTerminals = openedTerminalProjectIdsRef.current.filter(
        (id) => id !== projectId,
      );
      openedTerminalProjectIdsRef.current = nextTerminals;
      setOpenedTerminalProjectIds(nextTerminals);
    }
  }, []);

  return {
    mruProjectIds,
    openedTerminalProjectIds,
    touchProjectMru,
    markTerminalProjectOpened,
    syncTerminalProjectActiveState,
    removeProjectFromMruAndTerminals,
  };
}
