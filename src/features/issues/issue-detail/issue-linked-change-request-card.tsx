import { openUrl } from "@tauri-apps/plugin-opener";
import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState, type JSX } from "react";

import { Button } from "@/components/ui/button";
import { useI18n } from "../../../shared/i18n/i18n";
import { changeRequestChecksSummary } from "../change-request-list-text";
import type { LinkedChangeRequestSummary } from "./issue-detail-commands";

export interface IssueLinkedChangeRequestCardProps {
  closedUnmerged: boolean;
  request: LinkedChangeRequestSummary;
  onOpenChangeRequest?: (request: { provider: string; number: number }) => void;
  onReopenIssue?: () => void;
}

interface SplitMenuItem {
  key: string;
  label: string;
  onSelect: () => void;
}

export function IssueLinkedChangeRequestCard({
  closedUnmerged,
  request,
  onOpenChangeRequest,
  onReopenIssue,
}: IssueLinkedChangeRequestCardProps): JSX.Element {
  const { t } = useI18n();
  const [menuOpen, setMenuOpen] = useState(false);
  const splitRootRef = useRef<HTMLDivElement | null>(null);

  const openLabel =
    request.provider === "gitlab"
      ? t("issues.openGitlab")
      : t("issues.openGithub");
  const checks = changeRequestChecksSummary(
    request.checksOk,
    request.checksFailed,
    request.checksPending,
    t,
  );
  const requestNumber = request.number;
  const regionLabel =
    requestNumber == null
      ? t("issues.linkedChangeRequest")
      : `${t("issues.linkedChangeRequest")} #${requestNumber}`;
  const hasSplitMenu = requestNumber != null || closedUnmerged;
  const isMenuOpen = hasSplitMenu && menuOpen;
  const displayTitle =
    request.title?.trim() ||
    (requestNumber != null ? `#${requestNumber}` : "-");
  const trimmedState = request.state?.trim() ?? "";

  useEffect(() => {
    if (!isMenuOpen) {
      return;
    }
    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && splitRootRef.current?.contains(target)) {
        return;
      }
      setMenuOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isMenuOpen]);

  const openHost = (): void => {
    void openUrl(request.url);
  };

  const openInApp = (): void => {
    if (requestNumber == null) {
      return;
    }
    onOpenChangeRequest?.({
      provider: request.provider,
      number: requestNumber,
    });
  };

  const menuItems: SplitMenuItem[] = [];
  if (requestNumber != null) {
    menuItems.push({
      key: "openInApp",
      label: t("issues.changeRequests.openInApp"),
      onSelect: openInApp,
    });
  }
  menuItems.push({
    key: "openHost",
    label: openLabel,
    onSelect: openHost,
  });
  if (closedUnmerged) {
    menuItems.push({
      key: "reopenIssue",
      label: t("issues.reopenIssue"),
      onSelect: () => {
        onReopenIssue?.();
      },
    });
  }

  const mainLabel =
    requestNumber != null ? t("issues.changeRequests.openInApp") : openLabel;
  const handleMainClick = (): void => {
    setMenuOpen(false);
    if (requestNumber != null) {
      openInApp();
      return;
    }
    openHost();
  };

  return (
    <section
      aria-label={regionLabel}
      className="issue-detail-side-card session-issue-panel__card"
    >
      <div className="session-issue-panel__header">
        <h3 className="issue-detail__title">
          {t("issues.linkedChangeRequest")}
        </h3>
        {hasSplitMenu ? (
          <div
            className="issue-linked-pr-card__split-action"
            ref={splitRootRef}
          >
            <button
              className="issue-linked-pr-card__split-main"
              type="button"
              onClick={handleMainClick}
            >
              {mainLabel}
            </button>
            <button
              aria-expanded={isMenuOpen}
              aria-haspopup="menu"
              aria-label={t("issues.linkedChangeRequestActions")}
              className="issue-linked-pr-card__split-toggle"
              type="button"
              onClick={() => {
                setMenuOpen((current) => !current);
              }}
            >
              <ChevronDown aria-hidden="true" size={14} strokeWidth={1.9} />
            </button>
            {isMenuOpen ? (
              <div className="issue-linked-pr-card__menu" role="menu">
                {menuItems.map((item) => (
                  <button
                    key={item.key}
                    className="issue-linked-pr-card__menu-item"
                    role="menuitem"
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      item.onSelect();
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          <Button
            className="session-issue-panel__action"
            size="sm"
            type="button"
            variant="secondary"
            onClick={openHost}
          >
            {openLabel}
          </Button>
        )}
      </div>
      <div aria-hidden="true" className="issue-detail__divider" />
      <dl className="session-issue-panel__meta-list">
        <div className="session-issue-panel__meta-row">
          <dt>{t("issues.linkedChangeRequestTitle")}</dt>
          <dd>{displayTitle}</dd>
        </div>
        <div className="session-issue-panel__meta-row">
          <dt>{t("issues.linkedChangeRequestChecks")}</dt>
          <dd
            className={`issue-linked-pr-card__checks issue-linked-pr-card__checks--${checks.tone}`}
          >
            {checks.text}
          </dd>
        </div>
        {trimmedState.length > 0 ? (
          <div className="session-issue-panel__meta-row">
            <dt>{t("issues.linkedChangeRequestMergeStatus")}</dt>
            <dd>
              <span className={statePillClassName(trimmedState)}>
                {changeRequestStateLabel(trimmedState, t)}
              </span>
            </dd>
          </div>
        ) : null}
        {closedUnmerged ? (
          <div className="session-issue-panel__meta-row">
            <dt>{t("issues.linkedChangeRequestNote")}</dt>
            <dd>{t("issues.changeRequestClosedUnmerged")}</dd>
          </div>
        ) : null}
      </dl>
    </section>
  );
}

function statePillClassName(state: string): string {
  const base = "issue-linked-pr-card__state-pill";
  switch (state.toLowerCase()) {
    case "merged":
      return `${base} ${base}--merged`;
    case "open":
    case "opened":
      return `${base} ${base}--open`;
    case "draft":
      return `${base} ${base}--draft`;
    case "closed":
      return `${base} ${base}--closed`;
    default:
      return base;
  }
}

function changeRequestStateLabel(
  state: string,
  t: (key: string) => string,
): string {
  switch (state.toLowerCase()) {
    case "draft":
      return t("issues.changeRequests.statusDraft");
    case "merged":
      return t("issues.changeRequests.merged");
    case "closed":
      return t("issues.changeRequests.statusClosed");
    case "open":
    case "opened":
      return t("issues.changeRequests.filterOpen");
    default:
      return state;
  }
}
