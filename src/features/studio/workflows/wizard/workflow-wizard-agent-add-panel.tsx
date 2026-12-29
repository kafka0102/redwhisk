import { useState, type FormEvent, type ReactElement } from "react";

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
  getDisplayModeDefaults,
  resolveDisplayModeOnAgentTypeChange,
  type AgentDisplayMode,
} from "../../../../shared/agents/agent-display-mode";
import { isAgentProfileTypeVisible } from "../../../../shared/agents/agent-profile-visibility";
import type { AgentType } from "../../../../shared/agents/agent-type";
import { formatAgentTypeLabel } from "../../../../shared/agents/agent-visuals";
import type {
  AgentCommandCheckResult,
  AgentProfileRecord,
} from "../../../../shared/commands/agent-profile-commands";
import type { DiscoveredLocalAgentCli } from "../../../../shared/commands/studio-agent-commands";
import { useI18n } from "../../../../shared/i18n/i18n";

const ALL_MANUAL_AGENT_TYPES: readonly AgentType[] = [
  "codex",
  "claude",
  "opencode",
  "grok",
  "deepseek",
  "antigravity",
];

const MANUAL_AGENT_TYPES: readonly AgentType[] = ALL_MANUAL_AGENT_TYPES.filter(
  isAgentProfileTypeVisible,
);

export interface WorkflowWizardAgentAddPanelProps {
  unconfiguredClis: readonly DiscoveredLocalAgentCli[];
  manualTestResult: AgentCommandCheckResult | null;
  manualTestError: string | null;
  manualAgentError: string | null;
  onAddDiscoveredCli: (cli: DiscoveredLocalAgentCli) => Promise<unknown>;
  onTestManualAgentCommand: (input: {
    agentType: AgentType;
    command: string;
  }) => Promise<unknown>;
  onCreateManualAgent: (input: {
    agentType: AgentType;
    name: string;
    command: string;
    displayMode: AgentDisplayMode;
  }) => Promise<AgentProfileRecord | null>;
}

