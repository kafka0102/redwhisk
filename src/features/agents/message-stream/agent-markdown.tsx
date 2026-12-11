// Agent 消息文本的 Markdown 渲染封装。
//
// 使用 react-markdown + remark-gfm 渲染 assistant 消息（含代码块、列表、表格、
// 删除线、任务列表）。自定义 a / pre / code / table 渲染以贴合 RedWhisk 设计系统。
// 链接按三态分类：http(s) 新标签页打开；工作区内文件路径交给侧栏
// `SessionFileViewer`（`sessionFileLinks.openFilePath`，不做 `_blank`）；
// 解析不了的保持纯文本，不外泄原始指令。
// 行内代码里的工作区相对路径先做语法判定，再经后端存在性检查确认后才变成可点元素，
// 不存在的路径保持普通 `<code>`。
// 围栏代码交给 `MessageCodeBlock`（语法高亮 + 复制按钮）；围栏与行内的分流放在
// `pre` 渲染器里，避免外层 `<pre>` 与代码块自带的 `<pre>` 叠成两层。

import remarkGfm from "remark-gfm";
import type { TFunction } from "i18next";
import type { Components, ExtraProps } from "react-markdown";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import { memo, useMemo } from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import {
  markdownTableComponents,
  rehypeMarkdownTableWidths,
} from "../../../shared/markdown/markdown-table-layout";
import { HtmlPrototypeCard } from "./html-prototype-card";
import {
  extractMarkdownHtmlFilePaths,
  extractMarkdownLinkFilePaths,
  isHtmlPreviewFenceLanguage,
} from "./html-prototype-utils";
import {
  extractInlineCodeTexts,
  resolveInlineCodeFilePath,
} from "./inline-code-kind";
import { MarkdownInlineImage } from "./markdown-inline-image";
import { MessageCodeBlock } from "./message-code-block";
import type { MessageLightboxImage } from "./message-image-lightbox";
import {
  parseFileReference,
  resolveWorkspaceRelativePath,
  type SessionFileLinks,
} from "./session-file-links";
import { useWorkspaceFileExistence } from "./use-workspace-file-existence";

/**
 * react-markdown 默认只放行 http(s) / mailto 等白名单协议，`file:` 会被清成空串，
 * 链接分类就再也看不到原始目标。这里只对 `file:` 放行，其余仍走默认规则：
 * `file:` 目标在我们的渲染里只会变成按钮或纯文本，不会被当作 `<a href>` 透出。
 */
function transformUrl(url: string): string {
  return /^file:/i.test(url) ? url : defaultUrlTransform(url);
}

const CJK_FULL_STOP_PATTERN = /。/u;

/**
 * GFM 裸链接只认 ASCII 尾标点。中文句号紧跟标题时，整段会被吃进链接目标。
 * 仅在 AST 位置证明源码就是裸链接时切开，避免改动作者显式写出的 URL。
 */
function splitBareAutolinkAtCjkFullStop(
  source: string,
  node: ExtraProps["node"],
  children: unknown,
): { href: string; visibleText: string; trailingText: string } | null {
  if (typeof children !== "string") {
    return null;
  }
  const start = node?.position?.start.offset;
  const end = node?.position?.end.offset;
  if (
    start === undefined ||
    end === undefined ||
    source.slice(start, end) !== children ||
    !/^(?:https?:\/\/|www\.)/i.test(children)
  ) {
    return null;
  }
  const punctuationIndex = children.search(CJK_FULL_STOP_PATTERN);
  if (punctuationIndex <= 0) {
    return null;
  }
  const rawHref = children.slice(0, punctuationIndex);
  return {
    href: /^https?:\/\//i.test(rawHref) ? rawHref : `http://${rawHref}`,
    visibleText: rawHref,
    trailingText: children.slice(punctuationIndex),
  };
}

/**
 * 构造 react-markdown 的组件映射。
 *
 * `sessionFileLinks` 缺失（Issue 时间轴、TUI 归档回看等复用方）时不接管本地路径，
 * 本地路径回落纯文本。
 */
