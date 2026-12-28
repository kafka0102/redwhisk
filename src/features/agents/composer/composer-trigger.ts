import type { AgentSkillRecord } from "../../../shared/agent-skills/agent-skill-commands";
import {
  buildPrioritizedSkillRankMap,
  normalizeSkillKey,
  type SkillUsageRankingData,
} from "../../../shared/agent-skills/skill-usage-ranking";
import type { AgentSlashCommand } from "../agent-slash-commands";

const CURRENCY_AMOUNT_REGEX =
  /^\.?[0-9][0-9,._]*(?:[kKmMbBtT]|[eE][0-9]+)?[.,;:!?)]*$/;
const LEADING_HORIZONTAL_WS_REGEX = /^[ \t]*$/;
const WORD_BOUNDARY_CHAR_REGEX = /[-_:]/;

export type ComposerTriggerMatch =
  | {
      kind: "skill";
      query: string;
      rangeStart: number;
      rangeEnd: number;
    }
  | {
      kind: "slash-command";
      query: string;
      rangeStart: number;
      rangeEnd: number;
    };

export interface RankedAgentSkill extends AgentSkillRecord {
  score: number;
}

export interface RankedSlashCommand extends AgentSlashCommand {
  score: number;
}

/**
 * 解析输入框光标处的 `$` Skill 触发词或首行首位 `/` 原生命令触发词。
 * 向右扫描至完整空白分隔符，避免把路径或金额误判为触发词。
 */
export function detectComposerTrigger(
  text: string,
  cursor: number,
): ComposerTriggerMatch | null {
  const clampedCursor = Math.max(0, Math.min(text.length, cursor));
  let rangeStart = clampedCursor;
  while (rangeStart > 0 && !/\s/.test(text[rangeStart - 1])) {
    rangeStart -= 1;
  }

  if (clampedCursor <= rangeStart) {
    return null;
  }

  const triggerChar = text[rangeStart];
  if (triggerChar !== "$" && triggerChar !== "/") {
    return null;
  }

  let rangeEnd = clampedCursor;
  while (rangeEnd < text.length && !/\s/.test(text[rangeEnd])) {
    rangeEnd += 1;
  }

  const fullQuery = text.slice(rangeStart + 1, rangeEnd);
  if (fullQuery.includes("/") || fullQuery.includes("\\")) {
    return null;
  }

  const query = text.slice(rangeStart + 1, clampedCursor);
  if (triggerChar === "$") {
    if (CURRENCY_AMOUNT_REGEX.test(fullQuery)) {
      return null;
    }
    return { kind: "skill", query, rangeStart, rangeEnd };
  }

  if (!LEADING_HORIZONTAL_WS_REGEX.test(text.slice(0, rangeStart))) {
    return null;
  }

  return { kind: "slash-command", query, rangeStart, rangeEnd };
}

/**
 * 将选中的 `$skill` 或 `/command` 写回原文本，附带单空格并吞并右侧已有单空格。
 */
export function applyComposerTriggerSelection(
  text: string,
  trigger: ComposerTriggerMatch,
  name: string,
): { nextText: string; nextCursor: number } {
  const prefix = trigger.kind === "skill" ? "$" : "/";
  const inserted = `${prefix}${name} `;
  const replaceEnd =
    text[trigger.rangeEnd] === " " ? trigger.rangeEnd + 1 : trigger.rangeEnd;
  const nextText =
    text.slice(0, trigger.rangeStart) + inserted + text.slice(replaceEnd);

  return {
    nextText,
    nextCursor: trigger.rangeStart + inserted.length,
  };
}

/**
 * 过滤不可由用户调用的 Skill，按小写名称去重后依查询执行多级相关性排序。
 */
export function filterAndRankSkills(
  skills: readonly AgentSkillRecord[],
  query: string,
  usageRanking?: SkillUsageRankingData | null,
): RankedAgentSkill[] {
  const uniqueSkills = deduplicateByLowerName(
    skills.filter((skill) => skill.userInvocable),
  );
  const prioritizedRankMap = buildPrioritizedSkillRankMap(
    uniqueSkills.map((skill) => skill.name),
    usageRanking,
  );
  const compareRankedSkills = (a: RankedAgentSkill, b: RankedAgentSkill) =>
    compareSkills(a, b, prioritizedRankMap);
  const normalizedQuery = query.trim().toLowerCase();

  if (normalizedQuery === "") {
    return uniqueSkills
      .map((skill) => ({ ...skill, score: 0 }))
      .sort(compareRankedSkills);
  }

  const ranked: RankedAgentSkill[] = [];
  for (const skill of uniqueSkills) {
    const score = scoreSkill(skill, normalizedQuery);
    if (score !== null) {
      ranked.push({ ...skill, score });
    }
  }
  return ranked.sort(compareRankedSkills);
}

