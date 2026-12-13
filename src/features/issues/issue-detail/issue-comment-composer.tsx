import { Send } from "lucide-react";
import { useState, type FormEvent, type JSX, type KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";

import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import { addIssueComment } from "../issue-timeline-commands";

export function IssueCommentComposer({
  projectId,
  issueId,
  onSubmitted,
}: {
  projectId: number;
  issueId: number;
  onSubmitted?: () => void;
}): JSX.Element {
  const { t } = useI18n();
  const [body, setBody] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const trimmedBody = body.trim();
  const canSubmit = trimmedBody.length > 0 && !isSubmitting;

  async function submitComment(): Promise<void> {
    if (!canSubmit) {
      return;
    }
    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      await addIssueComment({
        projectId,
        issueId,
        body: trimmedBody,
      });
      setBody("");
      onSubmitted?.();
    } catch (error) {
      setErrorMessage(getCommandErrorMessage(error, t));
    } finally {
      setIsSubmitting(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void submitComment();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void submitComment();
    }
  }

  return (
    <form className="issue-comment-composer" onSubmit={handleSubmit}>
      <div className="issue-comment-composer__row">
        <textarea
          aria-label={t("issues.commentInputLabel")}
          className="issue-comment-composer__input"
          disabled={isSubmitting}
          placeholder={t("issues.commentPlaceholder")}
          rows={2}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        <Button
          className="issue-comment-composer__submit"
          disabled={!canSubmit}
          size="sm"
          type="submit"
        >
          <Send aria-hidden="true" size={14} strokeWidth={1.9} />
          <span>
            {isSubmitting
              ? t("issues.commentSubmitting")
              : t("issues.commentSubmit")}
          </span>
        </Button>
      </div>
      {errorMessage ? (
        <p className="issue-comment-composer__error" role="alert">
          {errorMessage}
        </p>
      ) : null}
    </form>
  );
}
