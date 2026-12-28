import { Badge, Button } from "@/components/ui";
import { useI18n } from "../../../shared/i18n/i18n";
import type { AgentModelsState } from "./use-studio-agent-models";

interface StudioAgentModelsCardProps {
  profileId: number;
  modelsState: AgentModelsState;
  onReprobeModels: (profileId: number) => void;
}

export function StudioAgentModelsCard({
  profileId,
  modelsState,
  onReprobeModels,
}: StudioAgentModelsCardProps) {
  const { t } = useI18n();

  return (
    <div className="studio-card">
      <div className="studio-card__head">
        <span>{t("studio.agents.modelsCardTitle")}</span>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={modelsState.status === "loading"}
          onClick={() => onReprobeModels(profileId)}
        >
          {modelsState.status === "loading"
            ? t("studio.agents.reprobingModels")
            : t("studio.agents.reprobeModels")}
        </Button>
      </div>
      <div className="studio-card__body">
        {modelsState.status === "loading" && !modelsState.result ? (
          <p className="text-xs text-muted-foreground">
            {t("studio.agents.modelsLoading")}
          </p>
        ) : !modelsState.result && modelsState.status === "error" ? (
          <p role="alert" className="text-xs text-destructive">
            {modelsState.errorMessage}
          </p>
        ) : !modelsState.result ? (
          <p className="text-xs text-muted-foreground">
            {t("studio.agents.modelsEmpty")}
          </p>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] text-muted-foreground">
                {t("studio.agents.modelSwitchingLabel")}
              </span>
              {modelsState.result.capabilities.supportsModelSwitching ? (
                <Badge variant="outline">
                  {t("studio.agents.modelSwitchableCount", {
                    count: modelsState.result.models.length,
                  })}
                </Badge>
              ) : (
                <Badge variant="outline">
                  {t("studio.agents.modelNotSwitchable")}
                </Badge>
              )}
            </div>
            {modelsState.result.models.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {modelsState.result.models.map((model) => (
                  <Badge
                    key={model.modelId}
                    variant="outline"
                    className="font-mono"
                  >
                    {model.displayName || model.modelId}
                  </Badge>
                ))}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t("studio.agents.modelsEmpty")}
              </p>
            )}
            {modelsState.status === "error" && modelsState.errorMessage ? (
              <p role="alert" className="text-xs text-destructive">
                {modelsState.errorMessage}
              </p>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