/**
 * 按小写名称去重原生 Slash Command 并依查询执行多级相关性排序。
 */
export function filterAndRankSlashCommands(
  commands: readonly AgentSlashCommand[],
  query: string,
): RankedSlashCommand[] {
  const uniqueCommands = deduplicateByLowerName(commands);
  const normalizedQuery = query.trim().toLowerCase();

  if (normalizedQuery === "") {
    return uniqueCommands
      .map((command) => ({ ...command, score: 0 }))
      .sort(compareSlashCommands);
  }

  const ranked: RankedSlashCommand[] = [];
  for (const command of uniqueCommands) {
    const score = scoreNameAndDescription(
      command.name,
      command.description,
      normalizedQuery,
    );
    if (score !== null) {
      ranked.push({ ...command, score });
    }
  }
  return ranked.sort(compareSlashCommands);
}

function deduplicateByLowerName<T extends { name: string }>(
  items: readonly T[],
): T[] {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const item of items) {
    const key = item.name.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(item);
  }
  return unique;
}

function scoreSkill(skill: AgentSkillRecord, query: string): number | null {
  const textScore = scoreNameAndDescription(
    skill.name,
    skill.description,
    query,
  );
  if (textScore !== null && textScore < 40) {
    return textScore;
  }
  if (skill.scope.startsWith(query)) {
    return 40;
  }
  return textScore;
}

function scoreNameAndDescription(
  name: string,
  description: string | null,
  query: string,
): number | null {
  const nameLower = name.toLowerCase();
  if (nameLower === query) {
    return 0;
  }
  if (nameLower.startsWith(query)) {
    return 2;
  }
  if (hasWordBoundaryMatch(nameLower, query)) {
    return 4;
  }
  if (nameLower.includes(query)) {
    return 6;
  }
  if (description !== null) {
    const descLower = description.toLowerCase();
    if (descLower.startsWith(query)) {
      return 22;
    }
    if (descLower.includes(query)) {
      return 26;
    }
  }
  if (isSubsequence(query, nameLower)) {
    return 100;
  }
  return null;
}

function hasWordBoundaryMatch(nameLower: string, query: string): boolean {
  for (let i = 1; i < nameLower.length; i += 1) {
    if (
      WORD_BOUNDARY_CHAR_REGEX.test(nameLower[i - 1]) &&
      nameLower.startsWith(query, i)
    ) {
      return true;
    }
  }
  return false;
}

function isSubsequence(query: string, target: string): boolean {
  let queryIndex = 0;
  for (let i = 0; i < target.length; i += 1) {
    if (target[i] === query[queryIndex]) {
      queryIndex += 1;
      if (queryIndex === query.length) {
        return true;
      }
    }
  }
  return false;
}

function compareSkills(
  a: RankedAgentSkill,
  b: RankedAgentSkill,
  prioritizedRankMap: ReadonlyMap<string, number>,
): number {
  if (a.score !== b.score) {
    return a.score - b.score;
  }
  const aRank =
    prioritizedRankMap.get(normalizeSkillKey(a.name)) ??
    Number.POSITIVE_INFINITY;
  const bRank =
    prioritizedRankMap.get(normalizeSkillKey(b.name)) ??
    Number.POSITIVE_INFINITY;
  if (aRank !== bRank) {
    return aRank < bRank ? -1 : 1;
  }
  if (a.scope !== b.scope) {
    return a.scope === "project" ? -1 : 1;
  }
  return a.name.localeCompare(b.name);
}

function compareSlashCommands(
  a: RankedSlashCommand,
  b: RankedSlashCommand,
): number {
  if (a.score !== b.score) {
    return a.score - b.score;
  }
  return a.name.localeCompare(b.name);
}
