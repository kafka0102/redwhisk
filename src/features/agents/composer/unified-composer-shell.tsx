import type {
  CompositionEvent,
  KeyboardEvent,
  ReactNode,
  RefObject,
} from "react";
import { CornerDownRight } from "lucide-react";

import { Textarea } from "@/components/ui";
import { useI18n } from "../../../shared/i18n/i18n";
import { ComposerAttachments } from "./composer-attachments";
import {
  ComposerTriggerMenu,
  type ComposerTriggerMenuProps,
} from "./composer-trigger-menu";
import type { ComposerAttachment } from "./composer-types";

/** textarea 最大高度（px），超过后内部滚动而非无限撑高。 */
const TEXTAREA_MAX_HEIGHT_PX = 160;

export interface UnifiedComposerErrorItem {
  id: string;
  text: string;
  role?: "status" | "alert";
}

export interface UnifiedComposerShellProps {
  /** 可选插话目标名称；非空（非纯空白）时顶部渲染 `.composer-steer-bar`。 */
  steerTargetName?: string | null;
  triggerMenuProps: ComposerTriggerMenuProps;
  /** 可选顶部队列槽位（如 AgentComposer 排队追问 chip）。 */
  headerSlot?: ReactNode;
  attachments: ComposerAttachment[];
  onRemoveAttachment: (id: string) => void;
  showSavedAttachmentHint?: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  text: string;
  placeholder: string;
  onTextareaChange: (nextValue: string, selectionStart: number | null) => void;
  onSyncCursor: () => void;
  onCompositionStart: (event: CompositionEvent<HTMLTextAreaElement>) => void;
  onCompositionEnd: (event: CompositionEvent<HTMLTextAreaElement>) => void;
  onTextareaKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  isReadOnly?: boolean;
  readOnlyReason?: string | null;
  errors?: readonly UnifiedComposerErrorItem[];
  toastMessage?: string | null;
  controls: ReactNode;
  className?: string;
}

/**
 * 全场景统一 Composer 外壳（`.agents-composer.rw-composer`）：
 * 封装可选插话提示条、触发菜单、队列槽位、附件芯片栏、输入区、状态/错误提示与底部控制行。
 */
export function UnifiedComposerShell({
  steerTargetName,
  triggerMenuProps,
  headerSlot,
  attachments,
  onRemoveAttachment,
  showSavedAttachmentHint = true,
  textareaRef,
  text,
  placeholder,
  onTextareaChange,
  onSyncCursor,
  onCompositionStart,
  onCompositionEnd,
  onTextareaKeyDown,
  isReadOnly = false,
  readOnlyReason,
  errors,
  toastMessage,
  controls,
  className,
}: UnifiedComposerShellProps) {
  const { messages, t } = useI18n();
  const trimmedSteerTarget =
    typeof steerTargetName === "string" ? steerTargetName.trim() : "";
  const formClassName = className
    ? `agents-composer rw-composer ${className}`
    : "agents-composer rw-composer";

  return (
    <form
      className={formClassName}
      aria-label={messages.agentsFeature.messageInputForm}
      onSubmit={(event) => {
        // 防御：拦截表单默认提交，提交统一由发送按钮或 textarea 快捷键触发。
        event.preventDefault();
      }}
    >
      {trimmedSteerTarget !== "" ? (
        <div className="composer-steer-bar" role="status">
          <span className="composer-steer-bar__tag">
            <CornerDownRight aria-hidden="true" size={12} strokeWidth={2} />
            <span>
              {t("agentsFeature.composerSteerTarget", {
                target: trimmedSteerTarget,
              })}
            </span>
          </span>
          <span className="composer-steer-bar__hint">
            {t("agentsFeature.composerSteerHint")}
          </span>
        </div>
      ) : null}

      <ComposerTriggerMenu {...triggerMenuProps} />

      {headerSlot}

      <ComposerAttachments
        attachments={attachments}
        onRemove={onRemoveAttachment}
        showSavedHint={showSavedAttachmentHint}
      />

      <Textarea
        ref={textareaRef}
        className="agents-composer__textarea"
        aria-label={messages.agentsFeature.messageInput}
        placeholder={placeholder}
        value={text}
        onChange={(event) =>
          onTextareaChange(event.target.value, event.target.selectionStart)
        }
        onClick={onSyncCursor}
        onKeyUp={onSyncCursor}
        onSelect={onSyncCursor}
        onCompositionStart={onCompositionStart}
        onCompositionEnd={onCompositionEnd}
        onKeyDown={onTextareaKeyDown}
        disabled={isReadOnly}
        rows={3}
        style={{ maxHeight: TEXTAREA_MAX_HEIGHT_PX }}
      />

      {isReadOnly && readOnlyReason ? (
        <p className="agents-composer__notice" role="status">
          {readOnlyReason}
        </p>
      ) : null}

      {errors?.map((errorItem) => (
        <p
          key={errorItem.id}
          className="agents-composer__error"
          role={errorItem.role ?? "status"}
        >
          {errorItem.text}
        </p>
      ))}

      {toastMessage ? (
        <div
          className="agents-composer__toast"
          role="status"
          aria-live="polite"
        >
          {toastMessage}
        </div>
      ) : null}

      {controls}
    </form>
  );
}
