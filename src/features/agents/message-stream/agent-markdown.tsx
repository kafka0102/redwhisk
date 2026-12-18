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
import {
  createContext,
  memo,
  useContext,
  useMemo,
  type ReactNode,
} from "react";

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
import { splitStreamingMarkdownBlocks } from "./markdown-stream-blocks";
import { MessageCodeBlock } from "./message-code-block";
import type { MessageLightboxImage } from "./message-image-lightbox";
import { rehypeSplitBareAutolinkAtCjkFullStop } from "./rehype-split-bare-autolink";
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

const REMARK_PLUGINS = [remarkGfm];
const REHYPE_PLUGINS = [
  rehypeMarkdownTableWidths,
  rehypeSplitBareAutolinkAtCjkFullStop,
];

/** 流式输出时候选工作区路径探测去抖间隔（ms）。 */
const STREAMING_FILE_EXISTENCE_DEBOUNCE_MS = 300;

interface AgentMarkdownEnvValue {
  sessionFileLinks: SessionFileLinks | undefined;
  onOpenImageLightbox: ((image: MessageLightboxImage) => void) | undefined;
  t: TFunction;
}

const AgentMarkdownEnvContext = createContext<AgentMarkdownEnvValue>({
  sessionFileLinks: undefined,
  onOpenImageLightbox: undefined,
  t: String as unknown as TFunction,
});

const WorkspaceFileExistenceContext = createContext<
  (relativePath: string) => boolean
>(() => false);

const MarkdownCodeStreamingContext = createContext<boolean>(false);

