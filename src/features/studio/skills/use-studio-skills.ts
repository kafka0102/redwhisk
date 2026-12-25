import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  reconcileSavedAgentSkills,
  refreshAgentSkills,
} from "../../../shared/agent-skills/agent-skill-commands";
import {
  deleteSavedAgentSkill,
  installSkillFromGit,
  installSkillFromZip,
  listSavedAgentSkills,
  saveSavedAgentSkill,
  updateManagedSkill,
  updateManagedSkillContent,
  type InstallSkillResult,
  type SavedAgentSkillPath,
  type SavedAgentSkillRecord,
  type SkillInstallConflictPolicy,
} from "../../../shared/agent-skills/managed-skill-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import { toast } from "../../../shared/toast";
import { useStudioSkillDetail } from "./use-studio-skill-detail";

export type SkillOriginFilter = "all" | "managed" | "local";
export type SkillViewMode = "list" | "detail";

export interface SkillOriginCounts {
  all: number;
  managed: number;
  local: number;
}

function resolveNextSelectedId(
  current: number | null,
  list: readonly SavedAgentSkillRecord[],
): number | null {
  if (current !== null && list.some((item) => item.id === current)) {
    return current;
  }
  return null;
}

function mergeSkillRecord(
  list: readonly SavedAgentSkillRecord[],
  record: SavedAgentSkillRecord,
): SavedAgentSkillRecord[] {
  const remaining = list.filter((item) => item.id !== record.id);
  return [...remaining, record].sort((left, right) => left.id - right.id);
}

