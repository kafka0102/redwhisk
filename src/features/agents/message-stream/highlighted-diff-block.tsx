import { memo } from "react";

import { detectLanguage, highlightSyntaxLine } from "./diff-syntax-highlighter";

type DiffLineKind = "add" | "delete" | "context" | "hunk" | "meta";

interface ParsedDiffLine {
  kind: DiffLineKind;
  prefix: string;
  content: string;
}

interface HighlightedDiffBlockProps {
  diff: string;
  path: string;
}

export const HighlightedDiffBlock = memo(function HighlightedDiffBlock({
  diff,
  path,
}: HighlightedDiffBlockProps) {
  const language = detectLanguage(path);
  const lines = splitDiffLines(diff);
  return (
    <pre className="agents-message__output agents-message__output--diff">
      <code className="agents-message__diff-code" data-language={language}>
        {lines.map((line, index) => {
          const parsedLine = parseDiffLine(line);
          const tokens =
            parsedLine.kind === "hunk" || parsedLine.kind === "meta"
              ? [{ text: parsedLine.content, kind: parsedLine.kind }]
              : highlightSyntaxLine(parsedLine.content, language);
          return (
            <span
              className={`agents-message__diff-line agents-message__diff-line--${parsedLine.kind}`}
              data-line-kind={parsedLine.kind}
              key={`${index}-${line}`}
            >
              <span className="agents-message__diff-prefix" aria-hidden="true">
                {parsedLine.prefix}
              </span>
              <span className="agents-message__diff-content">
                {tokens.map((token, tokenIndex) => (
                  <span
                    className={
                      token.kind
                        ? `agents-message__syntax agents-message__syntax--${token.kind}`
                        : undefined
                    }
                    key={`${tokenIndex}-${token.text}`}
                  >
                    {token.text}
                  </span>
                ))}
              </span>
            </span>
          );
        })}
      </code>
    </pre>
  );
});

function splitDiffLines(diff: string): string[] {
  const normalizedDiff = diff.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!normalizedDiff) {
    return [];
  }
  return normalizedDiff.endsWith("\n")
    ? normalizedDiff.slice(0, -1).split("\n")
    : normalizedDiff.split("\n");
}

function parseDiffLine(line: string): ParsedDiffLine {
  if (line.startsWith("@@")) {
    return { kind: "hunk", prefix: "", content: line };
  }
  if (line.startsWith("\\ No newline")) {
    return { kind: "meta", prefix: "", content: line };
  }
  if (line.startsWith("+") && !line.startsWith("+++")) {
    return { kind: "add", prefix: "+", content: line.slice(1) };
  }
  if (line.startsWith("-") && !line.startsWith("---")) {
    return { kind: "delete", prefix: "-", content: line.slice(1) };
  }
  if (line.startsWith(" ")) {
    return { kind: "context", prefix: " ", content: line.slice(1) };
  }
  return { kind: "meta", prefix: "", content: line };
}
