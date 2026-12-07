const AVATAR_TONE_COUNT = 6;

/** 与后端 `normalize_commit_author_key` 对齐的作者归一化缓存键。 */
export function commitAuthorKey(
  authorName: string,
  authorEmail?: string | null,
): string {
  const trimmedEmail = authorEmail?.trim() ?? "";
  if (trimmedEmail.length > 0) {
    return `email:${trimmedEmail.toLowerCase()}`;
  }
  const trimmedName = authorName.trim();
  if (trimmedName.length > 0) {
    return `name:${trimmedName.toLowerCase()}`;
  }
  return "";
}

/** 按 Unicode 码点提取首字符；ASCII `a-z` 转大写，其余字符原样保留。 */
export function extractCommitAuthorInitial(authorName: string): string {
  const trimmed = authorName.trim();
  if (trimmed.length === 0) {
    return "";
  }
  const firstChar = Array.from(trimmed)[0] ?? "";
  return firstChar >= "a" && firstChar <= "z"
    ? firstChar.toUpperCase()
    : firstChar;
}

/** 基于归一化作者名的确定性哈希，映射到 `0..=5` 色阶索引。 */
export function getCommitAuthorToneIndex(authorName: string): number {
  const normalized = authorName.trim().toLowerCase();
  let hash = 2166136261;
  for (let index = 0; index < normalized.length; index += 1) {
    hash ^= normalized.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % AVATAR_TONE_COUNT;
}
