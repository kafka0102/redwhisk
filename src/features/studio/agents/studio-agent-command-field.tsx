import { Copy, Info } from "lucide-react";
import { useState, type ReactElement } from "react";

import {
  Button,
  Input,
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui";
import { copyTextToClipboard } from "../../../shared/commands/copy-text-to-clipboard";
import { useI18n } from "../../../shared/i18n/i18n";
import { toast } from "../../../shared/toast";

interface StudioAgentCommandFieldProps {
  command: string;
  persistedCommand: string;
  launchArgs: readonly string[];
  isTesting: boolean;
  inlineCommandError: string | null;
  testSuccessMessage: string | null;
  onCommandChange: (nextCommand: string) => void;
  onTestCommand: () => void;
}

export function StudioAgentCommandField({
  command,
  persistedCommand,
  launchArgs,
  isTesting,
  inlineCommandError,
  testSuccessMessage,
  onCommandChange,
  onTestCommand,
}: StudioAgentCommandFieldProps): ReactElement {
  const { t } = useI18n();
  const [copiedArgs, setCopiedArgs] = useState(false);

  const trimmedCommand = command.trim();
  const fullLaunchCommand = `${trimmedCommand || persistedCommand} ${launchArgs.join(" ")}`;

  async function handleCopyLaunchArgs() {
    const ok = await copyTextToClipboard(fullLaunchCommand);
    if (ok) {
      setCopiedArgs(true);
      toast.success(t("studio.agents.copySuccess"));
    } else {
      toast.error(t("studio.agents.copyFailed"));
    }
  }

  return (
    <div className="grid gap-1">
      <div className="flex items-center gap-1.5">
        <Label
          htmlFor="studio-agent-command"
          className="text-xs text-muted-foreground"
        >
          {t("studio.agents.command")}
        </Label>
        {launchArgs.length > 0 ? (
          <Popover onOpenChange={() => setCopiedArgs(false)}>
            <PopoverTrigger
              render={
                <button
                  type="button"
                  className="studio-info-pop-trigger"
                  aria-label={t("studio.agents.viewLaunchArgs")}
                  title={t("studio.agents.viewLaunchArgs")}
                >
                  <Info className="size-3.5" aria-hidden="true" />
                </button>
              }
            />
            <PopoverContent align="start" className="w-96 max-w-[80vw]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-muted-foreground">
                  {t("studio.agents.defaultLaunchArgs")}
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => void handleCopyLaunchArgs()}
                >
                  <Copy className="mr-1 size-3" aria-hidden="true" />
                  {copiedArgs
                    ? t("studio.agents.copied")
                    : t("studio.agents.copy")}
                </Button>
              </div>
              <div className="studio-info-popover__cmd font-mono">
                {fullLaunchCommand}
              </div>
            </PopoverContent>
          </Popover>
        ) : null}
      </div>

      <div className="flex items-center gap-1.5">
        <Input
          id="studio-agent-command"
          aria-label={t("studio.agents.command")}
          className="min-w-0 flex-1 font-mono"
          value={command}
          onChange={(event) => onCommandChange(event.target.value)}
        />
        <Button
          type="button"
          variant="outline"
          disabled={isTesting || trimmedCommand.length === 0}
          onClick={onTestCommand}
        >
          {isTesting
            ? t("studio.agents.testingCommand")
            : t("studio.agents.testCommand")}
        </Button>
      </div>

      {inlineCommandError ? (
        <p role="alert" className="text-xs text-destructive">
          {inlineCommandError}
        </p>
      ) : testSuccessMessage ? (
        <p role="status" className="text-xs text-muted-foreground">
          {testSuccessMessage}
        </p>
      ) : null}
    </div>
  );
}
