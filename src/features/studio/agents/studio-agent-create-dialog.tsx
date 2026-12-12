import { useState, type FormEvent, type ReactElement } from "react";

import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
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
} from "../../../shared/agents/agent-display-mode";
import { getDefaultAgentCommand } from "../../../shared/agents/agent-metadata";
import type { AgentType } from "../../../shared/agents/agent-type";
import type { AgentDisplayMode } from "../../../shared/commands/agent-profile-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import {
  AGENT_NAME_MAX_LENGTH,
  STUDIO_AGENT_TYPE_OPTIONS,
} from "./studio-agent-constants";

interface StudioAgentCreateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (input: {
    agentType: AgentType;
    name: string;
    command: string;
    displayMode: AgentDisplayMode;
  }) => Promise<unknown>;
}

export function StudioAgentCreateDialog({
  open,
  onOpenChange,
  onCreate,
}: StudioAgentCreateDialogProps): ReactElement {
  const { t } = useI18n();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-label={t("studio.agents.createDialogTitle")}
        className="sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>{t("studio.agents.createDialogTitle")}</DialogTitle>
        </DialogHeader>
        {open ? (
          <CreateAgentForm
            onCancel={() => onOpenChange(false)}
            onCreate={onCreate}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function CreateAgentForm({
  onCancel,
  onCreate,
}: {
  onCancel: () => void;
  onCreate: StudioAgentCreateDialogProps["onCreate"];
}): ReactElement {
  const { t } = useI18n();
  const [agentType, setAgentType] = useState<AgentType>("claude");
  const [name, setName] = useState("");
  const [command, setCommand] = useState(() =>
    getDefaultAgentCommand("claude"),
  );
  const [displayMode, setDisplayMode] = useState<AgentDisplayMode>(
    () => getDisplayModeDefaults("claude").defaultMode,
  );
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const trimmedName = name.trim();
  const trimmedCommand = command.trim();
  const isNameTooLong = trimmedName.length > AGENT_NAME_MAX_LENGTH;
  const isSubmitDisabled =
    isSaving ||
    trimmedName.length === 0 ||
    trimmedCommand.length === 0 ||
    isNameTooLong;

  function handleAgentTypeChange(nextType: AgentType) {
    setAgentType(nextType);
    setCommand(getDefaultAgentCommand(nextType));
    setDisplayMode((curr) =>
      resolveDisplayModeOnAgentTypeChange(nextType, curr),
    );
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitDisabled) return;
    setIsSaving(true);
    setErrorMessage(null);
    try {
      await onCreate({
        agentType,
        name: trimmedName,
        command: trimmedCommand,
        displayMode,
      });
      onCancel();
    } catch (error: unknown) {
      setErrorMessage(getCommandErrorMessage(error, t));
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <form className="grid gap-3" onSubmit={(e) => void handleSubmit(e)}>
      <div className="grid gap-1">
        <Label
          htmlFor="create-agent-type"
          className="text-xs text-muted-foreground"
        >
          {t("studio.agents.type")}
        </Label>
        <Select
          items={STUDIO_AGENT_TYPE_OPTIONS.map((option) => ({
            value: option.value,
            label: option.label,
          }))}
          value={agentType}
          onValueChange={(nextValue) => {
            handleAgentTypeChange(nextValue as AgentType);
          }}
        >
          <SelectTrigger
            id="create-agent-type"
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
          htmlFor="create-agent-name"
          className="text-xs text-muted-foreground"
        >
          {t("studio.agents.name")}
        </Label>
        <Input
          id="create-agent-name"
          aria-label={t("studio.agents.name")}
          placeholder={t("studio.agents.namePlaceholder")}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        {isNameTooLong ? (
          <p role="alert" className="text-xs text-destructive">
            {t("studio.agents.nameTooLong")}
          </p>
        ) : null}
      </div>

      <div className="grid gap-1">
        <Label
          htmlFor="create-agent-command"
          className="text-xs text-muted-foreground"
        >
          {t("studio.agents.command")}
        </Label>
        <Input
          id="create-agent-command"
          aria-label={t("studio.agents.command")}
          className="font-mono"
          value={command}
          onChange={(event) => setCommand(event.target.value)}
        />
      </div>

      <div className="grid gap-1">
        <Label
          htmlFor="create-agent-display-mode"
          className="text-xs text-muted-foreground"
        >
          {t("studio.agents.displayMode")}
        </Label>
        <Select
          items={[
            {
              value: "json",
              label: t("studio.agents.displayModeStructured"),
            },
            {
              value: "tui",
              label: t("studio.agents.displayModeTui"),
            },
          ]}
          value={displayMode}
          onValueChange={(nextValue) => {
            setDisplayMode(nextValue as AgentDisplayMode);
          }}
        >
          <SelectTrigger
            id="create-agent-display-mode"
            aria-label={t("studio.agents.displayMode")}
            className="w-full"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="json">
              {t("studio.agents.displayModeStructured")}
            </SelectItem>
            <SelectItem value="tui">
              {t("studio.agents.displayModeTui")}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>

      {errorMessage ? (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage}
        </p>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t("studio.agents.createCancel")}
        </Button>
        <Button type="submit" disabled={isSubmitDisabled}>
          {isSaving
            ? t("studio.agents.creating")
            : t("studio.agents.createSubmit")}
        </Button>
      </DialogFooter>
    </form>
  );
}