export function WorkflowWizardAgentAddPanel({
  unconfiguredClis,
  manualTestResult,
  manualTestError,
  manualAgentError,
  onAddDiscoveredCli,
  onTestManualAgentCommand,
  onCreateManualAgent,
}: WorkflowWizardAgentAddPanelProps): ReactElement {
  const { t } = useI18n();
  const [agentType, setAgentType] = useState<AgentType>("codex");
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [displayMode, setDisplayMode] = useState<AgentDisplayMode>("json");
  const [isTestingCommand, setIsTestingCommand] = useState(false);
  const [isSavingManual, setIsSavingManual] = useState(false);

  const canSwitchDisplayMode = getDisplayModeDefaults(agentType).canSwitch;

  async function handleTestCommand(): Promise<void> {
    setIsTestingCommand(true);
    try {
      await onTestManualAgentCommand({ agentType, command: command.trim() });
    } finally {
      setIsTestingCommand(false);
    }
  }

  async function handleCreateManual(event: FormEvent): Promise<void> {
    event.preventDefault();
    const trimmedName = name.trim();
    const trimmedCommand = command.trim();
    if (!trimmedName || !trimmedCommand) return;
    setIsSavingManual(true);
    try {
      const created = await onCreateManualAgent({
        agentType,
        name: trimmedName,
        command: trimmedCommand,
        displayMode,
      });
      if (created) {
        setName("");
        setCommand("");
      }
    } finally {
      setIsSavingManual(false);
    }
  }

  return (
    <section className="grid min-w-0 gap-4 rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface-panel)] p-4">
      <div className="grid min-w-0 gap-2">
        <Label>{t("studio.workflows.wizard.discoveredClisTitle")}</Label>
        {unconfiguredClis.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {t("studio.workflows.wizard.discoveredClisEmpty")}
          </p>
        ) : (
          <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-2">
            {unconfiguredClis.map((cli) => (
              <div
                key={`${cli.agentType}-${cli.command}`}
                className="flex items-center justify-between gap-2 rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[13px] font-medium">
                    <span className="truncate">{cli.displayName}</span>
                    <Badge variant="outline">
                      {formatAgentTypeLabel(cli.agentType)}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-2 text-[11.5px] text-muted-foreground">
                    <span className="truncate font-mono">{cli.command}</span>
                    {cli.version ? <span>{cli.version}</span> : null}
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void onAddDiscoveredCli(cli)}
                >
                  {t("studio.workflows.wizard.addDiscoveredCli")}
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      <form
        onSubmit={(event) => void handleCreateManual(event)}
        className="grid gap-3 border-t border-[var(--color-border)] pt-3"
      >
        <Label>{t("studio.workflows.wizard.manualAgentTitle")}</Label>
        <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="wizard-agent-type">
              {t("studio.workflows.wizard.manualAgentTypeLabel")}
            </Label>
            <Select
              value={agentType}
              onValueChange={(nextValue) => {
                const nextType = nextValue as AgentType;
                setAgentType(nextType);
                setDisplayMode((curr) =>
                  resolveDisplayModeOnAgentTypeChange(nextType, curr),
                );
              }}
            >
              <SelectTrigger
                id="wizard-agent-type"
                aria-label={t("studio.workflows.wizard.manualAgentTypeLabel")}
                className="w-full"
              >
                <SelectValue>{formatAgentTypeLabel(agentType)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {MANUAL_AGENT_TYPES.map((typeOption) => (
                  <SelectItem key={typeOption} value={typeOption}>
                    {formatAgentTypeLabel(typeOption)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="wizard-agent-display-mode">
              {t("studio.workflows.wizard.manualAgentDisplayModeLabel")}
            </Label>
            <Select
              value={displayMode}
              disabled={!canSwitchDisplayMode}
              onValueChange={(nextValue) =>
                setDisplayMode(nextValue as AgentDisplayMode)
              }
            >
              <SelectTrigger
                id="wizard-agent-display-mode"
                aria-label={t(
                  "studio.workflows.wizard.manualAgentDisplayModeLabel",
                )}
                className="w-full"
              >
                <SelectValue>
                  {displayMode === "tui"
                    ? t("studio.workflows.wizard.manualDisplayModeTui")
                    : t("studio.workflows.wizard.manualDisplayModeJson")}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="json">
                  {t("studio.workflows.wizard.manualDisplayModeJson")}
                </SelectItem>
                <SelectItem value="tui">
                  {t("studio.workflows.wizard.manualDisplayModeTui")}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="wizard-agent-name">
              {t("studio.workflows.wizard.manualAgentNameLabel")}
            </Label>
            <Input
              id="wizard-agent-name"
              value={name}
              placeholder={t(
                "studio.workflows.wizard.manualAgentNamePlaceholder",
              )}
              onChange={(event) => setName(event.target.value)}
            />
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="wizard-agent-command">
              {t("studio.workflows.wizard.manualAgentCommandLabel")}
            </Label>
            <Input
              id="wizard-agent-command"
              value={command}
              placeholder={t(
                "studio.workflows.wizard.manualAgentCommandPlaceholder",
              )}
              onChange={(event) => setCommand(event.target.value)}
            />
          </div>
        </div>

        {manualTestResult ? (
          <p className="text-xs text-[var(--color-success)]">
            {t("studio.workflows.wizard.testCommandPassed", {
              detail:
                manualTestResult.versionOutput || manualTestResult.command,
            })}
          </p>
        ) : null}
        {manualTestError ? (
          <p role="alert" className="text-xs text-[var(--color-danger)]">
            {manualTestError}
          </p>
        ) : null}
        {manualAgentError ? (
          <p role="alert" className="text-xs text-[var(--color-danger)]">
            {manualAgentError}
          </p>
        ) : null}

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!command.trim() || isTestingCommand}
            onClick={() => void handleTestCommand()}
          >
            {isTestingCommand
              ? t("studio.workflows.wizard.testingCommand")
              : t("studio.workflows.wizard.testCommand")}
          </Button>
          <Button
            type="submit"
            size="sm"
            disabled={!name.trim() || !command.trim() || isSavingManual}
          >
            {t("studio.workflows.wizard.submitManualAgent")}
          </Button>
        </div>
      </form>
    </section>
  );
}
