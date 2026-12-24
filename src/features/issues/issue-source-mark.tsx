import type { JSX } from "react";

import { useI18n } from "../../shared/i18n/i18n";
import type { IssueMirrorView } from "./issue-mirror-fields";

const SOURCE_LABEL_KEYS = {
  local: "issues.sourceLocal",
  gitlab: "issues.sourceGitLab",
  multica: "issues.sourceMultica",
  github: "issues.sourceGitHub",
} as const;

function resolveSourceKind(
  mirror: IssueMirrorView,
): keyof typeof SOURCE_LABEL_KEYS {
  if (mirror.source !== "remote") {
    return "local";
  }
  if (
    mirror.provider === "gitlab" ||
    mirror.provider === "multica" ||
    mirror.provider === "github"
  ) {
    return mirror.provider;
  }
  return "github";
}

export function IssueSourceMark({
  mirror,
  decorative = false,
}: {
  mirror: IssueMirrorView;
  decorative?: boolean;
}): JSX.Element {
  const { t } = useI18n();
  const kind = resolveSourceKind(mirror);
  const label = t(SOURCE_LABEL_KEYS[kind]);
  return (
    <span
      aria-hidden={decorative ? true : undefined}
      aria-label={decorative ? undefined : label}
      className="issue-source-mark"
      data-kind={kind}
      role={decorative ? undefined : "img"}
    >
      {kind === "local" ? (
        <LocalGlyph />
      ) : kind === "gitlab" ? (
        <GitLabGlyph />
      ) : kind === "multica" ? (
        <MulticaGlyph />
      ) : (
        <GitHubGlyph />
      )}
    </span>
  );
}

function LocalGlyph(): JSX.Element {
  return (
    <svg aria-hidden="true" fill="none" viewBox="0 0 16 16">
      <rect
        height="7.5"
        rx="1"
        stroke="currentColor"
        strokeWidth="1.4"
        width="11"
        x="2.5"
        y="3"
      />
      <path d="M6 13.5h4M8 10.5v3" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

function GitHubGlyph(): JSX.Element {
  return (
    <svg aria-hidden="true" fill="currentColor" viewBox="0 0 16 16">
      <path d="M8 2.2a5.8 5.8 0 0 0-1.8 11.3c.3 0 .4-.1.4-.3v-1.1c-1.5.3-1.8-.6-1.8-.6-.2-.6-.6-.8-.6-.8-.5-.3 0-.3 0-.3.6 0 .9.6.9.6.5.8 1.3.6 1.6.4.1-.4.2-.6.4-.7-1.2-.1-2.4-.6-2.4-2.6 0-.6.2-1 .5-1.4-.1-.1-.2-.7.1-1.4 0 0 .5-.2 1.6.5a5.5 5.5 0 0 1 2.9 0c1.1-.7 1.6-.5 1.6-.5.3.7.2 1.3.1 1.4.3.4.5.8.5 1.4 0 2-1.2 2.5-2.4 2.6.2.2.4.5.4 1v1.5c0 .2.1.3.4.3A5.8 5.8 0 0 0 8 2.2z" />
    </svg>
  );
}

function GitLabGlyph(): JSX.Element {
  return (
    <svg aria-hidden="true" fill="currentColor" viewBox="0 0 16 16">
      <path d="M8 13.2 2.2 8.4 4 3.2l2.1 3.6h3.8L12 3.2l1.8 5.2z" />
    </svg>
  );
}

function MulticaGlyph(): JSX.Element {
  return (
    <svg aria-hidden="true" fill="none" viewBox="0 0 16 16">
      <path
        d="M2.5 12.5V3.5L8 9.2l5.5-5.7v9"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.6"
      />
    </svg>
  );
}
