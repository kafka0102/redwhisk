import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";

import type { SingleWindowOpenIssueRequest } from "../../features/agents/single-window/single-window-sessions-pane";
import type { IssueOpenRequest } from "../../features/issues/issue-open-request";
import {
  clearIssuePageStateCache,
  issuePageStateCache,
} from "../../features/issues/issues-activity-cache";
import type { ChangeRequestRef } from "../../features/issues/use-change-request-navigation";
import type {
  SingleWindowPrimaryView,
  SingleWindowProjectScope,
} from "./single-window-types";

export interface SingleWindowIssuesDrillState {
  projectId: number;
}

export interface SingleWindowIssueCreateRequest {
  projectId: number;
  token: number;
}

export interface SingleWindowPrOpenRequest {
  projectId: number;
  provider: string;
  number: number;
}

export interface UseSingleWindowIssueNavigationOptions {
  projectScopeRef: MutableRefObject<SingleWindowProjectScope>;
  workspaceProjectId: number | null;
  setProjectScope: Dispatch<SetStateAction<SingleWindowProjectScope>>;
  onTouchProjectMru: (projectId: number) => void;
  setActiveView: Dispatch<SetStateAction<SingleWindowPrimaryView>>;
}

/** 管理单窗口工作台 Issues / PRs 路由、下钻状态与跨项目打开意图。 */
export function useSingleWindowIssueNavigation({
  projectScopeRef,
  workspaceProjectId,
  setProjectScope,
  onTouchProjectMru,
  setActiveView,
}: UseSingleWindowIssueNavigationOptions) {
  const [requestedIssue, setRequestedIssue] = useState<IssueOpenRequest | null>(
    null,
  );
  const [issuesDrill, setIssuesDrill] =
    useState<SingleWindowIssuesDrillState | null>(null);
  const [issueCreateRequest, setIssueCreateRequest] =
    useState<SingleWindowIssueCreateRequest | null>(null);
  const [prsOpenDetail, setPrsOpenDetail] =
    useState<SingleWindowPrOpenRequest | null>(null);
  const [issuesReturnSignal, setIssuesReturnSignal] = useState(0);
  const [globalIssueCount, setGlobalIssueCount] = useState(0);
  const issuesDrillRef = useRef<SingleWindowIssuesDrillState | null>(null);
  const requestedIssueRef = useRef<IssueOpenRequest | null>(null);
  const createTokenRef = useRef(0);

  const triggerIssuesReturnSignal = useCallback(() => {
    setIssuesReturnSignal((current) => current + 1);
  }, []);

  const clearPrOpenDetail = useCallback(() => {
    setPrsOpenDetail(null);
  }, []);

  const clearIssueNavigationState = useCallback(() => {
    issuesDrillRef.current = null;
    requestedIssueRef.current = null;
    setIssuesDrill(null);
    setIssueCreateRequest(null);
    setRequestedIssue(null);
    setPrsOpenDetail(null);
  }, []);

  const exitIssuesDrill = useCallback(() => {
    const drilledProjectId = issuesDrillRef.current?.projectId ?? null;
    if (drilledProjectId !== null) {
      clearIssuePageStateCache(drilledProjectId);
    }
    clearIssueNavigationState();
  }, [clearIssueNavigationState]);

  const openChangeRequestInProject = useCallback(
    (projectId: number, ref: ChangeRequestRef) => {
      const drilledProjectId = issuesDrillRef.current?.projectId ?? null;
      if (drilledProjectId !== null) {
        clearIssuePageStateCache(drilledProjectId);
      }
      if (drilledProjectId !== projectId) {
        clearIssuePageStateCache(projectId);
      }
      const currentScope = projectScopeRef.current;
      if (currentScope !== "all" && currentScope !== projectId) {
        setProjectScope("all");
        projectScopeRef.current = "all";
      }
      issuesDrillRef.current = null;
      requestedIssueRef.current = null;
      setIssuesDrill(null);
      setIssueCreateRequest(null);
      setRequestedIssue(null);
      setPrsOpenDetail({
        projectId,
        provider: ref.provider,
        number: ref.number,
      });
      setActiveView("issues");
    },
    [projectScopeRef, setActiveView, setProjectScope],
  );

  const openIssueInProject = useCallback(
    (projectId: number, request: IssueOpenRequest) => {
      const currentScope = projectScopeRef.current;
      if (currentScope === projectId) {
        issuesDrillRef.current = null;
        setIssuesDrill(null);
      } else if (currentScope === "all") {
        const nextDrill = { projectId };
        issuesDrillRef.current = nextDrill;
        setIssuesDrill(nextDrill);
      } else {
        setProjectScope("all");
        projectScopeRef.current = "all";
        const nextDrill = { projectId };
        issuesDrillRef.current = nextDrill;
        setIssuesDrill(nextDrill);
      }
      const nextRequest = { ...request };
      setPrsOpenDetail(null);
      setIssueCreateRequest(null);
      requestedIssueRef.current = nextRequest;
      setRequestedIssue(nextRequest);
      setActiveView("issues");
    },
    [projectScopeRef, setActiveView, setProjectScope],
  );

  const openCreateIssueInProject = useCallback(
    (projectId: number) => {
      createTokenRef.current += 1;
      setPrsOpenDetail(null);
      requestedIssueRef.current = null;
      setRequestedIssue(null);
      const nextDrill = { projectId };
      issuesDrillRef.current = nextDrill;
      setIssuesDrill(nextDrill);
      setIssueCreateRequest({ projectId, token: createTokenRef.current });
      setActiveView("issues");
    },
    [setActiveView],
  );

  const handleOpenIssueFromSession = useCallback(
    (request: SingleWindowOpenIssueRequest) => {
      onTouchProjectMru(request.projectId);
      openIssueInProject(request.projectId, {
        issueId: request.issueId,
        source: "session",
        sessionId: request.sessionId,
        restoreSidePanel: request.restoreSidePanel,
        sidePanelTab: request.sidePanelTab,
      });
    },
    [onTouchProjectMru, openIssueInProject],
  );

  const handleOpenIssueDirect = useCallback(
    (request: IssueOpenRequest, projectId?: number) => {
      const targetProjectId =
        projectId ??
        (typeof projectScopeRef.current === "number"
          ? projectScopeRef.current
          : workspaceProjectId);
      if (targetProjectId !== null) {
        openIssueInProject(targetProjectId, request);
        return;
      }
      const nextRequest = { ...request };
      setIssueCreateRequest(null);
      requestedIssueRef.current = nextRequest;
      setRequestedIssue(nextRequest);
      setActiveView("issues");
    },
    [openIssueInProject, projectScopeRef, setActiveView, workspaceProjectId],
  );

  const handleLinkedIssueDeleted = useCallback(
    (deletedProjectId: number, deletedIssueId: number) => {
      const cachedSelectedId =
        issuePageStateCache.get(deletedProjectId)?.selectedIssueId ?? null;
      const matchedCached = cachedSelectedId === deletedIssueId;
      if (matchedCached) {
        clearIssuePageStateCache(deletedProjectId);
      }
      if (
        issuesDrillRef.current?.projectId === deletedProjectId &&
        (matchedCached || requestedIssueRef.current?.issueId === deletedIssueId)
      ) {
        clearIssueNavigationState();
      }
    },
    [clearIssueNavigationState],
  );

  const handleLinkedIssueReturnedToBacklog = useCallback(
    (returnedProjectId: number) => {
      const drilledProjectId = issuesDrillRef.current?.projectId ?? null;
      if (drilledProjectId !== null) {
        clearIssuePageStateCache(drilledProjectId);
      }
      clearIssuePageStateCache(returnedProjectId);
      clearIssueNavigationState();
      setActiveView("issues");
    },
    [clearIssueNavigationState, setActiveView],
  );

  return useMemo(
    () => ({
      requestedIssue,
      issuesDrill,
      issueCreateRequest,
      prsOpenDetail,
      issuesReturnSignal,
      globalIssueCount,
      setGlobalIssueCount,
      triggerIssuesReturnSignal,
      clearIssueNavigationState,
      exitIssuesDrill,
      clearPrOpenDetail,
      openChangeRequestInProject,
      openIssueInProject,
      openCreateIssueInProject,
      handleOpenIssueFromSession,
      handleOpenIssueDirect,
      handleLinkedIssueDeleted,
      handleLinkedIssueReturnedToBacklog,
    }),
    [
      clearIssueNavigationState,
      clearPrOpenDetail,
      exitIssuesDrill,
      globalIssueCount,
      handleLinkedIssueDeleted,
      handleLinkedIssueReturnedToBacklog,
      handleOpenIssueDirect,
      handleOpenIssueFromSession,
      issueCreateRequest,
      issuesDrill,
      issuesReturnSignal,
      openChangeRequestInProject,
      openCreateIssueInProject,
      openIssueInProject,
      prsOpenDetail,
      requestedIssue,
      triggerIssuesReturnSignal,
    ],
  );
}
