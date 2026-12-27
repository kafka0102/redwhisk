export type SyntaxLanguage =
  | "css"
  | "generic"
  | "html"
  | "javascript"
  | "json"
  | "markdown"
  | "python"
  | "rust"
  | "shell"
  | "tsx"
  | "typescript";

export interface SyntaxToken {
  text: string;
  kind?: string;
}

export interface CompiledHighlightPattern {
  kind: string;
  regex: RegExp;
  isIdentifier?: boolean;
}

export interface CompiledLanguageRules {
  patterns: readonly CompiledHighlightPattern[];
  keywords?: ReadonlySet<string>;
  literals?: ReadonlySet<string>;
}

const EXTENSION_LANGUAGE: Record<string, SyntaxLanguage> = {
  bash: "shell",
  cjs: "javascript",
  css: "css",
  htm: "html",
  html: "html",
  js: "javascript",
  json: "json",
  jsx: "javascript",
  less: "css",
  markdown: "markdown",
  md: "markdown",
  mjs: "javascript",
  py: "python",
  rs: "rust",
  sass: "css",
  scss: "css",
  sh: "shell",
  svg: "html",
  ts: "typescript",
  tsx: "tsx",
  xml: "html",
  zsh: "shell",
};

const COMMON_LITERALS = new Set(["false", "null", "None", "true", "undefined"]);

const JAVASCRIPT_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "default",
  "do",
  "else",
  "export",
  "extends",
  "finally",
  "for",
  "from",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "of",
  "return",
  "satisfies",
  "switch",
  "throw",
  "try",
  "type",
  "typeof",
  "var",
  "while",
  "yield",
]);

const PYTHON_KEYWORDS = new Set([
  "and",
  "as",
  "assert",
  "async",
  "await",
  "break",
  "class",
  "continue",
  "def",
  "elif",
  "else",
  "except",
  "finally",
  "for",
  "from",
  "global",
  "if",
  "import",
  "in",
  "is",
  "lambda",
  "nonlocal",
  "not",
  "or",
  "pass",
  "raise",
  "return",
  "try",
  "while",
  "with",
  "yield",
]);

const RUST_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "const",
  "continue",
  "crate",
  "else",
  "enum",
  "extern",
  "false",
  "fn",
  "for",
  "if",
  "impl",
  "in",
  "let",
  "match",
  "mod",
  "move",
  "mut",
  "pub",
  "ref",
  "return",
  "self",
  "Self",
  "static",
  "struct",
  "super",
  "trait",
  "true",
  "type",
  "unsafe",
  "use",
  "where",
  "while",
]);

const JSON_RULES: CompiledLanguageRules = {
  patterns: [
    { kind: "property", regex: /"(?:\\.|[^"\\])*"(?=\s*:)/y },
    { kind: "string", regex: /"(?:\\.|[^"\\])*"/y },
    { kind: "number", regex: /-?\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b/iy },
    { kind: "literal", regex: /\b(?:false|null|true)\b/y },
    { kind: "operator", regex: /[{}[\],:]/y },
  ],
};

const CSS_RULES: CompiledLanguageRules = {
  patterns: [
    { kind: "comment", regex: /\/\*.*?\*\//y },
    { kind: "property", regex: /--[\w-]+(?=\s*:)/y },
    { kind: "property", regex: /[a-z-]+(?=\s*:)/iy },
    { kind: "keyword", regex: /@[\w-]+/y },
    { kind: "string", regex: /"(?:\\.|[^"\\])*"/y },
    { kind: "string", regex: /'(?:\\.|[^'\\])*'/y },
    { kind: "literal", regex: /#[0-9a-f]{3,8}\b/iy },
    {
      kind: "number",
      regex: /-?\b\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|s|ms)?\b/y,
    },
    { kind: "function", regex: /[a-z-]+(?=\()/iy },
    { kind: "operator", regex: /[{}()[\].,:;<>+\-*/%=&|!?~^]+/y },
  ],
};

const HTML_RULES: CompiledLanguageRules = {
  patterns: [
    { kind: "comment", regex: /<!--.*?-->/y },
    { kind: "keyword", regex: /<\/?[A-Za-z][\w:-]*/y },
    { kind: "property", regex: /[A-Za-z_:][\w:.-]*(?==)/y },
    { kind: "string", regex: /"(?:\\.|[^"\\])*"/y },
    { kind: "string", regex: /'(?:\\.|[^'\\])*'/y },
    { kind: "operator", regex: /(?:(?!<!--)[<>/=])+/y },
  ],
};

const MARKDOWN_RULES: CompiledLanguageRules = {
  patterns: [
    { kind: "keyword", regex: /#{1,6}(?=\s)/y },
    { kind: "keyword", regex: /```.*$/y },
    { kind: "comment", regex: />\s.*$/y },
    { kind: "operator", regex: /[*_`~[\]()#-]+/y },
  ],
};

const SHELL_RULES: CompiledLanguageRules = {
  patterns: [
    { kind: "comment", regex: /#.*/y },
    { kind: "string", regex: /"(?:\\.|[^"\\])*"/y },
    { kind: "string", regex: /'(?:\\.|[^'\\])*'/y },
    { kind: "variable", regex: /\$\{[^}]+\}|\$[A-Za-z_]\w*/y },
    {
      kind: "keyword",
      regex:
        /\b(?:case|do|done|elif|else|esac|export|fi|for|function|if|in|local|return|then|while)\b/y,
    },
    { kind: "property", regex: /--?[A-Za-z0-9][\w-]*/y },
    { kind: "operator", regex: /[{}()[\].,:;<>+\-*/%=&|!?~^]+/y },
  ],
};