function MarkdownAnchor({
  href,
  children,
}: {
  href?: string;
  children?: ReactNode;
}) {
  const { sessionFileLinks, t } = useContext(AgentMarkdownEnvContext);
  const isWorkspaceFilePath = useContext(WorkspaceFileExistenceContext);
  const reference = href ? parseFileReference(href) : null;
  if (reference?.kind === "external") {
    return (
      <a href={reference.href} target="_blank" rel="noreferrer">
        {children}
      </a>
    );
  }

  if (sessionFileLinks === undefined || reference?.kind !== "local") {
    // 解析不了的链接不带 href，也不把原始指令（如 :codex-file-citation）显示出来。
    return <span>{children}</span>;
  }

  const filePath = resolveWorkspaceRelativePath(
    reference.path.replace(/[?#].*$/, ""),
    sessionFileLinks.workspacePath,
    sessionFileLinks.homePath,
  );
  if (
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
      {children}
    </button>
  );
}

function MarkdownImage({
  src,
  alt,
  title,
}: {
  src?: string;
  alt?: string;
  title?: string;
}) {
  const { sessionFileLinks, onOpenImageLightbox } = useContext(
    AgentMarkdownEnvContext,
  );
  return (
    <MarkdownInlineImage
      src={src}
      alt={alt}
      title={title}
      sessionFileLinks={sessionFileLinks}
      onOpenImageLightbox={onOpenImageLightbox}
    />
  );
}

interface HastPreCodeElement {
  properties: { className?: unknown };
  children: Array<{ value: string }>;
}

function MarkdownPre({
  node,
}: {
  children?: ReactNode;
  node?: ExtraProps["node"];
}) {
  const isStreaming = useContext(MarkdownCodeStreamingContext);
  // react-markdown 在无 rehype-raw 时仅由 mdast code 节点生成 <pre><code><text></code></pre>，
  // 直接按该固定 HAST 形状读取原文与 language-* className，避免引入不可达分支。
  const codeElement = (node as { children: HastPreCodeElement[] }).children[0];
  const rawClassName = codeElement.properties.className;
  const className = Array.isArray(rawClassName)
    ? rawClassName.join(" ")
    : undefined;
  const code = codeElement.children[0].value;
  if (isHtmlPreviewFenceLanguage(className)) {
    return <HtmlPrototypeCard source={{ kind: "inline", html: code }} />;
  }
  return (
    <MessageCodeBlock
      className={className}
      code={code}
      isStreaming={isStreaming}
    />
  );
}

function MarkdownInlineCode({ children }: { children?: ReactNode }) {
  const { sessionFileLinks, t } = useContext(AgentMarkdownEnvContext);
  const isWorkspaceFilePath = useContext(WorkspaceFileExistenceContext);
  if (sessionFileLinks === undefined) {
    return <code className="agents-message__code-inline">{children}</code>;
  }
  // 行内反引号 span 在无 rehype-raw 时固定只产出纯文本字符串子节点。
  const filePath = resolveInlineCodeFilePath(
    children as string,
    sessionFileLinks.workspacePath,
    sessionFileLinks.homePath,
  );
  if (filePath === null || !isWorkspaceFilePath(filePath)) {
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
}

/**
 * 模块级静态组件映射：通过 Context 接收环境与路径存在性更新，避免 `ReactMarkdown`
 * 因 `components` 引用变化重建子树导致代码块或 HTML 预览 iframe 卸载。
 */
const STATIC_COMPONENTS: Components = {
  a({ href, children }) {
    return <MarkdownAnchor href={href}>{children}</MarkdownAnchor>;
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
      <MarkdownImage
        // react-markdown 从 Markdown 语法解析出的图片地址只可能是 string | undefined。
        src={src as string | undefined}
        alt={alt}
        title={title}
      />
    );
  },
  ...markdownTableComponents,
  // 围栏代码块由 `pre` 接管：react-markdown 只在围栏代码外生成 `<pre>`（行内代码
  // 没有这一层），所以「是不是围栏」只在这里判断 —— 只看 `code` 的 className 区分
  // 不出两者（没有 info string 的围栏不带 `language-*`）。围栏原文与 info string
  // 取自 `node`，避免外层 `<pre>` 与 `MessageCodeBlock` 自带的 `<pre>` 叠成两层。
  pre({ children, node }) {
    return <MarkdownPre node={node}>{children}</MarkdownPre>;
  },
  code({ children }) {
    return <MarkdownInlineCode>{children}</MarkdownInlineCode>;
  },
};

const MemoizedMarkdownChunk = memo(function MemoizedMarkdownChunk({
  content,
  isStreaming,
}: {
  content: string;
  isStreaming: boolean;
}) {
  return (
    <MarkdownCodeStreamingContext.Provider value={isStreaming}>
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        components={STATIC_COMPONENTS}
        urlTransform={transformUrl}
      >
        {content}
      </ReactMarkdown>
    </MarkdownCodeStreamingContext.Provider>
  );
});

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
  /** 是否处于流式输出阶段；启用时按已闭合顶层块增量解析并对代码高亮与探测去抖。 */
  isStreaming?: boolean;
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
  isStreaming = false,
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
  const rawCandidatePaths = useMemo(
    () => collectCandidatePaths(children, sessionFileLinks, htmlCandidatePaths),
    [children, htmlCandidatePaths, sessionFileLinks],
  );
  const candidatePathsKey = rawCandidatePaths.join("\0");
  const candidatePaths = useMemo(
    () =>
      candidatePathsKey.length === 0
        ? NO_CANDIDATE_PATHS
        : candidatePathsKey.split("\0"),
    [candidatePathsKey],
  );
  const isWorkspaceFilePath = useWorkspaceFileExistence(
    sessionFileLinks,
    candidatePaths,
    isStreaming ? STREAMING_FILE_EXISTENCE_DEBOUNCE_MS : 0,
  );
  const envValue = useMemo<AgentMarkdownEnvValue>(
    () => ({ sessionFileLinks, onOpenImageLightbox, t }),
    [onOpenImageLightbox, sessionFileLinks, t],
  );
  const blocks = useMemo(
    () => (isStreaming ? splitStreamingMarkdownBlocks(children) : [children]),
    [children, isStreaming],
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
      <AgentMarkdownEnvContext.Provider value={envValue}>
        <WorkspaceFileExistenceContext.Provider value={isWorkspaceFilePath}>
          {blocks.map((block, index) => (
            <MemoizedMarkdownChunk
              key={index}
              content={block}
              isStreaming={isStreaming && index === blocks.length - 1}
            />
          ))}
        </WorkspaceFileExistenceContext.Provider>
      </AgentMarkdownEnvContext.Provider>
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
