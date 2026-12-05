import type { FormEvent } from "react";
import { useEffect, useRef, useState } from "react";
import type { TFunction } from "i18next";

import {
  AGENT_PROFILE_LIMIT_PER_SCOPE,
  saveAgentProfile,
  testAgentCommand,
  type AgentCommandCheckResult,
  type AgentDisplayMode,
  type AgentProfileRecord,
  type AgentScope,
  type AgentType,
} from "./settings-commands";
import {
  getDisplayModeDefaults,
  resolveDisplayModeOnAgentTypeChange,
} from "./agent-display-mode";
import { SearchableSelect } from "./searchable-select";
import {
  AgentCommandField,
  type CommandTestFeedback,
} from "./agent-command-field";
import {
  formatAgentDisplayName,
  getDefaultAgentCommand,
  normalizeIpcAgentType,
} from "../../shared/agents/agent-metadata";
import { getCommandErrorMessage } from "../../shared/commands/command-error";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { useI18n } from "../../shared/i18n/i18n";
import { toast } from "../../shared/toast";
import { isAgentProfileTypeVisible } from "../../shared/agents/agent-profile-visibility";

// ADR-0020 / ADR-0048 / ADR-0060 / ADR-0063：表单可选 agentType。
// claude_code 是前端 UI 别名（agent-visuals 视作 Claude），不在新建表单暴露。
const ALL_AGENT_TYPE_OPTIONS = [
  { value: "codex", label: "Codex" },
  { value: "claude", label: "Claude Code" },
  { value: "opencode", label: "OpenCode" },
  { value: "grok", label: "Grok" },
  { value: "deepseek", label: "DeepSeek" },
  { value: "antigravity", label: "Antigravity" },
] as const satisfies ReadonlyArray<{ value: AgentType; label: string }>;
const AGENT_TYPE_OPTIONS = ALL_AGENT_TYPE_OPTIONS.filter((option) =>
  isAgentProfileTypeVisible(option.value),
);

// ADR-0020 决策 10：name 上限 20 字符（label 是 15，别混淆）。
const AGENT_NAME_MAX_LENGTH = 20;

interface AgentProfileFormProps {
  mode: "create" | "edit";
  scope: AgentScope;
  projectId: number | null;
  profile?: AgentProfileRecord | null;
  scopeProfileCounts?: Record<AgentScope, number>;
  onCancel: () => void;
  onSaved: (profile: AgentProfileRecord) => void;
}

