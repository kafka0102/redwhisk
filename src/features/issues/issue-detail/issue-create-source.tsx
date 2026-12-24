import { useEffect, useState, type JSX } from "react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../../components/ui/select";
import { useI18n } from "../../../shared/i18n/i18n";
import {
  getProjectIssueSourceSettings,
  updateProjectIssueSourceSettings,
  type IssueCreateSource,
  type ProjectIssueSourceSettings,
} from "../../settings/issue-source-commands";
import { isIssueConnectionReady } from "../issue-connection";
import { publishHostAttachmentSource } from "../issue-form/host-attachment-session";
import type { IssueMirrorView } from "../issue-mirror-fields";
import { IssueSourceMark } from "../issue-source-mark";

interface IssueCreateSourceProps {
  projectId: number;
  active: boolean;
  onOpenSettings: () => void;
  onBlockedChange: (blocked: boolean) => void;
  onChoiceChange: (choice: IssueCreateSource | null) => void;
  children: (sourceControl: JSX.Element | null) => JSX.Element;
}

interface CreateSourceItem {
  value: IssueCreateSource;
  label: string;
  mirror: IssueMirrorView;
}

function knownProvider(
  provider: ProjectIssueSourceSettings["connection"]["provider"],
): "github" | "gitlab" | null {
  if (provider === "github" || provider === "gitlab") {
    return provider;
  }
  return null;
}

function makeSourceMirror(
  source: "local" | "remote",
  provider: "github" | "gitlab" | null,
): IssueMirrorView {
  return {
    source,
    externalNumber: null,
    provider,
    pullRequestUrl: null,
    remoteLabels: [],
    syncStatus: null,
    remoteClosedWhileRunning: false,
    remoteReopened: false,
  };
}

function remoteSourceLabel(
  provider: "github" | "gitlab",
  t: (key: "issues.createSourceGithub" | "issues.createSourceGitlab") => string,
): string {
  return provider === "gitlab"
    ? t("issues.createSourceGitlab")
    : t("issues.createSourceGithub");
}

export function IssueCreateSource({
  projectId,
  active,
  onOpenSettings,
  onBlockedChange,
  onChoiceChange,
  children,
}: IssueCreateSourceProps): JSX.Element {
  const { t } = useI18n();
  const [settings, setSettings] = useState<ProjectIssueSourceSettings | null>(
    null,
  );
  const [choice, setChoice] = useState<IssueCreateSource>("local");

  // active 关闭时在渲染期清空。未返回或已关闭都不渲染来源，且不在 effect 里 setState。
  if (!active && settings !== null) {
    setSettings(null);
  }

  useEffect(() => {
    if (!active) {
      return;
    }
    let cancelled = false;
    void getProjectIssueSourceSettings(projectId)
      .then((loaded) => {
        if (cancelled) {
          return;
        }
        setSettings(loaded);
        const remoteSelectable =
          loaded.issueSourceMode === "mixed" &&
          knownProvider(loaded.connection.provider) !== null &&
          isIssueConnectionReady(loaded);
        setChoice(
          loaded.issueCreateSource === "remote" && remoteSelectable
            ? "remote"
            : "local",
        );
      })
      .catch(() => {
        if (!cancelled) {
          setSettings(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [active, projectId]);

  useEffect(() => {
    if (!active || settings === null) {
      onBlockedChange(false);
      onChoiceChange(null);
      publishHostAttachmentSource("local", null);
      return;
    }
    const provider = knownProvider(settings.connection.provider);
    const ready = isIssueConnectionReady(settings);
    if (settings.issueSourceMode === "remote") {
      onBlockedChange(!ready);
      onChoiceChange(ready ? "remote" : null);
      publishHostAttachmentSource(ready ? "remote" : "local", provider);
      return;
    }
    if (settings.issueSourceMode !== "mixed") {
      onBlockedChange(false);
      onChoiceChange(null);
      publishHostAttachmentSource("local", provider);
      return;
    }
    onBlockedChange(false);
    onChoiceChange(choice);
    publishHostAttachmentSource(choice, provider);
  }, [active, choice, onBlockedChange, onChoiceChange, settings]);

  if (!active || settings === null) {
    return children(null);
  }
  const provider = knownProvider(settings.connection.provider);
  const ready = isIssueConnectionReady(settings);
  if (settings.issueSourceMode === "local") {
    return children(
      <span className="issue-info-card__source-readonly">
        <IssueSourceMark decorative mirror={makeSourceMirror("local", null)} />
        <span>{t("issues.createSourceLocal")}</span>
      </span>,
    );
  }
  if (settings.issueSourceMode === "remote") {
    if (!ready) {
      return children(
        <div
          className="issue-create-source__unready"
          role="status"
          aria-label={t("issues.dialogStatus")}
        >
          {provider !== null ? (
            <span className="issue-info-card__source-readonly">
              <IssueSourceMark
                decorative
                mirror={makeSourceMirror("remote", provider)}
              />
              <span>{remoteSourceLabel(provider, t)}</span>
            </span>
          ) : null}
          <button
            type="button"
            className="issue-create-source__settings"
            onClick={onOpenSettings}
          >
            {t("issues.createSourceOpenSettings")}
          </button>
        </div>,
      );
    }
    const readyProvider = provider === "gitlab" ? "gitlab" : "github";
    return children(
      <span className="issue-info-card__source-readonly">
        <IssueSourceMark
          decorative
          mirror={makeSourceMirror("remote", readyProvider)}
        />
        <span>{remoteSourceLabel(readyProvider, t)}</span>
      </span>,
    );
  }

  const remoteDisabled = !ready;
  const localItem: CreateSourceItem = {
    value: "local",
    label: t("issues.createSourceLocal"),
    mirror: makeSourceMirror("local", null),
  };
  const items: CreateSourceItem[] = [localItem];
  let currentItem = localItem;
  if (provider !== null) {
    const remoteItem: CreateSourceItem = {
      value: "remote",
      label: remoteSourceLabel(provider, t),
      mirror: makeSourceMirror("remote", provider),
    };
    items.push(remoteItem);
    if (choice === "remote") {
      currentItem = remoteItem;
    }
  }

  async function select(next: IssueCreateSource): Promise<void> {
    if (next === "remote" && (provider === null || remoteDisabled)) {
      return;
    }
    const previous = choice;
    setChoice(next);
    try {
      await updateProjectIssueSourceSettings({
        projectId,
        issueCreateSource: next,
      });
    } catch {
      setChoice(previous);
    }
  }

  return children(
    <div className="issue-create-source">
      <Select
        items={items}
        value={choice}
        onValueChange={(next) => {
          if (next === "local" || next === "remote") {
            void select(next);
          }
        }}
      >
        <SelectTrigger
          aria-label={t("issues.createSourceLabel")}
          className="issue-create-source__trigger issue-info-select__trigger"
          size="sm"
        >
          <SelectValue>
            <span className="issue-info-select__value">
              <IssueSourceMark decorative mirror={currentItem.mirror} />
              <span>{currentItem.label}</span>
            </span>
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem
              key={item.value}
              className="issue-info-select__item"
              disabled={item.value === "remote" && remoteDisabled}
              value={item.value}
            >
              <span className="issue-info-select__value">
                <IssueSourceMark decorative mirror={item.mirror} />
                <span>{item.label}</span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>,
  );
}
