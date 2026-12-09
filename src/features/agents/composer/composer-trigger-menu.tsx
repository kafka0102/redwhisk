import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";

import { cn } from "@/lib/utils";
import type { AgentSkillRecord } from "../../../shared/agent-skills/agent-skill-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import type { AgentSlashCommandAvailability } from "../agent-slash-commands";
import type { RankedAgentSkill, RankedSlashCommand } from "./composer-trigger";

export interface ComposerTriggerMenuProps {
  open: boolean;
  kind: "skill" | "slash-command";
  skills: readonly RankedAgentSkill[];
  commands: readonly RankedSlashCommand[];
  totalSkillsCount?: number;
  totalCommandsCount?: number;
  availability?: AgentSlashCommandAvailability;
  isLoading?: boolean;
  isRefreshing?: boolean;
  error?: string | null;
  highlightedIndex: number;
  onHighlightIndex: (index: number) => void;
  onSelectSkill: (skill: RankedAgentSkill) => void;
  onSelectCommand: (command: RankedSlashCommand) => void;
  onRefreshSkills?: () => void;
}

interface OverflowTooltipState {
  index: number;
  text: string;
}

function getSkillBadgeMeta(
  skill: AgentSkillRecord,
  t: (key: string) => string,
): { label: string; isOverride: boolean } {
  if (skill.scope === "project") {
    return skill.overridesGlobal
      ? {
          label: t("agentsFeature.skillSourceProjectOverride"),
          isOverride: true,
        }
      : {
          label: t("agentsFeature.skillSourceProject"),
          isOverride: false,
        };
  }
  return {
    label: t("agentsFeature.skillSourceGlobal"),
    isOverride: false,
  };
}

function resolveEmptyState({
  kind,
  isLoading,
  error,
  totalSkillsCount,
  totalCommandsCount,
  availability,
  t,
}: {
  kind: "skill" | "slash-command";
  isLoading: boolean;
  error: string | null;
  totalSkillsCount: number;
  totalCommandsCount: number;
  availability: AgentSlashCommandAvailability;
  t: (key: string) => string;
}): { text: string; isError: boolean } {
  if (kind === "skill") {
    if (isLoading) {
      return {
        text: t("agentsFeature.triggerMenuLoadingSkills"),
        isError: false,
      };
    }
    if (error) {
      return { text: error, isError: true };
    }
    if (totalSkillsCount === 0) {
      return { text: t("agentsFeature.triggerMenuNoSkills"), isError: false };
    }
    return {
      text: t("agentsFeature.triggerMenuNoMatchingSkills"),
      isError: false,
    };
  }

  if (isLoading) {
    return {
      text: t("agentsFeature.triggerMenuLoadingCommands"),
      isError: false,
    };
  }
  if (error) {
    return { text: error, isError: true };
  }
  if (availability === "unsupported") {
    return {
      text: t("agentsFeature.triggerMenuCommandsUnsupported"),
      isError: false,
    };
  }
  if (availability === "pending_connection") {
    return {
      text: t("agentsFeature.triggerMenuCommandsPending"),
      isError: false,
    };
  }
  if (totalCommandsCount === 0) {
    return { text: t("agentsFeature.triggerMenuNoCommands"), isError: false };
  }
  return {
    text: t("agentsFeature.triggerMenuNoMatchingCommands"),
    isError: false,
  };
}