export function AgentProfileForm({
  mode,
  scope,
  projectId,
  profile,
  scopeProfileCounts = { global: 0, project: 0 },
  onCancel,
  onSaved,
}: AgentProfileFormProps) {
  const { messages, t } = useI18n();
  const initialAgentType = normalizeIpcAgentType(profile?.agentType ?? "codex");
  const [name, setName] = useState(() => profile?.name ?? "");
  const [agentType, setAgentType] = useState<AgentType>(() => initialAgentType);
  const [command, setCommand] = useState(
    () => profile?.command ?? getDefaultAgentCommand(initialAgentType),
  );
  const [scopeValue, setScopeValue] = useState<AgentScope>(() => {
    if (profile?.scope) return profile.scope;
    if (projectId === null) return "global";
    const globalFull =
      scopeProfileCounts.global >= AGENT_PROFILE_LIMIT_PER_SCOPE &&
      scopeProfileCounts.project < AGENT_PROFILE_LIMIT_PER_SCOPE;
    return globalFull ? "project" : scope;
  });
  const [modeValue] = useState(() => profile?.mode ?? "full-access");
  const [dangerous] = useState(() => profile?.dangerous ?? true);
  const [promptTemplate] = useState(() => profile?.promptTemplate ?? "");
  // ADR-0020：displayMode/enabled。回填优先 profile，其次按 agentType 默认。
  const [displayMode, setDisplayMode] = useState<AgentDisplayMode>(() => {
    if (profile?.displayMode) return profile.displayMode;
    return getDisplayModeDefaults(initialAgentType).defaultMode;
  });
  const [enabled, setEnabled] = useState<boolean>(
    () => profile?.enabled ?? true,
  );
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [commandTestFeedback, setCommandTestFeedback] =
    useState<CommandTestFeedback | null>(null);
  const [isTesting, setIsTesting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const userModifiedCommandOrTypeRef = useRef(false);
  const testRequestIdRef = useRef(0);

  useEffect(() => {
    if (!profile) return;

    const profileCommand = profile.command.trim();
    if (profileCommand.length === 0 || !/[\\/]/.test(profileCommand)) {
      return;
    }

    const commandName = toCommandName(profileCommand);
    if (commandName === profileCommand) {
      return;
    }

    let isMounted = true;
    void testAgentCommand({
      agentType: normalizeIpcAgentType(profile.agentType),
      command: commandName,
    })
      .then(() => {
        if (!isMounted || userModifiedCommandOrTypeRef.current) return;
        setCommand(commandName);
      })
      .catch(() => {
        if (!isMounted) return;
      });

    return () => {
      isMounted = false;
    };
  }, [profile]);

  function handleAgentTypeChange(nextAgentType: AgentType) {
    if (nextAgentType === agentType) {
      return;
    }
    userModifiedCommandOrTypeRef.current = true;
    testRequestIdRef.current += 1;
    setIsTesting(false);
    setCommandTestFeedback(null);
    setStatusMessage(null);
    setAgentType(nextAgentType);
    setCommand(getDefaultAgentCommand(nextAgentType));
    // 切 agentType 时同步调整 displayMode（全部 provider 均可切换，保留已有 tui）。
    setDisplayMode((current) =>
      resolveDisplayModeOnAgentTypeChange(nextAgentType, current),
    );
  }

  async function handleTestCommand() {
    const requestId = ++testRequestIdRef.current;
    setIsTesting(true);
    setStatusMessage(null);
    setCommandTestFeedback(null);

    try {
      const testedCommand = command.trim();
      const normalizedType = normalizeIpcAgentType(agentType);
      const result = await testAgentCommand({
        agentType: normalizedType,
        command: testedCommand,
      });
      if (requestId !== testRequestIdRef.current) {
        return;
      }

      const message = formatCommandTestSuccessMessage({
        result,
        fallbackAgentType: normalizedType,
        testedCommand,
        t,
      });
      setCommandTestFeedback({ kind: "success", message });
      toast.success(message);
    } catch (error: unknown) {
      if (requestId !== testRequestIdRef.current) {
        return;
      }
      const message = getCommandErrorMessage(error, t);
      setCommandTestFeedback({ kind: "error", message });
      toast.error(message);
    } finally {
      if (requestId === testRequestIdRef.current) {
        setIsTesting(false);
      }
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // isNameTooLong 已在 isSubmitDisabled 中拦截，但 submit 仍可能被键盘 Enter
    // 触发；这里再保护一次以匹配表单契约。
    if (trimmedName.length > AGENT_NAME_MAX_LENGTH) {
      return;
    }

    setIsSaving(true);
    setStatusMessage(null);

    try {
      const effectiveProjectId = scopeValue === "project" ? projectId : null;
      const savedProfile = await saveAgentProfile({
        id: profile?.id,
        name,
        agentType,
        command,
        scope: scopeValue,
        projectId: effectiveProjectId,
        mode: modeValue,
        dangerous,
        defaultSkill: "",
        promptTemplate,
        displayMode,
        enabled,
      });
      onSaved(savedProfile);
    } catch (error: unknown) {
      setStatusMessage(getCommandErrorMessage(error, t));
    } finally {
      setIsSaving(false);
    }
  }

  const trimmedName = name.trim();
  const trimmedCommand = command.trim();
  const isNameTooLong = trimmedName.length > AGENT_NAME_MAX_LENGTH;
  const nameError = isNameTooLong ? messages.settings.agentNameTooLong : null;
  const selectedScopeProfileCount = scopeProfileCounts[scopeValue];
  const isScopeAtCapacity =
    selectedScopeProfileCount >= AGENT_PROFILE_LIMIT_PER_SCOPE &&
    (mode === "create" || profile?.scope !== scopeValue);
  const isSubmitDisabled =
    isSaving ||
    trimmedName.length === 0 ||
    trimmedCommand.length === 0 ||
    isNameTooLong ||
    isScopeAtCapacity;

  const dialogTitle =
    mode === "create"
      ? messages.settings.newAgent
      : messages.settings.editAgent;

  const displayModeDefaults = getDisplayModeDefaults(agentType);
  const displayModeOptions: ReadonlyArray<{
    value: AgentDisplayMode;
    label: string;
  }> = [
    { value: "json", label: messages.settings.displayModeJson },
    { value: "tui", label: messages.settings.displayModeTui },
  ];

  return (
    <div
      className="issue-dialog-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onCancel();
        }
      }}
    >
      <form
        className="issue-dialog issue-dialog--compact"
        aria-label={dialogTitle}
        aria-modal="true"
        role="dialog"
        onSubmit={handleSubmit}
      >
        <div className="issue-dialog__header">
          <h3>{dialogTitle}</h3>
          <button
            aria-label={messages.settings.close}
            className="issue-dialog__close"
            type="button"
            onClick={onCancel}
          >
            &times;
          </button>
        </div>

        <div className="agent-dialog__body">
          <div className="grid gap-1.5">
            <Label
              htmlFor="agent-profile-name"
              className="text-xs text-muted-foreground"
            >
              {messages.settings.name}
            </Label>
            <Input
              id="agent-profile-name"
              aria-label={messages.settings.agentProfileName}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
            {nameError ? (
              <span role="alert" className="text-xs text-destructive">
                {nameError}
              </span>
            ) : null}
          </div>

          <FormSelectField
            id="agent-profile-type"
            label={messages.settings.type}
            ariaLabel={messages.settings.agentTypeLabel}
            value={agentType}
            options={AGENT_TYPE_OPTIONS.map((option) => ({
              value: option.value,
              label: option.label,
            }))}
            onValueChange={handleAgentTypeChange}
          />

          <AgentCommandField
            command={command}
            feedback={commandTestFeedback}
            isTesting={isTesting}
            isTestDisabled={
              isTesting || isSaving || trimmedCommand.length === 0
            }
            onCommandChange={(nextCommand) => {
              userModifiedCommandOrTypeRef.current = true;
              testRequestIdRef.current += 1;
              setIsTesting(false);
              setCommandTestFeedback(null);
              setCommand(nextCommand);
            }}
            onTestCommand={handleTestCommand}
          />

          {displayModeDefaults.canSwitch ? (
            <FormSelectField
              id="agent-profile-display-mode"
              label={messages.settings.displayMode}
              ariaLabel={messages.settings.displayMode}
              value={displayMode}
              options={displayModeOptions}
              onValueChange={setDisplayMode}
            />
          ) : null}

          <FormSelectField
            id="agent-profile-enabled"
            label={messages.settings.enabled}
            ariaLabel={messages.settings.enabled}
            value={enabled ? "true" : "false"}
            options={[
              { value: "true", label: messages.settings.enabledYes },
              { value: "false", label: messages.settings.enabledNo },
            ]}
            onValueChange={(value) => {
              setEnabled(value === "true");
            }}
          />

          <SearchableSelect
            label={messages.settings.scope}
            ariaLabel={messages.settings.scope}
            value={scopeValue}
            options={
              projectId === null
                ? [{ value: "global", label: messages.settings.globalScope }]
                : [
                    { value: "global", label: messages.settings.globalScope },
                    { value: "project", label: messages.settings.projectScope },
                  ]
            }
            onChange={(nextScope) => setScopeValue(nextScope as AgentScope)}
          />
        </div>

        {statusMessage ? (
          <p
            className="issue-dialog__status"
            role="status"
            aria-label={messages.settings.status}
          >
            {statusMessage}
          </p>
        ) : null}

        {isScopeAtCapacity ? (
          <p
            className="issue-dialog__status"
            role="alert"
            aria-label={messages.settings.status}
          >
            {t("settings.agentProfileLimitReached")}
          </p>
        ) : null}

        <div className="issue-dialog__footer issue-dialog__footer--end">
          <button
            className="issues-button issues-button--primary"
            type="submit"
            disabled={isSubmitDisabled}
          >
            {isSaving ? messages.settings.saving : messages.settings.save}
          </button>
        </div>
      </form>
    </div>
  );
}

