import {
  Bot,
  Tag,
  Users,
  Workflow,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { ReactElement } from "react";

import { useI18n } from "../../shared/i18n/i18n";
import type { StudioSection } from "./studio-types";

export interface StudioMenuProps {
  activeSection: StudioSection;
  onSelectSection: (section: StudioSection) => void;
}

const STUDIO_MENU_ITEMS: ReadonlyArray<{
  key: StudioSection;
  icon: LucideIcon;
  labelKey: string;
}> = [
  { key: "agents", icon: Bot, labelKey: "studio.menu.agents" },
  { key: "skills", icon: Wrench, labelKey: "studio.menu.skills" },
  { key: "teams", icon: Users, labelKey: "studio.menu.teams" },
  { key: "workflows", icon: Workflow, labelKey: "studio.menu.workflows" },
  { key: "labels", icon: Tag, labelKey: "studio.menu.labels" },
];

/** 工作室左侧直排菜单：无分组小标题与分割线，按固定顺序展示 5 个二级入口。 */
export function StudioMenu({
  activeSection,
  onSelectSection,
}: StudioMenuProps): ReactElement {
  const { t } = useI18n();

  return (
    <nav className="studio-menu" aria-label={t("studio.menuLabel")}>
      {STUDIO_MENU_ITEMS.map(({ key, icon: Icon, labelKey }) => {
        const label = t(labelKey);
        return (
          <button
            key={key}
            type="button"
            className="studio-menu__item"
            aria-pressed={activeSection === key}
            onClick={() => onSelectSection(key)}
          >
            <Icon aria-hidden="true" size={16} strokeWidth={1.8} />
            <span>{label}</span>
          </button>
        );
      })}
    </nav>
  );
}
