import { useEffect, useRef, useState, type ReactElement } from "react";

import {
  Badge,
  Button,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui";
import {
  getDefaultAgentCommand,
  normalizeIpcAgentType,
} from "../../../shared/agents/agent-metadata";
import type { AgentType } from "../../../shared/agents/agent-type";
import { getAgentAbbr } from "../../../shared/agents/agent-visuals";
import {
  testAgentCommand,
  type AgentDisplayMode,
  type AgentProfileRecord,
} from "../../../shared/commands/agent-profile-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import type { AgentProfileProbeStatus } from "../../../shared/commands/studio-agent-commands";
import type {
  TuiHookAgentKind,
  TuiHookRegistrationStatus,
} from "../../../shared/commands/tui-hook-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { toast } from "../../../shared/toast";
import { StudioAgentCommandField } from "./studio-agent-command-field";
import {
  AGENT_NAME_MAX_LENGTH,
  formatAgentVersionLabel,
  formatCommandTestSuccessMessage,
  isTuiHookSupportedAgent,
  STUDIO_AGENT_TYPE_OPTIONS,
} from "./studio-agent-constants";
import { StudioAgentModelsCard } from "./studio-agent-models-card";
import { StudioAgentTuiHookCard } from "./studio-agent-tui-hook-card";
import type { AgentModelsState } from "./use-studio-agent-models";

interface StudioAgentDetailProps {
  profile: AgentProfileRecord;
  probeStatus: AgentProfileProbeStatus | undefined;
  probeLoaded: boolean;
  launchArgs: readonly string[];
  modelsState: AgentModelsState;
  tuiHookStatus: TuiHookRegistrationStatus | null;
  onSaveDetails: (
    profile: AgentProfileRecord,
    draft: { name: string; agentType: AgentType; command: string },
  ) => Promise<AgentProfileRecord>;
  onChangeDisplayMode: (
    profile: AgentProfileRecord,
    displayMode: AgentDisplayMode,
  ) => void;
  onRequestDelete: (profile: AgentProfileRecord) => void;
  onReprobeModels: (profileId: number) => void;
  onInstallHook: (agent: TuiHookAgentKind) => void;
  onUninstallHook: (agent: TuiHookAgentKind) => void;
  onEnableCodexHooks: () => void;
  onRecheckHooks: () => void;
}

interface DraftState {
  name: string;
  agentType: AgentType;
  command: string;
}

interface CommandTestFeedback {
  kind: "success" | "error";
  message: string;
}

export function StudioAgentDetail({
  profile,
  probeStatus,
  probeLoaded,
  launchArgs,
  modelsState,
  tuiHookStatus,
  onSaveDetails,
  onChangeDisplayMode,
  onRequestDelete,
  onReprobeModels,
  onInstallHook,
  onUninstallHook,
  onEnableCodexHooks,
  onRecheckHooks,
}: StudioAgentDetailProps): ReactElement {
  const { t } = useI18n();
  const [draft, setDraft] = useState<DraftState>(() => ({
    name: profile.name,
    agentType: normalizeIpcAgentType(profile.agentType),
    command: profile.command,
  }));
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isTesting, setIsTesting] = useState(false);
  const [testFeedback, setTestFeedback] = useState<CommandTestFeedback | null>(
    null,
  );
  const testRequestIdRef = useRef(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    const requestRef = testRequestIdRef;
    return () => {
      isMountedRef.current = false;
      requestRef.current += 1;
    };
  }, []);

  const trimmedName = draft.name.trim();
  const trimmedCommand = draft.command.trim();
  const normalizedPersistedType = normalizeIpcAgentType(profile.agentType);
  const isNameTooLong = trimmedName.length > AGENT_NAME_MAX_LENGTH;
  const isDirty =
    trimmedName !== profile.name ||
    draft.agentType !== normalizedPersistedType ||
    trimmedCommand !== profile.command;
  const isSaveDisabled =
    !isDirty ||
    isSaving ||
    trimmedName.length === 0 ||
    trimmedCommand.length === 0 ||
    isNameTooLong;

  const isReady = !probeLoaded ? null : (probeStatus?.available ?? false);
  const versionLabel = formatAgentVersionLabel(probeStatus?.version);
  const readinessBadge =
    isReady === null
      ? t("studio.agents.statusUnprobed")
      : isReady === false
        ? t("studio.agents.statusUnready")
        : versionLabel
          ? t("studio.agents.statusReadyWithVersion", { version: versionLabel })
          : t("studio.agents.statusReady");
  const readinessBadgeClassName =
    isReady === null
      ? "text-muted-foreground"
      : isReady === false
        ? "border-[var(--color-danger-border)] text-[var(--color-danger)]"
        : "border-[var(--color-lane-review-marker)]/35 text-[var(--color-success)]";

  const inlineCommandError =
    testFeedback?.kind === "error"
      ? testFeedback.message
      : isReady === false && probeStatus?.errorMessage
        ? probeStatus.errorMessage
        : null;

  function updateDraft(patch: Partial<DraftState>) {
    setDraft((current) => ({
      ...current,
      ...patch,
    }));
    setSaveError(null);
  }

  function handleAgentTypeChange(nextType: AgentType) {
    testRequestIdRef.current += 1;
    setIsTesting(false);
    setTestFeedback(null);
    updateDraft({
      agentType: nextType,
      command: getDefaultAgentCommand(nextType),
    });
  }

  async function handleTestCommand() {
    const requestId = ++testRequestIdRef.current;
    setIsTesting(true);
    setTestFeedback(null);
    try {
      const testedCommand = trimmedCommand;
      const normalizedType = normalizeIpcAgentType(draft.agentType);
      const result = await testAgentCommand({
        agentType: normalizedType,
        command: testedCommand,
      });
      if (requestId !== testRequestIdRef.current) return;
      const message = formatCommandTestSuccessMessage({
        result,
        fallbackAgentType: normalizedType,
        testedCommand,
        t,
      });
      setTestFeedback({ kind: "success", message });
      toast.success(message);
    } catch (error: unknown) {
      if (requestId !== testRequestIdRef.current) return;
      setTestFeedback({
        kind: "error",
        message: getCommandErrorMessage(error, t),
      });
    } finally {
      if (requestId === testRequestIdRef.current) {
        setIsTesting(false);
      }
    }
  }

  async function handleSave() {
    setIsSaving(true);
    setSaveError(null);
    try {
      const saved = await onSaveDetails(profile, {
        name: draft.name,
        agentType: draft.agentType,
        command: draft.command,
      });
      if (!isMountedRef.current) return;
      setDraft({
        name: saved.name,
        agentType: normalizeIpcAgentType(saved.agentType),
        command: saved.command,
      });
      toast.success(t("settings.saved"));
    } catch (error: unknown) {
      if (!isMountedRef.current) return;
      setSaveError(getCommandErrorMessage(error, t));
    } finally {
      if (isMountedRef.current) {
        setIsSaving(false);
      }
    }
  }

  const normalizedTypeForHook = normalizeIpcAgentType(profile.agentType);

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {/* 卡片 1：基础配置 */}
      <div className="studio-card">
        <div className="studio-card__head">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="studio-agent-avatar">
              {getAgentAbbr(profile.agentType, profile.name)}
            </span>
            <span className="truncate font-semibold">{profile.name}</span>
            <Badge variant="outline">{profile.agentType}</Badge>
            <Badge variant="outline" className={readinessBadgeClassName}>
              {readinessBadge}
            </Badge>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              disabled={isSaveDisabled}
              onClick={() => void handleSave()}
            >
              {isSaving ? t("studio.agents.saving") : t("studio.agents.save")}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => onRequestDelete(profile)}
            >
              {t("studio.agents.delete")}
            </Button>
          </div>
        </div>

        <div className="studio-card__body">
          <div className="grid grid-cols-[180px_minmax(0,1fr)] gap-2.5">
            <div className="grid gap-1">
              <Label
                htmlFor="studio-agent-type"
                className="text-xs text-muted-foreground"
              >
                {t("studio.agents.type")}
              </Label>
              <Select
                items={STUDIO_AGENT_TYPE_OPTIONS.map((option) => ({
                  value: option.value,
                  label: option.label,
                }))}
                value={draft.agentType}
                onValueChange={(nextValue) => {
                  handleAgentTypeChange(nextValue as AgentType);
                }}
              >
                <SelectTrigger
                  id="studio-agent-type"
                  aria-label={t("studio.agents.type")}
                  className="w-full"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STUDIO_AGENT_TYPE_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid gap-1">
              <Label
                htmlFor="studio-agent-name"
                className="text-xs text-muted-foreground"
              >
                {t("studio.agents.name")}
              </Label>
              <Input
                id="studio-agent-name"
                aria-label={t("studio.agents.name")}
                value={draft.name}
                onChange={(event) => updateDraft({ name: event.target.value })}
              />
              {isNameTooLong ? (
                <p role="alert" className="text-xs text-destructive">
                  {t("studio.agents.nameTooLong")}
                </p>
              ) : null}
            </div>
          </div>

          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2.5">
            <StudioAgentCommandField
              command={draft.command}
              persistedCommand={profile.command}
              launchArgs={launchArgs}
              isTesting={isTesting}
              inlineCommandError={inlineCommandError}
              testSuccessMessage={
                testFeedback?.kind === "success" ? testFeedback.message : null
              }
              onCommandChange={(nextCommand) => {
                testRequestIdRef.current += 1;
                setIsTesting(false);
                setTestFeedback(null);
                updateDraft({ command: nextCommand });
              }}
              onTestCommand={() => void handleTestCommand()}
            />

            <div className="grid gap-1">
              <span className="text-xs text-muted-foreground">
                {t("studio.agents.displayMode")}
              </span>
              <div className="studio-seg-ctrl" role="group">
                <button
                  type="button"
                  className="studio-seg-ctrl__btn"
                  aria-pressed={profile.displayMode === "json"}
                  onClick={() => onChangeDisplayMode(profile, "json")}
                >
                  {t("studio.agents.displayModeStructured")}
                </button>
                <button
                  type="button"
                  className="studio-seg-ctrl__btn"
                  aria-pressed={profile.displayMode === "tui"}
                  onClick={() => onChangeDisplayMode(profile, "tui")}
                >
                  {t("studio.agents.displayModeTui")}
                </button>
              </div>
            </div>
          </div>

          {saveError ? (
            <p role="alert" className="text-xs text-destructive">
              {saveError}
            </p>
          ) : null}
        </div>
      </div>

      {/* 卡片 2：只读模型能力 */}
      <StudioAgentModelsCard
        profileId={profile.id}
        modelsState={modelsState}
        onReprobeModels={onReprobeModels}
      />

      {/* 卡片 3：终端集成（TUI Hook），仅 codex / grok / antigravity 渲染 */}
      {isTuiHookSupportedAgent(normalizedTypeForHook) ? (
        <StudioAgentTuiHookCard
          agent={normalizedTypeForHook}
          status={tuiHookStatus}
          onInstall={onInstallHook}
          onUninstall={onUninstallHook}
          onEnableCodexHooks={onEnableCodexHooks}
          onRecheck={onRecheckHooks}
        />
      ) : null}
    </div>
  );
}
