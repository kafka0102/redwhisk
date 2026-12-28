import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type CompositionEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";

import { useAgentSkills } from "../../../shared/agent-skills/use-agent-skills";
import { useSkillUsageRanking } from "../../../shared/agent-skills/use-skill-usage-ranking";
import type { AgentType } from "../../../shared/agents/agent-type";
import {
  applyComposerTriggerSelection,
  detectComposerTrigger,
  filterAndRankSkills,
  filterAndRankSlashCommands,
  type ComposerTriggerMatch,
  type RankedAgentSkill,
  type RankedSlashCommand,
} from "./composer-trigger";
import type { ComposerTriggerMenuProps } from "./composer-trigger-menu";
import { useAgentSlashCommands } from "./use-agent-slash-commands";

export interface UseComposerTriggerMenuOptions {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChangeValue: (value: string) => void;
  disabled?: boolean;
  agentType: AgentType | null | undefined;
  projectId: number | null | undefined;
  sessionId?: number | null;
  agentProfileId?: number | null;
  workspacePath?: string | null;
}

export interface UseComposerTriggerMenuResult {
  isOpen: boolean;
  activeTrigger: ComposerTriggerMatch | null;
  menuProps: ComposerTriggerMenuProps;
  handleTextareaChange: (
    nextValue: string,
    selectionStart?: number | null,
  ) => void;
  syncCursorFromTextarea: () => void;
  handleCompositionStart: (
    event: CompositionEvent<HTMLTextAreaElement>,
  ) => void;
  handleCompositionEnd: (event: CompositionEvent<HTMLTextAreaElement>) => void;
  handleTextareaKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  isImeEvent: (nativeEvent: {
    isComposing?: boolean;
    keyCode?: number;
    key?: string;
  }) => boolean;
}

interface DismissedTriggerState {
  contextKey: string;
  kind: ComposerTriggerMatch["kind"];
  rangeStart: number;
}

interface HighlightState {
  listKey: string;
  index: number;
}

const EMPTY_RANKED_SKILLS: RankedAgentSkill[] = [];
const EMPTY_RANKED_COMMANDS: RankedSlashCommand[] = [];

function matchesDismissedTrigger(
  dismissed: DismissedTriggerState | null,
  contextKey: string,
  trigger: ComposerTriggerMatch | null,
): boolean {
  return (
    dismissed !== null &&
    dismissed.contextKey === contextKey &&
    trigger !== null &&
    dismissed.kind === trigger.kind &&
    dismissed.rangeStart === trigger.rangeStart
  );
}

/**
 * 判断原生键盘事件是否处于 IME 合成或选词确认期。
 * 兼顾 WebKit（含 Tauri WKWebView）isComposing=false 但 keyCode=229 / Process / Unidentified 的场景。
 */
function isImeKeyboardEvent(event: {
  isComposing?: boolean;
  keyCode?: number;
  key?: string;
}): boolean {
  return (
    event.isComposing === true ||
    event.keyCode === 229 ||
    event.key === "Process" ||
    event.key === "Unidentified"
  );
}

/**
 * 协调 `<Textarea>` 的光标追踪、IME 合成期防抢占、Escape 触发词级驳回态，
 * 以及 `$` Skill / `/` 原生命令的筛选排序、键盘插入与刷新交互。
 */