export function useStudioSkills() {
  const { t } = useI18n();
  const [skills, setSkills] = useState<SavedAgentSkillRecord[]>([]);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [loadErrorMessage, setLoadErrorMessage] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [originFilter, setOriginFilter] = useState<SkillOriginFilter>("all");
  const [viewMode, setViewMode] = useState<SkillViewMode>("list");
  const [selectedSkillId, setSelectedSkillId] = useState<number | null>(null);

  const listGenerationRef = useRef(0);
  const selectedSkillIdRef = useRef<number | null>(null);

  useEffect(() => {
    selectedSkillIdRef.current = selectedSkillId;
  }, [selectedSkillId]);

  const applyLoadedList = useCallback((nextSkills: SavedAgentSkillRecord[]) => {
    setSkills(nextSkills);
    setSelectedSkillId((current) => resolveNextSelectedId(current, nextSkills));
    setLoadErrorMessage(null);
    setLoadState("ready");
  }, []);

  // 初次挂载加载纯全局列表，并触发一次本机静默对账。
  useEffect(() => {
    let cancelled = false;
    const initialGeneration = ++listGenerationRef.current;

    void listSavedAgentSkills({ scope: "global" })
      .then((response) => {
        if (cancelled || initialGeneration !== listGenerationRef.current) {
          return;
        }
        applyLoadedList(response.skills);
      })
      .catch((error: unknown) => {
        if (cancelled || initialGeneration !== listGenerationRef.current) {
          return;
        }
        setSkills([]);
        setLoadErrorMessage(getCommandErrorMessage(error, t));
        setLoadState("error");
      });

    const beforeGen = listGenerationRef.current;
    void reconcileSavedAgentSkills({ scope: "global", projectId: null })
      .then(async () => {
        if (cancelled || beforeGen !== listGenerationRef.current) {
          return;
        }
        const refreshedGen = ++listGenerationRef.current;
        const response = await listSavedAgentSkills({ scope: "global" });
        if (cancelled || refreshedGen !== listGenerationRef.current) {
          return;
        }
        applyLoadedList(response.skills);
      })
      .catch(() => {
        // 静默对账失败不阻断页面显示
      });

    return () => {
      cancelled = true;
    };
  }, [applyLoadedList, t]);

  const originCounts = useMemo<SkillOriginCounts>(() => {
    let managed = 0;
    let local = 0;
    for (const skill of skills) {
      if (skill.sourceKind === "managed") {
        managed += 1;
      } else {
        local += 1;
      }
    }
    return {
      all: skills.length,
      managed,
      local,
    };
  }, [skills]);

  const visibleSkills = useMemo(() => {
    const keyword = searchQuery.trim().toLowerCase();
    return skills.filter((skill) => {
      if (originFilter !== "all" && skill.sourceKind !== originFilter) {
        return false;
      }
      if (!keyword) {
        return true;
      }
      return (
        skill.name.toLowerCase().includes(keyword) ||
        skill.summary.toLowerCase().includes(keyword)
      );
    });
  }, [originFilter, searchQuery, skills]);

  const selectedSkill = useMemo(() => {
    if (selectedSkillId === null) {
      return null;
    }
    return skills.find((item) => item.id === selectedSkillId) ?? null;
  }, [selectedSkillId, skills]);

  const activeSkillId =
    viewMode === "detail" ? (selectedSkill?.id ?? null) : null;
  const { activeContentState, activeRefsState, commitContent, refreshContent } =
    useStudioSkillDetail(activeSkillId);

  const openSkillDetail = useCallback((skillId: number) => {
    setSelectedSkillId(skillId);
    setViewMode("detail");
  }, []);

  const backToList = useCallback(() => {
    setViewMode("list");
    setSelectedSkillId(null);
  }, []);

  const saveSkillContent = useCallback(
    async (skillId: number, content: string) => {
      const result = await updateManagedSkillContent({ id: skillId, content });
      listGenerationRef.current += 1;
      setSkills((current) => mergeSkillRecord(current, result.skill));
      commitContent(skillId, (prev) => ({
        status: "ready",
        data: {
          skillId,
          content: result.content,
          editable: true,
          resolvedPath: prev?.data?.resolvedPath ?? result.skill.managedPath,
          contentSha256: result.skill.contentSha256,
        },
        errorMessage: null,
      }));
      toast.success(t("studio.skills.saved"));
      return result;
    },
    [commitContent, t],
  );

  const checkManagedSkillUpdate = useCallback(
    async (skill: SavedAgentSkillRecord) => {
      const result = await updateManagedSkill({ id: skill.id });
      listGenerationRef.current += 1;
      setSkills((current) => mergeSkillRecord(current, result.skill));
      if (!result.updated) {
        toast.success(t("studio.skills.updateUpToDate"));
        return result;
      }
      await refreshContent(skill.id);
      toast.success(
        t("studio.skills.updateSucceeded", { name: result.skill.name }),
      );
      return result;
    },
    [refreshContent, t],
  );

  const applyInstallResult = useCallback(
    (result: InstallSkillResult): InstallSkillResult => {
      listGenerationRef.current += 1;
      if (result.skill) {
        const installedSkill = result.skill;
        setSkills((current) => mergeSkillRecord(current, installedSkill));
        setSelectedSkillId(installedSkill.id);
        setViewMode("detail");
        if (result.outcome === "overwritten") {
          // 覆盖当前选中技能时选中 id 不变，详情不会自动重拉，需主动刷新 SKILL.md 正文
          void refreshContent(installedSkill.id);
        }
      }
      if (result.outcome === "skipped") {
        toast.success(result.message ?? t("studio.skills.installSkipped"));
      }
      return result;
    },
    [refreshContent, t],
  );

  const installFromGit = useCallback(
    async (sourceUrl: string, conflictPolicy: SkillInstallConflictPolicy) => {
      const result = await installSkillFromGit({ sourceUrl, conflictPolicy });
      return applyInstallResult(result);
    },
    [applyInstallResult],
  );

  const installFromZip = useCallback(
    async (zipPath: string, conflictPolicy: SkillInstallConflictPolicy) => {
      const result = await installSkillFromZip({ zipPath, conflictPolicy });
      return applyInstallResult(result);
    },
    [applyInstallResult],
  );

  const addLocalSkillReference = useCallback(
    async (name: string, skillPaths: SavedAgentSkillPath[]) => {
      const saved = await saveSavedAgentSkill({
        name,
        scope: "global",
        projectId: null,
        skillPaths,
      });
      listGenerationRef.current += 1;
      setSkills((current) => mergeSkillRecord(current, saved));
      setSelectedSkillId(saved.id);
      setViewMode("detail");
      return saved;
    },
    [],
  );

  const refreshLocalScan = useCallback(async () => {
    const result = await refreshAgentSkills({});
    if (result.changedCount > 0) {
      toast.success(
        t("studio.skills.refreshScanWithChanges", {
          count: result.changedCount,
        }),
      );
    } else {
      toast.success(t("studio.skills.refreshScanDone"));
    }
    return result;
  }, [t]);

  const deleteSkill = useCallback(
    async (skillId: number) => {
      await deleteSavedAgentSkill({ id: skillId });
      listGenerationRef.current += 1;
      setSkills((current) => current.filter((item) => item.id !== skillId));
      if (selectedSkillIdRef.current === skillId) {
        setSelectedSkillId(null);
        setViewMode("list");
      }
      toast.success(t("toast.deleteSuccess"));
    },
    [t],
  );

  return {
    skills,
    originCounts,
    visibleSkills,
    viewMode,
    selectedSkill,
    selectedSkillId: activeSkillId,
    openSkillDetail,
    backToList,
    loadState,
    loadErrorMessage,
    searchQuery,
    setSearchQuery,
    originFilter,
    setOriginFilter,
    detailContent: activeContentState,
    detailRefs: activeRefsState,
    saveSkillContent,
    checkManagedSkillUpdate,
    installFromGit,
    installFromZip,
    addLocalSkillReference,
    refreshLocalScan,
    deleteSkill,
  };
}
