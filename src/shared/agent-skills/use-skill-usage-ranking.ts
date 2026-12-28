import { useEffect, useRef, useState } from "react";
import {
  getSkillUsageRanking,
  subscribeSkillUsageUpdated,
  type SkillUsageScene,
} from "./skill-usage-commands";
import type { SkillUsageRankingData } from "./skill-usage-ranking";

export interface UseSkillUsageRankingOptions {
  scene: SkillUsageScene;
  enabled?: boolean;
}

interface ScopedSkillUsageRankingState {
  scene: SkillUsageScene;
  data: SkillUsageRankingData | null;
}

export function useSkillUsageRanking({
  scene,
  enabled = true,
}: UseSkillUsageRankingOptions): SkillUsageRankingData | null {
  const [state, setState] = useState<ScopedSkillUsageRankingState>({
    scene,
    data: null,
  });
  const epochRef = useRef(0);

  useEffect(() => {
    if (!enabled) {
      return;
    }

    const loadRanking = async (): Promise<void> => {
      const requestEpoch = epochRef.current + 1;
      epochRef.current = requestEpoch;
      try {
        const response = await getSkillUsageRanking({ scene });
        if (epochRef.current !== requestEpoch) {
          return;
        }
        setState({
          scene,
          data: {
            recentUsage: response.recentUsage,
            teamRoleSkills: response.teamRoleSkills,
          },
        });
      } catch {
        // Keep null on initial failure or previous data on refresh failure.
      }
    };

    void loadRanking();

    const unsubscribe = subscribeSkillUsageUpdated((event) => {
      if (event.scene !== scene) {
        return;
      }
      void loadRanking();
    });

    return () => {
      epochRef.current += 1;
      unsubscribe();
    };
  }, [enabled, scene]);

  if (!enabled || state.scene !== scene) {
    return null;
  }
  return state.data;
}