const GENERIC_RULES: CompiledLanguageRules = {
  patterns: [
    { kind: "string", regex: /"(?:\\.|[^"\\])*"/y },
    { kind: "string", regex: /'(?:\\.|[^'\\])*'/y },
    { kind: "number", regex: /\b\d+(?:\.\d+)?\b/y },
    { kind: "operator", regex: /[{}()[\].,:;<>+\-*/%=&|!?~^]+/y },
  ],
};

function createKeywordLanguageRules(
  lineCommentRegex: RegExp,
  keywords: ReadonlySet<string>,
): CompiledLanguageRules {
  return {
    keywords,
    literals: COMMON_LITERALS,
    patterns: [
      { kind: "comment", regex: lineCommentRegex },
      { kind: "comment", regex: /\/\*.*?\*\//y },
      { kind: "string", regex: /"(?:\\.|[^"\\])*"/y },
      { kind: "string", regex: /'(?:\\.|[^'\\])*'/y },
      { kind: "string", regex: /`(?:\\.|[^`\\])*`/y },
      { kind: "decorator", regex: /@[A-Za-z_$][\w$]*/y },
      { kind: "number", regex: /\b\d+(?:\.\d+)?\b/y },
      { kind: "identifier", regex: /[A-Za-z_$][\w$]*/y, isIdentifier: true },
      { kind: "operator", regex: /[{}()[\].,:;<>+\-*/%=&|!?~^]+/y },
    ],
  };
}

const JAVASCRIPT_RULES = createKeywordLanguageRules(
  /\/\/.*/y,
  JAVASCRIPT_KEYWORDS,
);
const PYTHON_RULES = createKeywordLanguageRules(/#.*/y, PYTHON_KEYWORDS);
const RUST_RULES = createKeywordLanguageRules(
  /\/\/\/.*|\/\/.*/y,
  RUST_KEYWORDS,
);

const COMPILED_LANGUAGE_RULES: Readonly<
  Record<SyntaxLanguage, CompiledLanguageRules>
> = {
  css: CSS_RULES,
  generic: GENERIC_RULES,
  html: HTML_RULES,
  javascript: JAVASCRIPT_RULES,
  json: JSON_RULES,
  markdown: MARKDOWN_RULES,
  python: PYTHON_RULES,
  rust: RUST_RULES,
  shell: SHELL_RULES,
  tsx: JAVASCRIPT_RULES,
  typescript: JAVASCRIPT_RULES,
};

/** 返回预编译且缓存的语言规则表，避免逐行创建 RegExp。 */
export function getCompiledLanguageRules(
  language: SyntaxLanguage,
): CompiledLanguageRules {
  return COMPILED_LANGUAGE_RULES[language];
}

export function detectLanguage(path: string): SyntaxLanguage {
  const normalizedPath = path.toLowerCase().split(/[?#]/)[0];
  const pathSegments = normalizedPath.split(/[\\/]/);
  const fileName = pathSegments[pathSegments.length - 1];
  if (fileName === "dockerfile" || fileName.endsWith(".dockerfile")) {
    return "shell";
  }
  if (fileName === "makefile") {
    return "shell";
  }
  if (fileName.endsWith(".d.ts")) {
    return "typescript";
  }
  const fileNameSegments = fileName.split(".");
  const extension = fileName.includes(".")
    ? fileNameSegments[fileNameSegments.length - 1]
    : "";
  return extension ? (EXTENSION_LANGUAGE[extension] ?? "generic") : "generic";
}

function isFollowedByOpenParen(line: string, startIndex: number): boolean {
  let cursor = startIndex;
  while (cursor < line.length) {
    const ch = line.charCodeAt(cursor);
    if (ch !== 32 && ch !== 9) {
      return ch === 40;
    }
    cursor += 1;
  }
  return false;
}

function classifyIdentifier(
  word: string,
  line: string,
  endIndex: number,
  rules: CompiledLanguageRules,
): string | undefined {
  if (rules.literals?.has(word)) {
    return "literal";
  }
  if (isFollowedByOpenParen(line, endIndex)) {
    return "function";
  }
  const firstChar = word.charCodeAt(0);
  if (firstChar >= 65 && firstChar <= 90) {
    return "type";
  }
  if (rules.keywords?.has(word)) {
    return "keyword";
  }
  return undefined;
}

export function highlightSyntaxLine(
  line: string,
  language: SyntaxLanguage,
): SyntaxToken[] {
  const rules = getCompiledLanguageRules(language);
  const { patterns } = rules;
  const tokens: SyntaxToken[] = [];
  let pendingPlain = "";
  let index = 0;

  const flushPlain = () => {
    if (pendingPlain.length > 0) {
      tokens.push({ text: pendingPlain });
      pendingPlain = "";
    }
  };

  while (index < line.length) {
    let matchedText: string | null = null;
    let matchedKind: string | undefined;

    for (let i = 0; i < patterns.length; i += 1) {
      const pattern = patterns[i];
      pattern.regex.lastIndex = index;
      const match = pattern.regex.exec(line);
      if (!match) {
        continue;
      }
      matchedText = match[0];
      matchedKind = pattern.isIdentifier
        ? classifyIdentifier(
            matchedText,
            line,
            index + matchedText.length,
            rules,
          )
        : pattern.kind;
      break;
    }

    if (matchedText !== null) {
      if (matchedKind !== undefined) {
        flushPlain();
        tokens.push({ text: matchedText, kind: matchedKind });
      } else {
        pendingPlain += matchedText;
      }
      index += matchedText.length;
      continue;
    }

    pendingPlain += line[index];
    index += 1;
  }

  flushPlain();
  return tokens;
}
