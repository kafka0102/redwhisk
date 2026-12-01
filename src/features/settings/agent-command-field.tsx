import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { useI18n } from "../../shared/i18n/i18n";

export interface CommandTestFeedback {
  kind: "success" | "error";
  message: string;
}

interface AgentCommandFieldProps {
  command: string;
  feedback: CommandTestFeedback | null;
  isTesting: boolean;
  isTestDisabled: boolean;
  onCommandChange: (nextCommand: string) => void;
  onTestCommand: () => void;
}

export function AgentCommandField({
  command,
  feedback,
  isTesting,
  isTestDisabled,
  onCommandChange,
  onTestCommand,
}: AgentCommandFieldProps) {
  const { messages, t } = useI18n();

  return (
    <div className="grid gap-1.5">
      <Label
        htmlFor="agent-profile-command"
        className="text-xs text-muted-foreground"
      >
        {messages.settings.command}
      </Label>
      <div className="agent-dialog__command-row">
        <Input
          id="agent-profile-command"
          aria-label={messages.settings.agentCommand}
          value={command}
          onChange={(event) => {
            onCommandChange(event.target.value);
          }}
        />
        <button
          className="issues-button agent-dialog__test-button"
          type="button"
          disabled={isTestDisabled}
          onClick={onTestCommand}
        >
          {isTesting
            ? messages.settings.commandTesting
            : messages.settings.commandTest}
        </button>
      </div>
      {feedback ? (
        <p
          role={feedback.kind === "error" ? "alert" : "status"}
          aria-label={t("settings.commandTestResult")}
          className={
            feedback.kind === "error"
              ? "text-xs text-destructive"
              : "text-xs text-muted-foreground"
          }
        >
          {feedback.message}
        </p>
      ) : null}
    </div>
  );
}
