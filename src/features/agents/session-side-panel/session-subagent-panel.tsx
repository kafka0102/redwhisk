import { CheckCircle2, Clock, Layers, LoaderCircle } from "lucide-react";
import {
  useCallback,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from "react";

import { useI18n } from "../../../shared/i18n/i18n";
import { useWindowFocus } from "../../../shared/window/use-window-focus";
import { useConditionalPolling } from "../../../shared/workspace/use-conditional-polling";
import {
  SUBAGENT_STATUS_I18N_KEY,
  formatSubagentElapsed,
  getSubagentStatusDotClass,
  sortSubagents,
  type SubagentDisplayItem,
} from "../message-stream/subagent-roster";
import {
  SessionTeamMembersPanel,
  type TeamMemberCardItem,
  type TeamMemberCardStatus,
} from "./session-team-members-panel";

export type { TeamMemberCardItem, TeamMemberCardStatus };

type SubagentFilterTab = "all" | "running" | "completed";

const SUBAGENT_FILTER_ORDER: readonly SubagentFilterTab[] = [
  "all",
  "running",
  "completed",
];

interface SessionSubagentPanelProps {
  subagents: readonly SubagentDisplayItem[];
  activeSubagentId?: string | null;
  isActive?: boolean;
  onOpenSubagentTab?: (subagentId: string) => void;
  teamMembers?: readonly TeamMemberCardItem[];
  activeMemberSessionId?: number | null;
  onOpenMemberTab?: (member: TeamMemberCardItem) => void;
}

function formatSubagentStartedAt(
  startedAtMs: number | null | undefined,
  locale: string,
): string | null {
  if (
    startedAtMs == null ||
    !Number.isFinite(startedAtMs) ||
    startedAtMs <= 0
  ) {
    return null;
  }
  return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(startedAtMs);
}

/**
 * 右侧边栏小队成员 / Subagent 面板：
 * - 小队模式（传入 `teamMembers`）委托 `SessionTeamMembersPanel` 保持原四段分层；
 * - Subagent 模式展示固定三等分筛选 Tab（全部 / 运行中 / 已完成），列表经 `sortSubagents` 排序，
 *   点击条目在中区打开或聚焦对应实时 Tab。
 */
export function SessionSubagentPanel({
  subagents,
  activeSubagentId = null,
  isActive = true,
  onOpenSubagentTab,
  teamMembers,
  activeMemberSessionId,
  onOpenMemberTab,
}: SessionSubagentPanelProps): ReactElement {
  const { locale, t } = useI18n();
  const isWindowFocused = useWindowFocus();
  const tabIdPrefix = useId();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [activeFilter, setActiveFilter] = useState<SubagentFilterTab>("all");
  const tabRefs = useRef<Record<SubagentFilterTab, HTMLButtonElement | null>>({
    all: null,
    running: null,
    completed: null,
  });

  const hasRunningTimer =
    teamMembers === undefined &&
    subagents.some(
      (item) => item.status === "running" && item.startedAtMs != null,
    );
  const refreshNow = useCallback(() => {
    setNowMs(Date.now());
  }, []);

  useConditionalPolling({
    refresh: refreshNow,
    intervalMs: 1_000,
    isActive: hasRunningTimer && isActive && isWindowFocused,
  });

  if (teamMembers !== undefined) {
    return (
      <SessionTeamMembersPanel
        activeMemberSessionId={activeMemberSessionId}
        onOpenMemberTab={onOpenMemberTab}
        teamMembers={teamMembers}
      />
    );
  }

  if (subagents.length === 0) {
    return (
      <div className="session-subagent-panel">
        <div className="session-subagent-panel__empty">
          {t("agentsFeature.subagentEmpty")}
        </div>
      </div>
    );
  }

  const sortedSubagents = sortSubagents(subagents);
  const runningSubagents = sortedSubagents.filter(
    (item) => item.status === "running",
  );
  const completedSubagents = sortedSubagents.filter(
    (item) => item.status !== "running",
  );
  const visibleSubagents =
    activeFilter === "running"
      ? runningSubagents
      : activeFilter === "completed"
        ? completedSubagents
        : sortedSubagents;

  const filterTabs: readonly {
    id: SubagentFilterTab;
    label: string;
    icon: ReactElement;
  }[] = [
    {
      id: "all",
      label: t("agentsFeature.drawerSubagentsTabAll", {
        count: sortedSubagents.length,
      }),
      icon: <Layers aria-hidden="true" size={12} strokeWidth={1.8} />,
    },
    {
      id: "running",
      label: t("agentsFeature.drawerSubagentsTabRunning", {
        count: runningSubagents.length,
      }),
      icon: (
        <LoaderCircle
          aria-hidden="true"
          className={
            runningSubagents.length > 0
              ? "session-subagent-panel__tab-icon--running"
              : undefined
          }
          size={12}
          strokeWidth={1.8}
        />
      ),
    },
    {
      id: "completed",
      label: t("agentsFeature.drawerSubagentsTabCompleted", {
        count: completedSubagents.length,
      }),
      icon: (
        <CheckCircle2
          aria-hidden="true"
          className={
            completedSubagents.length > 0
              ? "session-subagent-panel__tab-icon--completed"
              : undefined
          }
          size={12}
          strokeWidth={1.8}
        />
      ),
    },
  ];

  const handleTabListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const currentIndex = SUBAGENT_FILTER_ORDER.indexOf(activeFilter);
    let nextIndex: number;
    if (event.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % SUBAGENT_FILTER_ORDER.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex =
        (currentIndex - 1 + SUBAGENT_FILTER_ORDER.length) %
        SUBAGENT_FILTER_ORDER.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = SUBAGENT_FILTER_ORDER.length - 1;
    } else {
      return;
    }
    event.preventDefault();
    const nextTab = SUBAGENT_FILTER_ORDER[nextIndex];
    setActiveFilter(nextTab);
    tabRefs.current[nextTab]?.focus();
  };

  const renderSubagentCard = (item: SubagentDisplayItem) => {
    const isCardActive =
      activeSubagentId != null && item.subagentId === activeSubagentId;
    const elapsed = formatSubagentElapsed(
      item.startedAtMs,
      item.endedAtMs,
      nowMs,
    );
    const startedAtLabel = formatSubagentStartedAt(item.startedAtMs, locale);

    return (
      <button
        key={item.subagentId}
        aria-pressed={isCardActive}
        className={`session-subagent-panel__item${
          isCardActive ? " is-active" : ""
        }`}
        type="button"
        onClick={() => onOpenSubagentTab?.(item.subagentId)}
      >
        <div className="session-subagent-panel__head">
          <span className="session-subagent-panel__title-wrap">
            <span
              aria-hidden="true"
              className={getSubagentStatusDotClass(item.status)}
            />
            <span className="session-subagent-panel__name">{item.title}</span>
          </span>
          <span className="session-subagent-panel__status">
            {t(SUBAGENT_STATUS_I18N_KEY[item.status])}
          </span>
        </div>
        {startedAtLabel ? (
          <div className="session-subagent-panel__meta-row">
            <span>
              {t("agentsFeature.drawerStartedAtLabel", {
                time: startedAtLabel,
              })}
            </span>
            {elapsed ? (
              <span className="session-subagent-panel__elapsed">
                <Clock aria-hidden="true" size={11} strokeWidth={1.8} />
                {elapsed}
              </span>
            ) : null}
          </div>
        ) : null}
        {item.latestSummary ? (
          <div className="session-subagent-panel__summary">
            {item.latestSummary}
          </div>
        ) : null}
      </button>
    );
  };

  const panelId = `${tabIdPrefix}-panel`;

  return (
    <div className="session-subagent-panel session-subagent-panel--tabbed">
      <div
        aria-label={t("agentsFeature.drawerSubagentsFilterLabel")}
        className="session-subagent-panel__tabs"
        role="tablist"
        onKeyDown={handleTabListKeyDown}
      >
        {filterTabs.map((tab) => {
          const isSelected = tab.id === activeFilter;
          return (
            <button
              key={tab.id}
              ref={(node) => {
                tabRefs.current[tab.id] = node;
              }}
              aria-controls={panelId}
              aria-selected={isSelected}
              className="session-subagent-panel__tab"
              id={`${tabIdPrefix}-tab-${tab.id}`}
              role="tab"
              tabIndex={isSelected ? 0 : -1}
              type="button"
              onClick={() => setActiveFilter(tab.id)}
            >
              {tab.icon}
              <span className="session-subagent-panel__tab-label">
                {tab.label}
              </span>
            </button>
          );
        })}
      </div>

      <div
        aria-labelledby={`${tabIdPrefix}-tab-${activeFilter}`}
        className="session-subagent-panel__scroll"
        id={panelId}
        role="tabpanel"
      >
        {visibleSubagents.length === 0 ? (
          <div className="session-subagent-panel__empty">
            {activeFilter === "running"
              ? t("agentsFeature.drawerSubagentsRunningEmpty")
              : t("agentsFeature.drawerSubagentsCompletedEmpty")}
          </div>
        ) : (
          <div className="session-subagent-panel__list">
            {visibleSubagents.map(renderSubagentCard)}
          </div>
        )}
      </div>
    </div>
  );
}
