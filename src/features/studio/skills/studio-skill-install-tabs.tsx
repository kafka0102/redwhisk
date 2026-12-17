import type { ReactElement } from "react";

import {
  Button,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui";
import type { SkillInstallConflictPolicy } from "../../../shared/agent-skills/managed-skill-commands";
import { useI18n } from "../../../shared/i18n/i18n";

interface ConflictItem {
  value: SkillInstallConflictPolicy;
  label: string;
}

export function StudioSkillGitTabPanel({
  gitUrl,
  conflictPolicy,
  onGitUrlChange,
  onConflictPolicyChange,
}: {
  gitUrl: string;
  conflictPolicy: SkillInstallConflictPolicy;
  onGitUrlChange: (url: string) => void;
  onConflictPolicyChange: (policy: SkillInstallConflictPolicy) => void;
}): ReactElement {
  const { t } = useI18n();

  return (
    <div className="grid gap-3">
      <div className="grid gap-1.5">
        <Label
          htmlFor="studio-skill-git-url"
          className="text-xs text-muted-foreground"
        >
          {t("studio.skills.gitUrlLabel")}
        </Label>
        <Input
          id="studio-skill-git-url"
          className="font-mono"
          placeholder={t("studio.skills.gitUrlPlaceholder")}
          value={gitUrl}
          onChange={(event) => onGitUrlChange(event.target.value)}
        />
      </div>

      <ConflictPolicyField
        value={conflictPolicy}
        onChange={onConflictPolicyChange}
      />

      <p className="m-0 text-xs text-muted-foreground">
        {t("studio.skills.gitManagedHint")}
      </p>
    </div>
  );
}

export function StudioSkillZipTabPanel({
  zipFileName,
  conflictPolicy,
  onPickZipFile,
  onConflictPolicyChange,
}: {
  zipFileName: string;
  conflictPolicy: SkillInstallConflictPolicy;
  onPickZipFile: () => void;
  onConflictPolicyChange: (policy: SkillInstallConflictPolicy) => void;
}): ReactElement {
  const { t } = useI18n();

  return (
    <div className="grid min-w-0 grid-cols-1 gap-3">
      <div className="studio-zip-dropcard">
        <div className="min-w-0">
          <div className="truncate text-[13px] font-semibold">
            {zipFileName || t("studio.skills.zipChooseTitle")}
          </div>
          <div className="text-xs text-muted-foreground">
            {zipFileName
              ? t("studio.skills.zipSelectedSubtitle")
              : t("studio.skills.zipChooseSubtitle")}
          </div>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={onPickZipFile}
        >
          {zipFileName
            ? t("studio.skills.zipRechooseButton")
            : t("studio.skills.zipChooseButton")}
        </Button>
      </div>

      <ConflictPolicyField
        value={conflictPolicy}
        onChange={onConflictPolicyChange}
      />

      <p className="m-0 text-xs text-muted-foreground">
        {t("studio.skills.zipManagedHint")}
      </p>
    </div>
  );
}

function ConflictPolicyField({
  value,
  onChange,
}: {
  value: SkillInstallConflictPolicy;
  onChange: (value: SkillInstallConflictPolicy) => void;
}): ReactElement {
  const { t } = useI18n();
  const label = t("studio.skills.conflictPolicyLabel");
  const items: ConflictItem[] = [
    { value: "overwrite", label: t("studio.skills.conflictOverwrite") },
    { value: "rename", label: t("studio.skills.conflictRename") },
    { value: "skip", label: t("studio.skills.conflictSkip") },
  ];

  return (
    <div className="grid gap-1.5">
      <Label
        htmlFor="studio-skill-conflict-policy"
        className="text-xs text-muted-foreground"
      >
        {label}
      </Label>
      <Select
        items={items}
        value={value}
        onValueChange={(nextValue) =>
          onChange(nextValue as SkillInstallConflictPolicy)
        }
      >
        <SelectTrigger
          id="studio-skill-conflict-policy"
          aria-label={label}
          className="w-full"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
