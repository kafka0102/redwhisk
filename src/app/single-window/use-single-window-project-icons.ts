import { useEffect, useRef, useState } from "react";

import { getProjectIcon } from "../../features/project/project-commands";
import type { ProjectSummary } from "../app";

/**
 * 按 project.id + project.path 并发拉取并缓存仓库图标 Data URI。
 */
export function useSingleWindowProjectIcons(
  projects: readonly ProjectSummary[],
): Readonly<Record<number, string | null>> {
  const [iconsById, setIconsById] = useState<Record<number, string | null>>({});
  const isMountedRef = useRef(true);
  const loadedKeysRef = useRef(new Set<string>());
  const inFlightKeysRef = useRef(new Set<string>());
  const activeKeyByProjectIdRef = useRef(new Map<number, string>());

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    for (const project of projects) {
      const cacheKey = `${project.id}:${project.path}`;
      const previousKey = activeKeyByProjectIdRef.current.get(project.id);
      if (previousKey && previousKey !== cacheKey) {
        loadedKeysRef.current.delete(previousKey);
      }
      activeKeyByProjectIdRef.current.set(project.id, cacheKey);

      if (
        loadedKeysRef.current.has(cacheKey) ||
        inFlightKeysRef.current.has(cacheKey)
      ) {
        continue;
      }

      inFlightKeysRef.current.add(cacheKey);

      void getProjectIcon({ projectId: project.id })
        .then(
          (response) => response.dataUri ?? null,
          () => null,
        )
        .then((dataUri) => {
          inFlightKeysRef.current.delete(cacheKey);
          if (!isMountedRef.current) {
            return;
          }
          if (activeKeyByProjectIdRef.current.get(project.id) !== cacheKey) {
            return;
          }
          loadedKeysRef.current.add(cacheKey);
          setIconsById((current) => {
            if (current[project.id] === dataUri) {
              return current;
            }
            return {
              ...current,
              [project.id]: dataUri,
            };
          });
        });
    }
  }, [projects]);

  return iconsById;
}
