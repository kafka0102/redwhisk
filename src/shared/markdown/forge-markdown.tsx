import { memo, useMemo, type ComponentProps, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";

import {
  markdownTableComponents,
  rehypeMarkdownTableWidths,
} from "./markdown-table-layout";

interface ForgeMarkdownProps {
  children: string;
  className?: string;
  components?: Components;
}

const FORGE_SANITIZE_SCHEMA = {
  ...defaultSchema,
  // rehype-sanitize@6 的 defaultSchema 固定提供 tagNames 与 strip，收窄类型以避免不可达的 ?? [] 分支。
  tagNames: [...(defaultSchema.tagNames as readonly string[]), "u", "mark"],
  strip: [...(defaultSchema.strip as readonly string[]), "style"],
};

function ForgeMarkdownLink({
  href,
  children,
}: {
  href?: string;
  children?: ReactNode;
}) {
  if (!href) {
    return <span>{children}</span>;
  }
  if (href.startsWith("#")) {
    return <a href={href}>{children}</a>;
  }
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

const FORGE_REMARK_PLUGINS: NonNullable<
  ComponentProps<typeof ReactMarkdown>["remarkPlugins"]
> = [remarkGfm];

const FORGE_REHYPE_PLUGINS: NonNullable<
  ComponentProps<typeof ReactMarkdown>["rehypePlugins"]
> = [
  rehypeRaw,
  [rehypeSanitize, FORGE_SANITIZE_SCHEMA],
  rehypeMarkdownTableWidths,
];

const DEFAULT_FORGE_COMPONENTS: Components = {
  a: ForgeMarkdownLink,
  ...markdownTableComponents,
};

function ForgeMarkdownBase({
  children,
  className,
  components,
}: ForgeMarkdownProps) {
  const rootClassName = className
    ? `forge-markdown ${className}`
    : "forge-markdown";
  const mergedComponents = useMemo<Components>(
    () =>
      components
        ? { ...DEFAULT_FORGE_COMPONENTS, ...components }
        : DEFAULT_FORGE_COMPONENTS,
    [components],
  );

  return (
    <div className={rootClassName}>
      <ReactMarkdown
        remarkPlugins={FORGE_REMARK_PLUGINS}
        rehypePlugins={FORGE_REHYPE_PLUGINS}
        components={mergedComponents}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}

export const ForgeMarkdown = memo(ForgeMarkdownBase);
ForgeMarkdown.displayName = "ForgeMarkdown";
