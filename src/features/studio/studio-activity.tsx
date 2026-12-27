import {
  Suspense,
  useCallback,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
} from "react";

import { CenteredLoading } from "@/components/ui/centered-loading";
import { useI18n } from "../../shared/i18n/i18n";
import {
  DEFAULT_ACTIVITY_SIDEBAR_WIDTH,
  SIDEBAR_RESIZE_STEP,
} from "../../shared/layout/sidebar-width";
import { useCssVarSplitterDrag } from "../../shared/layout/use-css-var-splitter-drag";
import {
  LazyStudioAgentsPanel,
  LazyStudioLabelsSection,
  LazyStudioSkillsPanel,
  LazyStudioTeamsPanel,
  LazyStudioWorkflowsPanel,
} from "./studio-activity-lazy-views";
import { StudioMenu } from "./studio-menu";
import type {
  StudioActivityProps,
  StudioSection,
  StudioTeamTarget,
  StudioWorkflowTarget,
} from "./studio-types";

const STUDIO_MENU_DEFAULT_WIDTH = DEFAULT_ACTIVITY_SIDEBAR_WIDTH;
const STUDIO_MENU_MIN_WIDTH = 180;
const STUDIO_MENU_MAX_WIDTH = 420;

export function StudioActivity({
  activeSection: requestedSection = "agents",
  onSectionChange,
  activeProject = null,
}: StudioActivityProps): ReactElement {
  const { t } = useI18n();
  const [internalActiveSection, setInternalActiveSection] =
    useState<StudioSection>(requestedSection);
  const [pendingTeamTarget, setPendingTeamTarget] =
    useState<StudioTeamTarget | null>(null);
  const [pendingWorkflowTarget, setPendingWorkflowTarget] =
    useState<StudioWorkflowTarget | null>(null);
  const deeplinkNonceRef = useRef(0);
  const [studioMenuWidth, setStudioMenuWidth] = useState(
    STUDIO_MENU_DEFAULT_WIDTH,
  );
  const containerRef = useRef<HTMLElement | null>(null);

  const activeSection = onSectionChange
    ? requestedSection
    : internalActiveSection;

  const handleSelectSection = useCallback(
    (nextSection: StudioSection) => {
      if (nextSection !== "teams") {
        setPendingTeamTarget(null);
      }
      if (nextSection !== "workflows") {
        setPendingWorkflowTarget(null);
      }
      if (!onSectionChange) {
        setInternalActiveSection(nextSection);
      }
      onSectionChange?.(nextSection);
    },
    [onSectionChange],
  );

  const handleOpenTeamMember = useCallback(
    (teamId: number, memberId: number) => {
      deeplinkNonceRef.current += 1;
      setPendingTeamTarget({
        teamId,
        memberId,
        nonce: deeplinkNonceRef.current,
      });
      setPendingWorkflowTarget(null);
      if (!onSectionChange) {
        setInternalActiveSection("teams");
      }
      onSectionChange?.("teams");
    },
    [onSectionChange],
  );

  const handleOpenWorkflow = useCallback(
    (workflowId: number) => {
      deeplinkNonceRef.current += 1;
      setPendingWorkflowTarget({
        workflowId,
        nonce: deeplinkNonceRef.current,
      });
      setPendingTeamTarget(null);
      if (!onSectionChange) {
        setInternalActiveSection("workflows");
      }
      onSectionChange?.("workflows");
    },
    [onSectionChange],
  );

  const handleConsumePendingTeamTarget = useCallback(() => {
    setPendingTeamTarget(null);
  }, []);

  const handleConsumePendingWorkflowTarget = useCallback(() => {
    setPendingWorkflowTarget(null);
  }, []);

  const {
    handleMouseDown: handleSplitterMouseDown,
    handleKeyDown: handleSplitterKeyDown,
  } = useCssVarSplitterDrag({
    containerRef,
    cssVarName: "--studio-menu-width",
    width: studioMenuWidth,
    minWidth: STUDIO_MENU_MIN_WIDTH,
    maxWidth: STUDIO_MENU_MAX_WIDTH,
    step: SIDEBAR_RESIZE_STEP,
    direction: "ltr",
    homeWidth: STUDIO_MENU_MIN_WIDTH,
    endWidth: STUDIO_MENU_MAX_WIDTH,
    onCommitWidth: setStudioMenuWidth,
  });

  return (
    <main
      ref={containerRef}
      className="activity-surface activity-surface--studio"
      style={
        {
          "--studio-menu-width": `${studioMenuWidth}px`,
        } as CSSProperties
      }
    >
      <div className="studio-layout">
        <StudioMenu
          activeSection={activeSection}
          onSelectSection={handleSelectSection}
        />

        <div
          aria-label={t("studio.splitterLabel")}
          aria-orientation="vertical"
          aria-valuemax={STUDIO_MENU_MAX_WIDTH}
          aria-valuemin={STUDIO_MENU_MIN_WIDTH}
          aria-valuenow={studioMenuWidth}
          className="studio-splitter"
          role="separator"
          tabIndex={0}
          onMouseDown={handleSplitterMouseDown}
          onKeyDown={handleSplitterKeyDown}
        />

        <div className="studio-content-pane">
          <div className={`studio-content studio-content--${activeSection}`}>
            <Suspense
              fallback={
                <CenteredLoading
                  className="activity-surface__loading"
                  label={t("settings.loading")}
                />
              }
            >
              {activeSection === "agents" ? (
                <LazyStudioAgentsPanel />
              ) : activeSection === "skills" ? (
                <LazyStudioSkillsPanel
                  onOpenTeamMember={handleOpenTeamMember}
                />
              ) : activeSection === "teams" ? (
                <LazyStudioTeamsPanel
                  pendingTarget={pendingTeamTarget}
                  onConsumePendingTarget={handleConsumePendingTeamTarget}
                  onOpenWorkflow={handleOpenWorkflow}
                />
              ) : activeSection === "labels" ? (
                <LazyStudioLabelsSection />
              ) : (
                <LazyStudioWorkflowsPanel
                  pendingTarget={pendingWorkflowTarget}
                  activeProjectId={activeProject?.id ?? null}
                  onConsumePendingTarget={handleConsumePendingWorkflowTarget}
                />
              )}
            </Suspense>
          </div>
        </div>
      </div>
    </main>
  );
}
