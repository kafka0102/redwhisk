import { Check, X } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from "react";

import { Input } from "@/components/ui/input";
import { useI18n } from "../../shared/i18n/i18n";

function isImeComposingEvent(event: KeyboardEvent<HTMLInputElement>): boolean {
  return (
    event.nativeEvent.isComposing ||
    event.keyCode === 229 ||
    event.key === "Process" ||
    event.key === "Unidentified"
  );
}

export interface SidebarSessionTitleEditorProps {
  initialTitle: string;
  isActive: boolean;
  onCancel: () => void;
  onCommit: (nextTitle: string) => Promise<void>;
}

export function SidebarSessionTitleEditor({
  initialTitle,
  isActive,
  onCancel,
  onCommit,
}: SidebarSessionTitleEditorProps): ReactElement {
  const { messages } = useI18n();
  const [draftTitle, setDraftTitle] = useState(initialTitle);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const isBlurArmedRef = useRef(false);
  const skipBlurRef = useRef(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  function handleCancel() {
    skipBlurRef.current = true;
    onCancel();
  }

  async function handleCommit() {
    if (isSubmitting) {
      return;
    }
    const trimmed = draftTitle.trim();
    if (!trimmed || trimmed === initialTitle.trim()) {
      handleCancel();
      return;
    }

    skipBlurRef.current = true;
    setIsSubmitting(true);
    try {
      await onCommit(trimmed);
    } catch {
      skipBlurRef.current = false;
      inputRef.current?.focus();
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div
      className={`sw-session-item sw-session-item--editing${isActive ? " is-active" : ""}`}
    >
      <div className="sw-session-edit-row">
        <Input
          ref={inputRef}
          aria-label={messages.agentsFeature.sessionTitleField}
          autoFocus
          className="sw-session-edit-input"
          disabled={isSubmitting}
          value={draftTitle}
          onChange={(event) => setDraftTitle(event.target.value)}
          onFocus={() => {
            isBlurArmedRef.current = true;
          }}
          onBlur={() => {
            if (!isBlurArmedRef.current || skipBlurRef.current) {
              return;
            }
            void handleCommit();
          }}
          onKeyDown={(event) => {
            if (isImeComposingEvent(event)) {
              return;
            }
            if (event.key === "Enter") {
              event.preventDefault();
              void handleCommit();
            } else if (event.key === "Escape") {
              event.preventDefault();
              handleCancel();
            }
          }}
        />
        <button
          aria-label={messages.agentsFeature.saveSessionTitle}
          className="sw-session-edit-action"
          disabled={isSubmitting}
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            void handleCommit();
          }}
        >
          <Check aria-hidden="true" size={13} strokeWidth={2} />
        </button>
        <button
          aria-label={messages.agentsFeature.cancelSessionTitleEdit}
          className="sw-session-edit-action"
          disabled={isSubmitting}
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={handleCancel}
        >
          <X aria-hidden="true" size={13} strokeWidth={2} />
        </button>
      </div>
    </div>
  );
}
