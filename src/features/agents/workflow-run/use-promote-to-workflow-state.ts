import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from "react";

import {
  listAgentTeams,
  type AgentTeamRecord,
} from "../../../shared/commands/agent-team-commands";
import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import {
  listWorkflowDefinitions,
  type WorkflowDefinitionRecord,
} from "../../../shared/commands/workflow-commands";
import {
  promoteSessionToWorkflow,
  type WorkflowRunDetail,
} from "../../../shared/commands/workflow-run-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import type { AgentSessionListItem } from "../agent-session-commands";
import { formatSessionTitle } from "../agent-session-formatters";

export interface PromoteTargetIssueOption {
  id: number;
  number: number;
  title: string;
  status: string;
  source?: string | null;
}

export type PromoteIssueMode = "create" | "link";

const LINKABLE = new Set(["backlog", "planning", "running", "review"]);

function isLinkableLocalIssue(item: PromoteTargetIssueOption): boolean {
  const isLocal = item.source == null || item.source === "local";
  return isLocal && LINKABLE.has(item.status);
}

function pickWorkflowId(
  list: readonly WorkflowDefinitionRecord[],
  current: number | null,
): number | null {
  if (current !== null && list.some((w) => w.id === current)) {
    return current;
  }
  return list.find((w) => w.isDefault)?.id ?? list[0]?.id ?? null;
}

function pickTeamId(
  teams: readonly AgentTeamRecord[],
  workflows: readonly WorkflowDefinitionRecord[],
  workflowId: number | null,
  current: number | null,
  touched: boolean,
): number | null {
  if (touched && teams.some((tm) => tm.id === current)) {
    return current;
  }
  const wf = workflows.find((w) => w.id === workflowId);
  if (wf && teams.some((tm) => tm.id === wf.defaultTeamId)) {
    return wf.defaultTeamId;
  }
  return teams.find((tm) => tm.isDefault)?.id ?? teams[0]?.id ?? null;
}

