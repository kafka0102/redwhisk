// 将紧跟中文句号的 GFM 裸链接在 HAST 层拆分成链接与后续纯文本。
//
// GFM 裸链接只认 ASCII 尾标点。中文句号紧跟链接时，整段会被吃进链接目标。
// 通过 `(tree, file)` 中的原始 Markdown 源码位置判断是否为裸链接，避免改动作者
// 显式写出的 `[text](url)`；放进模块级 rehype 插件后，`AgentMarkdown` 无需把
// `children` 放进 `components` 的 `useMemo` 依赖，流式增量渲染时代码块不重挂载。

interface HastPositionPoint {
  offset?: number;
}

interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  position?: {
    start?: HastPositionPoint;
    end?: HastPositionPoint;
  };
  children?: HastNode[];
}

interface VFileLike {
  value?: unknown;
}

const CJK_FULL_STOP_PATTERN = /。/u;
const BARE_AUTOLINK_PREFIX_PATTERN = /^(?:https?:\/\/|www\.)/i;
const HTTP_PROTOCOL_PREFIX_PATTERN = /^https?:\/\//i;

function splitAnchorNode(
  node: HastNode,
  source: string,
): { trailingText: string } | null {
  if (node.type !== "element" || node.tagName !== "a") {
    return null;
  }
  const children = node.children;
  if (!children || children.length !== 1 || children[0].type !== "text") {
    return null;
  }
  const text = children[0].value;
  if (typeof text !== "string") {
    return null;
  }
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  if (
    typeof start !== "number" ||
    typeof end !== "number" ||
    source.slice(start, end) !== text ||
    !BARE_AUTOLINK_PREFIX_PATTERN.test(text)
  ) {
    return null;
  }
  const punctuationIndex = text.search(CJK_FULL_STOP_PATTERN);
  if (punctuationIndex <= 0) {
    return null;
  }
  const rawHref = text.slice(0, punctuationIndex);
  const resolvedHref = HTTP_PROTOCOL_PREFIX_PATTERN.test(rawHref)
    ? rawHref
    : `http://${rawHref}`;
  node.properties = { ...node.properties, href: resolvedHref };
  node.children = [{ type: "text", value: rawHref }];
  return { trailingText: text.slice(punctuationIndex) };
}

function walkHastNode(node: HastNode, source: string): void {
  const children = node.children;
  if (!children || children.length === 0) {
    return;
  }
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index];
    const split = splitAnchorNode(child, source);
    if (split !== null) {
      children.splice(index + 1, 0, {
        type: "text",
        value: split.trailingText,
      });
      index += 1;
      continue;
    }
    walkHastNode(child, source);
  }
}

/**
 * Rehype 插件：切分紧接中文句号的 GFM 裸链接，保持显式 Markdown 链接不变。
 */
export function rehypeSplitBareAutolinkAtCjkFullStop(): (
  tree: HastNode,
  file: VFileLike,
) => void {
  return (tree: HastNode, file: VFileLike): void => {
    const source = file?.value == null ? "" : String(file.value);
    if (source.length === 0) {
      return;
    }
    walkHastNode(tree, source);
  };
}
