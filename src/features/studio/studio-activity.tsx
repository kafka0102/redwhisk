import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
} from "react";

import { useI18n } from "../../shared/i18n/i18n";
import {
  DEFAULT_ACTIVITY_SIDEBAR_WIDTH,
  SIDEBAR_RESIZE_STEP,
} from "../../shared/layout/sidebar-width";
import { StudioAgentsPanel } from "./agents/studio-agents-panel";
import { StudioSkillsPanel } from "./skills/studio-skills-panel";
import { StudioTeamsPanel } from "./teams/studio-teams-panel";
import { StudioLabelsSection } from "./studio-labels-panel";
import { StudioMenu } from "./studio-menu";
import { StudioWorkflowsPanel } from "./workflows/studio-workflows-panel";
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
  const dragStateRef = useRef<{
    startWidth: number;
    startX: number;
  } | null>(null);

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

  const clearDragState = useCallback(() => {
    if (!dragStateRef.current) {
      return;
    }

    dragStateRef.current = null;
    window.document.body.style.cursor = "";
    window.document.body.style.userSelect = "";
  }, []);

  useEffect(() => {
    function handleMouseMove(event: MouseEvent) {
      if (!dragStateRef.current) {
        return;
      }

      const nextWidth =
        dragStateRef.current.startWidth +
        event.clientX -
        dragStateRef.current.startX;
      setStudioMenuWidth(clampStudioMenuWidth(nextWidth));
    }

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", clearDragState);
    window.addEventListener("blur", clearDragState);

    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", clearDragState);
      window.removeEventListener("blur", clearDragState);
      clearDragState();
    };
  }, [clearDragState]);

  const selectedProjectId = activeProject?.id ?? null;

  return (
    <main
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
          onMouseDown={(event) => {
            if (event.button !== 0) {
              return;
            }
            event.preventDefault();
            dragStateRef.current = {
              startWidth: studioMenuWidth,
              startX: event.clientX,
            };
            window.document.body.style.cursor = "col-resize";
            window.document.body.style.userSelect = "none";
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") {
              event.preventDefault();
              setStudioMenuWidth((current) =>
                clampStudioMenuWidth(current - SIDEBAR_RESIZE_STEP),
              );
            }
            if (event.key === "ArrowRight") {
              event.preventDefault();
              setStudioMenuWidth((current) =>
                clampStudioMenuWidth(current + SIDEBAR_RESIZE_STEP),
              );
            }
            if (event.key === "Home") {
              event.preventDefault();
              setStudioMenuWidth(STUDIO_MENU_MIN_WIDTH);
            }
            if (event.key === "End") {
              event.preventDefault();
              setStudioMenuWidth(STUDIO_MENU_MAX_WIDTH);
            }
          }}
        />

        <div className="studio-content-pane">
          <div className={`studio-content studio-content--${activeSection}`}>
            {activeSection === "agents" ? (
              <StudioAgentsPanel />
            ) : activeSection === "skills" ? (
              <StudioSkillsPanel onOpenTeamMember={handleOpenTeamMember} />
            ) : activeSection === "teams" ? (
              <StudioTeamsPanel
                pendingTarget={pendingTeamTarget}
                onConsumePendingTarget={handleConsumePendingTeamTarget}
                onOpenWorkflow={handleOpenWorkflow}
              />
            ) : activeSection === "labels" ? (
              <StudioLabelsSection
                projectId={selectedProjectId}
                onOpenSkills={() => handleSelectSection("skills")}
              />
            ) : (
              <StudioWorkflowsPanel
                pendingTarget={pendingWorkflowTarget}
                onConsumePendingTarget={handleConsumePendingWorkflowTarget}
              />
            )}
          </div>
        </div>
      </div>
    </main>
  );
}

function clampStudioMenuWidth(width: number): number {
  return Math.min(
    STUDIO_MENU_MAX_WIDTH,
    Math.max(STUDIO_MENU_MIN_WIDTH, width),
  );
}
