import { useEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { Bot, Users } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { StartAgentSessionResult, WorkspaceMode } from "../issue-commands";
import { readIssueMirror, toBoardRecord } from "../issue-mirror-fields";
import { IssueSourceMark } from "../issue-source-mark";
import {
  filterLaunchVisibleAgentProfiles,
  pickDefaultLaunchSelectableProfile,
} from "../../agents/agent-launch-eligibility";
import {
  listAgentProfileModels,
  listAgentSessions,
  resumeAgentSession,
} from "../../agents/agent-session-commands";
import type { CommandError } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import { getFocusableDialogElements } from "./issue-run-defaults";
import type { IssueStartAttemptContext } from "./issue-run-submit";
import { LaunchDirectPanel } from "./launch-direct-panel";
import { LaunchWorkflowPanel } from "./launch-workflow-panel";
import {
  useIssueRunDialogState,
  type IssueRunDialogIssue,
} from "./use-issue-run-dialog-state";

interface IssueRunDialogProps {
  issue: IssueRunDialogIssue;
  projectId: number;
  projectDefaultWorkflowId?: number | null;
  worktreeSetupCommand?: string;
  /**
   * 为 true 时隐藏 Run Dialog 的 overlay 与表单，但保留组件挂载以维持内部表单状态。
   * 用于在父组件显示阻塞式 LoadingDialog 期间，避免两个 overlay 共存冲突。
   */
  hidden?: boolean;
  onClose: () => void;
  /**
   * 用户点击"开始运行"、通过前端预检查后立即触发，父组件据此显示阻塞式 loading
   * 并隐藏 Run Dialog。启动请求尚未发出。
   */
  onStartAttempt?: (context: IssueStartAttemptContext) => void;
  /**
   * 启动失败时触发（已隐藏的 Run Dialog 将据此重新显示，保留表单状态供重试）。
   */
  onStartError?: (error: CommandError) => void;
  onStarted: (result: StartAgentSessionResult) => void | Promise<void>;
}

const ISSUE_RUN_DIALOG_DEPS = {
  filterProfiles: (
    profiles: Parameters<typeof filterLaunchVisibleAgentProfiles>[0],
  ) => filterLaunchVisibleAgentProfiles(profiles),
  pickDefaultProfile: (
    profiles: Parameters<typeof pickDefaultLaunchSelectableProfile>[0],
  ) => pickDefaultLaunchSelectableProfile(profiles),
  listSessions: (projectId: number) => listAgentSessions(projectId),
  listProfileModels: (input: Parameters<typeof listAgentProfileModels>[0]) =>
    listAgentProfileModels(input),
  resumeSession: (input: Parameters<typeof resumeAgentSession>[0]) =>
    resumeAgentSession(input),
};

export function IssueRunDialog({
  issue,
  projectId,
  projectDefaultWorkflowId = null,
  worktreeSetupCommand = "",
  hidden = false,
  onClose,
  onStartAttempt,
  onStartError,
  onStarted,
}: IssueRunDialogProps) {
  const { messages, t } = useI18n();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const profileSelectRef = useRef<HTMLButtonElement | null>(null);

  const state = useIssueRunDialogState({
    issue,
    projectId,
    projectDefaultWorkflowId,
    worktreeSetupCommand,
    deps: ISSUE_RUN_DIALOG_DEPS,
    onStartAttempt,
    onStartError,
    onStarted,
  });

  useEffect(() => {
    if (
      state.isLoadingProfiles ||
      state.profiles.length === 0 ||
      state.launchMode !== "direct"
    ) {
      return;
    }
    profileSelectRef.current?.focus();
  }, [state.isLoadingProfiles, state.launchMode, state.profiles.length]);

  const mirror = useMemo(
    () =>
      readIssueMirror(
        toBoardRecord({
          ...issue,
          projectId,
          createdAt: 0,
          updatedAt: 0,
          statusChangedAt: 0,
          linkedSessionStatus: null,
          linkedSessionAttention: null,
          linkedSessionLogPath: null,
          linkedSessionLatestOutput: null,
          linkedSessionDisplayMode: null,
          linkedSessionProviderSessionId: null,
          linkedSessionAgentType: null,
          parentIssueId: null,
          stage: 0,
        }),
      ),
    [issue, projectId],
  );

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      if (state.isStarting) {
        return;
      }
      onClose();
      return;
    }

    if (event.key !== "Tab") {
      return;
    }

    const focusableElements = getFocusableDialogElements(dialogRef.current!);
    if (focusableElements.length === 0) {
      return;
    }

    const firstElement = focusableElements[0];
    const lastElement = focusableElements[focusableElements.length - 1];
    const activeElement = document.activeElement;

    if (event.shiftKey && activeElement === firstElement) {
      event.preventDefault();
      lastElement.focus();
      return;
    }

    if (!event.shiftKey && activeElement === lastElement) {
      event.preventDefault();
      firstElement.focus();
    }
  }

  // 父组件进入阻塞式 loading 时隐藏 Run Dialog（不卸载，保留内部表单状态）。
  if (hidden) {
    return null;
  }

  return createPortal(
    <div
      className="issue-dialog-overlay"
      onMouseDown={(event) => {
        if (!state.isStarting && event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        aria-label={`${t("issues.launchExecution")} #${issue.number}`}
        aria-modal="true"
        className="issue-dialog issue-dialog--compact"
        role="dialog"
        onKeyDown={handleKeyDown}
      >
        <div className="issue-dialog__header">
          <div className="flex min-w-0 items-center gap-2">
            <h3>{t("issues.launchExecution")}</h3>
            <Badge className="font-mono" variant="secondary">
              #{issue.number}
            </Badge>
          </div>
          <button
            ref={closeButtonRef}
            aria-label={messages.issues.runDialogClose}
            className="issue-dialog__close"
            disabled={state.isStarting}
            type="button"
            onClick={onClose}
          >
            x
          </button>
        </div>

        <div className="issue-dialog__body">
          <div className="issue-dialog__editor issue-dialog__editor--full">
            <div className="launch-issue-strip">
              <IssueSourceMark mirror={mirror} />
              <span className="truncate font-semibold">{issue.title}</span>
            </div>

            <div
              aria-label={t("issues.launchModeTabsLabel")}
              className="launch-mode-tabs"
              role="group"
            >
              <button
                aria-pressed={state.launchMode === "workflow"}
                className="launch-mode-tab"
                disabled={state.isReopen || state.isStarting}
                type="button"
                onClick={() => state.setLaunchMode("workflow")}
              >
                <Users aria-hidden="true" size={14} />
                <span>{t("issues.launchModeWorkflow")}</span>
              </button>
              <button
                aria-pressed={state.launchMode === "direct"}
                className="launch-mode-tab"
                disabled={state.isStarting}
                type="button"
                onClick={() => state.setLaunchMode("direct")}
              >
                <Bot aria-hidden="true" size={14} />
                <span>{t("issues.executionModeSingleAgent")}</span>
              </button>
            </div>

            {state.launchMode === "workflow" ? (
              <LaunchWorkflowPanel
                disabled={state.isStarting}
                isLoading={state.isLoadingProfiles}
                modelsByProfileId={state.modelsByProfileId}
                overrides={state.overrides}
                profiles={state.profiles}
                recommendedWorkflowIds={state.rankedWorkflows.recommendedIds}
                selectedTeamId={state.selectedTeamId}
                selectedWorkflowId={state.selectedWorkflowId}
                teams={state.teams}
                workflowError={state.workflowError}
                workflows={state.rankedWorkflows.ordered}
                onEnsureProfileModels={state.ensureProfileModels}
                onResetOverrides={state.resetOverrides}
                onSelectTeam={state.selectTeam}
                onSelectWorkflow={state.selectWorkflow}
                onUpdateNodeOverride={state.updateNodeOverride}
              />
            ) : (
              <LaunchDirectPanel
                disabled={state.isStarting}
                isLoadingModels={state.runAgentModel.isLoading}
                isLoadingProfiles={state.isLoadingProfiles}
                isModelReadOnly={state.runAgentModel.isReadOnly}
                lockedProfileId={state.lockedProfileId}
                modelError={state.runAgentModel.error}
                models={state.runAgentModel.models}
                orderedSkills={state.rankedSkills.ordered}
                profileSelectRef={profileSelectRef}
                profiles={state.profiles}
                recommendedSkillIds={state.rankedSkills.recommendedIds}
                selectedModelId={state.runAgentModel.selectedModelId}
                selectedProfileId={state.selectedProfileId}
                selectedSkillId={state.selectedSkillId}
                onRefreshModels={state.runAgentModel.refreshModels}
                onSelectModel={state.runAgentModel.selectModel}
                onSelectProfile={state.selectProfile}
                onSelectSkill={state.setSelectedSkillId}
              />
            )}

            <div className="grid gap-1.5">
              <Label
                htmlFor="run-development-mode"
                className="text-xs text-muted-foreground"
              >
                {messages.issues.developmentMode}
              </Label>
              <div className="grid grid-cols-2 gap-2.5">
                <Select
                  items={[
                    {
                      value: "current_branch",
                      label: messages.issues.currentBranch,
                    },
                    { value: "worktree", label: messages.issues.worktree },
                  ]}
                  value={state.workspaceMode}
                  onValueChange={(value) => {
                    state.setWorkspaceMode(value as WorkspaceMode);
                  }}
                >
                  <SelectTrigger
                    id="run-development-mode"
                    aria-label={messages.issues.developmentMode}
                    className="w-full"
                    disabled={state.isLoadingBranches || state.isStarting}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="current_branch">
                      {messages.issues.currentBranch}
                    </SelectItem>
                    <SelectItem value="worktree">
                      {messages.issues.worktree}
                    </SelectItem>
                  </SelectContent>
                </Select>
                <Select
                  items={state.localBranches.map((branch) => ({
                    value: branch,
                    label: branch,
                  }))}
                  value={state.effectiveTargetBranch}
                  onValueChange={(value) =>
                    state.setTargetBranch(value as string)
                  }
                >
                  <SelectTrigger
                    aria-label={messages.issues.targetBranch}
                    className="w-full"
                    disabled={
                      state.isLoadingBranches ||
                      state.isStarting ||
                      state.workspaceMode === "current_branch"
                    }
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {state.localBranches.map((branch) => (
                      <SelectItem key={branch} value={branch}>
                        {branch}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
        </div>

        <p
          className="issue-dialog__status"
          role="status"
          aria-label={messages.issues.runStatus}
        >
          {state.statusMessage}
        </p>

        <div className="issue-dialog__footer issue-dialog__footer--end">
          <Button
            className="issues-button issues-button--primary"
            type="button"
            disabled={state.isStartDisabled}
            onClick={() => void state.handleStart()}
          >
            {messages.issues.start}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
