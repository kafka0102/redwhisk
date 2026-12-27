import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  detectLanguage,
  getCompiledLanguageRules,
  highlightSyntaxLine,
  type SyntaxLanguage,
} from "./diff-syntax-highlighter";
import { HighlightedDiffBlock } from "./highlighted-diff-block";

const ALL_LANGUAGES: SyntaxLanguage[] = [
  "css",
  "generic",
  "html",
  "javascript",
  "json",
  "markdown",
  "python",
  "rust",
  "shell",
  "tsx",
  "typescript",
];

describe("diff-syntax-highlighter", () => {
  it("detectLanguage 覆盖全部 11 种语言与特殊文件名", () => {
    expect(detectLanguage("src/styles.css")).toBe("css");
    expect(detectLanguage("README.unknown")).toBe("generic");
    expect(detectLanguage("index.html")).toBe("html");
    expect(detectLanguage("app.js")).toBe("javascript");
    expect(detectLanguage("package.json")).toBe("json");
    expect(detectLanguage("docs/guide.md")).toBe("markdown");
    expect(detectLanguage("script.py")).toBe("python");
    expect(detectLanguage("src/main.rs")).toBe("rust");
    expect(detectLanguage("Dockerfile")).toBe("shell");
    expect(detectLanguage("app.dockerfile")).toBe("shell");
    expect(detectLanguage("Makefile")).toBe("shell");
    expect(detectLanguage("LICENSE")).toBe("generic");
    expect(detectLanguage("")).toBe("generic");
    expect(detectLanguage("src/app.tsx")).toBe("tsx");
    expect(detectLanguage("src/types.d.ts")).toBe("typescript");
    expect(detectLanguage("src/index.ts?v=1#hash")).toBe("typescript");
  });

  it("按全部 11 种 SyntaxLanguage 预编译缓存 sticky 规则表且逐行高亮不重建 RegExp", () => {
    for (const language of ALL_LANGUAGES) {
      const first = getCompiledLanguageRules(language);
      const second = getCompiledLanguageRules(language);
      expect(second).toBe(first);
      expect(first.patterns.length).toBeGreaterThan(0);
      for (const pattern of first.patterns) {
        expect(pattern.regex.sticky).toBe(true);
      }
    }

    const regExpSpy = vi.spyOn(globalThis, "RegExp");
    try {
      highlightSyntaxLine('const value = foo123 + "hi";', "typescript");
      highlightSyntaxLine("fn run() -> bool { true }", "rust");
      highlightSyntaxLine("def check(x): return None", "python");
      expect(regExpSpy).not.toHaveBeenCalled();
    } finally {
      regExpSpy.mockRestore();
    }
  });

  it("关键词型语言完整匹配标识符：foo123 与 foo_if 不误拆，且正确分类 literal/function/type/keyword", () => {
    const tokens = highlightSyntaxLine(
      'const foo123 = foo_if(MyType, true) // note "ignored"',
      "typescript",
    );

    expect(tokens).toEqual([
      { text: "const", kind: "keyword" },
      { text: " foo123 " },
      { text: "=", kind: "operator" },
      { text: " " },
      { text: "foo_if", kind: "function" },
      { text: "(", kind: "operator" },
      { text: "MyType", kind: "type" },
      { text: ",", kind: "operator" },
      { text: " " },
      { text: "true", kind: "literal" },
      { text: ")", kind: "operator" },
      { text: " " },
      { text: '// note "ignored"', kind: "comment" },
    ]);

    // 单独作为普通标识符的 foo_if / $bar 同样不被误拆或误判为类型。
    expect(highlightSyntaxLine("foo_if", "typescript")).toEqual([
      { text: "foo_if" },
    ]);
    expect(highlightSyntaxLine("$bar", "typescript")).toEqual([
      { text: "$bar" },
    ]);
    // 空格与制表符后接 "(" 均应识别为 function。
    expect(highlightSyntaxLine("foo (x)", "typescript")).toEqual([
      { text: "foo", kind: "function" },
      { text: " " },
      { text: "(", kind: "operator" },
      { text: "x" },
      { text: ")", kind: "operator" },
    ]);
    expect(highlightSyntaxLine("foo\t(x)", "typescript")).toEqual([
      { text: "foo", kind: "function" },
      { text: "\t" },
      { text: "(", kind: "operator" },
      { text: "x" },
      { text: ")", kind: "operator" },
    ]);
    expect(highlightSyntaxLine("foo123", "python")).toEqual([
      { text: "foo123" },
    ]);
    expect(highlightSyntaxLine("foo_if", "rust")).toEqual([{ text: "foo_if" }]);
  });

  it("正确处理注释、转义字符串、数字、模板字符串与装饰器", () => {
    expect(
      highlightSyntaxLine(
        "@dec \"a\\\"b\" 'c\\'d' `e\\`f` 42 3.14 /* block */",
        "javascript",
      ),
    ).toEqual([
      { text: "@dec", kind: "decorator" },
      { text: " " },
      { text: '"a\\"b"', kind: "string" },
      { text: " " },
      { text: "'c\\'d'", kind: "string" },
      { text: " " },
      { text: "`e\\`f`", kind: "string" },
      { text: " " },
      { text: "42", kind: "number" },
      { text: " " },
      { text: "3.14", kind: "number" },
      { text: " " },
      { text: "/* block */", kind: "comment" },
    ]);

    expect(highlightSyntaxLine("/// doc comment", "rust")).toEqual([
      { text: "/// doc comment", kind: "comment" },
    ]);
    expect(highlightSyntaxLine("# py comment", "python")).toEqual([
      { text: "# py comment", kind: "comment" },
    ]);
  });

  it("覆盖 json/css/html/markdown/shell/generic 全部语言关键 token", () => {
    expect(highlightSyntaxLine('{"k": -1.5e2, "b": false}', "json")).toEqual([
      { text: "{", kind: "operator" },
      { text: '"k"', kind: "property" },
      { text: ":", kind: "operator" },
      { text: " " },
      { text: "-1.5e2", kind: "number" },
      { text: ",", kind: "operator" },
      { text: " " },
      { text: '"b"', kind: "property" },
      { text: ":", kind: "operator" },
      { text: " " },
      { text: "false", kind: "literal" },
      { text: "}", kind: "operator" },
    ]);

    expect(
      highlightSyntaxLine("/* c */ --gap: 12px; color: #ff0;", "css"),
    ).toEqual([
      { text: "/* c */", kind: "comment" },
      { text: " " },
      { text: "--gap", kind: "property" },
      { text: ":", kind: "operator" },
      { text: " " },
      { text: "12px", kind: "number" },
      { text: ";", kind: "operator" },
      { text: " " },
      { text: "color", kind: "property" },
      { text: ":", kind: "operator" },
      { text: " " },
      { text: "#ff0", kind: "literal" },
      { text: ";", kind: "operator" },
    ]);

    expect(highlightSyntaxLine('<div id="x"><!--c-->', "html")).toEqual([
      { text: "<div", kind: "keyword" },
      { text: " " },
      { text: "id", kind: "property" },
      { text: "=", kind: "operator" },
      { text: '"x"', kind: "string" },
      { text: ">", kind: "operator" },
      { text: "<!--c-->", kind: "comment" },
    ]);
    expect(highlightSyntaxLine("<br/>", "html")).toEqual([
      { text: "<br", kind: "keyword" },
      { text: "/>", kind: "operator" },
    ]);

    expect(highlightSyntaxLine("## Title", "markdown")).toEqual([
      { text: "##", kind: "keyword" },
      { text: " Title" },
    ]);
    expect(highlightSyntaxLine("> quote text", "markdown")).toEqual([
      { text: "> quote text", kind: "comment" },
    ]);

    expect(
      highlightSyntaxLine('if [ "$FOO" ]; then --flag # c', "shell"),
    ).toEqual([
      { text: "if", kind: "keyword" },
      { text: " " },
      { text: "[", kind: "operator" },
      { text: " " },
      { text: '"$FOO"', kind: "string" },
      { text: " " },
      { text: "];", kind: "operator" },
      { text: " " },
      { text: "then", kind: "keyword" },
      { text: " " },
      { text: "--flag", kind: "property" },
      { text: " " },
      { text: "# c", kind: "comment" },
    ]);
    expect(highlightSyntaxLine("echo ${HOME} foo_if", "shell")).toEqual([
      { text: "echo " },
      { text: "${HOME}", kind: "variable" },
      { text: " foo_if" },
    ]);

    expect(highlightSyntaxLine('plain words 123 "ok"', "generic")).toEqual([
      { text: "plain words " },
      { text: "123", kind: "number" },
      { text: " " },
      { text: '"ok"', kind: "string" },
    ]);
  });

  it("合并相邻普通字符为单一 plain token，未闭合字符串安全退化不拆分", () => {
    expect(highlightSyntaxLine("hello world plain text", "generic")).toEqual([
      { text: "hello world plain text" },
    ]);
    expect(highlightSyntaxLine('"unterminated string', "generic")).toEqual([
      { text: '"unterminated string' },
    ]);
    expect(highlightSyntaxLine('"unterminated string', "typescript")).toEqual([
      { text: '"unterminated string' },
    ]);
  });

  it("HighlightedDiffBlock 渲染保留既有类名且大幅减少 plain span 数量", () => {
    const diff = [
      "@@ -1,3 +1,3 @@",
      '-const oldName = "Old";',
      '+const newName = "New";',
      " plain unchanged text only",
      "\\ No newline at end of file",
    ].join("\n");

    const { container } = render(
      <HighlightedDiffBlock diff={diff} path="src/example.tsx" />,
    );

    const code = container.querySelector(".agents-message__diff-code");
    expect(code).toHaveAttribute("data-language", "tsx");
    expect(
      container.querySelector(
        '.agents-message__diff-line[data-line-kind="hunk"]',
      ),
    ).not.toBeNull();
    expect(
      container.querySelector(
        '.agents-message__diff-line[data-line-kind="meta"]',
      ),
    ).not.toBeNull();
    expect(
      container.querySelector(
        '.agents-message__diff-line[data-line-kind="delete"] .agents-message__syntax--keyword',
      ),
    ).toHaveTextContent("const");
    expect(
      container.querySelector(
        '.agents-message__diff-line[data-line-kind="delete"] .agents-message__syntax--string',
      ),
    ).toHaveTextContent('"Old"');
    expect(
      container.querySelector(
        '.agents-message__diff-line[data-line-kind="add"] .agents-message__syntax--string',
      ),
    ).toHaveTextContent('"New"');

    const contextSpans = container.querySelectorAll(
      '.agents-message__diff-line[data-line-kind="context"] .agents-message__diff-content > span',
    );
    expect(contextSpans).toHaveLength(1);
    expect(contextSpans[0]).toHaveTextContent("plain unchanged text only");
  });
});
