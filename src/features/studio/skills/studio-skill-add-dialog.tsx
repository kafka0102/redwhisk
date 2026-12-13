import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { useEffect, useState, type ReactElement } from "react";

import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui";
import {
  listAgentSkills,
  type AgentSkillRecord,
} from "../../../shared/agent-skills/agent-skill-commands";
import type {
  InstallSkillResult,
  SavedAgentSkillPath,
  SkillInstallConflictPolicy,
} from "../../../shared/agent-skills/managed-skill-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import { useI18n } from "../../../shared/i18n/i18n";
import {
  StudioSkillGitTabPanel,
  StudioSkillZipTabPanel,
} from "./studio-skill-install-tabs";
import { StudioSkillLocalCombobox } from "./studio-skill-local-combobox";
import { buildLocalSkillCandidates } from "./studio-skill-local-helpers";

type AddSkillTab = "git" | "zip" | "local";

interface StudioSkillAddDialogProps {
  open: boolean;
  existingSkillNames: readonly string[];
  onOpenChange: (open: boolean) => void;
  onInstallFromGit: (
    sourceUrl: string,
    conflictPolicy: SkillInstallConflictPolicy,
  ) => Promise<InstallSkillResult>;
  onInstallFromZip: (
    zipPath: string,
    conflictPolicy: SkillInstallConflictPolicy,
  ) => Promise<InstallSkillResult>;
  onAddLocalSkill: (
    name: string,
    skillPaths: SavedAgentSkillPath[],
  ) => Promise<unknown>;
  onRefreshLocalScan: () => Promise<unknown>;
}

