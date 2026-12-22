/**
 * 安全解码百分号编码字符串；遇到畸形编码序列时返回 `null` 而非抛出 `URIError`。
 */
export function safeDecodeURIComponent(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}
