// 结构化消息流的简单展示子卡（思考、待办、错误、上下文压缩）。

import {
  AlertCircle,
  Check,
  ChevronDown,
  ListChecks,
  Sparkles,
} from "lucide-react";

import { useI18n } from "../../../shared/i18n/i18n";
import type { AgentTimelineItem } from "../agent-stream-types";

export function ReasoningCard({
  item,
  inProgress,
  thinkingLabel,
  settledLabel,
  completedLabel,
}: {
  item: Extract<AgentTimelineItem, { type: "reasoning" }>;
  inProgress: boolean;
  thinkingLabel: string;
  settledLabel: string;
  /** 已完成 reasoning 的时长文案 formatter：入参为秒。 */
  completedLabel: (seconds: number) => string;
}) {
  // durationMs 表示这块思考已经结束；只有轮次仍在跑且位于消息流末尾的
  // 无时长思考块才处于活跃态，其余前序或已结束轮次的思考块一律结算。
  const isActiveReasoning = item.durationMs == null && inProgress;
  const label =
    item.durationMs != null
      ? completedLabel(Math.max(1, Math.round(item.durationMs / 1000)))
      : isActiveReasoning
        ? thinkingLabel
        : settledLabel;
  return (
    <article className="agents-message__entry agents-message__entry--reasoning">
      <details className="agents-message__reasoning">
        <summary
          className={`agents-message__reasoning-summary${
            isActiveReasoning
              ? " agents-message__reasoning-summary--active"
              : ""
          }`}
          data-reasoning-state={isActiveReasoning ? "active" : "settled"}
        >
          {isActiveReasoning ? (
            <Sparkles
              aria-hidden="true"
              size={13}
              strokeWidth={1.8}
              className="agents-message__reasoning-icon agents-message__reasoning-icon--active"
            />
          ) : (
            <Check
              aria-hidden="true"
              size={13}
              strokeWidth={1.8}
              className="agents-message__reasoning-icon agents-message__reasoning-icon--settled"
            />
          )}
          <span>{label}</span>
          <ChevronDown
            aria-hidden="true"
            size={13}
            strokeWidth={1.8}
            className="agents-message__summary-chevron"
          />
        </summary>
        <p className="agents-message__reasoning-text">{item.text}</p>
      </details>
    </article>
  );
}

export function TodoCard({
  item,
}: {
  item: Extract<AgentTimelineItem, { type: "todo" }>;
}) {
  const { messages, t } = useI18n();
  return (
    <article className="agents-message__entry agents-message__entry--todo">
      <div className="agents-message__todo">
        <div className="agents-message__todo-header">
          <ListChecks aria-hidden="true" size={13} strokeWidth={1.8} />
          <span>{messages.agentsFeature.todoList}</span>
        </div>
        <ul className="agents-message__todo-list">
          {item.items.map((todo, index) => (
            <li
              key={`${index}-${todo.text}`}
              className={`agents-message__todo-item${
                todo.completed ? " agents-message__todo-item--done" : ""
              }`}
            >
              <span
                className="agents-message__todo-check"
                aria-hidden="true"
                aria-label={
                  todo.completed
                    ? t("agentsFeature.todoCompleted")
                    : t("agentsFeature.todoIncomplete")
                }
              >
                {todo.completed ? "✓" : "○"}
              </span>
              <span className="agents-message__todo-text">{todo.text}</span>
            </li>
          ))}
        </ul>
      </div>
    </article>
  );
}

export function ErrorCard({
  item,
}: {
  item: Extract<AgentTimelineItem, { type: "error" }>;
}) {
  return (
    <article className="agents-message__entry agents-message__entry--error">
      <div className="agents-message__error">
        <AlertCircle aria-hidden="true" size={13} strokeWidth={1.8} />
        <p>{item.message}</p>
      </div>
    </article>
  );
}

export function CompactionCard({
  item: _item,
}: {
  item: Extract<AgentTimelineItem, { type: "compaction" }>;
}) {
  const { messages } = useI18n();
  return (
    <article className="agents-message__entry agents-message__entry--compaction">
      <p className="agents-message__compaction">
        {messages.agentsFeature.contextCompacted}
      </p>
    </article>
  );
}