export function useComposerTriggerMenu({
  textareaRef,
  value,
  onChangeValue,
  disabled = false,
  agentType,
  projectId,
  sessionId,
  agentProfileId,
  workspacePath,
}: UseComposerTriggerMenuOptions): UseComposerTriggerMenuResult {
  const isComposingRef = useRef(false);
  const [isComposing, setIsComposing] = useState(false);
  const [cursorPos, setCursorPos] = useState(() => value.length);
  const [dismissedState, setDismissedState] =
    useState<DismissedTriggerState | null>(null);
  const [highlightState, setHighlightState] = useState<HighlightState>({
    listKey: "",
    index: 0,
  });

  const skillsResult = useAgentSkills({
    agentType: agentType ?? undefined,
    projectId: projectId ?? null,
    workspacePath,
    enabled: !disabled,
  });
  const usageRanking = useSkillUsageRanking({
    scene: "session_composer",
    enabled: !disabled,
  });

  const contextKey = `${agentType ?? "none"}::${sessionId ?? "none"}::${agentProfileId ?? "none"}`;
  const [prevContextKey, setPrevContextKey] = useState(contextKey);
  const [activatedSlashContextKey, setActivatedSlashContextKey] = useState<
    string | null
  >(null);
  const isContextChanged = contextKey !== prevContextKey;
  if (isContextChanged) {
    setPrevContextKey(contextKey);
    setDismissedState(null);
  }

  const effectiveCursor = Math.min(cursorPos, value.length);
  const rawTrigger =
    disabled || isComposing
      ? null
      : detectComposerTrigger(value, effectiveCursor);

  const isSlashTriggeredNow = rawTrigger?.kind === "slash-command";
  const nextActivatedSlashContextKey = isSlashTriggeredNow
    ? contextKey
    : isContextChanged
      ? null
      : activatedSlashContextKey;
  if (nextActivatedSlashContextKey !== activatedSlashContextKey) {
    setActivatedSlashContextKey(nextActivatedSlashContextKey);
  }
  const isSlashActivated = nextActivatedSlashContextKey === contextKey;

  const commandsResult = useAgentSlashCommands({
    projectId,
    sessionId,
    agentProfileId,
    agentType: agentType ?? null,
    workspacePath,
    enabled: !disabled && isSlashActivated,
  });

  const isDismissed = matchesDismissedTrigger(
    dismissedState,
    contextKey,
    rawTrigger,
  );
  const activeTrigger = isDismissed ? null : rawTrigger;
  const isOpen = activeTrigger !== null;

  const totalSkills = useMemo(
    () => filterAndRankSkills(skillsResult.skills, "", usageRanking),
    [skillsResult.skills, usageRanking],
  );
  const totalCommands = useMemo(
    () => filterAndRankSlashCommands(commandsResult.commands, ""),
    [commandsResult.commands],
  );

  const rankedSkills = useMemo(
    () =>
      activeTrigger?.kind === "skill"
        ? filterAndRankSkills(
            skillsResult.skills,
            activeTrigger.query,
            usageRanking,
          )
        : EMPTY_RANKED_SKILLS,
    [activeTrigger, skillsResult.skills, usageRanking],
  );

  const rankedCommands = useMemo(
    () =>
      activeTrigger?.kind === "slash-command"
        ? filterAndRankSlashCommands(
            commandsResult.commands,
            activeTrigger.query,
          )
        : EMPTY_RANKED_COMMANDS,
    [activeTrigger, commandsResult.commands],
  );

  const itemCount =
    activeTrigger?.kind === "skill"
      ? rankedSkills.length
      : rankedCommands.length;
  const listKey = activeTrigger
    ? `${contextKey}::${activeTrigger.kind}::${activeTrigger.query}::${itemCount}`
    : "";

  const [prevListKey, setPrevListKey] = useState(listKey);
  if (listKey !== prevListKey) {
    setPrevListKey(listKey);
    setHighlightState({ listKey: "", index: 0 });
  }

  const highlightedIndex =
    highlightState.listKey === listKey && itemCount > 0
      ? Math.min(highlightState.index, itemCount - 1)
      : 0;

  const handleHighlightIndex = useCallback(
    (index: number) => {
      setHighlightState({ listKey, index });
    },
    [listKey],
  );

  const clearDismissedIfLeftTrigger = useCallback(
    (nextTrigger: ComposerTriggerMatch | null) => {
      if (
        dismissedState !== null &&
        (!matchesDismissedTrigger(dismissedState, contextKey, rawTrigger) ||
          !matchesDismissedTrigger(dismissedState, contextKey, nextTrigger))
      ) {
        setDismissedState(null);
      }
    },
    [contextKey, dismissedState, rawTrigger],
  );

  const applySelection = useCallback(
    (name: string) => {
      if (!activeTrigger) {
        return;
      }
      const { nextText, nextCursor } = applyComposerTriggerSelection(
        value,
        activeTrigger,
        name,
      );
      setCursorPos(nextCursor);
      setDismissedState(null);
      onChangeValue(nextText);

      const restoreFocusAndCursor = () => {
        const textarea = textareaRef.current;
        if (!textarea) {
          return;
        }
        textarea.focus();
        textarea.setSelectionRange(nextCursor, nextCursor);
      };

      if (typeof window.requestAnimationFrame === "function") {
        window.requestAnimationFrame(restoreFocusAndCursor);
      } else {
        restoreFocusAndCursor();
      }
    },
    [activeTrigger, onChangeValue, textareaRef, value],
  );

  const handleSelectSkill = useCallback(
    (skill: RankedAgentSkill) => {
      applySelection(skill.name);
    },
    [applySelection],
  );

  const handleSelectCommand = useCallback(
    (command: RankedSlashCommand) => {
      applySelection(command.name);
    },
    [applySelection],
  );

  const handleRefreshSkills = useCallback(() => {
    void skillsResult.refresh().catch(() => {});
  }, [skillsResult]);

  const handleTextareaChange = useCallback(
    (nextValue: string, selectionStart?: number | null) => {
      const nextCursor = selectionStart ?? nextValue.length;
      setCursorPos(nextCursor);
      clearDismissedIfLeftTrigger(detectComposerTrigger(nextValue, nextCursor));
      onChangeValue(nextValue);
    },
    [clearDismissedIfLeftTrigger, onChangeValue],
  );

  const syncCursorFromTextarea = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) {
      return;
    }
    const nextCursor = textarea.selectionStart;
    setCursorPos(nextCursor);
    clearDismissedIfLeftTrigger(detectComposerTrigger(value, nextCursor));
  }, [clearDismissedIfLeftTrigger, textareaRef, value]);

  const handleCompositionStart = useCallback(
    (_event: CompositionEvent<HTMLTextAreaElement>) => {
      isComposingRef.current = true;
      setIsComposing(true);
    },
    [],
  );

  const handleCompositionEnd = useCallback(
    (event: CompositionEvent<HTMLTextAreaElement>) => {
      isComposingRef.current = false;
      setIsComposing(false);
      const nextCursor = event.currentTarget.selectionStart;
      setCursorPos(nextCursor);
      clearDismissedIfLeftTrigger(detectComposerTrigger(value, nextCursor));
    },
    [clearDismissedIfLeftTrigger, value],
  );

  const isImeEvent = useCallback(
    (nativeEvent: { isComposing?: boolean; keyCode?: number; key?: string }) =>
      isComposingRef.current || isImeKeyboardEvent(nativeEvent),
    [],
  );

  const handleTextareaKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (isComposingRef.current || isImeKeyboardEvent(event.nativeEvent)) {
        return false;
      }
      if (!activeTrigger) {
        return false;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setDismissedState({
          contextKey,
          kind: activeTrigger.kind,
          rangeStart: activeTrigger.rangeStart,
        });
        return true;
      }

      if (
        itemCount === 0 ||
        event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      ) {
        return false;
      }

      if (event.key === "ArrowDown") {
        event.preventDefault();
        setHighlightState({
          listKey,
          index: (highlightedIndex + 1) % itemCount,
        });
        return true;
      }

      if (event.key === "ArrowUp") {
        event.preventDefault();
        setHighlightState({
          listKey,
          index: (highlightedIndex - 1 + itemCount) % itemCount,
        });
        return true;
      }

      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const selectedName =
          activeTrigger.kind === "skill"
            ? rankedSkills[highlightedIndex].name
            : rankedCommands[highlightedIndex].name;
        applySelection(selectedName);
        return true;
      }

      return false;
    },
    [
      activeTrigger,
      applySelection,
      contextKey,
      highlightedIndex,
      itemCount,
      listKey,
      rankedCommands,
      rankedSkills,
    ],
  );

  const kind = activeTrigger?.kind ?? "skill";

  return {
    isOpen,
    activeTrigger,
    menuProps: {
      open: isOpen,
      kind,
      skills: rankedSkills,
      commands: rankedCommands,
      totalSkillsCount: totalSkills.length,
      totalCommandsCount: totalCommands.length,
      availability: commandsResult.availability,
      isLoading:
        kind === "skill" ? skillsResult.isLoading : commandsResult.isLoading,
      isRefreshing: skillsResult.isRefreshing,
      error: kind === "skill" ? skillsResult.error : commandsResult.error,
      highlightedIndex,
      onHighlightIndex: handleHighlightIndex,
      onSelectSkill: handleSelectSkill,
      onSelectCommand: handleSelectCommand,
      onRefreshSkills: handleRefreshSkills,
    },
    handleTextareaChange,
    syncCursorFromTextarea,
    handleCompositionStart,
    handleCompositionEnd,
    handleTextareaKeyDown,
    isImeEvent,
  };
}