function FormSelectField<T extends string>({
  id,
  label,
  ariaLabel,
  value,
  options,
  onValueChange,
}: {
  id: string;
  label: string;
  ariaLabel: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onValueChange: (value: T) => void;
}) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </Label>
      <Select
        items={options.map((option) => ({
          value: option.value,
          label: option.label,
        }))}
        value={value}
        onValueChange={(nextValue) => {
          onValueChange(nextValue as T);
        }}
      >
        <SelectTrigger id={id} aria-label={ariaLabel} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function formatCommandTestSuccessMessage({
  result,
  fallbackAgentType,
  testedCommand,
  t,
}: {
  result: AgentCommandCheckResult;
  fallbackAgentType: AgentType;
  testedCommand: string;
  t: TFunction;
}): string {
  const verifiedAgentName = formatAgentDisplayName(
    result.detectedAgentType ?? fallbackAgentType,
  );
  const versionOutput = result.versionOutput?.trim();
  if (versionOutput) {
    return t("settings.commandVerifiedWithVersion", {
      agentName: verifiedAgentName,
      versionOutput,
    });
  }
  return t("settings.commandVerified", {
    agentName: verifiedAgentName,
    commandName: toCommandName(testedCommand),
  });
}

function toCommandName(commandPath: string): string {
  const trimmedCommand = commandPath.trim();
  if (trimmedCommand.length === 0) return "";
  const normalizedCommand = trimmedCommand.replace(/\\/g, "/");
  const commandParts = normalizedCommand.split("/").filter(Boolean);
  return commandParts[commandParts.length - 1] ?? trimmedCommand;
}
