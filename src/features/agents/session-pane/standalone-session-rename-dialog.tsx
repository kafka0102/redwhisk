import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
} from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useI18n } from "../../../shared/i18n/i18n";

export interface StandaloneSessionRenameDialogProps {
  open: boolean;
  initialTitle: string;
  isSubmitting: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (nextTitle: string) => Promise<void> | void;
}

export function StandaloneSessionRenameDialog({
  open,
  initialTitle,
  isSubmitting,
  onOpenChange,
  onSubmit,
}: StandaloneSessionRenameDialogProps): ReactElement {
  const { messages, t } = useI18n();
  const [draftTitle, setDraftTitle] = useState(initialTitle);
  const [prevOpen, setPrevOpen] = useState(open);
  const inputRef = useRef<HTMLInputElement | null>(null);

  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setDraftTitle(initialTitle);
    }
  }

  useEffect(() => {
    if (!open) {
      return;
    }
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  const trimmedTitle = draftTitle.trim();
  const isSubmitDisabled =
    isSubmitting ||
    trimmedTitle.length === 0 ||
    trimmedTitle === initialTitle.trim();

  async function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitDisabled) {
      return;
    }
    try {
      await onSubmit(trimmedTitle);
      onOpenChange(false);
    } catch {
      // 错误提示由上层统一处理，保留弹窗以便重试或取消。
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false}>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            void handleFormSubmit(event);
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {t("agentsFeature.renameSessionDialogTitle")}
            </DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label
              className="text-xs font-normal text-muted-foreground"
              htmlFor="standalone-session-rename-input"
            >
              {messages.agentsFeature.sessionTitleField}
            </Label>
            <Input
              ref={inputRef}
              id="standalone-session-rename-input"
              aria-label={messages.agentsFeature.sessionTitleField}
              autoFocus
              disabled={isSubmitting}
              value={draftTitle}
              onChange={(event) => setDraftTitle(event.target.value)}
            />
          </div>
          <DialogFooter>
            <Button
              disabled={isSubmitting}
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              {t("agentsFeature.renameSessionCancel")}
            </Button>
            <Button disabled={isSubmitDisabled} type="submit">
              {t("agentsFeature.renameSessionSave")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
