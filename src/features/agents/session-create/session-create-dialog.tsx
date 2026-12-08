import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { LoadingDialog } from "@/components/ui/loading-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AgentModelCombobox } from "../../../shared/agent-models/agent-model-combobox";
import { useI18n } from "../../../shared/i18n/i18n";
import type { WorkspaceMode } from "../agent-session-commands";
import type { LaunchAgentProfile } from "./standalone-session-commands";
import { useStandaloneSessionLaunch } from "./use-standalone-session-launch";

export interface SessionCreateDialogProps {
  open: boolean;
  projectId: number;
  initialProfiles?: LaunchAgentProfile[];
  worktreeSetupCommand?: string;
  onClose: () => void;
  onCreated: (sessionId: number) => void | Promise<void>;
}

export function SessionCreateDialog({
  open,
  projectId,
  initialProfiles,
  worktreeSetupCommand,
  onClose,
  onCreated,
}: SessionCreateDialogProps) {
  const { t } = useI18n();
  const launch = useStandaloneSessionLaunch({
    open,
    projectId,
    initialProfiles,
    worktreeSetupCommand,
    onClose,
    onCreated,
  });

  function formatScopeLabel(scope: LaunchAgentProfile["scope"]): string {
    return scope === "project"
      ? t("agentsFeature.createSessionScopeProject")
      : t("agentsFeature.createSessionScopeGlobal");
  }

  function formatModeLabel(
    displayMode: LaunchAgentProfile["displayMode"],
  ): string {
    return displayMode === "tui"
      ? t("agentsFeature.createSessionModeTui")
      : t("agentsFeature.createSessionModeJson");
  }

  const profileSelectItems = launch.profiles.map((profile) => ({
    value: profile.id,
    label: `${profile.name} (${formatScopeLabel(profile.scope)}) · ${formatModeLabel(profile.displayMode)}`,
  }));

  const canSubmit =
    !launch.isLoadingProfiles &&
    !launch.isSubmitting &&
    launch.selectedProfileId !== null;

  return (
    <>
      <Dialog
        open={open && !launch.isSubmitting}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            onClose();
          }
        }}
      >
        <DialogContent
          aria-label={t("agentsFeature.createSessionTitle")}
          className="sm:max-w-md"
          showCloseButton={false}
        >
          <DialogHeader>
            <DialogTitle>{t("agentsFeature.createSessionTitle")}</DialogTitle>
          </DialogHeader>

          <div className="grid gap-3">
            <div className="grid gap-1.5">
              <Label
                htmlFor="standalone-agent-profile"
                className="text-xs text-muted-foreground"
              >
                {t("agentsFeature.createSessionAgentLabel")}
              </Label>
              <Select
                items={profileSelectItems}
                value={launch.selectedProfileId}
                onValueChange={(value) => {
                  if (typeof value === "number") {
                    launch.setSelectedProfileId(value);
                  }
                }}
              >
                <SelectTrigger
                  id="standalone-agent-profile"
                  aria-label={t("agentsFeature.createSessionAgentLabel")}
                  className="w-full"
                  disabled={
                    launch.isLoadingProfiles ||
                    launch.isSubmitting ||
                    launch.profiles.length === 0
                  }
                >
                  <SelectValue
                    placeholder={
                      launch.isLoadingProfiles
                        ? t("agentsFeature.createSessionLoadingAgents")
                        : t("agentsFeature.createSessionAgentPlaceholder")
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  {launch.profiles.map((profile) => {
                    const scopeLabel = formatScopeLabel(profile.scope);
                    const modeLabel = formatModeLabel(profile.displayMode);
                    return (
                      <SelectItem key={profile.id} value={profile.id}>
                        <span className="flex w-full items-center justify-between gap-2">
                          <span className="truncate">
                            {`${profile.name} (${scopeLabel})`}
                          </span>{" "}
                          <Badge
                            variant="outline"
                            className="shrink-0 text-[10px]"
                          >
                            {modeLabel}
                          </Badge>
                        </span>
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>

            <div className="grid gap-1.5">
              <Label
                htmlFor="standalone-agent-model"
                className="text-xs text-muted-foreground"
              >
                {t("agentsFeature.createSessionModelLabel")}
              </Label>
              <AgentModelCombobox
                id="standalone-agent-model"
                ariaLabel={t("agentsFeature.createSessionModelLabel")}
                models={launch.models}
                value={launch.selectedModelId}
                onChange={launch.selectModel}
                onRefresh={launch.refreshModels}
                loading={launch.isLoadingModels}
                error={launch.modelError}
                isReadOnly={launch.isModelReadOnly}
                disabled={
                  launch.isSubmitting || launch.selectedProfileId == null
                }
                allowCustomInput
              />
            </div>

            <div className="grid gap-1.5">
              <Label
                htmlFor="standalone-workspace-mode"
                className="text-xs text-muted-foreground"
              >
                {t("agentsFeature.createSessionWorkspaceLabel")}
              </Label>
              <div className="grid grid-cols-2 gap-2">
                <Select
                  items={[
                    {
                      value: "current_branch",
                      label: t(
                        "agentsFeature.createSessionWorkspaceCurrentBranch",
                      ),
                    },
                    {
                      value: "worktree",
                      label: t("agentsFeature.createSessionWorkspaceWorktree"),
                    },
                  ]}
                  value={launch.workspaceMode}
                  onValueChange={(value) => {
                    if (value === "current_branch" || value === "worktree") {
                      launch.setWorkspaceMode(value as WorkspaceMode);
                    }
                  }}
                >
                  <SelectTrigger
                    id="standalone-workspace-mode"
                    aria-label={t("agentsFeature.createSessionWorkspaceLabel")}
                    className="w-full"
                    disabled={launch.isLoadingBranches || launch.isSubmitting}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="current_branch">
                      {t("agentsFeature.createSessionWorkspaceCurrentBranch")}
                    </SelectItem>
                    <SelectItem value="worktree">
                      {t("agentsFeature.createSessionWorkspaceWorktree")}
                    </SelectItem>
                  </SelectContent>
                </Select>

                <Select
                  items={launch.branchState.localBranches.map((branch) => ({
                    value: branch,
                    label: branch,
                  }))}
                  value={launch.effectiveTargetBranch}
                  onValueChange={(value) => {
                    if (typeof value === "string") {
                      launch.setTargetBranch(value);
                    }
                  }}
                >
                  <SelectTrigger
                    aria-label={t("agentsFeature.createSessionBaseBranchLabel")}
                    className="w-full"
                    disabled={
                      launch.isLoadingBranches ||
                      launch.isSubmitting ||
                      launch.workspaceMode === "current_branch"
                    }
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {launch.branchState.localBranches.map((branch) => (
                      <SelectItem key={branch} value={branch}>
                        {branch}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {launch.workspaceMode === "worktree" ? (
                <p className="text-xs text-muted-foreground">
                  {t("agentsFeature.createSessionWorktreeHint")}
                </p>
              ) : null}
            </div>

            {launch.statusMessage ? (
              <p
                className="text-xs text-destructive"
                role="status"
                aria-label={t("agentsFeature.createSessionStatusLabel")}
              >
                {launch.statusMessage}
              </p>
            ) : null}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={launch.isSubmitting}
              onClick={onClose}
            >
              {t("agentsFeature.createSessionCancel")}
            </Button>
            <Button
              type="button"
              disabled={!canSubmit}
              onClick={() => void launch.handleSubmit()}
            >
              {t("agentsFeature.createSessionSubmit")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <LoadingDialog
        open={open && launch.isSubmitting}
        dismissible={false}
        message={launch.loadingMessage}
      />
    </>
  );
}
