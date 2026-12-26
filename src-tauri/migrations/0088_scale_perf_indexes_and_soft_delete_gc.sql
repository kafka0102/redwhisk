ALTER TABLE agent_sessions ADD COLUMN deleted_at INTEGER;

UPDATE agent_sessions
SET deleted_at = last_active_at
WHERE del = 1 AND deleted_at IS NULL;

UPDATE agent_sessions
SET status = 'closed',
    is_turn_running = 0,
    turn_started_at = NULL,
    turn_ended_at = NULL,
    closed_at = COALESCE(closed_at, deleted_at, last_active_at)
WHERE del = 1 AND status = 'running';

UPDATE agent_sessions
SET list_inserted_at = started_at
WHERE del = 0 AND list_inserted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_agent_sessions_issue_id_desc
ON agent_sessions (issue_id, id DESC)
WHERE issue_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_agent_sessions_issue_worktree_id_desc
ON agent_sessions (issue_id, id DESC)
WHERE issue_id IS NOT NULL AND workspace_mode = 'worktree';

CREATE INDEX IF NOT EXISTS idx_agent_sessions_project_running_active
ON agent_sessions (project_id, last_active_at DESC, started_at DESC, id DESC)
WHERE del = 0 AND status = 'running';

CREATE INDEX IF NOT EXISTS idx_agent_sessions_running_active
ON agent_sessions (status, last_active_at DESC, started_at DESC, id DESC)
WHERE del = 0 AND status = 'running';

CREATE INDEX IF NOT EXISTS idx_agent_sessions_provider_running_tui
ON agent_sessions (provider_session_id, started_at DESC, id DESC)
WHERE del = 0 AND status = 'running' AND display_mode = 'tui' AND provider_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_agent_sessions_workflow_run_node_id_only
ON agent_sessions (workflow_run_node_id, id DESC)
WHERE workflow_run_node_id IS NOT NULL AND del = 0;

CREATE INDEX IF NOT EXISTS idx_agent_sessions_deleted_gc
ON agent_sessions (COALESCE(deleted_at, last_active_at), id)
WHERE del = 1;

CREATE INDEX IF NOT EXISTS idx_agent_sessions_project_status_list_inserted_at
ON agent_sessions (project_id, status, list_inserted_at DESC, id DESC)
WHERE del = 0;

CREATE INDEX IF NOT EXISTS idx_agent_sessions_list_inserted_at_active
ON agent_sessions (list_inserted_at DESC, id DESC)
WHERE del = 0;

CREATE INDEX IF NOT EXISTS idx_agent_sessions_last_active_at_active
ON agent_sessions (last_active_at DESC, id DESC)
WHERE del = 0;

CREATE INDEX IF NOT EXISTS idx_agent_sessions_running_json_turn
ON agent_sessions (id)
WHERE status = 'running' AND is_turn_running = 1 AND display_mode = 'json' AND del = 0;

CREATE INDEX IF NOT EXISTS idx_agent_sessions_parent_session_id_all
ON agent_sessions (parent_session_id)
WHERE parent_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_completion_attempts_session_id
ON completion_attempts (session_id);

CREATE INDEX IF NOT EXISTS idx_issue_completion_flows_session_id
ON issue_completion_flows (session_id)
WHERE session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_retro_reports_deep_dive_session_id
ON retro_reports (deep_dive_session_id)
WHERE deep_dive_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_workflow_runs_anchor_session_id
ON workflow_runs (anchor_session_id)
WHERE anchor_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_workflow_runs_source_session_id
ON workflow_runs (source_session_id)
WHERE source_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_workflow_runs_updated_at_id
ON workflow_runs (updated_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_workflow_runs_project_updated_id
ON workflow_runs (project_id, updated_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_workflow_runs_project_status_updated_id
ON workflow_runs (project_id, status, updated_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_workflow_runs_issue_updated_id
ON workflow_runs (issue_id, updated_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_workflow_runs_issue_status_updated_id
ON workflow_runs (issue_id, status, updated_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_workflow_runs_status_updated_id
ON workflow_runs (status, updated_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_workflow_runs_project_workflow_def
ON workflow_runs (project_id, workflow_definition_id);

CREATE INDEX IF NOT EXISTS idx_workflow_runs_workflow_def
ON workflow_runs (workflow_definition_id);

CREATE INDEX IF NOT EXISTS idx_workflow_runs_team_id
ON workflow_runs (team_id);

CREATE INDEX IF NOT EXISTS idx_workflow_run_nodes_session_updated_id
ON workflow_run_nodes (session_id, updated_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_retro_reports_project_created_id
ON retro_reports (project_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_retro_reports_project_wf_created_id
ON retro_reports (project_id, workflow_definition_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_retro_reports_project_run_created_id
ON retro_reports (project_id, run_id, created_at DESC, id DESC);

-- SQLite 3.51 partial-index matcher requires explicit OR predicate in queries.
CREATE INDEX IF NOT EXISTS idx_outbox_link_due_next_id
ON issue_sync_outbox (link_id, next_attempt_at ASC, id ASC)
WHERE status = 'pending' OR status = 'failed';

CREATE INDEX IF NOT EXISTS idx_issue_external_refs_project_closed_active
ON issue_external_refs (project_id, issue_id)
WHERE remote_state = 'closed' AND sync_status NOT IN ('kept_local', 'unlinked');