export function StudioSkillAddDialog({
  open,
  existingSkillNames,
  onOpenChange,
  onInstallFromGit,
  onInstallFromZip,
  onAddLocalSkill,
  onRefreshLocalScan,
}: StudioSkillAddDialogProps): ReactElement {
  const { t } = useI18n();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-label={t("studio.skills.addDialogTitle")}
        className="flex max-h-[86vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[560px]"
      >
        <DialogHeader className="shrink-0 border-b border-border px-4 py-3">
          <DialogTitle>{t("studio.skills.addDialogTitle")}</DialogTitle>
        </DialogHeader>

        {open ? (
          <AddSkillDialogBody
            existingSkillNames={existingSkillNames}
            onClose={() => onOpenChange(false)}
            onInstallFromGit={onInstallFromGit}
            onInstallFromZip={onInstallFromZip}
            onAddLocalSkill={onAddLocalSkill}
            onRefreshLocalScan={onRefreshLocalScan}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function AddSkillDialogBody({
  existingSkillNames,
  onClose,
  onInstallFromGit,
  onInstallFromZip,
  onAddLocalSkill,
  onRefreshLocalScan,
}: {
  existingSkillNames: readonly string[];
  onClose: () => void;
  onInstallFromGit: StudioSkillAddDialogProps["onInstallFromGit"];
  onInstallFromZip: StudioSkillAddDialogProps["onInstallFromZip"];
  onAddLocalSkill: StudioSkillAddDialogProps["onAddLocalSkill"];
  onRefreshLocalScan: StudioSkillAddDialogProps["onRefreshLocalScan"];
}): ReactElement {
  const { t } = useI18n();
  const [activeTab, setActiveTab] = useState<AddSkillTab>("git");
  const [gitUrl, setGitUrl] = useState("");
  const [zipPath, setZipPath] = useState("");
  const [conflictPolicy, setConflictPolicy] =
    useState<SkillInstallConflictPolicy>("overwrite");
  const [localSelectedName, setLocalSelectedName] = useState("");
  const [catalogGeneration, setCatalogGeneration] = useState(0);
  const [catalogResult, setCatalogResult] = useState<{
    generation: number;
    status: "ready" | "error";
    records: AgentSkillRecord[];
    errorMessage: string | null;
  } | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (activeTab !== "local") {
      return;
    }
    let cancelled = false;
    const generation = catalogGeneration;
    void listAgentSkills({})
      .then((response) => {
        if (cancelled) return;
        setCatalogResult({
          generation,
          status: "ready",
          records: response.skills,
          errorMessage: null,
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setCatalogResult({
          generation,
          status: "error",
          records: [],
          errorMessage: getCommandErrorMessage(error, t),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [activeTab, catalogGeneration, t]);

  const localRecords =
    catalogResult?.generation === catalogGeneration
      ? catalogResult.records
      : [];
  const localLoadState =
    catalogResult?.generation === catalogGeneration
      ? catalogResult.status
      : "loading";
  const localLoadError =
    catalogResult?.generation === catalogGeneration
      ? catalogResult.errorMessage
      : null;

  async function handlePickZipFile() {
    setErrorMessage(null);
    const picked = await openFileDialog({
      multiple: false,
      filters: [{ name: "Skill Archive", extensions: ["zip", "skill"] }],
    });
    const resolvedPath = Array.isArray(picked) ? picked[0] : picked;
    if (typeof resolvedPath === "string" && resolvedPath.trim().length > 0) {
      setZipPath(resolvedPath.trim());
    }
  }

  async function handleRefreshScan() {
    setIsScanning(true);
    setErrorMessage(null);
    try {
      await onRefreshLocalScan();
      setCatalogGeneration((current) => current + 1);
    } catch (error: unknown) {
      setErrorMessage(getCommandErrorMessage(error, t));
    } finally {
      setIsScanning(false);
    }
  }

  async function handleSubmit() {
    setErrorMessage(null);

    if (activeTab === "git") {
      const trimmedUrl = gitUrl.trim();
      if (!trimmedUrl) {
        setErrorMessage(t("studio.skills.gitUrlRequired"));
        return;
      }
      setIsSubmitting(true);
      try {
        await onInstallFromGit(trimmedUrl, conflictPolicy);
        onClose();
      } catch (error: unknown) {
        setErrorMessage(getCommandErrorMessage(error, t));
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    if (activeTab === "zip") {
      const trimmedPath = zipPath.trim();
      if (!trimmedPath) {
        setErrorMessage(t("studio.skills.zipRequired"));
        return;
      }
      setIsSubmitting(true);
      try {
        await onInstallFromZip(trimmedPath, conflictPolicy);
        onClose();
      } catch (error: unknown) {
        setErrorMessage(getCommandErrorMessage(error, t));
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    const candidates = buildLocalSkillCandidates(
      localRecords,
      existingSkillNames,
    );
    const chosen = candidates.find((item) => item.name === localSelectedName);
    if (!chosen) {
      setErrorMessage(t("studio.skills.localRequired"));
      return;
    }

    setIsSubmitting(true);
    try {
      await onAddLocalSkill(chosen.name, chosen.orderedPaths);
      onClose();
    } catch (error: unknown) {
      setErrorMessage(getCommandErrorMessage(error, t));
    } finally {
      setIsSubmitting(false);
    }
  }

  const tabs: Array<{ value: AddSkillTab; label: string }> = [
    { value: "git", label: t("studio.skills.tabGit") },
    { value: "zip", label: t("studio.skills.tabZip") },
    { value: "local", label: t("studio.skills.tabLocal") },
  ];

  const zipFileName = zipPath ? zipPath.split(/[\\/]/).slice(-1)[0] : "";

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3">
        <div className="studio-seg-ctrl self-start">
          {tabs.map((tab) => (
            <button
              key={tab.value}
              type="button"
              className="studio-seg-ctrl__btn"
              aria-pressed={activeTab === tab.value}
              onClick={() => {
                setErrorMessage(null);
                setActiveTab(tab.value);
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {activeTab === "git" ? (
          <StudioSkillGitTabPanel
            gitUrl={gitUrl}
            conflictPolicy={conflictPolicy}
            onGitUrlChange={setGitUrl}
            onConflictPolicyChange={setConflictPolicy}
          />
        ) : activeTab === "zip" ? (
          <StudioSkillZipTabPanel
            zipFileName={zipFileName}
            conflictPolicy={conflictPolicy}
            onPickZipFile={() => void handlePickZipFile()}
            onConflictPolicyChange={setConflictPolicy}
          />
        ) : (
          <StudioSkillLocalCombobox
            availableRecords={localRecords}
            existingSkillNames={existingSkillNames}
            loadState={localLoadState}
            loadErrorMessage={localLoadError}
            isScanning={isScanning}
            selectedName={localSelectedName}
            onSelectName={setLocalSelectedName}
            onRefreshScan={() => void handleRefreshScan()}
          />
        )}

        {errorMessage ? (
          <p role="alert" className="m-0 text-xs text-destructive">
            {errorMessage}
          </p>
        ) : null}
      </div>

      <DialogFooter className="shrink-0 border-t border-border bg-[var(--color-surface-panel)] px-4 py-2.5">
        <Button
          type="button"
          variant="outline"
          disabled={isSubmitting}
          onClick={onClose}
        >
          {t("studio.skills.cancel")}
        </Button>
        <Button
          type="button"
          disabled={isSubmitting}
          onClick={() => void handleSubmit()}
        >
          {activeTab === "local"
            ? isSubmitting
              ? t("studio.skills.submitLocalBusy")
              : t("studio.skills.submitLocal")
            : isSubmitting
              ? t("studio.skills.submitInstallBusy")
              : t("studio.skills.submitInstall")}
        </Button>
      </DialogFooter>
    </>
  );
}