function ComposerTriggerMenuContent({
  kind,
  skills,
  commands,
  totalSkillsCount = skills.length,
  totalCommandsCount = commands.length,
  availability = "pending_connection",
  isLoading = false,
  isRefreshing = false,
  error = null,
  highlightedIndex,
  onHighlightIndex,
  onSelectSkill,
  onSelectCommand,
  onRefreshSkills,
}: Omit<ComposerTriggerMenuProps, "open">) {
  const { t } = useI18n();
  const itemRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const descRefs = useRef<Map<number, HTMLSpanElement>>(new Map());
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [overflowTooltip, setOverflowTooltip] =
    useState<OverflowTooltipState | null>(null);

  const isSkillMode = kind === "skill";
  const itemCount = isSkillMode ? skills.length : commands.length;
  const hoverScopeKey = `${kind}::${highlightedIndex}::${itemCount}`;
  const [prevHoverScopeKey, setPrevHoverScopeKey] = useState(hoverScopeKey);
  if (hoverScopeKey !== prevHoverScopeKey) {
    setPrevHoverScopeKey(hoverScopeKey);
    setHoveredIndex(null);
    if (itemCount === 0 || !prevHoverScopeKey.startsWith(`${kind}::`)) {
      setOverflowTooltip(null);
    }
  }

  const inspectedIndex = hoveredIndex ?? highlightedIndex;

  const inspectItemOverflow = useCallback(
    (index: number) => {
      const description =
        kind === "skill"
          ? (skills[index]?.description ?? null)
          : (commands[index]?.description ?? null);
      const descNode = descRefs.current.get(index);
      if (
        description &&
        descNode &&
        descNode.scrollWidth > descNode.clientWidth
      ) {
        setOverflowTooltip((prev) =>
          prev?.index === index && prev.text === description
            ? prev
            : { index, text: description },
        );
        return;
      }
      setOverflowTooltip((prev) => (prev === null ? prev : null));
    },
    [commands, kind, skills],
  );

  useEffect(() => {
    const rafId = window.requestAnimationFrame(() => {
      inspectItemOverflow(inspectedIndex);
    });
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [inspectItemOverflow, inspectedIndex]);

  useEffect(() => {
    const itemNode = itemRefs.current.get(highlightedIndex);
    if (itemNode && typeof itemNode.scrollIntoView === "function") {
      itemNode.scrollIntoView({ block: "nearest" });
    }
  }, [highlightedIndex]);

  const headerTitle = isSkillMode
    ? t("agentsFeature.triggerMenuSkillsTitle")
    : t("agentsFeature.triggerMenuCommandsTitle");
  const rows = isSkillMode
    ? skills.map((skill) => ({
        key: `${skill.scope}::${skill.path}::${skill.name}`,
        primaryLabel: `$${skill.name}`,
        inputHint: null,
        description: skill.description,
        badge: getSkillBadgeMeta(skill, t),
        onSelect: () => onSelectSkill(skill),
      }))
    : commands.map((command) => ({
        key: `${command.source}::${command.name}`,
        primaryLabel: `/${command.name}`,
        inputHint: command.inputHint,
        description: command.description,
        badge: null,
        onSelect: () => onSelectCommand(command),
      }));

  const emptyState =
    rows.length === 0
      ? resolveEmptyState({
          kind,
          isLoading,
          error,
          totalSkillsCount,
          totalCommandsCount,
          availability,
          t,
        })
      : null;

  return (
    <div className="agents-composer__trigger-menu">
      {overflowTooltip ? (
        <div className="agents-composer__trigger-tooltip" role="tooltip">
          {overflowTooltip.text}
        </div>
      ) : null}

      <div className="agents-composer__trigger-header">
        <span className="agents-composer__trigger-title">{headerTitle}</span>
        {isSkillMode ? (
          <button
            type="button"
            className="agents-composer__trigger-refresh"
            aria-label={t("agentsFeature.refreshSkills")}
            title={t("agentsFeature.refreshSkills")}
            disabled={isRefreshing}
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            onClick={() => {
              onRefreshSkills?.();
            }}
          >
            <RefreshCw
              aria-hidden="true"
              size={12}
              strokeWidth={2}
              className={cn(isRefreshing && "animate-spin")}
            />
          </button>
        ) : null}
      </div>

      {emptyState ? (
        <p
          className={
            emptyState.isError
              ? "agents-composer__trigger-error"
              : "agents-composer__trigger-empty"
          }
          role="status"
        >
          {emptyState.text}
        </p>
      ) : (
        <div
          className="agents-composer__trigger-list"
          role="listbox"
          aria-label={headerTitle}
          onMouseLeave={() => {
            setHoveredIndex(null);
            inspectItemOverflow(highlightedIndex);
          }}
        >
          {rows.map((row, index) => {
            const isSelected = index === highlightedIndex;
            const overflowTitle =
              overflowTooltip?.index === index
                ? overflowTooltip.text
                : undefined;
            return (
              <button
                key={row.key}
                ref={(node) => {
                  if (node) {
                    itemRefs.current.set(index, node);
                  } else {
                    itemRefs.current.delete(index);
                  }
                }}
                type="button"
                role="option"
                aria-selected={isSelected}
                title={overflowTitle}
                className={cn(
                  "agents-composer__trigger-item",
                  isSelected && "agents-composer__trigger-item--active",
                )}
                onMouseEnter={() => {
                  setHoveredIndex(index);
                  inspectItemOverflow(index);
                  onHighlightIndex(index);
                }}
                onMouseDown={(event) => {
                  event.preventDefault();
                  row.onSelect();
                }}
              >
                <span className="agents-composer__trigger-item-main">
                  <span className="agents-composer__trigger-item-name">
                    {row.primaryLabel}
                  </span>
                  {row.inputHint ? (
                    <span className="agents-composer__trigger-item-hint">
                      {row.inputHint}
                    </span>
                  ) : null}
                </span>
                {row.description ? (
                  <span
                    ref={(node) => {
                      if (node) {
                        descRefs.current.set(index, node);
                      } else {
                        descRefs.current.delete(index);
                      }
                    }}
                    className="agents-composer__trigger-item-desc"
                  >
                    {row.description}
                  </span>
                ) : null}
                {row.badge ? (
                  <span
                    className={cn(
                      "agents-composer__trigger-badge",
                      row.badge.isOverride &&
                        "agents-composer__trigger-badge--override",
                    )}
                  >
                    {row.badge.label}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      )}

      <div className="agents-composer__trigger-footer">
        <span>{t("agentsFeature.triggerMenuKeyboardHint")}</span>
      </div>
    </div>
  );
}

/**
 * 悬浮在输入框正上方的 `$` Skill 与 `/` 原生命令补全菜单。
 * 严格隔离两类数据源，支持单行截断描述溢出 Tooltip 与 `$` 模式右侧刷新。
 */
export function ComposerTriggerMenu({
  open,
  ...rest
}: ComposerTriggerMenuProps) {
  if (!open) {
    return null;
  }
  return <ComposerTriggerMenuContent {...rest} />;
}
