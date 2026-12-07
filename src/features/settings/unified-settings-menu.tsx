import {
  Bot,
  FolderKanban,
  Info,
  Kanban,
  SlidersHorizontal,
  Tag,
  UserRound,
  Wrench,
  type LucideIcon,
} from "lucide-react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui";
import type { ProjectSummary } from "../../app/app";
import type { WindowMode } from "../../shared/commands/app-commands";
import { useI18n } from "../../shared/i18n/i18n";
import { getProjectIconColor } from "../../shared/project/project-icon-color";
import type { UnifiedSettingsSection } from "./unified-settings-types";

export interface UnifiedSettingsMenuProps {
  activeSection: UnifiedSettingsSection;
  onSelectSection: (section: UnifiedSettingsSection) => void;
  runningWindowMode: WindowMode;
  projects: ProjectSummary[];
  selectedProjectId: number | null;
  onSelectProject: (projectId: number) => void;
}

interface MenuItemDescriptor {
  key: UnifiedSettingsSection;
  icon: LucideIcon;
  label: string;
}

export function UnifiedSettingsMenu({
  activeSection,
  onSelectSection,
  runningWindowMode,
  projects,
  selectedProjectId,
  onSelectProject,
}: UnifiedSettingsMenuProps) {
  const { messages, t } = useI18n();

  const globalItems: MenuItemDescriptor[] = [
    {
      key: "general",
      icon: SlidersHorizontal,
      label: t("settings.unified.generalSettings"),
    },
    {
      key: "profile",
      icon: UserRound,
      label: t("globalSettings.profile"),
    },
    {
      key: "projects",
      icon: FolderKanban,
      label: t("settings.unified.projects"),
    },
    {
      key: "agents",
      icon: Bot,
      label: messages.settings.agents,
    },
    {
      key: "skills",
      icon: Wrench,
      label: messages.settings.skills,
    },
    {
      key: "labels",
      icon: Tag,
      label: messages.settings.labels,
    },
  ];

  const projectItems: MenuItemDescriptor[] = [
    {
      key: "project-general",
      icon: Info,
      label: t("settings.unified.projectGeneral"),
    },
    {
      key: "project-issues",
      icon: Kanban,
      label: t("settings.unified.projectIssues"),
    },
  ];

  const otherItems: MenuItemDescriptor[] = [
    {
      key: "about",
      icon: Info,
      label: t("globalSettings.about"),
    },
  ];

  const showProjectSelector =
    runningWindowMode === "single" && projects.length > 0;
  const selectedProject =
    projects.find((project) => project.id === selectedProjectId) ??
    projects[0] ??
    null;

  return (
    <nav className="settings-menu" aria-label={messages.settings.menuLabel}>
      {runningWindowMode === "single" ? (
        <div
          className="settings-menu__drag-strip"
          data-tauri-drag-region="deep"
          aria-hidden="true"
        />
      ) : null}
      <div className="settings-menu__group-label">
        {t("settings.unified.groupGlobal")}
      </div>
      {globalItems.map((item) => (
        <SettingsMenuItem
          key={item.key}
          Icon={item.icon}
          isActive={activeSection === item.key}
          label={item.label}
          onClick={() => onSelectSection(item.key)}
        />
      ))}

      <div className="settings-menu__group-label settings-menu__group-label--spaced">
        {t("settings.unified.groupProject")}
      </div>
      {showProjectSelector && selectedProject ? (
        <div className="settings-menu__project-picker">
          <Select
            items={projects.map((project) => ({
              value: String(project.id),
              label: project.name,
            }))}
            value={String(selectedProject.id)}
            onValueChange={(value) => {
              const parsedId = Number(value);
              if (Number.isSafeInteger(parsedId)) {
                onSelectProject(parsedId);
              }
            }}
          >
            <SelectTrigger
              aria-label={t("settings.unified.projectSelectorLabel")}
              size="sm"
              className="w-full min-w-0"
            >
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="settings-menu__project-dot"
                  style={{
                    backgroundColor: getProjectIconColor(selectedProject),
                  }}
                />
                <SelectValue />
              </span>
            </SelectTrigger>
            <SelectContent>
              {projects.map((project) => (
                <SelectItem key={project.id} value={String(project.id)}>
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="settings-menu__project-dot"
                      style={{ backgroundColor: getProjectIconColor(project) }}
                    />
                    <span className="truncate">{project.name}</span>
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      {projectItems.map((item) => (
        <SettingsMenuItem
          key={item.key}
          Icon={item.icon}
          isActive={activeSection === item.key}
          label={item.label}
          onClick={() => onSelectSection(item.key)}
        />
      ))}

      <div className="settings-menu__group-label settings-menu__group-label--spaced">
        {t("settings.unified.groupOther")}
      </div>
      {otherItems.map((item) => (
        <SettingsMenuItem
          key={item.key}
          Icon={item.icon}
          isActive={activeSection === item.key}
          label={item.label}
          onClick={() => onSelectSection(item.key)}
        />
      ))}
    </nav>
  );
}

function SettingsMenuItem({
  Icon,
  isActive,
  label,
  onClick,
}: {
  Icon: LucideIcon;
  isActive: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      className="settings-menu__item"
      type="button"
      aria-pressed={isActive}
      onClick={onClick}
    >
      <Icon aria-hidden="true" size={15} strokeWidth={1.9} />
      <span>{label}</span>
    </button>
  );
}