function createMarkdownComponents(
  source: string,
  sessionFileLinks: SessionFileLinks | undefined,
  isWorkspaceFilePath: (relativePath: string) => boolean,
  onOpenImageLightbox: ((image: MessageLightboxImage) => void) | undefined,
  t: TFunction,
): Components {
  return {
    a({ href, children, node }) {
      const repairedAutolink = splitBareAutolinkAtCjkFullStop(
        source,
        node,
        children,
      );
      const resolvedHref = repairedAutolink?.href ?? href;
      const restoredChildren = repairedAutolink?.visibleText ?? children;
      const reference =
        resolvedHref === undefined ? null : parseFileReference(resolvedHref);
      if (reference?.kind === "external") {
        return (
          <>
            <a href={reference.href} target="_blank" rel="noreferrer">
              {restoredChildren}
            </a>
            {repairedAutolink?.trailingText}
          </>
        );
      }

      const filePath =
        reference?.kind === "local" && sessionFileLinks !== undefined
          ? resolveWorkspaceRelativePath(
              reference.path.replace(/[?#].*$/, ""),
              sessionFileLinks.workspacePath,
              sessionFileLinks.homePath,
            )
          : null;
      if (
        sessionFileLinks === undefined ||
        filePath === null ||
        (sessionFileLinks.verifyFileLinks === true &&
          !isWorkspaceFilePath(filePath))
      ) {
        // 解析不了的链接不带 href，也不把原始指令（如 :codex-file-citation）显示出来。
        return <span>{children}</span>;
      }

      return (
        <button
          type="button"
          className="agents-message__file-link"
          aria-label={t("agentsFeature.openWorkspaceFileLink", {
            path: filePath,
          })}
          onClick={() => sessionFileLinks.openFilePath(filePath)}
        >
          {restoredChildren}
        </button>
      );
    },
    ol({ children, start }) {
      return (
        <ol className="agents-message__ordered-list" start={start}>
          {children}
        </ol>
      );
    },
    ul({ children }) {
      return <ul className="agents-message__unordered-list">{children}</ul>;
    },
    img({ src, alt, title }) {
      return (
        <MarkdownInlineImage
          src={typeof src === "string" ? src : undefined}
          alt={typeof alt === "string" ? alt : undefined}
          title={typeof title === "string" ? title : undefined}
          sessionFileLinks={sessionFileLinks}
          onOpenImageLightbox={onOpenImageLightbox}
        />
      );
    },
    ...markdownTableComponents,
    // 围栏代码块由 `pre` 接管：react-markdown 只在围栏代码外生成 `<pre>`（行内代码
    // 没有这一层），所以「是不是围栏」只在这里判断 —— 只看 `code` 的 className 区分
    // 不出两者（没有 info string 的围栏不带 `language-*`）。围栏原文与 info string
    // 取自 `node`，避免外层 `<pre>` 与 `MessageCodeBlock` 自带的 `<pre>` 叠成两层。
    pre({ children, node }) {
      const codeElement = node?.children[0];
      if (codeElement?.type !== "element" || codeElement.tagName !== "code") {
        return <pre className="agents-message__code-block">{children}</pre>;
      }
      const rawText = codeElement.children[0];
      const rawClassName = codeElement.properties.className;
      const className = Array.isArray(rawClassName)
        ? rawClassName.join(" ")
        : undefined;
      const code = rawText?.type === "text" ? rawText.value : "";
      if (isHtmlPreviewFenceLanguage(className)) {
        return <HtmlPrototypeCard source={{ kind: "inline", html: code }} />;
      }
      return <MessageCodeBlock className={className} code={code} />;
    },
    code({ className, children }) {
      // react-markdown v10 把 inline/block 都走 code；围栏代码已由上面的 `pre`
      // 渲染器接管，这里只渲染行内代码，非行内分支保留原有 `<code>` 结构。
      const isInline =
        typeof className !== "string" || !className.includes("language-");
      if (!isInline) {
        return <code className={className}>{children}</code>;
      }

      const inlineText = typeof children === "string" ? children : null;
      const filePath =
        inlineText === null
          ? null
          : inlineCodeFilePath(inlineText, sessionFileLinks);
      // 中间的 undefined 判定只为让 TS 收窄出 sessionFileLinks：
      // inlineCodeFilePath 返回非 null 时它必然已定义。
      if (
        filePath === null ||
        sessionFileLinks === undefined ||
        !isWorkspaceFilePath(filePath)
      ) {
        return <code className="agents-message__code-inline">{children}</code>;
      }

      const openFilePath = sessionFileLinks.openFilePath;
      return (
        <button
          type="button"
          className="agents-message__code-inline agents-message__code-inline--link"
          aria-label={t("agentsFeature.openWorkspaceFileLink", {
            path: filePath,
          })}
          onClick={() => openFilePath(filePath)}
        >
          {children}
        </button>
      );
    },
  };
}

interface AgentMarkdownProps {
  children: string;
  /** 本地文件链接能力；缺失时本地路径只显示文本（不接管链接）。 */
  sessionFileLinks?: SessionFileLinks;
  /**
   * 允许渲染工作区 HTML 预览卡的相对路径集合（已完成去重）。
   * 省略时按消息正文中所有存在的工作区 `.html`/`.htm` 引用渲染（兼容独立调用方）。
   */
  workspaceHtmlPreviewPaths?: readonly string[];
  /** 点击已加载内联图片时打开统一 Lightbox；省略时保持可渲染且点击无副作用。 */
  onOpenImageLightbox?: (image: MessageLightboxImage) => void;
}

/** 无候选路径时的稳定空数组，避免每次渲染换新引用导致探测 effect 重跑。 */
const NO_CANDIDATE_PATHS: readonly string[] = [];

function deduplicatePaths(paths: readonly string[]): readonly string[] {
  if (paths.length === 0) {
    return NO_CANDIDATE_PATHS;
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const filePath of paths) {
    if (filePath.length === 0 || seen.has(filePath)) {
      continue;
    }
    seen.add(filePath);
    result.push(filePath);
  }
  return result.length === 0 ? NO_CANDIDATE_PATHS : result;
}

/**
 * 单个行内代码 span → 工作区相对路径；不像路径、无法相对化或未接侧栏时返回 `null`。
 *
 * 渲染与候选收集共用这一处归一化，避免判定口径分叉。
 */
function inlineCodeFilePath(
  text: string,
  sessionFileLinks: SessionFileLinks | undefined,
): string | null {
  if (sessionFileLinks === undefined) {
    return null;
  }
  return resolveInlineCodeFilePath(
    text,
    sessionFileLinks.workspacePath,
    sessionFileLinks.homePath,
  );
}

/**
 * 从消息文本里扫出需要做存在性检查的工作区相对路径（去重）。
 *
 * 默认包括单反引号 span 与本地 `.html`/`.htm` 引用；仅当开启 `verifyFileLinks` 时
 * 额外并入 Markdown 普通链接里的工作区路径，围栏代码块内的路径不探测。
 */
function collectCandidatePaths(
  markdown: string,
  sessionFileLinks: SessionFileLinks | undefined,
  htmlCandidatePaths: readonly string[],
): readonly string[] {
  if (sessionFileLinks === undefined) {
    return NO_CANDIDATE_PATHS;
  }

  const paths = new Set<string>(htmlCandidatePaths);
  for (const text of extractInlineCodeTexts(markdown)) {
    const filePath = inlineCodeFilePath(text, sessionFileLinks);
    if (filePath !== null) {
      paths.add(filePath);
    }
  }
  if (sessionFileLinks.verifyFileLinks === true) {
    for (const filePath of extractMarkdownLinkFilePaths(
      markdown,
      sessionFileLinks,
    )) {
      paths.add(filePath);
    }
  }
  return paths.size === 0 ? NO_CANDIDATE_PATHS : [...paths];
}

export const AgentMarkdown = memo(function AgentMarkdown({
  children,
  sessionFileLinks,
  workspaceHtmlPreviewPaths,
  onOpenImageLightbox,
}: AgentMarkdownProps) {
  const { t } = useI18n();
  const htmlCandidatePaths = useMemo(() => {
    if (sessionFileLinks === undefined) {
      return NO_CANDIDATE_PATHS;
    }
    if (workspaceHtmlPreviewPaths !== undefined) {
      return deduplicatePaths(workspaceHtmlPreviewPaths);
    }
    return extractMarkdownHtmlFilePaths(children, sessionFileLinks);
  }, [children, sessionFileLinks, workspaceHtmlPreviewPaths]);
  const candidatePaths = useMemo(
    () => collectCandidatePaths(children, sessionFileLinks, htmlCandidatePaths),
    [children, htmlCandidatePaths, sessionFileLinks],
  );
  const isWorkspaceFilePath = useWorkspaceFileExistence(
    sessionFileLinks,
    candidatePaths,
  );
  const components = useMemo(
    () =>
      createMarkdownComponents(
        children,
        sessionFileLinks,
        isWorkspaceFilePath,
        onOpenImageLightbox,
        t,
      ),
    [children, isWorkspaceFilePath, onOpenImageLightbox, sessionFileLinks, t],
  );

  const existingHtmlPaths = useMemo(
    () =>
      sessionFileLinks === undefined
        ? NO_CANDIDATE_PATHS
        : htmlCandidatePaths.filter((filePath) =>
            isWorkspaceFilePath(filePath),
          ),
    [htmlCandidatePaths, isWorkspaceFilePath, sessionFileLinks],
  );

  return (
    <div className="agents-message__markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeMarkdownTableWidths]}
        components={components}
        urlTransform={transformUrl}
      >
        {children}
      </ReactMarkdown>
      {sessionFileLinks === undefined
        ? null
        : existingHtmlPaths.map((filePath) => (
            <HtmlPrototypeCard
              key={filePath}
              source={{
                kind: "workspace",
                filePath,
                sessionFileLinks,
              }}
            />
          ))}
    </div>
  );
});
