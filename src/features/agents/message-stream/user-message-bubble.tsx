// 用户消息气泡：文本折叠展示 + 右上角常驻复制按钮 + 可选附加内容槽位。
//
// 供实时消息流 `UserMessageCard` 与归档回看 `ReviewCardView` 共用，
// 保证两者在 5 行折叠、复制完整原文与成功/失败反馈上行为一致。

import { Check, Copy } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { cn } from "@/lib/utils";
import { copyTextToClipboard } from "../../../shared/commands/copy-text-to-clipboard";
import { useI18n } from "../../../shared/i18n/i18n";
import { toast } from "../../../shared/toast";
import { ExpandableText } from "../expandable-text";

// 用户消息可能是一次粘贴的长代码，默认 5 行折叠避免单条消息占据多个屏幕。
const DEFAULT_USER_MESSAGE_MAX_LINES = 5;
const COPY_FEEDBACK_DURATION_MS = 1_500;

export interface UserMessageBubbleProps {
  /** 用户消息原文（用于展示与复制到剪贴板）。 */
  text: string;
  /** 折叠时最多展示的行数；省略时默认 5 行。 */
  maxLines?: number;
  /** 可选气泡内附加内容（如实时流的图片缩略图区），渲染在正文下方。 */
  children?: ReactNode;
}

/** 带右上角复制按钮与长文折叠的用户消息气泡。 */
export function UserMessageBubble({
  text,
  maxLines = DEFAULT_USER_MESSAGE_MAX_LINES,
  children,
}: UserMessageBubbleProps) {
  const { messages, t } = useI18n();
  const [copied, setCopied] = useState(false);
  const isMountedRef = useRef(true);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const handleCopy = useCallback(async () => {
    const ok = await copyTextToClipboard(text);
    if (!isMountedRef.current) {
      return;
    }
    if (!ok) {
      toast.error(t("agentsFeature.copyFailed"));
      return;
    }
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    setCopied(true);
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopied(false);
    }, COPY_FEEDBACK_DURATION_MS);
  }, [t, text]);

  const hasText = text.trim().length > 0;

  return (
    <div
      className={cn(
        "agents-message__bubble agents-message__bubble--user",
        !hasText && "agents-message__bubble--user-attachments-only",
      )}
    >
      {hasText ? (
        <>
          <button
            type="button"
            className={cn(
              "agents-message__copy-btn",
              copied && "agents-message__copy-btn--copied",
            )}
            data-copied={copied ? "true" : "false"}
            aria-label={t("agentsFeature.copyUserMessage")}
            onClick={() => void handleCopy()}
          >
            {copied ? (
              <Check aria-hidden="true" size={12} strokeWidth={2} />
            ) : (
              <Copy aria-hidden="true" size={12} strokeWidth={1.8} />
            )}
          </button>
          <ExpandableText
            className="agents-message__text"
            text={text}
            maxLines={maxLines}
            expandLabel={messages.agentsFeature.expandUserMessage}
            collapseLabel={messages.agentsFeature.collapseUserMessage}
          />
        </>
      ) : null}
      {children}
    </div>
  );
}
