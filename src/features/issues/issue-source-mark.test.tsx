import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../shared/i18n/i18n";
import {
  issueForgeBadgeKey,
  issueNumberLabel,
  readIssueMirror,
  toBoardRecord,
  type IssueMirrorView,
} from "./issue-mirror-fields";
import { IssueSourceMark } from "./issue-source-mark";
import { IssueSyncToolbar } from "./issue-sync-toolbar";

function makeMirror(overrides: Partial<IssueMirrorView> = {}): IssueMirrorView {
  return {
    source: "remote",
    externalNumber: 12,
    provider: "multica",
    pullRequestUrl: null,
    remoteLabels: [],
    syncStatus: "healthy",
    remoteClosedWhileRunning: false,
    remoteReopened: false,
    ...overrides,
  };
}

describe("Multica IssueSourceMark, mirror helpers and IssueSyncToolbar", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders Multica source mark with data-kind='multica' and aria-label='Multica'", () => {
    const { container } = render(
      <I18nProvider fixedLocale="zh">
        <IssueSourceMark mirror={makeMirror({ provider: "multica" })} />
      </I18nProvider>,
    );

    const mark = container.querySelector(".issue-source-mark");
    expect(mark).toHaveAttribute("data-kind", "multica");
    expect(mark).toHaveAttribute("aria-label", "Multica");
  });

  it("maps multica provider in readIssueMirror, issueForgeBadgeKey, and issueNumberLabel", () => {
    const boardRecord = toBoardRecord({
      id: 1,
      number: 5,
      projectId: 1,
      title: "Multica issue",
      description: "",
      attachments: [],
      labels: [],
      status: "planning",
      linkedSessionId: null,
      linkedSessionStatus: null,
      linkedSessionAttention: null,
      linkedSessionLogPath: null,
      linkedSessionLatestOutput: null,
      linkedSessionAgentProfileId: null,
      linkedSessionDisplayMode: null,
      linkedSessionProviderSessionId: null,
      linkedSessionAgentType: null,
      createdAt: 1,
      updatedAt: 1,
      statusChangedAt: 1,
      parentIssueId: null,
      stage: 0,
      source: "remote",
      provider: "multica",
      externalNumber: 12,
    });

    const mirror = readIssueMirror(boardRecord);
    expect(mirror.provider).toBe("multica");
    expect(issueForgeBadgeKey(mirror)).toBe("issues.multicaBadge");
    expect(issueNumberLabel(5, mirror)).toBe("MUL-12");
  });

  it("renders Multica provider name in IssueSyncToolbar error message", () => {
    render(
      <I18nProvider fixedLocale="zh">
        <IssueSyncToolbar
          provider="multica"
          status={{ lastSyncedAt: null, syncError: "credential_expired" }}
          syncing={false}
          onRefresh={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("Multica 凭据已过期")).toBeInTheDocument();
  });

  it("handles local/github/gitlab branches in IssueSourceMark, issueForgeBadgeKey, issueNumberLabel and IssueSyncToolbar", () => {
    const localMirror = makeMirror({
      source: "local",
      provider: null,
      externalNumber: null,
    });
    const githubMirror = makeMirror({
      source: "remote",
      provider: "github",
      externalNumber: 42,
    });
    const gitlabMirror = makeMirror({
      source: "remote",
      provider: "gitlab",
      externalNumber: 77,
    });

    expect(issueForgeBadgeKey(localMirror)).toBe("issues.localBadge");
    expect(issueForgeBadgeKey(githubMirror)).toBe("issues.githubBadge");
    expect(issueForgeBadgeKey(gitlabMirror)).toBe("issues.gitlabBadge");
    expect(issueNumberLabel(5, localMirror)).toBe("#5");
    expect(issueNumberLabel(5, githubMirror)).toBe("#42");

    const { rerender, container } = render(
      <I18nProvider fixedLocale="zh">
        <IssueSourceMark mirror={localMirror} />
        <IssueSyncToolbar
          provider="github"
          status={{ lastSyncedAt: null, syncError: "credential_expired" }}
          syncing={false}
          onRefresh={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".issue-source-mark")).toHaveAttribute(
      "data-kind",
      "local",
    );
    expect(screen.getByText("GitHub 凭据已过期")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueSourceMark mirror={gitlabMirror} />
        <IssueSyncToolbar
          provider="gitlab"
          status={{ lastSyncedAt: null, syncError: "credential_expired" }}
          syncing={false}
          onRefresh={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".issue-source-mark")).toHaveAttribute(
      "data-kind",
      "gitlab",
    );
    expect(screen.getByText("GitLab 凭据已过期")).toBeInTheDocument();

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueSourceMark mirror={githubMirror} />
        <IssueSyncToolbar
          provider={null}
          status={{ lastSyncedAt: null, syncError: "credential_expired" }}
          syncing={false}
          onRefresh={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(container.querySelector(".issue-source-mark")).toHaveAttribute(
      "data-kind",
      "github",
    );
    expect(screen.getByText("远程 凭据已过期")).toBeInTheDocument();

    const unknownBoard = toBoardRecord({
      id: 2,
      number: 9,
      projectId: 1,
      title: "Unknown provider",
      description: "",
      attachments: [],
      labels: [],
      status: "planning",
      linkedSessionId: null,
      linkedSessionStatus: null,
      linkedSessionAttention: null,
      linkedSessionLogPath: null,
      linkedSessionLatestOutput: null,
      linkedSessionAgentProfileId: null,
      linkedSessionDisplayMode: null,
      linkedSessionProviderSessionId: null,
      linkedSessionAgentType: null,
      createdAt: 1,
      updatedAt: 1,
      statusChangedAt: 1,
      parentIssueId: null,
      stage: 0,
      source: "remote",
      provider: null,
      externalNumber: null,
    });
    expect(readIssueMirror(unknownBoard).provider).toBeNull();
    expect(
      readIssueMirror(toBoardRecord({ ...unknownBoard, provider: "github" }))
        .provider,
    ).toBe("github");
    expect(
      readIssueMirror(toBoardRecord({ ...unknownBoard, provider: "gitlab" }))
        .provider,
    ).toBe("gitlab");
  });

  it("supports decorative prop omitted, false, and true without duplicate semantic roles", () => {
    const githubMirror = makeMirror({
      source: "remote",
      provider: "github",
      externalNumber: 12,
    });
    const { container, rerender } = render(
      <I18nProvider fixedLocale="zh">
        <IssueSourceMark mirror={githubMirror} />
      </I18nProvider>,
    );
    const defaultMark = container.querySelector(".issue-source-mark");
    expect(defaultMark).toHaveAttribute("role", "img");
    expect(defaultMark).toHaveAttribute("aria-label", "GitHub");
    expect(defaultMark).not.toHaveAttribute("aria-hidden");

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueSourceMark decorative={false} mirror={githubMirror} />
      </I18nProvider>,
    );
    const explicitFalseMark = container.querySelector(".issue-source-mark");
    expect(explicitFalseMark).toHaveAttribute("role", "img");
    expect(explicitFalseMark).toHaveAttribute("aria-label", "GitHub");
    expect(explicitFalseMark).not.toHaveAttribute("aria-hidden");

    rerender(
      <I18nProvider fixedLocale="zh">
        <IssueSourceMark decorative mirror={githubMirror} />
      </I18nProvider>,
    );
    const decorativeMark = container.querySelector(".issue-source-mark");
    expect(decorativeMark).toHaveAttribute("aria-hidden", "true");
    expect(decorativeMark).not.toHaveAttribute("role");
    expect(decorativeMark).not.toHaveAttribute("aria-label");
  });
});
