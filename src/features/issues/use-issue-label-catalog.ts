import { useEffect, useState, type RefObject } from "react";
import type { TFunction } from "i18next";

import { getCommandErrorMessage } from "../../shared/commands/command-error";
import {
  listProjectLabels,
  type ProjectLabelRecord,
} from "../settings/settings-commands";

export function useIssueLabelCatalog(
  projectId: number,
  activeProjectIdRef: RefObject<number>,
  t: TFunction,
  enabled = true,
): {
  availableLabels: ProjectLabelRecord[];
  labelsErrorMessage: string | null;
  isLoadingLabels: boolean;
} {
  const [availableLabels, setAvailableLabels] = useState<ProjectLabelRecord[]>(
    [],
  );
  const [labelsProjectId, setLabelsProjectId] = useState(projectId);
  const [labelsLoadState, setLabelsLoadState] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const [labelsErrorMessage, setLabelsErrorMessage] = useState<string | null>(
    null,
  );

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    let isMounted = true;

    void listProjectLabels()
      .then((response) => {
        if (!isMounted || activeProjectIdRef.current !== projectId) {
          return;
        }

        const visibleLabels = [...response.labels].sort((left, right) =>
          left.name.localeCompare(right.name),
        );
        setAvailableLabels(visibleLabels);
        setLabelsProjectId(projectId);
        setLabelsErrorMessage(null);
        setLabelsLoadState("ready");
      })
      .catch((error: unknown) => {
        if (!isMounted || activeProjectIdRef.current !== projectId) {
          return;
        }

        setAvailableLabels([]);
        setLabelsProjectId(projectId);
        setLabelsErrorMessage(getCommandErrorMessage(error, t));
        setLabelsLoadState("error");
      });

    return () => {
      isMounted = false;
    };
  }, [activeProjectIdRef, enabled, projectId, t]);

  const hasCurrentScopeData = enabled && labelsProjectId === projectId;
  return {
    availableLabels: hasCurrentScopeData ? availableLabels : [],
    labelsErrorMessage: hasCurrentScopeData ? labelsErrorMessage : null,
    isLoadingLabels:
      enabled &&
      (labelsProjectId !== projectId || labelsLoadState === "loading"),
  };
}
