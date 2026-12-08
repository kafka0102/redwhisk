import type { AgentAttachmentKindLiteral } from "../agent-stream-types";

/** 生成简单的本地唯一附件 id（避免引入 uuid 依赖）。 */
export function createLocalAttachmentId(): string {
  return `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 从源路径提取 basename 作为展示名。 */
export function basenameOf(sourcePath: string): string {
  const normalized = sourcePath.replace(/\\/g, "/");
  const segments = normalized.split("/");
  return segments[segments.length - 1] || sourcePath;
}

/**
 * 根据扩展名推断附件种类（与后端 `analyzeAttachment` 的前端镜像，仅用于 chip 图标）。
 * 后端 `saveAgentAttachment` 返回权威 kind，落盘成功后用后端值覆盖。
 */
export function inferKind(displayName: string): AgentAttachmentKindLiteral {
  const lower = displayName.toLowerCase();
  if (/\.(png|jpe?g|gif|webp|bmp|svg)$/.test(lower)) {
    return "image";
  }
  if (/\.pdf$/.test(lower)) {
    return "pdf";
  }
  if (/\.(docx?|rtf|odt)$/.test(lower)) {
    return "word";
  }
  if (
    /\.(txt|md|markdown|json|ya?ml|csv|tsv|log|rs|ts|tsx|js|jsx|py|go|java|c|cpp|h|sh|sql)$/.test(
      lower,
    )
  ) {
    return "text";
  }
  return "generic";
}