export function usePromoteToWorkflowState({
  open,
  session,
  loadLocalIssues,
  titleInputRef,
  onOpenChange,
  onPromoted,
}: {
  open: boolean;
  session: AgentSessionListItem | null;
  loadLocalIssues?: (projectId: number) => Promise<PromoteTargetIssueOption[]>;
  titleInputRef?: RefObject<HTMLInputElement | null>;
  onOpenChange: (open: boolean) => void;
  onPromoted?: (detail: WorkflowRunDetail) => void;
}) {
  const { t } = useI18n();
  const [data, setData] = useState<{
    workflows: WorkflowDefinitionRecord[];
    teams: AgentTeamRecord[];
    issues: PromoteTargetIssueOption[];
    loading: boolean;
  }>({ workflows: [], teams: [], issues: [], loading: false });
  const [form, setForm] = useState({
    workflowId: null as number | null,
    teamId: null as number | null,
    teamTouched: false,
    mode: "create" as PromoteIssueMode,
    title: "",
    targetIssueId: null as number | null,
    summary: "",
  });
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [titleErr, setTitleErr] = useState<string | null>(null);

  const ref = useRef({
    form,
    loadLocalIssues,
    lastSessionId: null as number | null,
  });
  useEffect(() => {
    ref.current.form = form;
    ref.current.loadLocalIssues = loadLocalIssues;
  }, [form, loadLocalIssues]);

  const isDialogOpen = open && session !== null;
  const lockedIssueId = session?.issueId ?? null;

  useEffect(() => {
    if (!isDialogOpen || !session) return;
    if (ref.current.lastSessionId !== session.sessionId) {
      ref.current.lastSessionId = session.sessionId;
      ref.current.form = {
        ...ref.current.form,
        teamTouched: false,
        mode: "create",
        title: formatSessionTitle(session),
        targetIssueId: null,
        summary: session.latestOutput?.trim() ?? "",
      };
      setForm(ref.current.form);
    }
    setErrorMsg(null);
    setTitleErr(null);
    setData((d) => ({ ...d, loading: true }));
    let active = true;
    const loader = ref.current.loadLocalIssues;
    const issuesJob =
      session.issueId == null && loader
        ? loader(session.projectId)
        : Promise.resolve<PromoteTargetIssueOption[]>([]);
    void Promise.all([listWorkflowDefinitions(), listAgentTeams(), issuesJob])
      .then(([wfRes, tmRes, rawIssues]) => {
        if (!active) return;
        const linkable = rawIssues.filter(isLinkableLocalIssue);
        const cur = ref.current.form;
        const nextWf = pickWorkflowId(wfRes.workflows, cur.workflowId);
        const nextTm = pickTeamId(
          tmRes.teams,
          wfRes.workflows,
          nextWf,
          cur.teamId,
          cur.teamTouched,
        );
        const nextIssue =
          linkable.find((i) => i.id === cur.targetIssueId)?.id ??
          linkable[0]?.id ??
          null;
        setData({
          workflows: wfRes.workflows,
          teams: tmRes.teams,
          issues: linkable,
          loading: false,
        });
        setForm((prev) => ({
          ...prev,
          workflowId: nextWf,
          teamId: nextTm,
          targetIssueId: nextIssue,
        }));
      })
      .catch((err: unknown) => {
        if (!active) return;
        setData((d) => ({ ...d, loading: false }));
        setErrorMsg(getCommandErrorMessage(err, t));
      });
    return () => {
      active = false;
    };
  }, [isDialogOpen, session, t]);

  const wfItems = useMemo(
    () => data.workflows.map((w) => ({ value: String(w.id), label: w.name })),
    [data.workflows],
  );
  const tmItems = useMemo(
    () => data.teams.map((tm) => ({ value: String(tm.id), label: tm.name })),
    [data.teams],
  );
  const issueItems = useMemo(
    () =>
      data.issues.map((i) => ({
        value: String(i.id),
        label: `#${i.number} ${i.title}`,
      })),
    [data.issues],
  );

  const submitDisabled =
    data.loading ||
    submitting ||
    form.workflowId === null ||
    form.teamId === null ||
    (lockedIssueId === null &&
      form.mode === "link" &&
      form.targetIssueId === null);

  function selectWorkflow(value: string) {
    const id = Number.parseInt(value, 10);
    setForm((f) => ({
      ...f,
      workflowId: id,
      teamId: f.teamTouched
        ? f.teamId
        : pickTeamId(data.teams, data.workflows, id, null, false),
    }));
  }

  function selectTeam(value: string) {
    setForm((f) => ({
      ...f,
      teamId: Number.parseInt(value, 10),
      teamTouched: true,
    }));
  }

  function selectTargetIssue(value: string) {
    setForm((f) => ({ ...f, targetIssueId: Number.parseInt(value, 10) }));
  }

  async function handleSubmit(
    event: FormEvent<HTMLFormElement>,
    currentSession: AgentSessionListItem,
  ) {
    event.preventDefault();
    const summary = form.summary.trim() || null;
    const title = form.title.trim();
    if (lockedIssueId === null && form.mode === "create" && !title) {
      setTitleErr(t("agentsFeature.workflowRun.promoteIssueTitleRequired"));
      titleInputRef?.current?.focus();
      return;
    }
    setTitleErr(null);
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const base = {
        projectId: currentSession.projectId,
        sourceSessionId: currentSession.sessionId,
        workflowId: form.workflowId,
        teamId: form.teamId,
        workspaceMode: currentSession.workspaceMode,
        targetBranch: currentSession.targetBranch,
        sourceContextSummary: summary,
      };
      const detail = await promoteSessionToWorkflow(
        lockedIssueId !== null
          ? { ...base, targetIssueId: lockedIssueId }
          : form.mode === "link"
            ? { ...base, targetIssueId: form.targetIssueId }
            : { ...base, newIssueTitle: title, newIssueDescription: summary },
      );
      onPromoted?.(detail);
      onOpenChange(false);
    } catch (err: unknown) {
      setErrorMsg(getCommandErrorMessage(err, t));
    } finally {
      setSubmitting(false);
    }
  }

  return {
    data,
    form,
    setForm,
    submitting,
    errorMsg,
    titleErr,
    setTitleErr,
    isDialogOpen,
    lockedIssueId,
    wfItems,
    tmItems,
    issueItems,
    submitDisabled,
    selectWorkflow,
    selectTeam,
    selectTargetIssue,
    handleSubmit,
  };
}
